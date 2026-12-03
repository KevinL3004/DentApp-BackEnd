import { randomUUID } from 'node:crypto';
import { Rol } from '../src/generated/prisma/enums';
import { ACCIONES_AUDITORIA } from '../src/modules/auditoria/acciones';
import {
  generarCodigosRecuperacion,
  sha256Hex,
} from '../src/modules/auth/cripto';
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

const b64url = (o: object) =>
  Buffer.from(JSON.stringify(o)).toString('base64url');

describe('Seguridad, concurrencia y auditoría (e2e)', () => {
  let ctx: Contexto;
  let a: Sembrado;
  const prefijo = prefijoUnico('sg');

  beforeAll(async () => {
    ctx = await crearApp();
    a = await sembrarClinica(ctx, prefijo, {
      doctor: Rol.DOCTOR,
      asistente: Rol.ASISTENTE,
      vencida: Rol.ASISTENTE,
      concurrente: Rol.ASISTENTE,
      concurrente2: Rol.ASISTENTE,
      fallos: Rol.ASISTENTE,
      encargada: Rol.ASISTENTE_ENCARGADA,
      bloqueado: Rol.ASISTENTE,
    });
  });
  afterAll(() => ctx.app.close());

  const login = (correo: string, password = PASSWORD, ip = ipNueva()) =>
    ctx.http().post('/api/v1/auth/login').set('X-Forwarded-For', ip).send({
      correo,
      password,
      cliente: 'WEB',
      dispositivoId: randomUUID(),
    });

  describe('confusión de tokens y algoritmos', () => {
    it('un mfaToken usado como token de acceso → 401', async () => {
      const l = await login(a.usuarios.asistente.correo);
      const { mfaToken } = json<{ mfaToken: string }>(l);
      await ctx
        .http()
        .get('/api/v1/usuarios/me')
        .set('Authorization', `Bearer ${mfaToken}`)
        .expect(401);
    });

    it('un token de acceso usado como mfaToken → 401', async () => {
      const s = await iniciarSesion(ctx, a.usuarios.asistente);
      await ctx
        .http()
        .post('/api/v1/auth/mfa/verificacion')
        .set('X-Forwarded-For', ipNueva())
        .send({ mfaToken: s.accessToken, codigo: '123456' })
        .expect(401);
      await ctx
        .http()
        .post('/api/v1/auth/mfa/configuracion')
        .set('X-Forwarded-For', ipNueva())
        .send({ mfaToken: s.accessToken })
        .expect(401);
    });

    it('un JWT con alg:none (sin firma) → 401', async () => {
      const s = await iniciarSesion(ctx, a.usuarios.asistente);
      const sesion = await ctx.prisma.sesion.findFirstOrThrow({
        where: { usuarioId: a.usuarios.asistente.id, revocadaEn: null },
      });
      const ahora = Math.floor(Date.now() / 1000);
      const sinFirma = `${b64url({ alg: 'none', typ: 'JWT' })}.${b64url({
        sub: a.usuarios.asistente.id,
        sid: sesion.id,
        aud: 'dentapp-api',
        iss: 'dentapp-api',
        iat: ahora,
        exp: ahora + 900,
      })}.`;
      await ctx
        .http()
        .get('/api/v1/usuarios/me')
        .set('Authorization', `Bearer ${sinFirma}`)
        .expect(401);
      // El token legítimo de la misma sesión sí funciona
      await ctx
        .http()
        .get('/api/v1/usuarios/me')
        .set('Authorization', bearer(s))
        .expect(200);
    });

    it('un JWT firmado con otra clave → 401', async () => {
      const { sign } = await import('node:crypto').then((c) => ({
        sign: (data: string) =>
          c
            .createHmac('sha256', 'clave-equivocada')
            .update(data)
            .digest('base64url'),
      }));
      const cuerpo = `${b64url({ alg: 'HS256', typ: 'JWT' })}.${b64url({
        sub: a.usuarios.asistente.id,
        sid: randomUUID(),
        aud: 'dentapp-api',
        iss: 'dentapp-api',
        exp: Math.floor(Date.now() / 1000) + 900,
      })}`;
      await ctx
        .http()
        .get('/api/v1/usuarios/me')
        .set('Authorization', `Bearer ${cuerpo}.${sign(cuerpo)}`)
        .expect(401);
    });
  });

  describe('cookie, Origin y caché', () => {
    it('logout WEB con cookie y Origin ausente o ajeno → 403 (la sesión sigue activa)', async () => {
      const s = await iniciarSesion(ctx, a.usuarios.asistente);
      const cookie = s.cookie!.split(';')[0];
      await ctx
        .http()
        .post('/api/v1/auth/logout')
        .set('Authorization', bearer(s))
        .set('Cookie', cookie)
        .send({})
        .expect(403);
      await ctx
        .http()
        .post('/api/v1/auth/logout')
        .set('Authorization', bearer(s))
        .set('Cookie', cookie)
        .set('Origin', 'https://malo.example')
        .send({})
        .expect(403);
      await ctx
        .http()
        .get('/api/v1/usuarios/me')
        .set('Authorization', bearer(s))
        .expect(200);
    });

    it('refresh: ante un 403 (Origin ajeno) no se borra la cookie; ante un 401 sí', async () => {
      const s = await iniciarSesion(ctx, a.usuarios.asistente);
      const cookie = s.cookie!.split(';')[0];
      const r403 = await ctx
        .http()
        .post('/api/v1/auth/refresh')
        .set('Origin', 'https://malo.example')
        .set('Cookie', cookie)
        .send({})
        .expect(403);
      expect(r403.headers['set-cookie']).toBeUndefined();
      const r401 = await ctx
        .http()
        .post('/api/v1/auth/refresh')
        .set('Origin', ORIGEN)
        .set('Cookie', 'dentapp_rt=token-inexistente')
        .send({})
        .expect(401);
      const borrada = (r401.headers['set-cookie'] as unknown as string[])[0];
      expect(borrada).toMatch(/^dentapp_rt=;/);
    });

    it('las respuestas de /auth/* y las que devuelven contraseñas temporales llevan Cache-Control: no-store', async () => {
      const l = await login(a.usuarios.asistente.correo);
      expect(l.headers['cache-control']).toBe('no-store');
      const malo = await login('x@prueba.gt', 'incorrecta-123456');
      expect(malo.headers['cache-control']).toBe('no-store');

      const doctor = await iniciarSesion(ctx, a.usuarios.doctor);
      const alta = await ctx
        .http()
        .post('/api/v1/usuarios')
        .set('Authorization', bearer(doctor))
        .send({
          nombre: 'Caché Prueba',
          correo: `${prefijo}.cache@prueba.gt`,
          rol: 'ASISTENTE',
        })
        .expect(201);
      expect(alta.headers['cache-control']).toBe('no-store');
      const id = json<{ usuario: { id: string } }>(alta).usuario.id;
      const temp = await ctx
        .http()
        .post(`/api/v1/usuarios/${id}/password-temporal`)
        .set('Authorization', bearer(doctor))
        .expect(200);
      expect(temp.headers['cache-control']).toBe('no-store');
    });
  });

  describe('paginación y rango de fechas de la bitácora (S-B6, M7)', () => {
    it('pagina máxima 10000', async () => {
      const doctor = await iniciarSesion(ctx, a.usuarios.doctor);
      await ctx
        .http()
        .get('/api/v1/auditoria?pagina=10001')
        .set('Authorization', bearer(doctor))
        .expect(400);
      await ctx
        .http()
        .get('/api/v1/usuarios?pagina=10001')
        .set('Authorization', bearer(doctor))
        .expect(400);
      await ctx
        .http()
        .get('/api/v1/auditoria?pagina=10000')
        .set('Authorization', bearer(doctor))
        .expect(200);
    });

    it('hasta con solo el día incluye el día completo (zona America/Guatemala)', async () => {
      const doctor = await iniciarSesion(ctx, a.usuarios.doctor);
      const hoy = new Date(Date.now() - 6 * 3_600_000)
        .toISOString()
        .slice(0, 10);
      const r = json<{ items: unknown[] }>(
        await ctx
          .http()
          .get(`/api/v1/auditoria?desde=${hoy}&hasta=${hoy}&tamano=100`)
          .set('Authorization', bearer(doctor))
          .expect(200),
      );
      expect(r.items.length).toBeGreaterThan(0);
      const ayer = new Date(Date.now() - 30 * 3_600_000)
        .toISOString()
        .slice(0, 10);
      const previo = json<{ items: unknown[] }>(
        await ctx
          .http()
          .get(`/api/v1/auditoria?hasta=${ayer}&tamano=100`)
          .set('Authorization', bearer(doctor))
          .expect(200),
      );
      expect(previo.items).toHaveLength(0);
    });
  });

  describe('contraseña temporal con caducidad (S-M1)', () => {
    it('el alta y la asignación asistida fijan un vencimiento de ~72 h', async () => {
      const doctor = await iniciarSesion(ctx, a.usuarios.doctor);
      const alta = await ctx
        .http()
        .post('/api/v1/usuarios')
        .set('Authorization', bearer(doctor))
        .send({
          nombre: 'Vence Pronto',
          correo: `${prefijo}.vence@prueba.gt`,
          rol: 'ASISTENTE',
        })
        .expect(201);
      const id = json<{ usuario: { id: string } }>(alta).usuario.id;
      const u = await ctx.prisma.usuario.findUniqueOrThrow({ where: { id } });
      const horas =
        (u.passwordTemporalExpiraEn!.getTime() - Date.now()) / 3_600_000;
      expect(horas).toBeGreaterThan(71.9);
      expect(horas).toBeLessThanOrEqual(72);

      await ctx.prisma.usuario.update({
        where: { id },
        data: { passwordTemporalExpiraEn: null },
      });
      await ctx
        .http()
        .post(`/api/v1/usuarios/${id}/password-temporal`)
        .set('Authorization', bearer(doctor))
        .expect(200);
      const u2 = await ctx.prisma.usuario.findUniqueOrThrow({ where: { id } });
      expect(u2.passwordTemporalExpiraEn).not.toBeNull();
    });

    it('pasado el plazo el login responde 401 genérico y audita PASSWORD_TEMPORAL_VENCIDA', async () => {
      const u = a.usuarios.vencida;
      await ctx.prisma.usuario.update({
        where: { id: u.id },
        data: {
          debeCambiarPassword: true,
          passwordTemporalExpiraEn: new Date(Date.now() - 1000),
        },
      });
      const r = await login(u.correo);
      expect(r.status).toBe(401);
      expect(json<{ codigo: string }>(r).codigo).toBe('CREDENCIALES_INVALIDAS');
      const filas = await ctx.prisma.auditoria.findMany({
        where: { usuarioId: u.id, accion: 'LOGIN_FALLIDO' },
      });
      expect(
        filas.some(
          (f) =>
            (f.cambio as { motivo?: string } | null)?.motivo ===
            'PASSWORD_TEMPORAL_VENCIDA',
        ),
      ).toBe(true);

      // N2: la contraseña vencida no suma al contador de bloqueo
      const tras = await ctx.prisma.usuario.findUniqueOrThrow({
        where: { id: u.id },
      });
      expect(tras.intentosFallidos).toBe(0);

      // El gestor asigna otra (con vencimiento nuevo) y entonces puede entrar
      await ctx.prisma.usuario.update({
        where: { id: u.id },
        data: { intentosFallidos: 0, bloqueadoHasta: null },
      });
      const doctor = await iniciarSesion(ctx, a.usuarios.doctor);
      const { passwordTemporal } = json<{ passwordTemporal: string }>(
        await ctx
          .http()
          .post(`/api/v1/usuarios/${u.id}/password-temporal`)
          .set('Authorization', bearer(doctor))
          .expect(200),
      );
      await login(u.correo, passwordTemporal).then((x) =>
        expect(x.status).toBe(200),
      );
    });

    it('al cambiar la contraseña se limpia el vencimiento', async () => {
      const u = a.usuarios.asistente;
      await ctx.prisma.usuario.update({
        where: { id: u.id },
        data: {
          debeCambiarPassword: true,
          passwordTemporalExpiraEn: new Date(Date.now() + 3_600_000),
        },
      });
      const s = await iniciarSesion(ctx, u);
      await ctx
        .http()
        .post('/api/v1/auth/password')
        .set('Authorization', bearer(s))
        .send({ actual: PASSWORD, nueva: 'una-frase-nueva-muy-larga-2026' })
        .expect(204);
      const tras = await ctx.prisma.usuario.findUniqueOrThrow({
        where: { id: u.id },
      });
      expect(tras.debeCambiarPassword).toBe(false);
      expect(tras.passwordTemporalExpiraEn).toBeNull();
      await ctx.prisma.usuario.update({
        where: { id: u.id },
        data: { passwordHash: await ctx.passwords.hash(PASSWORD) },
      });
    });
  });

  describe('concurrencia real (Promise.all)', () => {
    it('dos refresh simultáneos con el mismo token: gana exactamente uno y la sesión sigue viva (gracia)', async () => {
      const s = await iniciarSesion(ctx, a.usuarios.concurrente);
      const cookie = s.cookie!.split(';')[0];
      const ip = ipNueva();
      const enviar = () =>
        ctx
          .http()
          .post('/api/v1/auth/refresh')
          .set('X-Forwarded-For', ip)
          .set('Origin', ORIGEN)
          .set('Cookie', cookie)
          .send({});
      const [r1, r2] = await Promise.all([enviar(), enviar()]);
      expect([r1.status, r2.status].sort()).toEqual([200, 401]);
      const perdedor = r1.status === 401 ? r1 : r2;
      // H3/H4: la perdedora se identifica como carrera y NO recibe orden de borrar la cookie
      expect(json<{ codigo: string }>(perdedor).codigo).toBe(
        'REFRESH_CONCURRENTE',
      );
      expect(perdedor.headers['set-cookie']).toBeUndefined();
      const sesion = await ctx.prisma.sesion.findFirstOrThrow({
        where: { usuarioId: a.usuarios.concurrente.id },
        orderBy: { creadoEn: 'desc' },
      });
      expect(sesion.revocadaEn).toBeNull();
      const carreras = await ctx.prisma.auditoria.findMany({
        where: { accion: 'REFRESH_CONCURRENTE', entidadId: sesion.id },
      });
      expect(carreras).toHaveLength(1);
      const ganador = r1.status === 200 ? r1 : r2;
      await ctx
        .http()
        .get('/api/v1/usuarios/me')
        .set(
          'Authorization',
          `Bearer ${json<{ accessToken: string }>(ganador).accessToken}`,
        )
        .expect(200);
    });

    it('dos reenvíos simultáneos dentro de la gracia: gana uno, el otro 401 sin revocar y queda un solo sucesor vigente', async () => {
      const s = await iniciarSesion(ctx, a.usuarios.concurrente);
      const cookie = s.cookie!.split(';')[0];
      const ip = ipNueva();
      const enviar = () =>
        ctx
          .http()
          .post('/api/v1/auth/refresh')
          .set('X-Forwarded-For', ip)
          .set('Origin', ORIGEN)
          .set('Cookie', cookie)
          .send({});
      await enviar().expect(200); // primera rotación (su respuesta "se pierde")
      const [r1, r2] = await Promise.all([enviar(), enviar()]);
      expect([r1.status, r2.status].sort()).toEqual([200, 401]);
      const sesion = await ctx.prisma.sesion.findFirstOrThrow({
        where: { usuarioId: a.usuarios.concurrente.id },
        orderBy: { creadoEn: 'desc' },
      });
      expect(sesion.revocadaEn).toBeNull();
      const vigentes = await ctx.prisma.refreshToken.count({
        where: { sesionId: sesion.id, usadoEn: null, borradoEn: null },
      });
      expect(vigentes).toBe(1);
    });

    it('H1: presentar sin usar el sucesor que invalidó una gracia es reuso real: 401 y la sesión (y T3) quedan revocadas', async () => {
      const s = await iniciarSesion(ctx, a.usuarios.concurrente);
      const t1 = s.cookie!.split(';')[0];
      const ip = ipNueva();
      const enviar = (cookie: string) =>
        ctx
          .http()
          .post('/api/v1/auth/refresh')
          .set('X-Forwarded-For', ip)
          .set('Origin', ORIGEN)
          .set('Cookie', cookie)
          .send({});
      const galleta = (r: { headers: Record<string, unknown> }) =>
        (r.headers['set-cookie'] as string[])[0].split(';')[0];
      const t2 = galleta(await enviar(t1).expect(200)); // T1 rota a T2
      const r3 = await enviar(t1).expect(200); // T1 reenviado en gracia → T3
      const t3 = galleta(r3);
      // Quien conserva T2 (sin usar, ya invalidado) lo presenta: reuso real
      const r = await enviar(t2).expect(401);
      expect(json<{ codigo: string }>(r).codigo).toBe('SESION_INVALIDA');
      const sesion = await ctx.prisma.sesion.findFirstOrThrow({
        where: { usuarioId: a.usuarios.concurrente.id },
        orderBy: { creadoEn: 'desc' },
      });
      expect(sesion.revocadaEn).not.toBeNull();
      expect(sesion.motivoRevocacion).toBe('REUTILIZACION');
      await enviar(t3).expect(401); // T3 deja de servir
      await ctx
        .http()
        .get('/api/v1/usuarios/me')
        .set(
          'Authorization',
          `Bearer ${json<{ accessToken: string }>(r3).accessToken}`,
        )
        .expect(401);
    });

    it('H2: uso de T2 y reenvío de T1 simultáneos: la sesión nunca queda con un token vivo sin revocar', async () => {
      const s = await iniciarSesion(ctx, a.usuarios.concurrente);
      const t1 = s.cookie!.split(';')[0];
      const ip = ipNueva();
      const enviar = (cookie: string) =>
        ctx
          .http()
          .post('/api/v1/auth/refresh')
          .set('X-Forwarded-For', ip)
          .set('Origin', ORIGEN)
          .set('Cookie', cookie)
          .send({});
      const r1 = await enviar(t1).expect(200);
      const t2 = (r1.headers['set-cookie'] as unknown as string[])[0].split(
        ';',
      )[0];
      const [a1, b1] = await Promise.all([enviar(t2), enviar(t1)]);
      const sesion = await ctx.prisma.sesion.findFirstOrThrow({
        where: { usuarioId: a.usuarios.concurrente.id },
        orderBy: { creadoEn: 'desc' },
      });
      // Haya ganado quien haya ganado, no puede quedar ningún par utilizable sin revocación:
      // la sesión está revocada y ningún token emitido sirve.
      expect(sesion.revocadaEn).not.toBeNull();
      for (const r of [a1, b1]) {
        const cookies = r.headers['set-cookie'] as unknown as
          string[] | undefined;
        const nueva = cookies?.find(
          (c) => c.startsWith('dentapp_rt=') && !c.startsWith('dentapp_rt=;'),
        );
        if (nueva) await enviar(nueva.split(';')[0]).expect(401);
        if (r.status === 200) {
          await ctx
            .http()
            .get('/api/v1/usuarios/me')
            .set(
              'Authorization',
              `Bearer ${json<{ accessToken: string }>(r).accessToken}`,
            )
            .expect(401);
        }
      }
    });

    it('reuso fuera de la gracia: 401 y la sesión queda revocada', async () => {
      const s = await iniciarSesion(ctx, a.usuarios.concurrente);
      const cookie = s.cookie!.split(';')[0];
      const ip = ipNueva();
      const enviar = () =>
        ctx
          .http()
          .post('/api/v1/auth/refresh')
          .set('X-Forwarded-For', ip)
          .set('Origin', ORIGEN)
          .set('Cookie', cookie)
          .send({});
      await enviar().expect(200);
      await ctx.prisma.refreshToken.updateMany({
        where: { tokenHash: sha256Hex(cookie.split('=')[1]) },
        data: { usadoEn: new Date(Date.now() - 60_000) },
      });
      await enviar().expect(401);
      const sesion = await ctx.prisma.sesion.findFirstOrThrow({
        where: { usuarioId: a.usuarios.concurrente.id },
        orderBy: { creadoEn: 'desc' },
      });
      expect(sesion.motivoRevocacion).toBe('REUTILIZACION');
    });

    it('dos verificaciones con el mismo TOTP: gana exactamente una', async () => {
      const u = a.usuarios.concurrente2;
      await ctx.prisma.usuario.update({
        where: { id: u.id },
        data: {
          mfaUltimoPaso: null,
          intentosFallidos: 0,
          bloqueadoHasta: null,
        },
      });
      const ip = ipNueva();
      const t1 = json<{ mfaToken: string }>(
        await login(u.correo, PASSWORD, ip),
      );
      const t2 = json<{ mfaToken: string }>(
        await login(u.correo, PASSWORD, ip),
      );
      const codigo = codigoTotp(u.secreto);
      const verificar = (mfaToken: string) =>
        ctx
          .http()
          .post('/api/v1/auth/mfa/verificacion')
          .set('X-Forwarded-For', ip)
          .send({ mfaToken, codigo });
      const [r1, r2] = await Promise.all([
        verificar(t1.mfaToken),
        verificar(t2.mfaToken),
      ]);
      expect([r1.status, r2.status].sort()).toEqual([200, 401]);
    });

    it('dos usos simultáneos del mismo código de recuperación: gana exactamente uno', async () => {
      const u = a.usuarios.concurrente2;
      const { visibles, hashes } = generarCodigosRecuperacion(1);
      await ctx.prisma.codigoRecuperacion.createMany({
        data: hashes.map((codigoHash) => ({
          clinicaId: a.clinicaId,
          usuarioId: u.id,
          codigoHash,
        })),
      });
      await ctx.prisma.usuario.update({
        where: { id: u.id },
        data: { intentosFallidos: 0, bloqueadoHasta: null },
      });
      const ip = ipNueva();
      const t1 = json<{ mfaToken: string }>(
        await login(u.correo, PASSWORD, ip),
      );
      const t2 = json<{ mfaToken: string }>(
        await login(u.correo, PASSWORD, ip),
      );
      const usar = (mfaToken: string) =>
        ctx
          .http()
          .post('/api/v1/auth/mfa/verificacion')
          .set('X-Forwarded-For', ip)
          .send({ mfaToken, codigoRecuperacion: visibles[0] });
      const [r1, r2] = await Promise.all([
        usar(t1.mfaToken),
        usar(t2.mfaToken),
      ]);
      expect([r1.status, r2.status].sort()).toEqual([200, 401]);
    });
  });

  describe('auditoría de fallos y cierres (AU-30)', () => {
    it('cada fallo de segundo factor, de contraseña actual y cada cierre de sesión quedan en la bitácora con cliente', async () => {
      const u = a.usuarios.fallos;
      await ctx.prisma.usuario.update({
        where: { id: u.id },
        data: {
          intentosFallidos: 0,
          bloqueadoHasta: null,
          mfaUltimoPaso: null,
        },
      });
      const ip = ipNueva();
      const t = json<{ mfaToken: string }>(await login(u.correo, PASSWORD, ip));
      await ctx
        .http()
        .post('/api/v1/auth/mfa/verificacion')
        .set('X-Forwarded-For', ip)
        .send({ mfaToken: t.mfaToken, codigo: '000000' })
        .expect(401);
      await ctx
        .http()
        .post('/api/v1/auth/mfa/verificacion')
        .set('X-Forwarded-For', ip)
        .send({
          mfaToken: t.mfaToken,
          codigoRecuperacion: 'AAAA-BBBB-CCCC-DDDD',
        })
        .expect(401);
      const motivos = (
        await ctx.prisma.auditoria.findMany({
          where: { usuarioId: u.id, accion: 'LOGIN_FALLIDO' },
        })
      ).map((f) => (f.cambio as { motivo: string }).motivo);
      expect(motivos).toEqual(
        expect.arrayContaining([
          'MFA_INVALIDO',
          'CODIGO_RECUPERACION_INVALIDO',
        ]),
      );

      await ctx.prisma.usuario.update({
        where: { id: u.id },
        data: { intentosFallidos: 0, bloqueadoHasta: null },
      });
      const s1 = await iniciarSesion(ctx, u);
      const s2 = await iniciarSesion(ctx, u);
      await ctx
        .http()
        .post('/api/v1/auth/password')
        .set('Authorization', bearer(s1))
        .send({ actual: 'equivocada-12345', nueva: 'otra-frase-larga-2026-x' })
        .expect(401);
      const lista = json<{ id: string; actual: boolean }[]>(
        await ctx
          .http()
          .get('/api/v1/auth/sesiones')
          .set('Authorization', bearer(s1))
          .expect(200),
      );
      const otra = lista.find((f) => !f.actual)!;
      await ctx
        .http()
        .delete(`/api/v1/auth/sesiones/${otra.id}`)
        .set('Authorization', bearer(s1))
        .expect(204);
      await ctx
        .http()
        .post('/api/v1/auth/logout')
        .set('Authorization', bearer(s1))
        .set('Origin', ORIGEN)
        .set('Cookie', s1.cookie!.split(';')[0])
        .send({})
        .expect(204);
      const filas = await ctx.prisma.auditoria.findMany({
        where: { usuarioId: u.id },
      });
      for (const accion of [
        'PASSWORD_CAMBIO_FALLIDO',
        'SESION_CERRADA',
        'LOGOUT',
      ]) {
        const f = filas.filter((x) => x.accion === accion);
        expect(f.length).toBeGreaterThan(0);
        expect(f.every((x) => x.cliente === 'WEB')).toBe(true);
      }
      expect(s2.accessToken).toBeDefined();
    });
  });

  describe('contratos para la interfaz', () => {
    it('UsuarioDto expone bloqueadoHasta y passwordTemporalExpiraEn; el alta y la asignación devuelven el vencimiento', async () => {
      const doctor = await iniciarSesion(ctx, a.usuarios.doctor);
      const alta = json<{
        usuario: { id: string; passwordTemporalExpiraEn: string | null };
        passwordTemporal: string;
        passwordTemporalExpiraEn: string;
      }>(
        await ctx
          .http()
          .post('/api/v1/usuarios')
          .set('Authorization', bearer(doctor))
          .send({
            nombre: 'Contrato Ui',
            correo: `${prefijo}.ui@prueba.gt`,
            rol: 'ASISTENTE',
          })
          .expect(201),
      );
      expect(alta.passwordTemporal).toHaveLength(16);
      expect(new Date(alta.passwordTemporalExpiraEn).getTime()).toBeGreaterThan(
        Date.now(),
      );
      expect(alta.usuario.passwordTemporalExpiraEn).toBe(
        alta.passwordTemporalExpiraEn,
      );

      const temp = json<{ passwordTemporalExpiraEn: string }>(
        await ctx
          .http()
          .post(`/api/v1/usuarios/${alta.usuario.id}/password-temporal`)
          .set('Authorization', bearer(doctor))
          .expect(200),
      );
      expect(temp.passwordTemporalExpiraEn).toMatch(/^\d{4}-\d{2}-\d{2}T/);

      const hasta = new Date(Date.now() + 600_000);
      await ctx.prisma.usuario.update({
        where: { id: a.usuarios.bloqueado.id },
        data: { bloqueadoHasta: hasta },
      });
      const dto = json<{
        bloqueado: boolean;
        bloqueadoHasta: string | null;
        passwordTemporalExpiraEn: string | null;
      }>(
        await ctx
          .http()
          .get(`/api/v1/usuarios/${a.usuarios.bloqueado.id}`)
          .set('Authorization', bearer(doctor))
          .expect(200),
      );
      expect(dto.bloqueado).toBe(true);
      expect(dto.bloqueadoHasta).toBe(hasta.toISOString());
      expect(dto.passwordTemporalExpiraEn).toBeNull();
      await ctx.prisma.usuario.update({
        where: { id: a.usuarios.bloqueado.id },
        data: { bloqueadoHasta: null },
      });
    });

    it('mfaToken inválido en /auth/mfa/* → MFA_TOKEN_INVALIDO; un TOTP erróneo sigue siendo CODIGO_INVALIDO', async () => {
      const ip = ipNueva();
      const rutas = [
        ['/api/v1/auth/mfa/configuracion', {}],
        ['/api/v1/auth/mfa/activacion', { codigo: '123456' }],
        ['/api/v1/auth/mfa/verificacion', { codigo: '123456' }],
      ] as const;
      for (const [ruta, extra] of rutas) {
        const r = await ctx
          .http()
          .post(ruta)
          .set('X-Forwarded-For', ip)
          .send({ mfaToken: 'no.es.un.jwt', ...extra })
          .expect(401);
        expect(json<{ codigo: string }>(r).codigo).toBe('MFA_TOKEN_INVALIDO');
      }
      const s = await iniciarSesion(ctx, a.usuarios.asistente);
      const conAcceso = await ctx
        .http()
        .post('/api/v1/auth/mfa/verificacion')
        .set('X-Forwarded-For', ip)
        .send({ mfaToken: s.accessToken, codigo: '123456' })
        .expect(401);
      expect(json<{ codigo: string }>(conAcceso).codigo).toBe(
        'MFA_TOKEN_INVALIDO',
      );

      const u = a.usuarios.concurrente;
      await ctx.prisma.usuario.update({
        where: { id: u.id },
        data: { intentosFallidos: 0, bloqueadoHasta: null },
      });
      const t = json<{ mfaToken: string }>(await login(u.correo, PASSWORD, ip));
      const malo = await ctx
        .http()
        .post('/api/v1/auth/mfa/verificacion')
        .set('X-Forwarded-For', ip)
        .send({ mfaToken: t.mfaToken, codigo: '000000' })
        .expect(401);
      expect(json<{ codigo: string }>(malo).codigo).toBe('CODIGO_INVALIDO');
    });

    it('CORS expone Retry-After y el filtro de acción rechaza acciones desconocidas', async () => {
      const r = await ctx
        .http()
        .get('/api/v1/health')
        .set('Origin', ORIGEN)
        .expect(200);
      expect(r.headers['access-control-expose-headers']).toContain(
        'Retry-After',
      );
      expect(r.headers['access-control-allow-origin']).toBe(ORIGEN);

      const doctor = await iniciarSesion(ctx, a.usuarios.doctor);
      await ctx
        .http()
        .get('/api/v1/auditoria?accion=ACCION_QUE_NO_EXISTE')
        .set('Authorization', bearer(doctor))
        .expect(400);
      await ctx
        .http()
        .get('/api/v1/auditoria?accion=LOGIN_EXITOSO')
        .set('Authorization', bearer(doctor))
        .expect(200);
    });

    it('GET /auditoria/acciones: lista cerrada solo para el DOCTOR y coherente con lo registrado', async () => {
      const doctor = await iniciarSesion(ctx, a.usuarios.doctor);
      const r = await ctx
        .http()
        .get('/api/v1/auditoria/acciones')
        .set('Authorization', bearer(doctor))
        .expect(200);
      expect(r.body).toEqual([...ACCIONES_AUDITORIA]);
      for (const apodo of ['encargada', 'asistente'] as const) {
        const otro = await iniciarSesion(ctx, a.usuarios[apodo]);
        await ctx
          .http()
          .get('/api/v1/auditoria/acciones')
          .set('Authorization', bearer(otro))
          .expect(403);
      }
      await ctx.http().get('/api/v1/auditoria/acciones').expect(401);
      // Todo lo que realmente se ha registrado pertenece a la lista
      const distintas = await ctx.prisma.auditoria.findMany({
        distinct: ['accion'],
        select: { accion: true },
      });
      const lista: readonly string[] = ACCIONES_AUDITORIA;
      expect(
        distintas.map((d) => d.accion).filter((x) => !lista.includes(x)),
      ).toEqual([]);
    });
  });
});
