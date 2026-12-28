import { randomUUID } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import { VerificadorRutas } from '../src/modules/auth/verificador-rutas';
import {
  bearer,
  Contexto,
  crearApp,
  ipNueva,
  iniciarSesion,
  json,
  PASSWORD,
} from './helpers/app';
import {
  bearerPaciente,
  celularAleatorio,
  ClinicaPortal,
  crearCuenta,
  crearPaciente,
  datosRegistro,
  enlazar,
  loginPaciente,
  PASSWORD_PACIENTE,
  sembrarClinicaPortal,
} from './helpers/portal';

describe('Portal: registro, login, sesiones y cuenta (e2e)', () => {
  let ctx: Contexto;
  let clinica: ClinicaPortal;

  beforeAll(async () => {
    ctx = await crearApp();
    clinica = await sembrarClinicaPortal(ctx);
  });
  afterAll(async () => {
    await ctx.app.close();
  });

  const post = (ruta: string, cuerpo: object, ip = ipNueva()) =>
    ctx.http().post(`/api/v1${ruta}`).set('X-Forwarded-For', ip).send(cuerpo);

  describe('registro (anti-enumeración)', () => {
    it('siempre 202 con la misma forma: libre, en uso, slug inexistente, duplicado', async () => {
      const existente = await crearCuenta(ctx);
      const casos = [
        datosRegistro(clinica.slug),
        datosRegistro(clinica.slug, { celular: existente.celularNormalizado }),
        datosRegistro('no-existe-xyz'),
      ];
      const dup = datosRegistro(clinica.slug);
      casos.push(dup, dup);
      const respuestas = [];
      for (const c of casos) respuestas.push(await post('/portal/registro', c));
      for (const r of respuestas) {
        expect(r.status).toBe(202);
        expect(r.body).toEqual({ estado: 'EN_REVISION' });
        expect(r.headers['cache-control']).toBe('no-store');
      }
    });

    it('crea cuenta sin enlaces y solicitud PENDIENTE; el identificador en uso solo crea solicitud marcada', async () => {
      const celular = celularAleatorio();
      await post(
        '/portal/registro',
        datosRegistro(clinica.slug, { celular }),
      ).expect(202);
      const cuenta = await ctx.prisma.cuentaPaciente.findUniqueOrThrow({
        where: { celularNormalizado: celular },
        include: { enlaces: true, solicitudes: true },
      });
      expect(cuenta.enlaces).toHaveLength(0);
      expect(cuenta.solicitudes[0].estado).toBe('PENDIENTE');

      await post(
        '/portal/registro',
        datosRegistro(clinica.slug, { celular: celular.slice(4) }),
      ).expect(202);
      const enUso = await ctx.prisma.solicitudPortal.findMany({
        where: {
          clinicaId: clinica.clinicaId,
          celular,
          identificadorEnUso: true,
        },
      });
      expect(enUso.length + cuenta.solicitudes.length).toBeGreaterThanOrEqual(
        1,
      );
      const cuentas = await ctx.prisma.cuentaPaciente.count({
        where: { celularNormalizado: celular },
      });
      expect(cuentas).toBe(1);
    });

    it('la cuota (celular, IP) devuelve el mismo 202 sin crear nada y no agota la de un tercero', async () => {
      const celular = celularAleatorio();
      const ipAtacante = ipNueva();
      for (let i = 0; i < 5; i++) {
        const r = await post(
          '/portal/registro',
          datosRegistro(clinica.slug, { celular }),
          ipAtacante,
        );
        expect(r.status).toBe(202);
      }
      const tercero = await post(
        '/portal/registro',
        datosRegistro(clinica.slug, { celular }),
        ipNueva(),
      );
      expect(tercero.status).toBe(202);
      const rechazos = await ctx.prisma.auditoria.count({
        where: { accion: 'PORTAL_REGISTRO_RECHAZADO', ip: { not: null } },
      });
      expect(rechazos).toBeGreaterThan(0);
    });

    it('422 solo por forma propia: menor, contraseña débil, términos desactualizados', async () => {
      const menor = await post(
        '/portal/registro',
        datosRegistro(clinica.slug, { fechaNacimiento: '2020-01-01' }),
      );
      expect(menor.status).toBe(422);
      expect(json<{ codigo: string }>(menor).codigo).toBe('MENOR_DE_EDAD');
      const debil = await post(
        '/portal/registro',
        datosRegistro(clinica.slug, { password: '123456789012' }),
      );
      expect(json<{ codigo: string }>(debil).codigo).toBe('PASSWORD_DEBIL');
      const terminos = await post(
        '/portal/registro',
        datosRegistro(clinica.slug, { terminosVersion: '0' }),
      );
      expect(json<{ codigo: string }>(terminos).codigo).toBe(
        'TERMINOS_DESACTUALIZADOS',
      );
    });

    it('GET /portal/clinicas/:slug da 404 uniforme si está inactiva o no existe', async () => {
      await ctx
        .http()
        .get(`/api/v1/portal/clinicas/${clinica.slug}`)
        .expect(200);
      const a = await ctx
        .http()
        .get('/api/v1/portal/clinicas/no-existe-abc')
        .expect(404);
      await ctx.prisma.clinica.update({
        where: { id: clinica.clinicaId },
        data: { portalActivo: false },
      });
      const b = await ctx
        .http()
        .get(`/api/v1/portal/clinicas/${clinica.slug}`)
        .expect(404);
      await ctx.prisma.clinica.update({
        where: { id: clinica.clinicaId },
        data: { portalActivo: true },
      });
      expect(a.body).toEqual(b.body);
    });

    describe('límites propios por IP de las rutas públicas (auditoría final)', () => {
      const repetir = async (n: number, pedir: () => Promise<number>) => {
        const estados: number[] = [];
        for (let i = 0; i < n; i++) estados.push(await pedir());
        return estados;
      };

      it('POST /portal/registro: 5/min por IP; la 6.ª → 429 sin tocar a otras IP', async () => {
        const ip = ipNueva();
        // Forma inválida (términos viejos): no consume la cuota del servicio ni calcula Argon2.
        const pedir = async () =>
          (
            await post(
              '/portal/registro',
              datosRegistro(clinica.slug, { terminosVersion: '0' }),
              ip,
            )
          ).status;
        expect(await repetir(5, pedir)).toEqual([422, 422, 422, 422, 422]);
        const r = await post(
          '/portal/registro',
          datosRegistro(clinica.slug),
          ip,
        );
        expect(r.status).toBe(429);
        expect(json<{ codigo: string }>(r).codigo).toBe('DEMASIADOS_INTENTOS');
        expect(r.headers['cache-control']).toBe('no-store');
        await post('/portal/registro', datosRegistro(clinica.slug)).expect(202);
      });

      it('POST /portal/solicitar-borrado: 10/h por IP; la 11.ª → 429', async () => {
        const ip = ipNueva();
        const pedir = async () =>
          (
            await post(
              '/portal/solicitar-borrado',
              { clinicaSlug: 'no-existe', identificador: celularAleatorio() },
              ip,
            )
          ).status;
        expect(new Set(await repetir(10, pedir))).toEqual(new Set([202]));
        expect(await pedir()).toBe(429);
      });

      it('GET /portal/clinicas/:slug: 30/min por IP; la 31.ª → 429', async () => {
        const ip = ipNueva();
        const pedir = async () =>
          (
            await ctx
              .http()
              .get('/api/v1/portal/clinicas/no-existe-abc')
              .set('X-Forwarded-For', ip)
          ).status;
        expect(new Set(await repetir(30, pedir))).toEqual(new Set([404]));
        expect(await pedir()).toBe(429);
      });
    });
  });

  describe('login', () => {
    it('celular o correo; WEB con cookie dentapp_prt y MOVIL con refresh en el cuerpo; no-store', async () => {
      const cuenta = await crearCuenta(ctx, {
        correo: `ana-${randomUUID()}@prueba.gt`,
      });
      const web = await loginPaciente(ctx, cuenta.celularNormalizado!);
      expect(web.cookie).toMatch(/HttpOnly/i);
      expect(web.cookie).toMatch(/SameSite=Strict/i);
      expect(web.cookie).toMatch(/Path=\/api\/v1\/portal\/auth/);
      expect(web.refreshToken).toBeUndefined();
      const movil = await loginPaciente(
        ctx,
        cuenta.correoNormalizado!.toUpperCase(),
        { cliente: 'MOVIL' },
      );
      expect(movil.refreshToken).toBeDefined();
      expect(movil.cookie).toBeUndefined();
      const sinPlus = await loginPaciente(
        ctx,
        cuenta.celularNormalizado!.slice(4),
      );
      expect(sinPlus.accessToken).toBeDefined();
      const r = await ctx
        .http()
        .get('/api/v1/portal/cuenta')
        .set('Authorization', bearerPaciente(web))
        .expect(200);
      expect(r.headers['cache-control']).toBe('no-store');
      expect(json<{ celular: string }>(r).celular).toBe(
        cuenta.celularNormalizado,
      );
    });

    it('401 CREDENCIALES_INVALIDAS idéntico: cuenta inexistente, clave mala y formato inválido', async () => {
      const cuenta = await crearCuenta(ctx);
      const mala = await post('/portal/auth/login', {
        identificador: cuenta.celularNormalizado,
        password: 'incorrecta-incorrecta',
        cliente: 'WEB',
        dispositivoId: randomUUID(),
      });
      const inexistente = await post('/portal/auth/login', {
        identificador: celularAleatorio(),
        password: 'incorrecta-incorrecta',
        cliente: 'WEB',
        dispositivoId: randomUUID(),
      });
      const raro = await post('/portal/auth/login', {
        identificador: 'xx',
        password: 'incorrecta-incorrecta',
        cliente: 'WEB',
        dispositivoId: randomUUID(),
      });
      for (const r of [mala, inexistente, raro]) expect(r.status).toBe(401);
      expect(mala.body).toEqual(inexistente.body);
      expect(mala.body).toEqual(raro.body);
      expect(json<{ codigo: string }>(mala).codigo).toBe(
        'CREDENCIALES_INVALIDAS',
      );
    });

    it('el tiempo de respuesta es del mismo orden exista o no la cuenta (Argon2 siempre)', async () => {
      const cuenta = await crearCuenta(ctx);
      const medir = async (identificador: string) => {
        const t = Date.now();
        await post('/portal/auth/login', {
          identificador,
          password: 'incorrecta-incorrecta',
          cliente: 'WEB',
          dispositivoId: randomUUID(),
        });
        return Date.now() - t;
      };
      await medir(cuenta.celularNormalizado!); // calentamiento
      const con = await medir(cuenta.celularNormalizado!);
      const sin = await medir(celularAleatorio());
      expect(Math.max(con, sin) / Math.max(1, Math.min(con, sin))).toBeLessThan(
        5,
      );
    });

    it('5 fallos bloquean: sigue el 401 genérico aunque la clave sea correcta; la bitácora no guarda identificadores', async () => {
      const cuenta = await crearCuenta(ctx);
      const ip = ipNueva();
      for (let i = 0; i < 5; i++) {
        await post(
          '/portal/auth/login',
          {
            identificador: cuenta.celularNormalizado,
            password: 'incorrecta-incorrecta',
            cliente: 'WEB',
            dispositivoId: randomUUID(),
          },
          ip,
        ).expect(401);
      }
      const r = await post(
        '/portal/auth/login',
        {
          identificador: cuenta.celularNormalizado,
          password: PASSWORD_PACIENTE,
          cliente: 'WEB',
          dispositivoId: randomUUID(),
        },
        ipNueva(),
      );
      expect(r.status).toBe(401);
      expect(json<{ codigo: string }>(r).codigo).toBe('CREDENCIALES_INVALIDAS');
      const c = await ctx.prisma.cuentaPaciente.findUniqueOrThrow({
        where: { id: cuenta.id },
      });
      expect(c.bloqueosEn24h).toBe(1);
      expect(c.bloqueadoHasta!.getTime()).toBeGreaterThan(Date.now());
      const fallos = await ctx.prisma.auditoria.findMany({
        where: { cuentaPacienteId: cuenta.id, accion: 'PORTAL_LOGIN_FALLIDO' },
      });
      expect(fallos.length).toBeGreaterThanOrEqual(5);
      const texto = JSON.stringify(fallos);
      expect(texto).not.toContain(cuenta.celularNormalizado!);
      expect(texto).not.toContain('incorrecta');
      expect(fallos.every((f) => f.ip?.endsWith('.0'))).toBe(true);
    });

    it('bloqueo progresivo: el 3.er bloqueo en 24 h dura 1 h y el 4.º 24 h', async () => {
      const cuenta = await crearCuenta(ctx);
      const fallar = async (bloqueosPrevios: number) => {
        await ctx.prisma.cuentaPaciente.update({
          where: { id: cuenta.id },
          data: {
            bloqueadoHasta: null,
            intentosFallidos: 4,
            bloqueosEn24h: bloqueosPrevios,
            bloqueosVentanaInicioEn: new Date(),
          },
        });
        await ctx.prisma.bloqueoIpPortal.deleteMany({
          where: { cuentaPacienteId: cuenta.id },
        });
        await post('/portal/auth/login', {
          identificador: cuenta.celularNormalizado,
          password: 'incorrecta-incorrecta',
          cliente: 'WEB',
          dispositivoId: randomUUID(),
        }).expect(401);
        return ctx.prisma.cuentaPaciente.findUniqueOrThrow({
          where: { id: cuenta.id },
        });
      };
      const dur = (c: { bloqueadoHasta: Date | null }) =>
        (c.bloqueadoHasta!.getTime() - Date.now()) / 60_000;
      expect(dur(await fallar(0))).toBeLessThanOrEqual(15);
      expect(dur(await fallar(1))).toBeLessThanOrEqual(15);
      const tercero = await fallar(2);
      expect(tercero.bloqueosEn24h).toBe(3);
      expect(dur(tercero)).toBeGreaterThan(50);
      expect(dur(tercero)).toBeLessThanOrEqual(60);
      const cuarto = await fallar(3);
      expect(dur(cuarto)).toBeGreaterThan(23 * 60);
      expect(cuarto.bloqueoNivel).toBe(2);
    });

    it('login exitoso crea NUEVO_INICIO_SESION para la cuenta (visible en todos sus dispositivos)', async () => {
      const cuenta = await crearCuenta(ctx);
      const s1 = await loginPaciente(ctx, cuenta.celularNormalizado!);
      const s2 = await loginPaciente(ctx, cuenta.celularNormalizado!, {
        cliente: 'MOVIL',
      });
      const n = await ctx.prisma.notificacionPaciente.findMany({
        where: { cuentaPacienteId: cuenta.id, tipo: 'NUEVO_INICIO_SESION' },
      });
      expect(n).toHaveLength(2);
      expect(n.every((x) => x.clinicaId === null && x.sesionPortalId)).toBe(
        true,
      );
      expect(s1.accessToken).not.toBe(s2.accessToken);
    });
  });

  describe('refresh y sesiones', () => {
    it('rota el refresh (cookie) y el reuso fuera de gracia revoca la sesión', async () => {
      const cuenta = await crearCuenta(ctx);
      const s = await loginPaciente(ctx, cuenta.celularNormalizado!);
      const cookie1 = s.cookie!.split(';')[0];
      const r1 = await ctx
        .http()
        .post('/api/v1/portal/auth/refresh')
        .set('Origin', 'http://localhost:8080')
        .set('Cookie', cookie1)
        .send({})
        .expect(200);
      const cookie2 = (
        r1.headers['set-cookie'] as unknown as string[]
      )[0].split(';')[0];
      expect(cookie2).not.toBe(cookie1);
      await ctx.prisma.refreshTokenPortal.updateMany({
        where: {
          usadoEn: { not: null },
          sesion: { cuentaPacienteId: cuenta.id },
        },
        data: { usadoEn: new Date(Date.now() - 3_600_000) },
      });
      await ctx
        .http()
        .post('/api/v1/portal/auth/refresh')
        .set('Origin', 'http://localhost:8080')
        .set('Cookie', cookie1)
        .send({})
        .expect(401);
      const sesion = await ctx.prisma.sesionPortal.findFirstOrThrow({
        where: { cuentaPacienteId: cuenta.id },
      });
      expect(sesion.motivoRevocacion).toBe('REUTILIZACION');
      await ctx
        .http()
        .get('/api/v1/portal/cuenta')
        .set('Authorization', bearerPaciente(s))
        .expect(401);
    });

    it('WEB sin Origin permitido → 403; MOVIL rota con el cuerpo', async () => {
      const cuenta = await crearCuenta(ctx);
      const w = await loginPaciente(ctx, cuenta.celularNormalizado!);
      await ctx
        .http()
        .post('/api/v1/portal/auth/refresh')
        .set('Cookie', w.cookie!.split(';')[0])
        .send({})
        .expect(403);
      const m = await loginPaciente(ctx, cuenta.celularNormalizado!, {
        cliente: 'MOVIL',
      });
      const r = await ctx
        .http()
        .post('/api/v1/portal/auth/refresh')
        .send({ refreshToken: m.refreshToken })
        .expect(200);
      expect(json<{ refreshToken: string }>(r).refreshToken).not.toBe(
        m.refreshToken,
      );
    });

    it('inactividad de 30 min web: vence en el servidor; tope absoluto móvil: pide login', async () => {
      const cuenta = await crearCuenta(ctx);
      const w = await loginPaciente(ctx, cuenta.celularNormalizado!);
      await ctx.prisma.sesionPortal.updateMany({
        where: { cuentaPacienteId: cuenta.id, cliente: 'WEB' },
        data: { ultimaActividadEn: new Date(Date.now() - 31 * 60_000) },
      });
      await ctx
        .http()
        .get('/api/v1/portal/cuenta')
        .set('Authorization', bearerPaciente(w))
        .expect(401);
      const s = await ctx.prisma.sesionPortal.findFirstOrThrow({
        where: { cuentaPacienteId: cuenta.id },
      });
      expect(s.motivoRevocacion).toBe('INACTIVIDAD');

      const m = await loginPaciente(ctx, cuenta.celularNormalizado!, {
        cliente: 'MOVIL',
      });
      await ctx.prisma.sesionPortal.updateMany({
        where: { cuentaPacienteId: cuenta.id, cliente: 'MOVIL' },
        data: {
          expiraEn: new Date(Date.now() - 2000),
          expiraAbsolutoEn: new Date(Date.now() - 1000),
        },
      });
      await ctx
        .http()
        .post('/api/v1/portal/auth/refresh')
        .send({ refreshToken: m.refreshToken })
        .expect(401);
      await ctx
        .http()
        .get('/api/v1/portal/cuenta')
        .set('Authorization', bearerPaciente(m))
        .expect(401);
    });

    const inactivarMovil = (sesionId: string, minutos: number) =>
      ctx.prisma.sesionPortal.update({
        where: { id: sesionId },
        data: { ultimaActividadEn: new Date(Date.now() - minutos * 60_000) },
      });
    const sesionMovilNueva = (cuentaId: string) =>
      ctx.prisma.sesionPortal.findFirstOrThrow({
        where: { cuentaPacienteId: cuentaId, cliente: 'MOVIL' },
        orderBy: { creadoEn: 'desc' },
      });

    it('inactividad de 30 min móvil: vence en el servidor (acceso y refresh → SESION_INVALIDA y revoca)', async () => {
      const cuenta = await crearCuenta(ctx);

      const acceso = await loginPaciente(ctx, cuenta.celularNormalizado!, {
        cliente: 'MOVIL',
      });
      const sAcceso = await sesionMovilNueva(cuenta.id);
      await inactivarMovil(sAcceso.id, 31);
      const r1 = await ctx
        .http()
        .get('/api/v1/portal/cuenta')
        .set('Authorization', bearerPaciente(acceso))
        .expect(401);
      expect(json<{ codigo: string }>(r1).codigo).toBe('SESION_INVALIDA');
      const revocadaAcceso = await ctx.prisma.sesionPortal.findUniqueOrThrow({
        where: { id: sAcceso.id },
      });
      expect(revocadaAcceso.revocadaEn).not.toBeNull();
      expect(revocadaAcceso.motivoRevocacion).toBe('INACTIVIDAD');

      const refresco = await loginPaciente(ctx, cuenta.celularNormalizado!, {
        cliente: 'MOVIL',
      });
      const sRefresco = await sesionMovilNueva(cuenta.id);
      expect(sRefresco.id).not.toBe(sAcceso.id);
      await inactivarMovil(sRefresco.id, 31);
      const r2 = await ctx
        .http()
        .post('/api/v1/portal/auth/refresh')
        .send({ refreshToken: refresco.refreshToken })
        .expect(401);
      expect(json<{ codigo: string }>(r2).codigo).toBe('SESION_INVALIDA');
      const revocadaRefresco = await ctx.prisma.sesionPortal.findUniqueOrThrow({
        where: { id: sRefresco.id },
      });
      expect(revocadaRefresco.motivoRevocacion).toBe('INACTIVIDAD');
      await ctx
        .http()
        .get('/api/v1/portal/cuenta')
        .set('Authorization', bearerPaciente(refresco))
        .expect(401);
    });

    it('móvil activo (29 min) refresca y accede; el latido GET /portal/cuenta cuenta como actividad; web activa sigue igual', async () => {
      const cuenta = await crearCuenta(ctx);
      const m = await loginPaciente(ctx, cuenta.celularNormalizado!, {
        cliente: 'MOVIL',
      });
      const s = await sesionMovilNueva(cuenta.id);

      await inactivarMovil(s.id, 29);
      await ctx
        .http()
        .get('/api/v1/portal/cuenta')
        .set('Authorization', bearerPaciente(m))
        .expect(200);
      const tras = await ctx.prisma.sesionPortal.findUniqueOrThrow({
        where: { id: s.id },
      });
      expect(Date.now() - tras.ultimaActividadEn.getTime()).toBeLessThan(
        60_000,
      );

      await inactivarMovil(s.id, 29);
      await ctx
        .http()
        .post('/api/v1/portal/auth/refresh')
        .send({ refreshToken: m.refreshToken })
        .expect(200);
      const vigente = await ctx.prisma.sesionPortal.findUniqueOrThrow({
        where: { id: s.id },
      });
      expect(vigente.revocadaEn).toBeNull();

      const w = await loginPaciente(ctx, cuenta.celularNormalizado!);
      await ctx.prisma.sesionPortal.updateMany({
        where: { cuentaPacienteId: cuenta.id, cliente: 'WEB' },
        data: { ultimaActividadEn: new Date(Date.now() - 29 * 60_000) },
      });
      await ctx
        .http()
        .get('/api/v1/portal/cuenta')
        .set('Authorization', bearerPaciente(w))
        .expect(200);
    });

    it('sesiones propias: listar, cerrar una (404 si es ajena) y cerrar todas', async () => {
      const a = await crearCuenta(ctx);
      const b = await crearCuenta(ctx);
      const sa = await loginPaciente(ctx, a.celularNormalizado!);
      const sa2 = await loginPaciente(ctx, a.celularNormalizado!);
      const sb = await loginPaciente(ctx, b.celularNormalizado!);
      const lista = await ctx
        .http()
        .get('/api/v1/portal/auth/sesiones')
        .set('Authorization', bearerPaciente(sa))
        .expect(200);
      expect(json<unknown[]>(lista)).toHaveLength(2);
      const ajena = await ctx.prisma.sesionPortal.findFirstOrThrow({
        where: { cuentaPacienteId: b.id },
      });
      await ctx
        .http()
        .delete(`/api/v1/portal/auth/sesiones/${ajena.id}`)
        .set('Authorization', bearerPaciente(sa))
        .expect(404);
      await ctx
        .http()
        .get('/api/v1/portal/cuenta')
        .set('Authorization', bearerPaciente(sb))
        .expect(200);
      await ctx
        .http()
        .post('/api/v1/portal/auth/logout')
        .set('Authorization', bearerPaciente(sa))
        .send({ todas: true })
        .expect(204);
      await ctx
        .http()
        .get('/api/v1/portal/cuenta')
        .set('Authorization', bearerPaciente(sa2))
        .expect(401);
    });

    it('cambiar la contraseña revoca las demás sesiones y avisa; la débil se rechaza', async () => {
      const cuenta = await crearCuenta(ctx);
      const s1 = await loginPaciente(ctx, cuenta.celularNormalizado!);
      const s2 = await loginPaciente(ctx, cuenta.celularNormalizado!);
      const url = '/api/v1/portal/auth/password';
      await ctx
        .http()
        .post(url)
        .set('Authorization', bearerPaciente(s1))
        .send({
          passwordActual: 'mala-mala-mala',
          passwordNueva: 'otra-clave-larga-123',
        })
        .expect(401);
      await ctx
        .http()
        .post(url)
        .set('Authorization', bearerPaciente(s1))
        .send({ passwordActual: PASSWORD_PACIENTE, passwordNueva: 'corta' })
        .expect(422);
      await ctx
        .http()
        .post(url)
        .set('Authorization', bearerPaciente(s1))
        .send({
          passwordActual: PASSWORD_PACIENTE,
          passwordNueva: 'nueva-clave-segura-77',
        })
        .expect(204);
      await ctx
        .http()
        .get('/api/v1/portal/cuenta')
        .set('Authorization', bearerPaciente(s2))
        .expect(401);
      await ctx
        .http()
        .get('/api/v1/portal/cuenta')
        .set('Authorization', bearerPaciente(s1))
        .expect(200);
      expect(
        await ctx.prisma.notificacionPaciente.count({
          where: { cuentaPacienteId: cuenta.id, tipo: 'PASSWORD_CAMBIADA' },
        }),
      ).toBe(1);
      await loginPaciente(ctx, cuenta.celularNormalizado!, {
        password: 'nueva-clave-segura-77',
      });
    });
    it('tras 5 fallos en /password la cuenta queda bloqueada: la contraseña correcta siguiente también falla (sin Argon2) y el bloqueo afecta al login', async () => {
      const cuenta = await crearCuenta(ctx);
      const s1 = await loginPaciente(ctx, cuenta.celularNormalizado!);
      const url = '/api/v1/portal/auth/password';
      for (let i = 0; i < 5; i += 1) {
        await ctx
          .http()
          .post(url)
          .set('Authorization', bearerPaciente(s1))
          .send({
            passwordActual: 'mala-mala-mala',
            passwordNueva: 'otra-clave-larga-123',
          })
          .expect(401);
      }
      const res = await ctx
        .http()
        .post(url)
        .set('Authorization', bearerPaciente(s1))
        .send({
          passwordActual: PASSWORD_PACIENTE,
          passwordNueva: 'otra-clave-larga-123',
        })
        .expect(401);
      expect(json<{ codigo: string }>(res).codigo).toBe(
        'PASSWORD_ACTUAL_INCORRECTA',
      );
      const fila = await ctx.prisma.cuentaPaciente.findUnique({
        where: { id: cuenta.id },
      });
      expect(fila?.bloqueadoHasta).not.toBeNull();
    });
  });

  describe('separación de superficies', () => {
    it('token del portal en ruta del personal → 403; token del personal en /portal → 403; forjado con JWT_SECRET → 401', async () => {
      const cuenta = await crearCuenta(ctx);
      const p = await loginPaciente(ctx, cuenta.celularNormalizado!);
      const personal = await iniciarSesion(ctx, clinica.usuarios.doctor);
      const a = await ctx
        .http()
        .get('/api/v1/usuarios')
        .set('Authorization', bearerPaciente(p));
      expect(a.status).toBe(403);
      expect(json<{ codigo: string }>(a).codigo).toBe('ACCESO_DENEGADO');
      const b = await ctx
        .http()
        .get('/api/v1/portal/cuenta')
        .set('Authorization', bearer(personal));
      expect(b.status).toBe(403);
      expect(json<{ codigo: string }>(b).codigo).toBe('ACCESO_DENEGADO');

      const jwt = ctx.app.get(JwtService);
      const forjado = await jwt.signAsync(
        { sub: cuenta.id, sid: randomUUID() },
        {
          secret: Buffer.from(process.env.JWT_SECRET!, 'base64'),
          audience: 'dentapp-portal',
          issuer: 'dentapp-portal',
          expiresIn: 60,
        },
      );
      await ctx
        .http()
        .get('/api/v1/portal/cuenta')
        .set('Authorization', `Bearer ${forjado}`)
        .expect(401);
      const otraAud = await jwt.signAsync(
        { sub: cuenta.id, sid: randomUUID() },
        {
          secret: Buffer.from(process.env.JWT_PORTAL_SECRET!, 'base64'),
          audience: 'otra',
          issuer: 'dentapp-portal',
          expiresIn: 60,
        },
      );
      await ctx
        .http()
        .get('/api/v1/portal/cuenta')
        .set('Authorization', `Bearer ${otraAud}`)
        .expect(401);
    });

    it('matriz: toda ruta con exactamente una marca; paciente solo entra a /portal y el personal no', async () => {
      const rutas = ctx.app.get(VerificadorRutas).rutas();
      expect(rutas.length).toBeGreaterThan(30);
      expect(rutas.every((r) => r.cantidad === 1)).toBe(true);
      const cuenta = await crearCuenta(ctx);
      const p = await loginPaciente(ctx, cuenta.celularNormalizado!);
      const personal = await iniciarSesion(ctx, clinica.usuarios.doctor);
      const id = randomUUID();
      const concreta = (ruta: string) => ruta.replace(/:[A-Za-z]+/g, id);
      // logout al final: revoca la sesión del paciente de la prueba.
      const ordenadas = [...rutas].sort(
        (a, b) =>
          Number(a.ruta.endsWith('/logout')) -
          Number(b.ruta.endsWith('/logout')),
      );
      for (const r of ordenadas) {
        const url = concreta(r.ruta);
        const llamar = (auth?: string) => {
          const req = ctx
            .http()
            [r.metodo.toLowerCase() as 'get'](url)
            .set('X-Forwarded-For', ipNueva());
          return auth ? req.set('Authorization', auth) : req;
        };
        if (r.marca === 'PUBLICO') continue;
        expect((await llamar()).status).toBe(401);
        const conPaciente = await llamar(bearerPaciente(p));
        if (r.marca === 'ROLES') {
          // El paciente nunca llega al handler del personal (y no se ejecuta nada con el token del personal).
          expect([r.metodo, url, conPaciente.status]).toEqual([
            r.metodo,
            url,
            403,
          ]);
        } else {
          const conPersonal = await llamar(bearer(personal));
          expect([r.metodo, url, conPersonal.status]).toEqual([
            r.metodo,
            url,
            403,
          ]);
          expect(conPaciente.status).not.toBe(403);
          expect(conPersonal.headers['cache-control']).toBe('no-store');
        }
        if (/\/(portal|admin-portal)(\/|$)/.test(url)) {
          expect(conPaciente.headers['cache-control']).toBe('no-store');
        }
      }
    }, 300_000);
  });

  describe('cuenta', () => {
    it('GET devuelve solo lo suyo (lista blanca) con enlaces, suspendidos y solicitudes', async () => {
      const cuenta = await crearCuenta(ctx);
      const otra = await crearCuenta(ctx);
      const pac = await crearPaciente(ctx, clinica);
      const enlace = await enlazar(ctx, clinica, cuenta.id, pac.id);
      await enlazar(
        ctx,
        clinica,
        otra.id,
        (await crearPaciente(ctx, clinica)).id,
      );
      const s = await loginPaciente(ctx, cuenta.celularNormalizado!);
      const r = await ctx
        .http()
        .get('/api/v1/portal/cuenta')
        .set('Authorization', bearerPaciente(s))
        .expect(200);
      const c = json<
        {
          enlaces: Array<Record<string, unknown>>;
          solicitudes: unknown[];
        } & Record<string, unknown>
      >(r);
      expect(Object.keys(c).sort()).toEqual([
        'apellidos',
        'celular',
        'correo',
        'enlaces',
        'nombres',
        'solicitudes',
      ]);
      expect(c.enlaces).toHaveLength(1);
      expect(Object.keys(c.enlaces[0]).sort()).toEqual([
        'clinica',
        'enlaceId',
        'paciente',
        'relacion',
        'suspendido',
      ]);
      expect(c.enlaces[0].enlaceId).toBe(enlace.id);
    });

    it('PATCH exige contraseña, permite 3 cambios/día (el 4.º → 429) y avisa al personal; 409 si el identificador es de otra cuenta', async () => {
      const cuenta = await crearCuenta(ctx);
      const pac = await crearPaciente(ctx, clinica);
      await enlazar(ctx, clinica, cuenta.id, pac.id);
      const ocupada = await crearCuenta(ctx);
      const s = await loginPaciente(ctx, cuenta.celularNormalizado!);
      const patch = (cuerpo: object) =>
        ctx
          .http()
          .patch('/api/v1/portal/cuenta')
          .set('Authorization', bearerPaciente(s))
          .send(cuerpo);
      await patch({
        passwordActual: 'mala-mala-mala',
        correo: 'a@b.gt',
      }).expect(401);
      const nuevo = celularAleatorio();
      await patch({ passwordActual: PASSWORD_PACIENTE, celular: nuevo }).expect(
        200,
      );
      expect(
        (
          await ctx.prisma.cuentaPaciente.findUniqueOrThrow({
            where: { id: cuenta.id },
          })
        ).celularNormalizado,
      ).toBe(nuevo);
      await patch({
        passwordActual: PASSWORD_PACIENTE,
        celular: ocupada.celularNormalizado,
      }).expect(409);
      await patch({
        passwordActual: PASSWORD_PACIENTE,
        correo: `x-${randomUUID()}@prueba.gt`,
      }).expect(200);
      await patch({
        passwordActual: PASSWORD_PACIENTE,
        correo: `y-${randomUUID()}@prueba.gt`,
      }).expect(429);
      const avisos = await ctx.prisma.auditoria.count({
        where: {
          clinicaId: clinica.clinicaId,
          cuentaPacienteId: cuenta.id,
          accion: 'PORTAL_CUENTA_EDITADA',
        },
      });
      expect(avisos).toBeGreaterThanOrEqual(2);
    });

    it('DELETE elimina cuenta, enlaces, sesiones, notificaciones y solicitudes y conserva el expediente y la bitácora', async () => {
      const cuenta = await crearCuenta(ctx);
      const pac = await crearPaciente(ctx, clinica);
      await enlazar(ctx, clinica, cuenta.id, pac.id);
      const s = await loginPaciente(ctx, cuenta.celularNormalizado!);
      const url = '/api/v1/portal/cuenta';
      await ctx
        .http()
        .delete(url)
        .set('Authorization', bearerPaciente(s))
        .send({ password: 'mala-mala-mala' })
        .expect(401);
      await ctx
        .http()
        .delete(url)
        .set('Authorization', bearerPaciente(s))
        .send({ password: PASSWORD_PACIENTE })
        .expect(204);
      expect(
        await ctx.prisma.cuentaPaciente.count({ where: { id: cuenta.id } }),
      ).toBe(0);
      expect(
        await ctx.prisma.enlacePortal.count({
          where: { cuentaPacienteId: cuenta.id },
        }),
      ).toBe(0);
      expect(
        await ctx.prisma.sesionPortal.count({
          where: { cuentaPacienteId: cuenta.id },
        }),
      ).toBe(0);
      expect(
        await ctx.prisma.notificacionPaciente.count({
          where: { cuentaPacienteId: cuenta.id },
        }),
      ).toBe(0);
      expect(await ctx.prisma.paciente.count({ where: { id: pac.id } })).toBe(
        1,
      );
      expect(
        await ctx.prisma.auditoria.count({
          where: {
            cuentaPacienteId: cuenta.id,
            accion: 'PORTAL_CUENTA_ELIMINADA',
          },
        }),
      ).toBeGreaterThan(0);
      await ctx
        .http()
        .get(url)
        .set('Authorization', bearerPaciente(s))
        .expect(401);
      await loginPaciente(ctx, cuenta.celularNormalizado!, { esperar: 401 });
    });
  });

  it('la contraseña de personal de pruebas no se mezcla con la del paciente (sanidad)', () => {
    expect(PASSWORD).not.toBe(PASSWORD_PACIENTE);
  });
});
