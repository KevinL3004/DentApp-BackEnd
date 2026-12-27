import { randomUUID } from 'node:crypto';
import { HttpException } from '@nestjs/common';
import { ContextoPortalService } from '../src/modules/portal/contexto-portal.service';
import {
  bearer,
  Contexto,
  crearApp,
  ipNueva,
  iniciarSesion,
  json,
  Sesion,
} from './helpers/app';
import {
  bearerPaciente,
  celularAleatorio,
  ClinicaPortal,
  crearCuenta,
  crearPaciente,
  datosRegistro,
  dpiAleatorio,
  enlazar,
  loginPaciente,
  PASSWORD_PACIENTE,
  sembrarClinicaPortal,
} from './helpers/portal';

describe('Portal: gestión del personal y contexto (e2e)', () => {
  let ctx: Contexto;
  let clinica: ClinicaPortal;
  let doctor: Sesion;
  let encargada: Sesion;
  let asistente: Sesion;

  beforeAll(async () => {
    ctx = await crearApp();
    clinica = await sembrarClinicaPortal(ctx, 'adm');
    doctor = await iniciarSesion(ctx, clinica.usuarios.doctor);
    encargada = await iniciarSesion(ctx, clinica.usuarios.encargada);
    asistente = await iniciarSesion(ctx, clinica.usuarios.asistente);
  });
  afterAll(async () => {
    await ctx.app.close();
  });

  const admin = (s: Sesion) => ({
    get: (r: string) =>
      ctx
        .http()
        .get(`/api/v1/admin-portal${r}`)
        .set('Authorization', bearer(s))
        .set('X-Forwarded-For', ipNueva()),
    post: (r: string, c: object = {}) =>
      ctx
        .http()
        .post(`/api/v1/admin-portal${r}`)
        .set('Authorization', bearer(s))
        .set('X-Forwarded-For', ipNueva())
        .send(c),
  });

  async function solicitud(extra: Record<string, unknown>, cl = clinica) {
    const datos = datosRegistro(cl.slug, extra);
    await ctx
      .http()
      .post('/api/v1/portal/registro')
      .set('X-Forwarded-For', ipNueva())
      .send(datos)
      .expect(202);
    return ctx.prisma.solicitudPortal.findFirstOrThrow({
      where: { clinicaId: cl.clinicaId, celular: datos.celular as string },
    });
  }

  describe('aprobar y denegar', () => {
    it('bandeja visible para toda la plantilla; ASISTENTE no aprueba ni deniega (403)', async () => {
      const dpi = dpiAleatorio();
      const s = await solicitud({ dpi });
      await admin(asistente).get('/solicitudes').expect(200);
      await admin(asistente)
        .post(`/solicitudes/${s.id}/aprobar`, {
          versionEsperada: s.version,
          pacienteId: randomUUID(),
          metodoVerificacion: 'PRESENCIAL_DPI',
        })
        .expect(403);
      await admin(asistente)
        .post(`/solicitudes/${s.id}/denegar`, {
          versionEsperada: s.version,
          motivo: 'x',
        })
        .expect(403);
    });

    it('lista declarado vs ficha con sugerencia por DPI y solo dpiFinal', async () => {
      const dpi = dpiAleatorio();
      const pac = await crearPaciente(ctx, clinica, {
        dpi,
        fechaNacimiento: '1992-03-04',
      });
      const s = await solicitud({ dpi });
      const r = await admin(doctor).get('/solicitudes').expect(200);
      const item = json<
        Array<{
          id: string;
          declarado: { dpiFinal: string };
          sugerencias: Array<Record<string, unknown>>;
        }>
      >(r).find((x) => x.id === s.id)!;
      expect(item.declarado.dpiFinal).toBe(dpi.slice(-4));
      expect(JSON.stringify(item)).not.toContain(dpi);
      expect(item.sugerencias[0]).toMatchObject({
        pacienteId: pac.id,
        coincidePor: 'DPI',
        coincideFechaNacimiento: true,
      });
      expect(r.headers['cache-control']).toBe('no-store');
    });

    it('enlaza solo con DPI y fecha coincidentes (422 IDENTIDAD_NO_COINCIDE) y deja la cuenta enlazada', async () => {
      const dpi = dpiAleatorio();
      const pac = await crearPaciente(ctx, clinica, {
        dpi,
        fechaNacimiento: '1992-03-04',
      });
      const otroDpi = await crearPaciente(ctx, clinica, {
        dpi: dpiAleatorio(),
        fechaNacimiento: '1992-03-04',
      });
      const s = await solicitud({ dpi });
      const aprobar = (cuerpo: object) =>
        admin(encargada).post(`/solicitudes/${s.id}/aprobar`, {
          versionEsperada: s.version,
          metodoVerificacion: 'LLAMADA_NUMERO_FICHA',
          ...cuerpo,
        });
      // DPI distinto (aunque el celular fuera igual, nunca basta).
      const a = await aprobar({ pacienteId: otroDpi.id });
      expect(a.status).toBe(422);
      expect(json<{ codigo: string }>(a).codigo).toBe('IDENTIDAD_NO_COINCIDE');
      // Fecha de nacimiento distinta.
      await ctx.prisma.paciente.update({
        where: { id: pac.id },
        data: { fechaNacimiento: new Date('1991-01-01') },
      });
      expect((await aprobar({ pacienteId: pac.id })).status).toBe(422);
      await ctx.prisma.paciente.update({
        where: { id: pac.id },
        data: { fechaNacimiento: new Date('1992-03-04') },
      });
      // Versión vieja.
      expect(
        (
          await admin(encargada).post(`/solicitudes/${s.id}/aprobar`, {
            versionEsperada: s.version + 5,
            pacienteId: pac.id,
            metodoVerificacion: 'LLAMADA_NUMERO_FICHA',
          })
        ).status,
      ).toBe(409);
      const ok = await aprobar({ pacienteId: pac.id });
      expect(ok.status).toBe(200);
      const enlace = await ctx.prisma.enlacePortal.findFirstOrThrow({
        where: { pacienteId: pac.id },
      });
      expect(enlace).toMatchObject({
        relacion: 'TITULAR',
        metodoVerificacion: 'LLAMADA_NUMERO_FICHA',
        aprobadoPorId: clinica.usuarios.encargada.id,
        revocadoEn: null,
      });
      expect(
        await ctx.prisma.notificacionPaciente.count({
          where: {
            cuentaPacienteId: enlace.cuentaPacienteId,
            tipo: 'SOLICITUD_APROBADA',
          },
        }),
      ).toBe(1);
      expect((await aprobar({ pacienteId: pac.id })).status).toBe(409); // SOLICITUD_RESUELTA
    });

    it('ficha sin DPI solo con PRESENCIAL_DPI y dpiFicha que coincida; paciente con titular → 409 PACIENTE_YA_ENLAZADO', async () => {
      const dpi = dpiAleatorio();
      const pac = await crearPaciente(ctx, clinica, {
        fechaNacimiento: '1992-03-04',
      });
      const s = await solicitud({ dpi });
      const base = { versionEsperada: s.version, pacienteId: pac.id };
      expect(
        (
          await admin(doctor).post(`/solicitudes/${s.id}/aprobar`, {
            ...base,
            metodoVerificacion: 'LLAMADA_NUMERO_FICHA',
          })
        ).status,
      ).toBe(422);
      expect(
        (
          await admin(doctor).post(`/solicitudes/${s.id}/aprobar`, {
            ...base,
            metodoVerificacion: 'PRESENCIAL_DPI',
            dpiFicha: dpiAleatorio(),
          })
        ).status,
      ).toBe(422);
      await admin(doctor)
        .post(`/solicitudes/${s.id}/aprobar`, {
          ...base,
          metodoVerificacion: 'PRESENCIAL_DPI',
          dpiFicha: dpi,
        })
        .expect(200);
      expect(
        (await ctx.prisma.paciente.findUniqueOrThrow({ where: { id: pac.id } }))
          .dpiFinal,
      ).toBe(dpi.slice(-4));
      // Otra persona con los mismos datos de la ficha.
      const s2 = await solicitud({ dpi });
      const r = await admin(doctor).post(`/solicitudes/${s2.id}/aprobar`, {
        versionEsperada: s2.version,
        pacienteId: pac.id,
        metodoVerificacion: 'LLAMADA_NUMERO_FICHA',
      });
      expect(r.status).toBe(409);
      expect(json<{ codigo: string }>(r).codigo).toBe('PACIENTE_YA_ENLAZADO');
    });

    it('crearPaciente crea la ficha y el enlace; una solicitud con identificador en uso no se puede aprobar (422)', async () => {
      const s = await solicitud({ dpi: dpiAleatorio() });
      const r = await admin(doctor)
        .post(`/solicitudes/${s.id}/aprobar`, {
          versionEsperada: s.version,
          crearPaciente: { origenId: clinica.origenId },
          metodoVerificacion: 'PRESENCIAL_DPI',
        })
        .expect(200);
      const { pacienteId } = json<{ pacienteId: string }>(r);
      expect(
        await ctx.prisma.paciente.count({
          where: { id: pacienteId, clinicaId: clinica.clinicaId },
        }),
      ).toBe(1);

      const cuenta = await crearCuenta(ctx);
      const enUso = await solicitud({ celular: cuenta.celularNormalizado });
      expect(enUso.identificadorEnUso).toBe(true);
      const r2 = await admin(doctor).post(`/solicitudes/${enUso.id}/aprobar`, {
        versionEsperada: enUso.version,
        crearPaciente: { origenId: clinica.origenId },
        metodoVerificacion: 'PRESENCIAL_DPI',
      });
      expect(r2.status).toBe(422);
      expect(json<{ codigo: string }>(r2).codigo).toBe('CUENTA_NO_DISPONIBLE');
    });

    it('denegar: motivo interno (ni a la bitácora ni al paciente), notificación neutra y solicitud de otra clínica → 404', async () => {
      const s = await solicitud({});
      const otra = await sembrarClinicaPortal(ctx, 'ot');
      const sesOtra = await iniciarSesion(ctx, otra.usuarios.doctor);
      await admin(sesOtra)
        .post(`/solicitudes/${s.id}/denegar`, {
          versionEsperada: s.version,
          motivo: 'x',
        })
        .expect(404);
      await admin(doctor)
        .post(`/solicitudes/${s.id}/denegar`, {
          versionEsperada: s.version,
          motivo: 'MOTIVO-INTERNO-SECRETO',
        })
        .expect(204);
      const bit = await ctx.prisma.auditoria.findMany({
        where: { entidadId: s.id },
      });
      expect(JSON.stringify(bit)).not.toContain('MOTIVO-INTERNO-SECRETO');
      const cuenta = await ctx.prisma.cuentaPaciente.findFirstOrThrow({
        where: { celularNormalizado: s.celular },
      });
      const ses = await loginPaciente(ctx, s.celular!, {
        password: 'caballo-azul-reloj-nube',
      });
      const c = await ctx
        .http()
        .get('/api/v1/portal/cuenta')
        .set('Authorization', bearerPaciente(ses))
        .expect(200);
      expect(JSON.stringify(c.body)).not.toContain('MOTIVO-INTERNO-SECRETO');
      expect(
        json<{ solicitudes: Array<{ estado: string }> }>(c).solicitudes[0]
          .estado,
      ).toBe('DENEGADA');
      expect(
        await ctx.prisma.notificacionPaciente.count({
          where: { cuentaPacienteId: cuenta.id, tipo: 'SOLICITUD_DENEGADA' },
        }),
      ).toBe(1);
    });
  });

  describe('enlaces', () => {
    it('revocar corta el acceso (contextoPortal 404), tutor revocado no lista al menor; reactivar solo suspendidos', async () => {
      const cuenta = await crearCuenta(ctx);
      const pac = await crearPaciente(ctx, clinica);
      const enlace = await enlazar(ctx, clinica, cuenta.id, pac.id);
      const contexto = ctx.app.get(ContextoPortalService);
      await expect(
        contexto.contextoPortal({ id: cuenta.id }, enlace.id),
      ).resolves.toMatchObject({
        clinicaId: clinica.clinicaId,
        pacienteId: pac.id,
      });
      await admin(asistente)
        .post(`/enlaces/${enlace.id}/revocar`, { motivo: 'PERSONAL' })
        .expect(403);
      await admin(doctor)
        .post(`/enlaces/${enlace.id}/revocar`, { motivo: 'TUTOR_REVOCADO' })
        .expect(422);
      await admin(doctor)
        .post(`/enlaces/${enlace.id}/revocar`, { motivo: 'PERSONAL' })
        .expect(204);
      await expect(
        contexto.contextoPortal({ id: cuenta.id }, enlace.id),
      ).rejects.toMatchObject({ status: 404 });
      const accesos = await admin(doctor)
        .get(`/pacientes/${pac.id}/accesos`)
        .expect(200);
      expect(json<unknown[]>(accesos)).toHaveLength(0);
      const r = await admin(doctor).post(`/enlaces/${enlace.id}/reactivar`, {
        metodoVerificacion: 'PRESENCIAL_DPI',
      });
      expect(r.status).toBe(409);
    });

    it('accesos: cuenta lleva solo { id, nombres, celularParcial }; cuentas de otra clínica no aparecen; paciente ajeno → 404 uniforme', async () => {
      const otra = await sembrarClinicaPortal(ctx, 'acc');
      const propia = await crearCuenta(ctx);
      const ajena = await crearCuenta(ctx);
      const pac = await crearPaciente(ctx, clinica);
      const pacOtra = await crearPaciente(ctx, otra);
      const enlace = await enlazar(ctx, clinica, propia.id, pac.id);
      // la cuenta propia también tiene acceso en la otra clínica, y la ajena solo allí
      await enlazar(ctx, otra, propia.id, pacOtra.id);
      await enlazar(ctx, otra, ajena.id, pacOtra.id, 'TUTOR');

      const r = await admin(asistente)
        .get(`/pacientes/${pac.id}/accesos`)
        .expect(200);
      const lista = json<
        {
          enlaceId: string;
          cuenta: Record<string, unknown>;
        }[]
      >(r);
      expect(lista).toHaveLength(1);
      expect(lista[0].enlaceId).toBe(enlace.id);
      expect(Object.keys(lista[0].cuenta).sort()).toEqual([
        'celularParcial',
        'id',
        'nombres',
      ]);
      expect(lista[0].cuenta.id).toBe(propia.id);
      expect(JSON.stringify(lista)).not.toContain(ajena.id);

      const ajeno = await admin(doctor)
        .get(`/pacientes/${pacOtra.id}/accesos`)
        .expect(404);
      const inexistente = await admin(doctor)
        .get(`/pacientes/${randomUUID()}/accesos`)
        .expect(404);
      expect(ajeno.body).toEqual(inexistente.body);
    });

    it('IDOR: enlace de otra cuenta, inexistente, tutor de un menor ya adulto, clínica con portal inactivo → mismo 404', async () => {
      const contexto = ctx.app.get(ContextoPortalService);
      const a = await crearCuenta(ctx);
      const b = await crearCuenta(ctx);
      const pac = await crearPaciente(ctx, clinica);
      const enlaceA = await enlazar(ctx, clinica, a.id, pac.id);
      const e1 = await contexto
        .contextoPortal({ id: b.id }, enlaceA.id)
        .catch((e: unknown) => e as HttpException);
      const e2 = await contexto
        .contextoPortal({ id: a.id }, randomUUID())
        .catch((e: unknown) => e as HttpException);
      expect((e1 as HttpException).getStatus()).toBe(404);
      expect((e1 as HttpException).getResponse()).toEqual(
        (e2 as HttpException).getResponse(),
      );

      const adulto = await crearPaciente(ctx, clinica, {
        fechaNacimiento: '2000-01-01',
      });
      const tutor = await enlazar(ctx, clinica, b.id, adulto.id, 'TUTOR');
      await expect(
        contexto.contextoPortal({ id: b.id }, tutor.id),
      ).rejects.toMatchObject({ status: 404 });
      const menor = await crearPaciente(ctx, clinica, {
        fechaNacimiento: '2018-01-01',
      });
      const tutor2 = await enlazar(ctx, clinica, b.id, menor.id, 'TUTOR');
      await expect(
        contexto.contextoPortal({ id: b.id }, tutor2.id),
      ).resolves.toMatchObject({ relacion: 'TUTOR' });

      await ctx.prisma.clinica.update({
        where: { id: clinica.clinicaId },
        data: { portalActivo: false },
      });
      await expect(
        contexto.contextoPortal({ id: a.id }, enlaceA.id),
      ).rejects.toMatchObject({ status: 404 });
      await ctx.prisma.clinica.update({
        where: { id: clinica.clinicaId },
        data: { portalActivo: true },
      });
    });
  });

  describe('contraseña temporal', () => {
    it('solo DOCTOR/ENCARGADA, CSPRNG de 14, revoca sesiones, suspende otras clínicas y limita la cuenta a cambiar la contraseña', async () => {
      const otra = await sembrarClinicaPortal(ctx, 'ota');
      const sesOtra = await iniciarSesion(ctx, otra.usuarios.doctor);
      const cuenta = await crearCuenta(ctx);
      const pac = await crearPaciente(ctx, clinica);
      const pacOtra = await crearPaciente(ctx, otra);
      await enlazar(ctx, clinica, cuenta.id, pac.id);
      const enlaceOtra = await enlazar(ctx, otra, cuenta.id, pacOtra.id);
      const previa = await loginPaciente(ctx, cuenta.celularNormalizado!);

      await admin(asistente)
        .post(`/cuentas/${cuenta.id}/password-temporal`, {
          metodoVerificacion: 'PRESENCIAL_DPI',
        })
        .expect(403);
      await admin(doctor)
        .post(`/cuentas/${randomUUID()}/password-temporal`, {
          metodoVerificacion: 'PRESENCIAL_DPI',
        })
        .expect(404);
      const r = await admin(encargada)
        .post(`/cuentas/${cuenta.id}/password-temporal`, {
          metodoVerificacion: 'PRESENCIAL_DPI',
        })
        .expect(200);
      expect(r.headers['cache-control']).toBe('no-store');
      const { passwordTemporal } = json<{
        passwordTemporal: string;
        expiraEn: string;
      }>(r);
      expect(passwordTemporal).toMatch(/^[A-HJ-NP-Za-km-z2-9]{14}$/);
      expect(
        JSON.stringify(
          await ctx.prisma.auditoria.findMany({
            where: { cuentaPacienteId: cuenta.id },
          }),
        ),
      ).not.toContain(passwordTemporal);

      await ctx
        .http()
        .get('/api/v1/portal/cuenta')
        .set('Authorization', bearerPaciente(previa))
        .expect(401);
      expect(
        (
          await ctx.prisma.enlacePortal.findUniqueOrThrow({
            where: { id: enlaceOtra.id },
          })
        ).revocadoMotivo,
      ).toBe('SUSPENDIDO_RESTABLECIMIENTO');

      const temp = await loginPaciente(ctx, cuenta.celularNormalizado!, {
        password: passwordTemporal,
      });
      expect(temp.cuerpo.debeCambiarPassword).toBe(true);
      for (const [metodo, ruta] of [
        ['get', '/portal/cuenta'],
        ['patch', '/portal/cuenta'],
        ['get', '/portal/auth/sesiones'],
      ] as const) {
        const x = await ctx
          .http()
          [metodo](`/api/v1${ruta}`)
          .set('Authorization', bearerPaciente(temp))
          .send({});
        expect([ruta, x.status, json<{ codigo: string }>(x).codigo]).toEqual([
          ruta,
          403,
          'CAMBIO_PASSWORD_REQUERIDO',
        ]);
      }
      // Reactivar mientras la contraseña es temporal → 409 CAMBIO_PASSWORD_PENDIENTE.
      const bloqueado = await admin(doctor).post(
        `/enlaces/${enlaceOtra.id}/reactivar`,
        { metodoVerificacion: 'PRESENCIAL_DPI' },
      );
      expect(bloqueado.status).toBe(404); // el enlace es de otra clínica
      const bloqOtra = await admin(sesOtra).post(
        `/enlaces/${enlaceOtra.id}/reactivar`,
        { metodoVerificacion: 'LLAMADA_NUMERO_FICHA' },
      );
      expect(bloqOtra.status).toBe(409);
      expect(json<{ codigo: string }>(bloqOtra).codigo).toBe(
        'CAMBIO_PASSWORD_PENDIENTE',
      );

      await ctx
        .http()
        .post('/api/v1/portal/auth/password')
        .set('Authorization', bearerPaciente(temp))
        .send({
          passwordActual: passwordTemporal,
          passwordNueva: 'nueva-clave-segura-88',
        })
        .expect(204);
      await admin(sesOtra)
        .post(`/enlaces/${enlaceOtra.id}/reactivar`, {
          metodoVerificacion: 'LLAMADA_NUMERO_FICHA',
        })
        .expect(204);
      const nueva = await loginPaciente(ctx, cuenta.celularNormalizado!, {
        password: 'nueva-clave-segura-88',
      });
      await ctx
        .http()
        .get('/api/v1/portal/cuenta')
        .set('Authorization', bearerPaciente(nueva))
        .expect(200);
    });

    it('permite corregir el celular (409 si no está disponible) y avisa del cambio', async () => {
      const cuenta = await crearCuenta(ctx);
      const ocupada = await crearCuenta(ctx);
      await enlazar(
        ctx,
        clinica,
        cuenta.id,
        (await crearPaciente(ctx, clinica)).id,
      );
      await admin(doctor)
        .post(`/cuentas/${cuenta.id}/password-temporal`, {
          metodoVerificacion: 'PRESENCIAL_DPI',
          celular: ocupada.celularNormalizado,
        })
        .expect(409);
      const nuevo = celularAleatorio();
      await admin(doctor)
        .post(`/cuentas/${cuenta.id}/password-temporal`, {
          metodoVerificacion: 'PRESENCIAL_DPI',
          celular: nuevo,
        })
        .expect(200);
      expect(
        (
          await ctx.prisma.cuentaPaciente.findUniqueOrThrow({
            where: { id: cuenta.id },
          })
        ).celularNormalizado,
      ).toBe(nuevo);
    });

    it('la 6.ª acción sensible en una hora → 429 y queda PORTAL_ACTIVIDAD_LIMITADA', async () => {
      const aislada = await sembrarClinicaPortal(ctx, 'lim');
      const d = await iniciarSesion(ctx, aislada.usuarios.doctor);
      const cuentas = [];
      for (let i = 0; i < 6; i++) {
        const c = await crearCuenta(ctx);
        await enlazar(
          ctx,
          aislada,
          c.id,
          (await crearPaciente(ctx, aislada)).id,
        );
        cuentas.push(c);
      }
      for (let i = 0; i < 5; i++) {
        await admin(d)
          .post(`/cuentas/${cuentas[i].id}/password-temporal`, {
            metodoVerificacion: 'PRESENCIAL_DPI',
          })
          .expect(200);
      }
      await admin(d)
        .post(`/cuentas/${cuentas[5].id}/password-temporal`, {
          metodoVerificacion: 'PRESENCIAL_DPI',
        })
        .expect(429);
      expect(
        await ctx.prisma.auditoria.count({
          where: {
            clinicaId: aislada.clinicaId,
            accion: 'PORTAL_ACTIVIDAD_LIMITADA',
          },
        }),
      ).toBe(1);
    }, 120_000);
  });

  describe('borrado pedido sin sesión', () => {
    it('202 siempre con la misma forma; el personal lo ve, ejecuta y la cuenta desaparece (el expediente queda)', async () => {
      const cuenta = await crearCuenta(ctx);
      const pac = await crearPaciente(ctx, clinica);
      await enlazar(ctx, clinica, cuenta.id, pac.id);
      const pedir = (c: object) =>
        ctx
          .http()
          .post('/api/v1/portal/solicitar-borrado')
          .set('X-Forwarded-For', ipNueva())
          .send(c);
      const a = await pedir({
        clinicaSlug: clinica.slug,
        identificador: cuenta.celularNormalizado,
      });
      const b = await pedir({
        clinicaSlug: clinica.slug,
        identificador: celularAleatorio(),
      });
      const c = await pedir({
        clinicaSlug: 'no-existe',
        identificador: cuenta.celularNormalizado,
      });
      for (const r of [a, b, c]) expect(r.status).toBe(202);
      expect(a.body).toEqual(b.body);
      expect(a.body).toEqual(c.body);

      await admin(asistente).get('/solicitudes-borrado').expect(403);
      const lista = json<
        Array<{ id: string; cuentasCoincidentes: Array<{ cuentaId: string }> }>
      >(await admin(doctor).get('/solicitudes-borrado').expect(200));
      const mia = lista.find((x) =>
        x.cuentasCoincidentes.some((k) => k.cuentaId === cuenta.id),
      )!;
      expect(mia).toBeDefined();
      const otra = await crearCuenta(ctx);
      await admin(doctor)
        .post(`/solicitudes-borrado/${mia.id}/ejecutar`, {
          cuentaId: otra.id,
          metodoVerificacion: 'PRESENCIAL_DPI',
        })
        .expect(404);
      await admin(doctor)
        .post(`/solicitudes-borrado/${mia.id}/ejecutar`, {
          cuentaId: cuenta.id,
          metodoVerificacion: 'PRESENCIAL_DPI',
        })
        .expect(204);
      expect(
        await ctx.prisma.cuentaPaciente.count({ where: { id: cuenta.id } }),
      ).toBe(0);
      expect(await ctx.prisma.paciente.count({ where: { id: pac.id } })).toBe(
        1,
      );
      expect(PASSWORD_PACIENTE).toBeDefined();
    });
  });
});
