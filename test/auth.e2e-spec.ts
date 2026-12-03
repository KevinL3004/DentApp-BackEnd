import { randomUUID } from 'node:crypto';
import {
  bearer,
  codigoTotp,
  Contexto,
  crearApp,
  ipNueva,
  iniciarSesion,
  json,
  ORIGEN,
  PASSWORD,
  prefijoUnico,
  Sembrado,
  sembrarClinica,
} from './helpers/app';
import { Rol } from '../src/generated/prisma/enums';
import { sha256Hex } from '../src/modules/auth/cripto';
import { generarCodigosRecuperacion } from '../src/modules/auth/cripto';

describe('Auth (e2e)', () => {
  let ctx: Contexto;
  let a: Sembrado;
  const prefijo = prefijoUnico('au');
  const dispositivo = randomUUID();

  beforeAll(async () => {
    ctx = await crearApp();
    a = await sembrarClinica(ctx, prefijo, {
      doctor: Rol.DOCTOR,
      encargada: Rol.ASISTENTE_ENCARGADA,
      asistente: Rol.ASISTENTE,
      bloqueo: Rol.ASISTENTE,
      desactivado: Rol.ASISTENTE,
      paciente: Rol.PACIENTE,
      tecnico: Rol.ADMIN_TECNICO,
      refresco: Rol.ASISTENTE,
      movil: Rol.ASISTENTE,
      revoca: Rol.ASISTENTE,
      tokens: Rol.ASISTENTE,
    });
    await ctx.prisma.usuario.update({
      where: { id: a.usuarios.desactivado.id },
      data: { borradoEn: new Date() },
    });
  });
  afterAll(() => ctx.app.close());

  const login = (correo: string, password = PASSWORD, ip = ipNueva()) =>
    ctx
      .http()
      .post('/api/v1/auth/login')
      .set('X-Forwarded-For', ip)
      .send({ correo, password, cliente: 'WEB', dispositivoId: dispositivo });

  /** Simula que el token se usó hace 60 s (fuera de la gracia) sin esperar. */
  const envejecerToken = (cookie: string) =>
    ctx.prisma.refreshToken.updateMany({
      where: { tokenHash: sha256Hex(cookie.split('=')[1]) },
      data: { usadoEn: new Date(Date.now() - 60_000) },
    });

  const auditoria = (accion: string, usuarioId?: string | null) =>
    ctx.prisma.auditoria.findMany({
      where: { accion, ...(usuarioId !== undefined ? { usuarioId } : {}) },
    });

  describe('health y denegar por defecto (AU-34)', () => {
    it('health es público', async () => {
      await ctx.http().get('/api/v1/health').expect(200);
    });
    it('una ruta protegida sin token responde 401', async () => {
      await ctx.http().get('/api/v1/usuarios/me').expect(401);
    });
    it('un token falso responde 401', async () => {
      await ctx
        .http()
        .get('/api/v1/usuarios/me')
        .set('Authorization', 'Bearer abc.def.ghi')
        .expect(401);
    });
  });

  describe('primer login con MFA pendiente (AU-01, 07, 08, 18, 27)', () => {
    it('contraseña → CONFIGURAR → activar → 10 códigos → solo cambio de contraseña → acceso', async () => {
      const u = await ctx.prisma.usuario.create({
        data: {
          clinicaId: a.clinicaId,
          nombre: 'Nuevo Ingreso',
          correo: `${prefijo}.nuevo@prueba.gt`,
          rol: Rol.ASISTENTE,
          passwordHash: await ctx.passwords.hash('Temporal-12345-xyz'),
          debeCambiarPassword: true,
        },
      });
      const ip = ipNueva();
      const l = await ctx
        .http()
        .post('/api/v1/auth/login')
        .set('X-Forwarded-For', ip)
        .send({
          correo: u.correo,
          password: 'Temporal-12345-xyz',
          cliente: 'MOVIL',
          dispositivoId: randomUUID(),
        })
        .expect(200);
      const { mfaToken, siguientePaso } = json<{
        mfaToken: string;
        siguientePaso: string;
      }>(l);
      expect(siguientePaso).toBe('CONFIGURAR');
      expect(json(l)).not.toHaveProperty('accessToken');

      const conf = await ctx
        .http()
        .post('/api/v1/auth/mfa/configuracion')
        .set('X-Forwarded-For', ip)
        .send({ mfaToken })
        .expect(200);
      const c = json<{
        otpauthUrl: string;
        qrDataUrl: string;
        secretoBase32: string;
      }>(conf);
      expect(c.otpauthUrl).toMatch(/^otpauth:\/\/totp\//);
      expect(c.qrDataUrl).toMatch(/^data:image\/png;base64,/);
      // El secreto no se guarda en claro
      const guardado = await ctx.prisma.usuario.findUniqueOrThrow({
        where: { id: u.id },
      });
      expect(guardado.mfaSecretoCifrado).toMatch(/^v1\./);
      expect(guardado.mfaSecretoCifrado).not.toContain(c.secretoBase32);
      expect(guardado.mfaActivo).toBe(false);

      // Código incorrecto no activa
      await ctx
        .http()
        .post('/api/v1/auth/mfa/activacion')
        .set('X-Forwarded-For', ip)
        .send({ mfaToken, codigo: '000000' })
        .expect(401);

      const act = await ctx
        .http()
        .post('/api/v1/auth/mfa/activacion')
        .set('X-Forwarded-For', ip)
        .send({ mfaToken, codigo: codigoTotp(c.secretoBase32) })
        .expect(200);
      const r = json<{
        accessToken: string;
        refreshToken: string;
        codigosRecuperacion: string[];
        usuario: { debeCambiarPassword: boolean };
      }>(act);
      expect(r.codigosRecuperacion).toHaveLength(10);
      expect(r.refreshToken).toBeDefined(); // MOVIL: en el cuerpo
      expect(r.usuario.debeCambiarPassword).toBe(true);
      const hashes = await ctx.prisma.codigoRecuperacion.findMany({
        where: { usuarioId: u.id },
      });
      expect(hashes).toHaveLength(10);
      expect(hashes.map((h) => h.codigoHash)).not.toContain(
        r.codigosRecuperacion[0],
      );

      const auth = { Authorization: `Bearer ${r.accessToken}` };
      // Contraseña temporal: todo da 403 salvo cambiar la contraseña, ver mis datos y salir
      await ctx.http().get('/api/v1/auth/sesiones').set(auth).expect(403);
      await ctx.http().get('/api/v1/usuarios/me').set(auth).expect(200);
      const bloqueado = await ctx
        .http()
        .patch('/api/v1/usuarios/me')
        .set(auth)
        .send({ nombre: 'X', version: 1 })
        .expect(403);
      expect(json<{ codigo: string }>(bloqueado).codigo).toBe(
        'CAMBIO_PASSWORD_REQUERIDO',
      );

      await ctx
        .http()
        .post('/api/v1/auth/password')
        .set(auth)
        .send({ actual: 'Temporal-12345-xyz', nueva: 'corta' })
        .expect(400);
      await ctx
        .http()
        .post('/api/v1/auth/password')
        .set(auth)
        .send({ actual: 'Temporal-12345-xyz', nueva: 'qwerty123456' })
        .expect(400);
      await ctx
        .http()
        .post('/api/v1/auth/password')
        .set(auth)
        .send({ actual: 'Temporal-12345-xyz', nueva: 'Temporal-12345-xyz' })
        .expect(400);
      await ctx
        .http()
        .post('/api/v1/auth/password')
        .set(auth)
        .send({ actual: 'Temporal-12345-xyz', nueva: PASSWORD })
        .expect(204);
      await ctx.http().get('/api/v1/auth/sesiones').set(auth).expect(200);
      expect((await auditoria('MFA_CONFIGURADO', u.id)).length).toBe(1);
      expect((await auditoria('PASSWORD_CAMBIADO', u.id)).length).toBe(1);
    });
  });

  describe('credenciales (AU-02, 03, 04)', () => {
    it('correo inexistente y contraseña mala: mismo estado y cuerpo; tiempos comparables (mediana)', async () => {
      await login(a.usuarios.asistente.correo); // calienta
      const medir = async (correo: string, password: string) => {
        const t0 = Date.now();
        const r = await login(correo, password);
        return { r, ms: Date.now() - t0 };
      };
      const mediana = (xs: number[]) =>
        [...xs].sort((x, y) => x - y)[Math.floor(xs.length / 2)];
      const inexistente: number[] = [];
      const mala: number[] = [];
      let c1: unknown;
      let c2: unknown;
      for (let i = 0; i < 5; i++) {
        const x = await medir('no.existe@prueba.gt', PASSWORD);
        const y = await medir(a.usuarios.asistente.correo, 'otra-clave-12345');
        expect(x.r.status).toBe(401);
        expect(y.r.status).toBe(401);
        // Los fallos suman al contador de bloqueo: se reinicia para no bloquear al usuario.
        await ctx.prisma.usuario.update({
          where: { id: a.usuarios.asistente.id },
          data: { intentosFallidos: 0, bloqueadoHasta: null },
        });
        inexistente.push(x.ms);
        mala.push(y.ms);
        c1 = x.r.body;
        c2 = y.r.body;
      }
      expect(c1).toEqual(c2);
      // Ambos caminos ejecutan argon2 (decenas de ms): sin ejecutarlo, uno sería casi instantáneo.
      expect(mediana(inexistente)).toBeGreaterThan(5);
      expect(Math.abs(mediana(inexistente) - mediana(mala))).toBeLessThan(100);
    });

    it('el correo inexistente se audita sin clínica ni correo tecleado', async () => {
      await login('secreto.tecleado@prueba.gt');
      const filas = await ctx.prisma.auditoria.findMany({
        where: { accion: 'LOGIN_FALLIDO', clinicaId: null },
      });
      expect(filas.length).toBeGreaterThan(0);
      expect(JSON.stringify(filas)).not.toContain('secreto.tecleado');
    });

    it.each(['desactivado', 'paciente', 'tecnico'])(
      '%s no puede entrar: 401 genérico y fila de auditoría',
      async (apodo) => {
        const u = a.usuarios[apodo];
        const r = await login(u.correo);
        expect(r.status).toBe(401);
        expect(json<{ codigo: string }>(r).codigo).toBe(
          'CREDENCIALES_INVALIDAS',
        );
        expect((await auditoria('LOGIN_FALLIDO', u.id)).length).toBeGreaterThan(
          0,
        );
      },
    );

    it('el correo se normaliza (mayúsculas y espacios)', async () => {
      await login(`  ${a.usuarios.asistente.correo.toUpperCase()} `).then((r) =>
        expect(r.status).toBe(200),
      );
    });
  });

  describe('bloqueo (AU-15, 16, 17)', () => {
    it('5 fallos bloquean aunque luego la contraseña sea correcta; el gestor desbloquea', async () => {
      const u = a.usuarios.bloqueo;
      for (let i = 0; i < 5; i++) {
        await login(u.correo, 'incorrecta-123456').then((r) =>
          expect(r.status).toBe(401),
        );
      }
      expect((await auditoria('CUENTA_BLOQUEADA', u.id)).length).toBe(1);
      const r = await login(u.correo);
      expect(r.status).toBe(401);

      const doctor = await iniciarSesion(ctx, a.usuarios.doctor);
      await ctx
        .http()
        .post(`/api/v1/usuarios/${u.id}/desbloqueo`)
        .set('Authorization', bearer(doctor))
        .expect(204);
      await login(u.correo).then((x) => expect(x.status).toBe(200));
      const desbloqueos = await ctx.prisma.auditoria.findMany({
        where: { accion: 'USUARIO_DESBLOQUEADO', entidadId: u.id },
      });
      expect(desbloqueos).toHaveLength(1);
      expect(desbloqueos[0].usuarioId).toBe(a.usuarios.doctor.id);
    });

    it('fallos de MFA cuentan para el mismo contador', async () => {
      const u = a.usuarios.encargada;
      await ctx.prisma.usuario.update({
        where: { id: u.id },
        data: { intentosFallidos: 0, mfaUltimoPaso: null },
      });
      for (let i = 0; i < 4; i++) await login(u.correo, 'incorrecta-123456');
      const ip = ipNueva();
      const l = await login(u.correo, PASSWORD, ip);
      expect(l.status).toBe(200);
      await ctx
        .http()
        .post('/api/v1/auth/mfa/verificacion')
        .set('X-Forwarded-For', ip)
        .send({
          mfaToken: json<{ mfaToken: string }>(l).mfaToken,
          codigo: '000000',
        })
        .expect(401);
      const tras = await ctx.prisma.usuario.findUniqueOrThrow({
        where: { id: u.id },
      });
      expect(tras.bloqueadoHasta).not.toBeNull();
      await ctx.prisma.usuario.update({
        where: { id: u.id },
        data: { bloqueadoHasta: null, intentosFallidos: 0 },
      });
    });

    it('11 logins por minuto desde la misma IP → 429', async () => {
      const ip = ipNueva();
      const estados: number[] = [];
      for (let i = 0; i < 11; i++) {
        estados.push(
          (await login('x@prueba.gt', 'incorrecta-123456', ip)).status,
        );
      }
      expect(estados.slice(0, 10).every((s) => s === 401)).toBe(true);
      expect(estados[10]).toBe(429);
      const bloqueada = await login('x@prueba.gt', 'incorrecta-123456', ip);
      expect(bloqueada.status).toBe(429);
      expect(bloqueada.body).toEqual({
        statusCode: 429,
        codigo: 'DEMASIADOS_INTENTOS',
        mensaje: expect.any(String) as string,
      });
      expect(bloqueada.headers['retry-after']).toBeDefined();
    });
  });

  describe('MFA: códigos (AU-08, 09)', () => {
    it('un código TOTP no se reutiliza', async () => {
      const u = a.usuarios.asistente;
      await ctx.prisma.usuario.update({
        where: { id: u.id },
        data: { mfaUltimoPaso: null, intentosFallidos: 0 },
      });
      const codigo = codigoTotp(u.secreto);
      const ip = ipNueva();
      const t1 = json<{ mfaToken: string }>(
        await login(u.correo, PASSWORD, ip),
      );
      await ctx
        .http()
        .post('/api/v1/auth/mfa/verificacion')
        .set('X-Forwarded-For', ip)
        .send({ mfaToken: t1.mfaToken, codigo })
        .expect(200);
      const t2 = json<{ mfaToken: string }>(
        await login(u.correo, PASSWORD, ip),
      );
      await ctx
        .http()
        .post('/api/v1/auth/mfa/verificacion')
        .set('X-Forwarded-For', ip)
        .send({ mfaToken: t2.mfaToken, codigo })
        .expect(401);
    });

    it('un código de recuperación entra una sola vez', async () => {
      const u = a.usuarios.doctor;
      const { visibles, hashes } = generarCodigosRecuperacion(2);
      await ctx.prisma.codigoRecuperacion.createMany({
        data: hashes.map((codigoHash) => ({
          clinicaId: a.clinicaId,
          usuarioId: u.id,
          codigoHash,
        })),
      });
      const ip = ipNueva();
      for (const esperado of [200, 401]) {
        const t = json<{ mfaToken: string }>(
          await login(u.correo, PASSWORD, ip),
        );
        await ctx
          .http()
          .post('/api/v1/auth/mfa/verificacion')
          .set('X-Forwarded-For', ip)
          .send({ mfaToken: t.mfaToken, codigoRecuperacion: visibles[0] })
          .expect(esperado);
      }
      expect(
        (await auditoria('MFA_CODIGO_RECUPERACION_USADO', u.id)).length,
      ).toBe(1);
    });

    it('un mfaToken de etapa CONFIGURAR no sirve para verificar', async () => {
      const u = await ctx.prisma.usuario.create({
        data: {
          clinicaId: a.clinicaId,
          nombre: 'Sin Mfa',
          correo: `${prefijo}.sinmfa@prueba.gt`,
          rol: Rol.ASISTENTE,
          passwordHash: await ctx.passwords.hash(PASSWORD),
        },
      });
      const ip = ipNueva();
      const t = json<{ mfaToken: string; siguientePaso: string }>(
        await login(u.correo, PASSWORD, ip),
      );
      expect(t.siguientePaso).toBe('CONFIGURAR');
      await ctx
        .http()
        .post('/api/v1/auth/mfa/verificacion')
        .set('X-Forwarded-For', ip)
        .send({ mfaToken: t.mfaToken, codigo: '123456' })
        .expect(401);
    });
  });

  describe('refresh y cookie (AU-06 parcial, 11, 12, 13)', () => {
    it('la cookie del refresh es HttpOnly, Secure, SameSite=Strict y de ruta /api/v1/auth', async () => {
      const s = await iniciarSesion(ctx, a.usuarios.refresco);
      expect(s.cookie).toBeDefined();
      expect(s.cookie).toMatch(/HttpOnly/i);
      expect(s.cookie).toMatch(/Secure/i);
      expect(s.cookie).toMatch(/SameSite=Strict/i);
      expect(s.cookie).toMatch(/Path=\/api\/v1\/auth/);
      expect(s.refreshToken).toBeUndefined(); // WEB: no va en el cuerpo
    });

    it('rota el refresh; reusar el anterior FUERA de la gracia → 401 y la sesión nueva también muere', async () => {
      const s = await iniciarSesion(ctx, a.usuarios.refresco);
      const cookie1 = s.cookie!.split(';')[0];
      const r1 = await ctx
        .http()
        .post('/api/v1/auth/refresh')
        .set('Origin', ORIGEN)
        .set('Cookie', cookie1)
        .send({})
        .expect(200);
      const cookie2 = (
        r1.headers['set-cookie'] as unknown as string[]
      )[0].split(';')[0];
      expect(cookie2).not.toBe(cookie1);
      const nuevoAcceso = json<{ accessToken: string }>(r1).accessToken;
      await ctx
        .http()
        .get('/api/v1/usuarios/me')
        .set('Authorization', `Bearer ${nuevoAcceso}`)
        .expect(200);

      // Fuera del período de gracia (REFRESH_GRACIA_S=30): el token usado hace 60 s
      await envejecerToken(cookie1);
      await ctx
        .http()
        .post('/api/v1/auth/refresh')
        .set('Origin', ORIGEN)
        .set('Cookie', cookie1)
        .send({})
        .expect(401);
      // La familia entera quedó revocada
      await ctx
        .http()
        .post('/api/v1/auth/refresh')
        .set('Origin', ORIGEN)
        .set('Cookie', cookie2)
        .send({})
        .expect(401);
      await ctx
        .http()
        .get('/api/v1/usuarios/me')
        .set('Authorization', `Bearer ${nuevoAcceso}`)
        .expect(401);
      expect((await auditoria('REFRESH_REUTILIZADO')).length).toBeGreaterThan(
        0,
      );
    });

    it('reuso dentro de la gracia: 200, el sucesor anterior queda inválido y la sesión sigue viva', async () => {
      const s = await iniciarSesion(ctx, a.usuarios.refresco);
      const cookie1 = s.cookie!.split(';')[0];
      const ip = ipNueva();
      const enviar = (cookie: string) =>
        ctx
          .http()
          .post('/api/v1/auth/refresh')
          .set('X-Forwarded-For', ip)
          .set('Origin', ORIGEN)
          .set('Cookie', cookie)
          .send({});
      const r1 = await enviar(cookie1).expect(200);
      const cookie2 = (
        r1.headers['set-cookie'] as unknown as string[]
      )[0].split(';')[0];
      // La respuesta se "perdió": el cliente reenvía el mismo token
      const r2 = await enviar(cookie1).expect(200);
      const cookie3 = (
        r2.headers['set-cookie'] as unknown as string[]
      )[0].split(';')[0];
      expect(cookie3).not.toBe(cookie2);
      // El sucesor emitido en la primera rotación ya no sirve, pero no revoca la sesión
      await enviar(cookie2).expect(401);
      const vigente = json<{ accessToken: string }>(r2).accessToken;
      await ctx
        .http()
        .get('/api/v1/usuarios/me')
        .set('Authorization', `Bearer ${vigente}`)
        .expect(200);
      await enviar(cookie3).expect(200);
      const enGracia = await ctx.prisma.auditoria.findMany({
        where: {
          accion: 'REFRESH_REUTILIZADO_EN_GRACIA',
          usuarioId: a.usuarios.refresco.id,
        },
      });
      expect(enGracia.length).toBeGreaterThan(0);
    });

    it('refresh con Origin ajeno o ausente → 403', async () => {
      const s = await iniciarSesion(ctx, a.usuarios.refresco);
      const cookie = s.cookie!.split(';')[0];
      await ctx
        .http()
        .post('/api/v1/auth/refresh')
        .set('Origin', 'https://malo.example')
        .set('Cookie', cookie)
        .send({})
        .expect(403);
      await ctx
        .http()
        .post('/api/v1/auth/refresh')
        .set('Cookie', cookie)
        .send({})
        .expect(403);
    });

    it('MOVIL: refresh en el cuerpo, rota y desliza', async () => {
      const s = await iniciarSesion(ctx, a.usuarios.movil, {
        cliente: 'MOVIL',
      });
      expect(s.refreshToken).toBeDefined();
      expect(s.cookie).toBeUndefined();
      const r = await ctx
        .http()
        .post('/api/v1/auth/refresh')
        .send({ refreshToken: s.refreshToken })
        .expect(200);
      const nuevo = json<{ refreshToken: string }>(r).refreshToken;
      expect(nuevo).not.toBe(s.refreshToken);
      // Dentro de la gracia el reenvío se acepta; fuera de ella revoca la sesión
      const reenvio = await ctx
        .http()
        .post('/api/v1/auth/refresh')
        .send({ refreshToken: s.refreshToken })
        .expect(200);
      expect(json<{ refreshToken: string }>(reenvio).refreshToken).not.toBe(
        nuevo,
      );
      await envejecerToken(`dentapp_rt=${s.refreshToken}`);
      await ctx
        .http()
        .post('/api/v1/auth/refresh')
        .send({ refreshToken: s.refreshToken })
        .expect(401);
    });

    it('el refresh WEB no sirve por el canal MOVIL', async () => {
      const s = await iniciarSesion(ctx, a.usuarios.refresco);
      const token = s.cookie!.split(';')[0].split('=')[1];
      await ctx
        .http()
        .post('/api/v1/auth/refresh')
        .send({ refreshToken: token })
        .expect(401);
    });

    it('sin cookie ni cuerpo → 401', async () => {
      await ctx
        .http()
        .post('/api/v1/auth/refresh')
        .set('Origin', ORIGEN)
        .send({})
        .expect(401);
    });
  });

  describe('logout y revocación (AU-14, 14b)', () => {
    it('logout revoca la sesión: el token vigente da 401', async () => {
      const s = await iniciarSesion(ctx, a.usuarios.revoca);
      await ctx
        .http()
        .get('/api/v1/usuarios/me')
        .set('Authorization', bearer(s))
        .expect(200);
      await ctx
        .http()
        .post('/api/v1/auth/logout')
        .set('Authorization', bearer(s))
        .set('Origin', ORIGEN)
        .set('Cookie', s.cookie!.split(';')[0])
        .send({})
        .expect(204);
      await ctx
        .http()
        .get('/api/v1/usuarios/me')
        .set('Authorization', bearer(s))
        .expect(401);
    });

    it('logout de todas cierra las demás sesiones', async () => {
      const s1 = await iniciarSesion(ctx, a.usuarios.revoca);
      const s2 = await iniciarSesion(ctx, a.usuarios.revoca);
      await ctx
        .http()
        .post('/api/v1/auth/logout')
        .set('Authorization', bearer(s1))
        .send({ todas: true })
        .expect(204);
      await ctx
        .http()
        .get('/api/v1/usuarios/me')
        .set('Authorization', bearer(s2))
        .expect(401);
    });

    it('un login nuevo en el mismo dispositivo revoca la sesión anterior', async () => {
      const disp = randomUUID();
      const s1 = await iniciarSesion(ctx, a.usuarios.revoca, {
        dispositivoId: disp,
      });
      const s2 = await iniciarSesion(ctx, a.usuarios.revoca, {
        dispositivoId: disp,
      });
      await ctx
        .http()
        .get('/api/v1/usuarios/me')
        .set('Authorization', bearer(s1))
        .expect(401);
      await ctx
        .http()
        .get('/api/v1/usuarios/me')
        .set('Authorization', bearer(s2))
        .expect(200);
    });

    it('lista de sesiones y cierre de una propia; ajena → 404', async () => {
      const s1 = await iniciarSesion(ctx, a.usuarios.revoca);
      const s2 = await iniciarSesion(ctx, a.usuarios.revoca);
      const lista = await ctx
        .http()
        .get('/api/v1/auth/sesiones')
        .set('Authorization', bearer(s1))
        .expect(200);
      const filas = json<{ id: string; actual: boolean }[]>(lista);
      expect(filas.filter((f) => f.actual)).toHaveLength(1);
      const otra = filas.find((f) => !f.actual)!;
      await ctx
        .http()
        .delete(`/api/v1/auth/sesiones/${otra.id}`)
        .set('Authorization', bearer(s1))
        .expect(204);
      await ctx
        .http()
        .get('/api/v1/usuarios/me')
        .set('Authorization', bearer(s2))
        .expect(401);
      // Sesión de otro usuario → 404
      const ajena = await iniciarSesion(ctx, a.usuarios.tokens);
      const idAjena = json<{ id: string }[]>(
        await ctx
          .http()
          .get('/api/v1/auth/sesiones')
          .set('Authorization', bearer(ajena)),
      )[0].id;
      await ctx
        .http()
        .delete(`/api/v1/auth/sesiones/${idAjena}`)
        .set('Authorization', bearer(s1))
        .expect(404);
    });

    it('cambiar la contraseña revoca las demás sesiones pero no la actual (AU-26)', async () => {
      const s1 = await iniciarSesion(ctx, a.usuarios.tokens);
      const s2 = await iniciarSesion(ctx, a.usuarios.tokens);
      const nueva = 'otra-frase-larga-segura-2026';
      await ctx
        .http()
        .post('/api/v1/auth/password')
        .set('Authorization', bearer(s1))
        .send({ actual: 'equivocada-12345', nueva })
        .expect(401);
      await ctx
        .http()
        .post('/api/v1/auth/password')
        .set('Authorization', bearer(s1))
        .send({ actual: PASSWORD, nueva })
        .expect(204);
      await ctx
        .http()
        .get('/api/v1/usuarios/me')
        .set('Authorization', bearer(s2))
        .expect(401);
      await ctx
        .http()
        .get('/api/v1/usuarios/me')
        .set('Authorization', bearer(s1))
        .expect(200);
      // El hash no cambia de formato ni se filtra
      const u = await ctx.prisma.usuario.findUniqueOrThrow({
        where: { id: a.usuarios.tokens.id },
      });
      expect(u.passwordHash.startsWith('$argon2id$')).toBe(true);
      await ctx.prisma.usuario.update({
        where: { id: u.id },
        data: { passwordHash: await ctx.passwords.hash(PASSWORD) },
      });
    });
  });
});
