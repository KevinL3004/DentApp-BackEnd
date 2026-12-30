import { randomUUID } from 'node:crypto';
import {
  bearer,
  codigoTotp,
  Contexto,
  crearApp,
  iniciarSesion,
  ipNueva,
  json,
  PASSWORD,
  prefijoUnico,
  Sembrado,
  sembrarClinica,
} from './helpers/app';
import { Rol } from '../src/generated/prisma/enums';
import { desbloquearUsuario } from '../src/cli/desbloquear-usuario.core';
import { AuditoriaService } from '../src/modules/auditoria/auditoria.service';
import { sha256Hex } from '../src/modules/auth/cripto';
import { RecuperacionPasswordService } from '../src/modules/auth/recuperacion-password.service';
import { SesionesService } from '../src/modules/auth/sesiones.service';
import {
  MensajeCorreo,
  TRANSPORTE_CORREO,
  TransporteCorreo,
} from '../src/modules/correo/correo.service';

type Mensaje = MensajeCorreo;

describe('Acceso cómodo del personal (e2e): dispositivo de confianza y «olvidé mi contraseña»', () => {
  let ctx: Contexto;
  let a: Sembrado;
  const buzon: Mensaje[] = [];
  const transporte: TransporteCorreo = {
    enviar: (m) => {
      buzon.push(m);
      return Promise.resolve();
    },
  };
  const prefijo = prefijoUnico('ac');

  beforeAll(async () => {
    ctx = await crearApp((b) =>
      b.overrideProvider(TRANSPORTE_CORREO).useValue(transporte),
    );
    a = await sembrarClinica(ctx, prefijo, {
      web: Rol.DOCTOR,
      movil: Rol.ASISTENTE,
      compartido: Rol.ASISTENTE,
      lista: Rol.ASISTENTE_ENCARGADA,
      cambio: Rol.ASISTENTE,
      cli: Rol.ASISTENTE,
      olvido: Rol.DOCTOR,
      limite: Rol.ASISTENTE,
      vigente: Rol.ASISTENTE,
      todas: Rol.ASISTENTE,
      paciente: Rol.PACIENTE,
      inactivo: Rol.ASISTENTE,
    });
    await ctx.prisma.usuario.update({
      where: { id: a.usuarios.inactivo.id },
      data: { borradoEn: new Date() },
    });
  });
  afterAll(() => ctx.app.close());

  const cookieDe = (
    res: { headers: Record<string, unknown> },
    nombre: string,
  ) =>
    ((res.headers['set-cookie'] as string[] | undefined) ?? []).find((c) =>
      c.startsWith(`${nombre}=`),
    );
  const valorCookie = (c: string) => c.split(';')[0].split('=')[1];

  const login = (
    u: { correo: string },
    o: {
      cliente?: 'WEB' | 'MOVIL';
      dispositivoId: string;
      cookieConfianza?: string;
      dispositivoConfianza?: string;
      password?: string;
    },
  ) => {
    const r = ctx
      .http()
      .post('/api/v1/auth/login')
      .set('X-Forwarded-For', ipNueva());
    if (o.cookieConfianza) r.set('Cookie', `dentapp_dc=${o.cookieConfianza}`);
    return r.send({
      correo: u.correo,
      password: o.password ?? PASSWORD,
      cliente: o.cliente ?? 'WEB',
      dispositivoId: o.dispositivoId,
      ...(o.dispositivoConfianza
        ? { dispositivoConfianza: o.dispositivoConfianza }
        : {}),
    });
  };

  /** Login + TOTP. Devuelve la respuesta de la verificación. */
  const conMfa = async (
    u: { id: string; correo: string; secreto: string },
    o: {
      cliente?: 'WEB' | 'MOVIL';
      dispositivoId: string;
      recordarDispositivo?: boolean;
    },
  ) => {
    await ctx.prisma.usuario.update({
      where: { id: u.id },
      data: { mfaUltimoPaso: null },
    });
    const l = await login(u, o).expect(200);
    expect(json(l).siguientePaso).toBe('VERIFICAR');
    return ctx
      .http()
      .post('/api/v1/auth/mfa/verificacion')
      .set('X-Forwarded-For', ipNueva())
      .send({
        mfaToken: json<{ mfaToken: string }>(l).mfaToken,
        codigo: codigoTotp(u.secreto),
        ...(o.recordarDispositivo !== undefined
          ? { recordarDispositivo: o.recordarDispositivo }
          : {}),
      })
      .expect(200);
  };

  describe('web', () => {
    const dispositivo = randomUUID();
    let token = '';

    it('el MFA correcto deja la cookie dentapp_dc (HttpOnly, Secure, SameSite=Strict, Path del login, 90 días)', async () => {
      const r = await conMfa(a.usuarios.web, { dispositivoId: dispositivo });
      const c = cookieDe(r, 'dentapp_dc')!;
      expect(c).toBeDefined();
      expect(c).toMatch(/HttpOnly/i);
      expect(c).toMatch(/Secure/i);
      expect(c).toMatch(/SameSite=Strict/i);
      expect(c).toMatch(/Path=\/api\/v1\/auth\/login(;|$)/);
      const maxAge = Number(/Max-Age=(\d+)/i.exec(c)![1]);
      expect(Math.abs(maxAge - 90 * 86_400)).toBeLessThan(60);
      expect(json(r)).not.toHaveProperty('dispositivoConfianza');
      token = valorCookie(c);
      const fila = await ctx.prisma.dispositivoConfianza.findUnique({
        where: { tokenHash: sha256Hex(token) },
      });
      expect(fila).toMatchObject({
        usuarioId: a.usuarios.web.id,
        cliente: 'WEB',
        dispositivoId: dispositivo,
        revocadoEn: null,
      });
    });

    it('con la cookie y el mismo dispositivo, el login entrega la sesión sin MFA', async () => {
      const r = await login(a.usuarios.web, {
        dispositivoId: dispositivo,
        cookieConfianza: token,
      }).expect(200);
      expect(json(r)).toMatchObject({ siguientePaso: 'COMPLETADO' });
      expect(json(r)).not.toHaveProperty('mfaToken');
      expect(json(r)).not.toHaveProperty('refreshToken');
      expect(cookieDe(r, 'dentapp_rt')).toBeDefined();
      await ctx
        .http()
        .get('/api/v1/usuarios/me')
        .set(
          'Authorization',
          `Bearer ${json<{ accessToken: string }>(r).accessToken}`,
        )
        .expect(200);
      const fila = await ctx.prisma.dispositivoConfianza.findUnique({
        where: { tokenHash: sha256Hex(token) },
      });
      expect(fila!.ultimoUsoEn).not.toBeNull();
      const usado = await ctx.prisma.auditoria.count({
        where: {
          accion: 'DISPOSITIVO_CONFIANZA_USADO',
          usuarioId: a.usuarios.web.id,
        },
      });
      expect(usado).toBe(1);
    });

    it('en la web el token solo vale en la cookie: en el cuerpo se ignora', async () => {
      const r = await ctx
        .http()
        .post('/api/v1/auth/login')
        .set('X-Forwarded-For', ipNueva())
        .send({
          correo: a.usuarios.web.correo,
          password: PASSWORD,
          cliente: 'WEB',
          dispositivoId: dispositivo,
          dispositivoConfianza: token,
        })
        .expect(200);
      expect(json(r).siguientePaso).toBe('VERIFICAR');
    });

    it('contraseña incorrecta con la cookie válida: 401', async () => {
      await login(a.usuarios.web, {
        dispositivoId: dispositivo,
        cookieConfianza: token,
        password: 'otra-contraseña-mala',
      }).expect(401);
    });

    it('otro dispositivo, o el token mandado como MOVIL: se pide el MFA', async () => {
      const otro = await login(a.usuarios.web, {
        dispositivoId: randomUUID(),
        cookieConfianza: token,
      }).expect(200);
      expect(json(otro).siguientePaso).toBe('VERIFICAR');
      const movil = await login(a.usuarios.web, {
        cliente: 'MOVIL',
        dispositivoId: dispositivo,
        dispositivoConfianza: token,
      }).expect(200);
      expect(json(movil).siguientePaso).toBe('VERIFICAR');
    });

    it('el token de otro usuario no sirve', async () => {
      const r = await login(a.usuarios.movil, {
        dispositivoId: dispositivo,
        cookieConfianza: token,
      }).expect(200);
      expect(json(r).siguientePaso).toBe('VERIFICAR');
    });

    it('vencido (90 días cumplidos): se pide el MFA', async () => {
      await ctx.prisma.dispositivoConfianza.updateMany({
        where: { tokenHash: sha256Hex(token) },
        data: { expiraEn: new Date(Date.now() - 1000) },
      });
      const r = await login(a.usuarios.web, {
        dispositivoId: dispositivo,
        cookieConfianza: token,
      }).expect(200);
      expect(json(r).siguientePaso).toBe('VERIFICAR');
    });

    it('recordarDispositivo = false (equipo compartido): no se emite la cookie', async () => {
      const r = await conMfa(a.usuarios.compartido, {
        dispositivoId: randomUUID(),
        recordarDispositivo: false,
      });
      expect(cookieDe(r, 'dentapp_dc')).toBeUndefined();
      expect(cookieDe(r, 'dentapp_rt')).toBeDefined();
      expect(
        await ctx.prisma.dispositivoConfianza.count({
          where: { usuarioId: a.usuarios.compartido.id },
        }),
      ).toBe(0);
    });
  });

  describe('móvil', () => {
    it('el token va en el cuerpo y el login MOVIL lo acepta en dispositivoConfianza', async () => {
      const dispositivo = randomUUID();
      const r = await conMfa(a.usuarios.movil, {
        cliente: 'MOVIL',
        dispositivoId: dispositivo,
      });
      const token = json<{ dispositivoConfianza: string }>(
        r,
      ).dispositivoConfianza;
      expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(cookieDe(r, 'dentapp_dc')).toBeUndefined();
      const l = await login(a.usuarios.movil, {
        cliente: 'MOVIL',
        dispositivoId: dispositivo,
        dispositivoConfianza: token,
      }).expect(200);
      expect(json(l)).toMatchObject({ siguientePaso: 'COMPLETADO' });
      expect(json<{ refreshToken: string }>(l).refreshToken).toBeDefined();
      // La web no puede usarlo por el cuerpo: solo lee la cookie.
      const web = await ctx
        .http()
        .post('/api/v1/auth/login')
        .set('X-Forwarded-For', ipNueva())
        .send({
          correo: a.usuarios.movil.correo,
          password: PASSWORD,
          cliente: 'WEB',
          dispositivoId: dispositivo,
          dispositivoConfianza: token,
        })
        .expect(200);
      expect(json(web).siguientePaso).toBe('VERIFICAR');
    });

    it('un dispositivoConfianza mal formado es 400', async () => {
      await login(a.usuarios.movil, {
        cliente: 'MOVIL',
        dispositivoId: randomUUID(),
        dispositivoConfianza: 'corto',
      }).expect(400);
    });
  });

  describe('GET y DELETE /auth/dispositivos', () => {
    it('lista solo los propios, marca el actual, y no se puede revocar uno ajeno (404)', async () => {
      const dispositivo = randomUUID();
      const r = await conMfa(a.usuarios.lista, { dispositivoId: dispositivo });
      const token = valorCookie(cookieDe(r, 'dentapp_dc')!);
      await conMfa(a.usuarios.lista, { dispositivoId: randomUUID() });
      const acceso = `Bearer ${json<{ accessToken: string }>(r).accessToken}`;
      const lista = await ctx
        .http()
        .get('/api/v1/auth/dispositivos')
        .set('Authorization', acceso)
        .expect(200);
      expect(lista.headers['cache-control']).toContain('no-store');
      const items =
        json<
          { id: string; actual: boolean; cliente: string; expiraEn: string }[]
        >(lista);
      expect(items).toHaveLength(2);
      expect(items.filter((d) => d.actual)).toHaveLength(1);
      expect(JSON.stringify(items)).not.toContain(token);
      expect(JSON.stringify(items)).not.toContain('tokenHash');

      // De otro usuario: 404 y no lo toca.
      const ajena = await iniciarSesion(ctx, a.usuarios.web);
      const actual = items.find((d) => d.actual)!;
      await ctx
        .http()
        .delete(`/api/v1/auth/dispositivos/${actual.id}`)
        .set('Authorization', bearer(ajena))
        .expect(404);

      await ctx
        .http()
        .delete(`/api/v1/auth/dispositivos/${actual.id}`)
        .set('Authorization', acceso)
        .expect(204);
      const l = await login(a.usuarios.lista, {
        dispositivoId: dispositivo,
        cookieConfianza: token,
      }).expect(200);
      expect(json(l).siguientePaso).toBe('VERIFICAR');
    });

    it('sin sesión: 401', async () => {
      await ctx.http().get('/api/v1/auth/dispositivos').expect(401);
    });
  });

  describe('revocaciones', () => {
    it('«cerrar todas las sesiones» revoca también los dispositivos de confianza', async () => {
      const dispositivo = randomUUID();
      const r = await conMfa(a.usuarios.todas, { dispositivoId: dispositivo });
      const token = valorCookie(cookieDe(r, 'dentapp_dc')!);
      await ctx
        .http()
        .post('/api/v1/auth/logout')
        .set(
          'Authorization',
          `Bearer ${json<{ accessToken: string }>(r).accessToken}`,
        )
        .send({ todas: true })
        .expect(204);
      const l = await login(a.usuarios.todas, {
        dispositivoId: dispositivo,
        cookieConfianza: token,
      }).expect(200);
      expect(json(l).siguientePaso).toBe('VERIFICAR');
    });

    it('cambiar la contraseña revoca los dispositivos de confianza (también el actual)', async () => {
      const dispositivo = randomUUID();
      const r = await conMfa(a.usuarios.cambio, { dispositivoId: dispositivo });
      const token = valorCookie(cookieDe(r, 'dentapp_dc')!);
      const nueva = 'girasol-planeta-cometa-81';
      await ctx
        .http()
        .post('/api/v1/auth/password')
        .set(
          'Authorization',
          `Bearer ${json<{ accessToken: string }>(r).accessToken}`,
        )
        .send({ actual: PASSWORD, nueva })
        .expect(204);
      const l = await login(a.usuarios.cambio, {
        dispositivoId: dispositivo,
        cookieConfianza: token,
        password: nueva,
      }).expect(200);
      expect(json(l).siguientePaso).toBe('VERIFICAR');
    });

    it('desbloquear con --reasignar-password (CLI) revoca los dispositivos de confianza', async () => {
      const r = await conMfa(a.usuarios.cli, { dispositivoId: randomUUID() });
      const token = valorCookie(cookieDe(r, 'dentapp_dc')!);
      await desbloquearUsuario(
        {
          prisma: ctx.prisma,
          passwords: ctx.passwords,
          sesiones: ctx.app.get(SesionesService),
          auditoria: ctx.app.get(AuditoriaService),
        },
        { correo: a.usuarios.cli.correo, reasignarPassword: true },
      );
      const fila = await ctx.prisma.dispositivoConfianza.findUnique({
        where: { tokenHash: sha256Hex(token) },
      });
      expect(fila!.revocadoEn).not.toBeNull();
      expect(fila!.motivoRevocacion).toBe('PASSWORD_TEMPORAL');
    });
  });

  describe('«olvidé mi contraseña» (solo personal)', () => {
    const recuperacion = () => ctx.app.get(RecuperacionPasswordService);
    const olvido = (correo: string) =>
      ctx
        .http()
        .post('/api/v1/auth/password/olvido')
        .set('X-Forwarded-For', ipNueva())
        .send({ correo });
    const vencerEnlaces = (usuarioId: string) =>
      ctx.prisma.restablecimientoPassword.updateMany({
        where: { usuarioId, usadoEn: null },
        data: { expiraEn: new Date(Date.now() - 1000) },
      });
    const tokenDe = (m: Mensaje) => /#t=([A-Za-z0-9_-]+)/.exec(m.texto)![1];

    it('misma respuesta 202 exista o no la cuenta; solo el personal activo recibe correo', async () => {
      const respuestas = [];
      for (const correo of [
        `nadie.${prefijo}@prueba.gt`,
        a.usuarios.paciente.correo,
        a.usuarios.inactivo.correo,
        a.usuarios.olvido.correo,
      ]) {
        const r = await olvido(correo).expect(202);
        respuestas.push(JSON.stringify(r.body));
      }
      expect(new Set(respuestas).size).toBe(1);
      await recuperacion().esperarPendientes();
      const recibidos = buzon.filter((m) =>
        [
          a.usuarios.paciente.correo,
          a.usuarios.inactivo.correo,
          a.usuarios.olvido.correo,
          `nadie.${prefijo}@prueba.gt`,
        ].includes(m.para),
      );
      expect(recibidos.map((m) => m.para)).toEqual([a.usuarios.olvido.correo]);
      expect(recibidos[0].texto).toContain(
        'http://localhost:8080/restablecer-password#t=',
      );
      expect(recibidos[0].texto).toContain('30 minutos');
    });

    it('restablecer: cambia la contraseña, cierra las sesiones, revoca los dispositivos, el token es de un solo uso y el MFA sigue', async () => {
      const u = a.usuarios.olvido;
      const dispositivo = randomUUID();
      const r = await conMfa(u, { dispositivoId: dispositivo });
      const confianza = valorCookie(cookieDe(r, 'dentapp_dc')!);
      const acceso = `Bearer ${json<{ accessToken: string }>(r).accessToken}`;
      // Bloqueado por intentos: el restablecimiento lo desbloquea.
      await ctx.prisma.usuario.update({
        where: { id: u.id },
        data: { bloqueadoHasta: new Date(Date.now() + 600_000) },
      });

      // El enlace de la prueba anterior sigue vigente: se da por vencido para pedir otro.
      await vencerEnlaces(u.id);
      buzon.length = 0;
      await olvido(u.correo).expect(202);
      await recuperacion().esperarPendientes();
      const token = tokenDe(buzon.find((m) => m.para === u.correo)!);
      const nueva = 'lluvia-cobalto-tejado-64';
      await ctx
        .http()
        .post('/api/v1/auth/password/restablecer')
        .set('X-Forwarded-For', ipNueva())
        .send({ token, nuevaPassword: nueva })
        .expect(204);

      // Sesiones cerradas.
      await ctx
        .http()
        .get('/api/v1/usuarios/me')
        .set('Authorization', acceso)
        .expect(401);
      // Un solo uso.
      const otra = await ctx
        .http()
        .post('/api/v1/auth/password/restablecer')
        .set('X-Forwarded-For', ipNueva())
        .send({ token, nuevaPassword: 'otra-clave-distinta-99' })
        .expect(400);
      expect(json(otra).codigo).toBe('ENLACE_INVALIDO');
      // La vieja ya no entra; la nueva sí, y pide MFA aunque traiga la cookie de confianza.
      await login(u, { dispositivoId: dispositivo }).expect(401);
      const l = await login(u, {
        dispositivoId: dispositivo,
        cookieConfianza: confianza,
        password: nueva,
      }).expect(200);
      expect(json(l).siguientePaso).toBe('VERIFICAR');
      const usuario = await ctx.prisma.usuario.findUnique({
        where: { id: u.id },
      });
      expect(usuario).toMatchObject({ mfaActivo: true, bloqueadoHasta: null });
      expect(
        await ctx.prisma.auditoria.count({
          where: { accion: 'PASSWORD_RESTABLECIDO', usuarioId: u.id },
        }),
      ).toBe(1);
    });

    it('con un enlace vigente, otra solicitud no envía nada ni lo anula: el primero sigue valiendo', async () => {
      const u = a.usuarios.vigente;
      buzon.length = 0;
      await olvido(u.correo).expect(202);
      await recuperacion().esperarPendientes();
      const primero = tokenDe(buzon.find((m) => m.para === u.correo)!);
      const segunda = await olvido(u.correo).expect(202);
      await recuperacion().esperarPendientes();
      expect(json(segunda).mensaje).toBeDefined();
      expect(buzon.filter((m) => m.para === u.correo)).toHaveLength(1);
      await ctx
        .http()
        .post('/api/v1/auth/password/restablecer')
        .set('X-Forwarded-For', ipNueva())
        .send({ token: primero, nuevaPassword: 'nogal-tinta-faro-velero-12' })
        .expect(204);
    });

    it('token inexistente o vencido: mismo 400 genérico', async () => {
      const malo = await ctx
        .http()
        .post('/api/v1/auth/password/restablecer')
        .set('X-Forwarded-For', ipNueva())
        .send({
          token: 'z'.repeat(43),
          nuevaPassword: 'lluvia-cobalto-tejado-64',
        })
        .expect(400);
      expect(json(malo).codigo).toBe('ENLACE_INVALIDO');

      buzon.length = 0;
      await olvido(a.usuarios.limite.correo).expect(202);
      await recuperacion().esperarPendientes();
      const token = tokenDe(buzon[0]);
      await ctx.prisma.restablecimientoPassword.updateMany({
        where: { tokenHash: sha256Hex(token) },
        data: { expiraEn: new Date(Date.now() - 1000) },
      });
      const vencido = await ctx
        .http()
        .post('/api/v1/auth/password/restablecer')
        .set('X-Forwarded-For', ipNueva())
        .send({ token, nuevaPassword: 'lluvia-cobalto-tejado-64' })
        .expect(400);
      expect(json(vencido)).toEqual(json(malo));
    });

    it('máximo 3 solicitudes por hora y usuario (contadas en la BD); la respuesta no cambia', async () => {
      // `limite` ya hizo 1 en la prueba anterior. Se vence el vigente antes de cada una para que
      // cuente el tope por usuario y no la regla del enlace vigente.
      buzon.length = 0;
      for (let i = 0; i < 3; i++) {
        await vencerEnlaces(a.usuarios.limite.id);
        await olvido(a.usuarios.limite.correo).expect(202);
        await recuperacion().esperarPendientes();
      }
      expect(
        buzon.filter((m) => m.para === a.usuarios.limite.correo),
      ).toHaveLength(2);
      expect(
        await ctx.prisma.restablecimientoPassword.count({
          where: { usuarioId: a.usuarios.limite.id },
        }),
      ).toBe(3);
    });

    it('límite por IP: la 6.ª solicitud en 15 min desde la misma IP es 429', async () => {
      const ip = ipNueva();
      for (let i = 0; i < 5; i++) {
        await ctx
          .http()
          .post('/api/v1/auth/password/olvido')
          .set('X-Forwarded-For', ip)
          .send({ correo: `nadie${i}.${prefijo}@prueba.gt` })
          .expect(202);
      }
      await ctx
        .http()
        .post('/api/v1/auth/password/olvido')
        .set('X-Forwarded-For', ip)
        .send({ correo: `nadie9.${prefijo}@prueba.gt` })
        .expect(429);
      await recuperacion().esperarPendientes();
    });
  });
});
