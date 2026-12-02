import { Rol } from '../src/generated/prisma/enums';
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

interface UsuarioDto {
  id: string;
  correo: string;
  rol: string;
  activo: boolean;
  mfaActivo: boolean;
  version: number;
  debeCambiarPassword: boolean;
  passwordHash?: string;
}

describe('Usuarios y auditoría (e2e)', () => {
  let ctx: Contexto;
  let a: Sembrado;
  let b: Sembrado;
  const pa = prefijoUnico('ua');
  const pb = prefijoUnico('ub');

  beforeAll(async () => {
    ctx = await crearApp();
    a = await sembrarClinica(ctx, pa, {
      doctor: Rol.DOCTOR,
      doctor2: Rol.DOCTOR,
      encargada: Rol.ASISTENTE_ENCARGADA,
      asistente: Rol.ASISTENTE,
      objetivo: Rol.ASISTENTE,
      objetivo2: Rol.ASISTENTE,
    });
    b = await sembrarClinica(ctx, pb, {
      doctor: Rol.DOCTOR,
      asistente: Rol.ASISTENTE,
    });
  });
  afterAll(() => ctx.app.close());

  const get = (s: { accessToken: string }, ruta: string) =>
    ctx
      .http()
      .get(`/api/v1${ruta}`)
      .set('Authorization', bearer(s as never));
  const post = (
    s: { accessToken: string },
    ruta: string,
    cuerpo: object = {},
  ) =>
    ctx
      .http()
      .post(`/api/v1${ruta}`)
      .set('Authorization', bearer(s as never))
      .send(cuerpo);
  const patch = (s: { accessToken: string }, ruta: string, cuerpo: object) =>
    ctx
      .http()
      .patch(`/api/v1${ruta}`)
      .set('Authorization', bearer(s as never))
      .send(cuerpo);
  const filas = (accion: string, entidadId?: string) =>
    ctx.prisma.auditoria.findMany({
      where: { accion, ...(entidadId ? { entidadId } : {}) },
    });

  describe('alta (AU-18, 19, 20)', () => {
    it('el doctor crea un usuario con contraseña temporal que nunca se audita', async () => {
      const doctor = await iniciarSesion(ctx, a.usuarios.doctor);
      const r = await post(doctor, '/usuarios', {
        nombre: '  Laura Gómez ',
        correo: `  ${pa}.NUEVA@Prueba.gt `,
        rol: 'ASISTENTE',
      }).expect(201);
      const { usuario, passwordTemporal } = json<{
        usuario: UsuarioDto;
        passwordTemporal: string;
      }>(r);
      expect(usuario.correo).toBe(`${pa}.nueva@prueba.gt`);
      expect(usuario.debeCambiarPassword).toBe(true);
      expect(usuario.mfaActivo).toBe(false);
      expect(usuario).not.toHaveProperty('passwordHash');
      expect(passwordTemporal).toHaveLength(16);
      const auditadas = await ctx.prisma.auditoria.findMany({
        where: { entidadId: usuario.id },
      });
      expect(auditadas.map((x) => x.accion)).toContain('USUARIO_CREADO');
      expect(JSON.stringify(auditadas)).not.toContain(passwordTemporal);
    });

    it('correo duplicado (incluso en otra clínica) → 409 CORREO_REGISTRADO', async () => {
      const doctor = await iniciarSesion(ctx, a.usuarios.doctor);
      for (const correo of [
        a.usuarios.asistente.correo,
        b.usuarios.asistente.correo,
      ]) {
        const r = await post(doctor, '/usuarios', {
          nombre: 'Dup',
          correo,
          rol: 'ASISTENTE',
        }).expect(409);
        expect(json<{ codigo: string }>(r).codigo).toBe('CORREO_REGISTRADO');
      }
    });

    it('la encargada no puede crear un DOCTOR: 403 y queda auditado', async () => {
      const enc = await iniciarSesion(ctx, a.usuarios.encargada);
      const antes = (await filas('ACCESO_DENEGADO')).length;
      const r = await post(enc, '/usuarios', {
        nombre: 'X',
        correo: `${pa}.malo@prueba.gt`,
        rol: 'DOCTOR',
        colegiado: '1',
      }).expect(403);
      expect(json<{ codigo: string }>(r).codigo).toBe('ROL_NO_PERMITIDO');
      expect((await filas('ACCESO_DENEGADO')).length).toBe(antes + 1);
    });

    it('el asistente no gestiona usuarios (403) y un DOCTOR sin colegiado → 400', async () => {
      const asis = await iniciarSesion(ctx, a.usuarios.asistente);
      await get(asis, '/usuarios').expect(403);
      await post(asis, '/usuarios', {}).expect(403);
      const doctor = await iniciarSesion(ctx, a.usuarios.doctor);
      await post(doctor, '/usuarios', {
        nombre: 'Sin colegiado',
        correo: `${pa}.sc@prueba.gt`,
        rol: 'DOCTOR',
      }).expect(400);
    });

    it('rechaza campos no declarados (whitelist) y roles inexistentes', async () => {
      const doctor = await iniciarSesion(ctx, a.usuarios.doctor);
      await post(doctor, '/usuarios', {
        nombre: 'X',
        correo: `${pa}.w@prueba.gt`,
        rol: 'ASISTENTE',
        passwordHash: 'x',
      }).expect(400);
      await post(doctor, '/usuarios', {
        nombre: 'X',
        correo: `${pa}.w@prueba.gt`,
        rol: 'PACIENTE',
      }).expect(400);
    });
  });

  describe('lectura, aislamiento entre clínicas y visibilidad (AU-24, 35, S4)', () => {
    it('el doctor lista solo su clínica', async () => {
      const doctor = await iniciarSesion(ctx, a.usuarios.doctor);
      const r = json<{ items: UsuarioDto[]; total: number }>(
        await get(doctor, '/usuarios?tamano=100').expect(200),
      );
      const ids = r.items.map((u) => u.id);
      expect(ids).toContain(a.usuarios.asistente.id);
      expect(ids).not.toContain(b.usuarios.doctor.id);
      expect(r.total).toBe(r.items.length);
    });

    it('la encargada ve solo asistentes y su propio perfil (no doctores)', async () => {
      const enc = await iniciarSesion(ctx, a.usuarios.encargada);
      const r = json<{ items: UsuarioDto[] }>(
        await get(enc, '/usuarios?tamano=100').expect(200),
      );
      expect(
        r.items.every(
          (u) => u.rol === 'ASISTENTE' || u.id === a.usuarios.encargada.id,
        ),
      ).toBe(true);
      await get(enc, `/usuarios/${a.usuarios.doctor.id}`).expect(404);
      await get(enc, `/usuarios/${a.usuarios.asistente.id}`).expect(200);
    });

    it('el doctor de A no ve ni modifica usuarios de B (404)', async () => {
      const doctor = await iniciarSesion(ctx, a.usuarios.doctor);
      const idB = b.usuarios.asistente.id;
      await get(doctor, `/usuarios/${idB}`).expect(404);
      await patch(doctor, `/usuarios/${idB}`, {
        nombre: 'Hack',
        version: 1,
      }).expect(404);
      await post(doctor, `/usuarios/${idB}/desactivacion`).expect(404);
      await post(doctor, `/usuarios/${idB}/password-temporal`).expect(404);
      await post(doctor, `/usuarios/${idB}/mfa/restablecimiento`).expect(404);
      await post(doctor, `/usuarios/${idB}/desbloqueo`).expect(404);
      const intacto = await ctx.prisma.usuario.findUniqueOrThrow({
        where: { id: idB },
      });
      expect(intacto.borradoEn).toBeNull();
      expect(intacto.mfaActivo).toBe(true);
    });

    it('/auditoria solo muestra filas de la clínica del doctor (ni otras ni sin clínica)', async () => {
      const docB = await iniciarSesion(ctx, b.usuarios.doctor);
      const docA = await iniciarSesion(ctx, a.usuarios.doctor);
      await ctx
        .http()
        .post('/api/v1/auth/login')
        .set('X-Forwarded-For', ipNueva())
        .send({
          correo: `${pa}.nadie@prueba.gt`,
          password: 'cualquiera-12345',
          cliente: 'WEB',
          dispositivoId: '6f1d0c3e-2b53-4a56-9f3d-1c0f0c0f0c0f',
        })
        .expect(401);
      const r = json<{
        items: { id: string; usuarioId: string | null }[];
        total: number;
      }>(await get(docA, '/auditoria?tamano=100').expect(200));
      const propios = await ctx.prisma.auditoria.findMany({
        where: { id: { in: r.items.map((i) => i.id) } },
      });
      expect(propios.every((f) => f.clinicaId === a.clinicaId)).toBe(true);
      const deB = await ctx.prisma.auditoria.findMany({
        where: { clinicaId: b.clinicaId },
      });
      expect(deB.length).toBeGreaterThan(0);
      expect(r.items.map((i) => i.id)).not.toEqual(
        expect.arrayContaining([deB[0].id]),
      );
      await get(docB, '/auditoria').expect(200);
    });

    it('la bitácora es solo del DOCTOR y admite filtros', async () => {
      const enc = await iniciarSesion(ctx, a.usuarios.encargada);
      await get(enc, '/auditoria').expect(403);
      const doctor = await iniciarSesion(ctx, a.usuarios.doctor);
      const r = json<{
        items: { accion: string; usuarioNombre: string | null }[];
        total: number;
      }>(
        await get(doctor, '/auditoria?accion=LOGIN_EXITOSO&tamano=5').expect(
          200,
        ),
      );
      expect(r.items.length).toBeGreaterThan(0);
      expect(r.items.every((i) => i.accion === 'LOGIN_EXITOSO')).toBe(true);
      expect(r.items[0].usuarioNombre).toBeTruthy();
      const hoy = new Date().toISOString();
      const futuro = json<{ items: unknown[] }>(
        await get(
          doctor,
          `/auditoria?desde=${encodeURIComponent(new Date(Date.now() + 3600_000).toISOString())}`,
        ).expect(200),
      );
      expect(futuro.items).toHaveLength(0);
      await get(doctor, '/auditoria?desde=no-es-fecha').expect(400);
      await get(doctor, '/auditoria?tamano=500').expect(400);
      await get(
        doctor,
        `/auditoria?usuarioId=${a.usuarios.doctor.id}&hasta=${encodeURIComponent(hoy)}`,
      ).expect(200);
    });
  });

  describe('autodesactivación, rol propio y último doctor (AU-21, 22, 23)', () => {
    it('nadie se desactiva a sí mismo ni cambia su propio rol', async () => {
      const doctor = await iniciarSesion(ctx, a.usuarios.doctor);
      await post(
        doctor,
        `/usuarios/${a.usuarios.doctor.id}/desactivacion`,
      ).expect(403);
      const yo = json<UsuarioDto>(
        await get(doctor, `/usuarios/${a.usuarios.doctor.id}`).expect(200),
      );
      await patch(doctor, `/usuarios/${a.usuarios.doctor.id}`, {
        rol: 'ASISTENTE',
        version: yo.version,
      }).expect(403);
      await post(
        doctor,
        `/usuarios/${a.usuarios.doctor.id}/password-temporal`,
      ).expect(403);
      await post(
        doctor,
        `/usuarios/${a.usuarios.doctor.id}/mfa/restablecimiento`,
      ).expect(403);
    });

    it('desactivar revoca el token de acceso vigente al instante y reactivar lo permite de nuevo', async () => {
      const doctor = await iniciarSesion(ctx, a.usuarios.doctor);
      const victima = await iniciarSesion(ctx, a.usuarios.objetivo);
      await get(victima, '/usuarios/me').expect(200);
      const r = json<UsuarioDto>(
        await post(
          doctor,
          `/usuarios/${a.usuarios.objetivo.id}/desactivacion`,
        ).expect(200),
      );
      expect(r.activo).toBe(false);
      await get(victima, '/usuarios/me').expect(401);
      await ctx
        .http()
        .post('/api/v1/auth/login')
        .set('X-Forwarded-For', ipNueva())
        .send({
          correo: a.usuarios.objetivo.correo,
          password: PASSWORD,
          cliente: 'WEB',
          dispositivoId: '6f1d0c3e-2b53-4a56-9f3d-1c0f0c0f0c0f',
        })
        .expect(401);
      const lista = json<{ items: UsuarioDto[] }>(
        await get(doctor, '/usuarios?tamano=100').expect(200),
      );
      expect(lista.items.map((u) => u.id)).not.toContain(
        a.usuarios.objetivo.id,
      );
      const conInactivos = json<{ items: UsuarioDto[] }>(
        await get(doctor, '/usuarios?tamano=100&incluirInactivos=true').expect(
          200,
        ),
      );
      expect(conInactivos.items.map((u) => u.id)).toContain(
        a.usuarios.objetivo.id,
      );
      await post(
        doctor,
        `/usuarios/${a.usuarios.objetivo.id}/reactivacion`,
      ).expect(200);
      await iniciarSesion(ctx, a.usuarios.objetivo);
      expect(
        (await filas('USUARIO_DESACTIVADO', a.usuarios.objetivo.id)).length,
      ).toBe(1);
      expect(
        (await filas('USUARIO_REACTIVADO', a.usuarios.objetivo.id)).length,
      ).toBe(1);
    });

    it('dos doctores que se desactivan a la vez nunca dejan la clínica sin doctor activo', async () => {
      const x = await sembrarClinica(ctx, prefijoUnico('uc'), {
        d1: Rol.DOCTOR,
        d2: Rol.DOCTOR,
      });
      const s1 = await iniciarSesion(ctx, x.usuarios.d1);
      const s2 = await iniciarSesion(ctx, x.usuarios.d2);
      const [r1, r2] = await Promise.all([
        post(s1, `/usuarios/${x.usuarios.d2.id}/desactivacion`),
        post(s2, `/usuarios/${x.usuarios.d1.id}/desactivacion`),
      ]);
      // Exactamente uno gana; el otro recibe 409 (último gestor) o 401 si su sesión
      // ya fue revocada por el ganador antes de autenticarse.
      const estados = [r1.status, r2.status];
      expect(estados.filter((e) => e === 200)).toHaveLength(1);
      expect(estados.filter((e) => e === 409 || e === 401)).toHaveLength(1);
      const activos = await ctx.prisma.usuario.findMany({
        where: { clinicaId: x.clinicaId, rol: 'DOCTOR', borradoEn: null },
      });
      expect(activos).toHaveLength(1);
      // El que ganó desactivó al otro: el sobreviviente es quien hizo la petición exitosa.
      const ganador = r1.status === 200 ? x.usuarios.d1 : x.usuarios.d2;
      expect(activos[0].id).toBe(ganador.id);
    });

    it('dos doctores que se degradan a la vez: queda al menos un doctor activo', async () => {
      const x = await sembrarClinica(ctx, prefijoUnico('ud'), {
        d1: Rol.DOCTOR,
        d2: Rol.DOCTOR,
      });
      const s1 = await iniciarSesion(ctx, x.usuarios.d1);
      const s2 = await iniciarSesion(ctx, x.usuarios.d2);
      const [r1, r2] = await Promise.all([
        patch(s1, `/usuarios/${x.usuarios.d2.id}`, {
          rol: 'ASISTENTE',
          version: 1,
        }),
        patch(s2, `/usuarios/${x.usuarios.d1.id}`, {
          rol: 'ASISTENTE',
          version: 1,
        }),
      ]);
      const estados = [r1.status, r2.status];
      expect(estados.filter((e) => e === 200)).toHaveLength(1);
      expect(estados.filter((e) => e === 409 || e === 401)).toHaveLength(1);
      const doctores = await ctx.prisma.usuario.count({
        where: { clinicaId: x.clinicaId, rol: 'DOCTOR', borradoEn: null },
      });
      expect(doctores).toBe(1);
    });
  });

  describe('edición y rol (S5, AU-23)', () => {
    it('cambio de rol revoca las sesiones del afectado y se audita', async () => {
      const doctor = await iniciarSesion(ctx, a.usuarios.doctor);
      const sesionObjetivo = await iniciarSesion(ctx, a.usuarios.objetivo2);
      const actual = json<UsuarioDto>(
        await get(doctor, `/usuarios/${a.usuarios.objetivo2.id}`).expect(200),
      );
      const r = json<UsuarioDto>(
        await patch(doctor, `/usuarios/${a.usuarios.objetivo2.id}`, {
          rol: 'ASISTENTE_ENCARGADA',
          nombre: 'Nombre Corregido',
          version: actual.version,
        }).expect(200),
      );
      expect(r.rol).toBe('ASISTENTE_ENCARGADA');
      expect(r.version).toBe(actual.version + 1);
      await get(sesionObjetivo, '/usuarios/me').expect(401);
      expect(
        (await filas('USUARIO_ROL_CAMBIADO', a.usuarios.objetivo2.id)).length,
      ).toBe(1);
    });

    it('versión desfasada → 409 VERSION', async () => {
      const doctor = await iniciarSesion(ctx, a.usuarios.doctor);
      const r = await patch(doctor, `/usuarios/${a.usuarios.asistente.id}`, {
        nombre: 'Otro',
        version: 999,
      }).expect(409);
      expect(json<{ codigo: string }>(r).codigo).toBe('VERSION');
    });

    it('la encargada no puede editar a un doctor ni ascender a un asistente a DOCTOR', async () => {
      const enc = await iniciarSesion(ctx, a.usuarios.encargada);
      await patch(enc, `/usuarios/${a.usuarios.doctor2.id}`, {
        nombre: 'X',
        version: 1,
      }).expect(403);
      const as = json<UsuarioDto>(
        await get(enc, `/usuarios/${a.usuarios.asistente.id}`).expect(200),
      );
      await patch(enc, `/usuarios/${a.usuarios.asistente.id}`, {
        rol: 'DOCTOR',
        version: as.version,
      }).expect(403);
    });

    it('correo repetido al editar → 409', async () => {
      const doctor = await iniciarSesion(ctx, a.usuarios.doctor);
      const as = json<UsuarioDto>(
        await get(doctor, `/usuarios/${a.usuarios.asistente.id}`).expect(200),
      );
      const r = await patch(doctor, `/usuarios/${a.usuarios.asistente.id}`, {
        correo: b.usuarios.doctor.correo,
        version: as.version,
      }).expect(409);
      expect(json<{ codigo: string }>(r).codigo).toBe('CORREO_REGISTRADO');
    });
  });

  describe('mis datos (AU-25)', () => {
    it('edita solo el nombre; no admite rol ni otros campos (400)', async () => {
      const s = await iniciarSesion(ctx, a.usuarios.asistente);
      const yo = json<UsuarioDto>(await get(s, '/usuarios/me').expect(200));
      await patch(s, '/usuarios/me', {
        nombre: 'Nuevo Nombre',
        rol: 'DOCTOR',
        version: yo.version,
      }).expect(400);
      await patch(s, '/usuarios/me', {
        nombre: 'X',
        correo: 'a@b.gt',
        version: yo.version,
      }).expect(400);
      const r = json<UsuarioDto & { nombre: string }>(
        await patch(s, '/usuarios/me', {
          nombre: 'Nuevo Nombre',
          version: yo.version,
        }).expect(200),
      );
      expect(r.nombre).toBe('Nuevo Nombre');
      expect(r.rol).toBe('ASISTENTE');
      await patch(s, '/usuarios/me', {
        nombre: 'Otra vez',
        version: yo.version,
      }).expect(409);
    });
  });

  describe('contraseña temporal, MFA y desbloqueo asistidos (AU-10, 16, 29)', () => {
    it('contraseña temporal: revoca sesiones, obliga a cambiarla y solo permite el cambio', async () => {
      const doctor = await iniciarSesion(ctx, a.usuarios.doctor);
      const victima = await iniciarSesion(ctx, a.usuarios.asistente);
      const { passwordTemporal } = json<{ passwordTemporal: string }>(
        await post(
          doctor,
          `/usuarios/${a.usuarios.asistente.id}/password-temporal`,
        ).expect(200),
      );
      expect(passwordTemporal).toHaveLength(16);
      await get(victima, '/usuarios/me').expect(401);
      const ip = ipNueva();
      const l = await ctx
        .http()
        .post('/api/v1/auth/login')
        .set('X-Forwarded-For', ip)
        .send({
          correo: a.usuarios.asistente.correo,
          password: passwordTemporal,
          cliente: 'WEB',
          dispositivoId: '6f1d0c3e-2b53-4a56-9f3d-1c0f0c0f0c0f',
        })
        .expect(200);
      expect(json<{ siguientePaso: string }>(l).siguientePaso).toBe(
        'VERIFICAR',
      );
      const s = await (async () => {
        await ctx.prisma.usuario.update({
          where: { id: a.usuarios.asistente.id },
          data: { mfaUltimoPaso: null },
        });
        const v = await ctx
          .http()
          .post('/api/v1/auth/mfa/verificacion')
          .set('X-Forwarded-For', ip)
          .send({
            mfaToken: json<{ mfaToken: string }>(l).mfaToken,
            codigo: codigoTotp(a.usuarios.asistente.secreto),
          })
          .expect(200);
        return { accessToken: json<{ accessToken: string }>(v).accessToken };
      })();
      await get(s, '/auth/sesiones').expect(403);
      await post(s, '/auth/password', {
        actual: passwordTemporal,
        nueva: PASSWORD,
      }).expect(204);
      await get(s, '/auth/sesiones').expect(200);
      expect(
        (await filas('PASSWORD_TEMPORAL_ASIGNADA', a.usuarios.asistente.id))
          .length,
      ).toBe(1);
      const todo = await ctx.prisma.auditoria.findMany({
        where: { entidadId: a.usuarios.asistente.id },
      });
      expect(JSON.stringify(todo)).not.toContain(passwordTemporal);
    });

    it('restablecer el MFA: el siguiente login va a CONFIGURAR y se revocan las sesiones', async () => {
      const doctor = await iniciarSesion(ctx, a.usuarios.doctor);
      const victima = await iniciarSesion(ctx, a.usuarios.encargada);
      await post(
        doctor,
        `/usuarios/${a.usuarios.encargada.id}/mfa/restablecimiento`,
      ).expect(204);
      await get(victima, '/usuarios/me').expect(401);
      const u = await ctx.prisma.usuario.findUniqueOrThrow({
        where: { id: a.usuarios.encargada.id },
      });
      expect(u.mfaActivo).toBe(false);
      expect(u.mfaSecretoCifrado).toBeNull();
      const l = await ctx
        .http()
        .post('/api/v1/auth/login')
        .set('X-Forwarded-For', ipNueva())
        .send({
          correo: a.usuarios.encargada.correo,
          password: PASSWORD,
          cliente: 'WEB',
          dispositivoId: '6f1d0c3e-2b53-4a56-9f3d-1c0f0c0f0c0f',
        })
        .expect(200);
      expect(json<{ siguientePaso: string }>(l).siguientePaso).toBe(
        'CONFIGURAR',
      );
      expect(
        (await filas('MFA_RESTABLECIDO', a.usuarios.encargada.id)).length,
      ).toBe(1);
    });

    it('la encargada solo restablece/desbloquea asistentes, no doctores (403 auditado)', async () => {
      const x = await sembrarClinica(ctx, prefijoUnico('ue'), {
        d: Rol.DOCTOR,
        e: Rol.ASISTENTE_ENCARGADA,
        s: Rol.ASISTENTE,
      });
      const enc = await iniciarSesion(ctx, x.usuarios.e);
      await post(enc, `/usuarios/${x.usuarios.d.id}/desbloqueo`).expect(403);
      await post(
        enc,
        `/usuarios/${x.usuarios.d.id}/mfa/restablecimiento`,
      ).expect(403);
      await post(enc, `/usuarios/${x.usuarios.s.id}/desbloqueo`).expect(204);
    });
  });

  describe('bitácora inmutable (AU-32)', () => {
    it('UPDATE, DELETE y TRUNCATE directos sobre auditoria fallan en la base', async () => {
      await expect(
        ctx.prisma.$executeRaw`UPDATE auditoria SET accion = 'X'`,
      ).rejects.toThrow();
      await expect(
        ctx.prisma.$executeRaw`DELETE FROM auditoria`,
      ).rejects.toThrow();
      await expect(
        ctx.prisma.$executeRawUnsafe('TRUNCATE TABLE auditoria'),
      ).rejects.toThrow();
    });

    it('no existe ninguna ruta de escritura sobre /auditoria', async () => {
      const doctor = await iniciarSesion(ctx, a.usuarios.doctor);
      for (const m of ['post', 'put', 'patch', 'delete'] as const) {
        const r = await ctx
          .http()
          [m]('/api/v1/auditoria')
          .set('Authorization', bearer(doctor))
          .send({});
        expect(r.status).toBe(404);
      }
    });

    it('ningún evento de la clínica contiene claves sensibles', async () => {
      const todo = await ctx.prisma.auditoria.findMany({
        where: { clinicaId: a.clinicaId },
      });
      const texto = JSON.stringify(todo.map((f) => f.cambio)).toLowerCase();
      for (const prohibido of [
        'password',
        'hash',
        'token',
        'codigo',
        'secreto',
      ]) {
        expect(texto).not.toContain(`"${prohibido}`);
      }
    });
  });
});
