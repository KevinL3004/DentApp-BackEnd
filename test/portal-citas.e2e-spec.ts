/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument -- respuestas HTTP dinámicas, como en las pruebas de agenda */
// Primero el entorno de prueba (TRUST_PROXY=1, etc.): ConfigModule lo lee al importar AppModule.
import './helpers/entorno';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configurarApp } from '../src/app.setup';
import { ALMACEN_OBJETOS } from '../src/modules/archivos/almacen-objetos';
import { PasswordService } from '../src/modules/auth/password.service';
import { PrismaService } from '../src/prisma/prisma.service';
import {
  api,
  cuerpo,
  Entorno,
  nuevoId,
  prepararEntorno,
} from './helpers/agenda';
import { AlmacenFalso } from './helpers/almacen-falso';
import { bearer, Contexto, ipNueva } from './helpers/app';
import {
  bearerPaciente,
  ClinicaPortal,
  crearCuenta,
  crearPaciente,
  enlazar,
  loginPaciente,
} from './helpers/portal';

const png = () =>
  sharp({
    create: { width: 40, height: 30, channels: 3, background: '#06c' },
  })
    .png()
    .toBuffer();

describe('B4: portal de pacientes — citas SOLICITADA, comprobantes y lecturas (e2e)', () => {
  let ctx: Contexto;
  let e: Entorno;
  let cl: ClinicaPortal;
  let motivoId: string;
  const almacen = new AlmacenFalso();
  let tramos: string[] = [];
  let siguiente = 0;
  let doctorId: string;

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ALMACEN_OBJETOS)
      .useValue(almacen)
      .compile();
    const app = mod.createNestApplication<NestExpressApplication>();
    configurarApp(app);
    await app.init();
    ctx = {
      app,
      prisma: app.get(PrismaService),
      passwords: app.get(PasswordService),
      http: () => request(app.getHttpServer()),
    };
    e = await prepararEntorno(ctx, 'b4p');
    const slug = `b4-${e.a.clinicaId.slice(0, 8)}`;
    await ctx.prisma.clinica.update({
      where: { id: e.a.clinicaId },
      data: { portalActivo: true, portalSlug: slug },
    });
    const origen = await ctx.prisma.catalogoEntrada.findFirstOrThrow({
      where: { clinicaId: e.a.clinicaId, catalogo: 'ORIGEN_PACIENTE' },
    });
    cl = { ...e.a, slug, origenId: origen.id };
    doctorId = e.a.usuarios.doctor.id;
    const cfg = cuerpo(await api(e, 'doctor').get('/agenda/configuracion'));
    motivoId = cfg.catalogos.MOTIVO_CANCELACION[0].id;
  });
  afterAll(() => ctx.app.close());

  /** Paciente + cuenta + enlace + sesión; `h` ya lleva el prefijo del enlace. */
  async function portal(opciones: { nuevo?: boolean } = {}) {
    const paciente = await crearPaciente(ctx, cl);
    if (opciones.nuevo === false) {
      await ctx.prisma.paciente.update({
        where: { id: paciente.id },
        data: { primeraAtencionEn: new Date('2026-01-10T15:00:00Z') },
      });
    }
    const cuenta = await crearCuenta(ctx);
    const enlace = await enlazar(ctx, cl, cuenta.id, paciente.id);
    const s = await loginPaciente(ctx, cuenta.celularNormalizado!);
    const base = `/api/v1/portal/enlaces/${enlace.id}`;
    const h = {
      get: (r: string) =>
        ctx
          .http()
          .get(`${base}${r}`)
          .set('Authorization', bearerPaciente(s))
          .set('X-Forwarded-For', ipNueva()),
      post: (r: string, c: object = {}) =>
        ctx
          .http()
          .post(`${base}${r}`)
          .set('Authorization', bearerPaciente(s))
          .set('X-Forwarded-For', ipNueva())
          .send(c),
      subir: (citaId: string, buf: Buffer, campos: Record<string, string>) => {
        let r = ctx
          .http()
          .post(`${base}/citas/${citaId}/comprobantes`)
          .set('Authorization', bearerPaciente(s))
          .set('X-Forwarded-For', ipNueva());
        for (const [k, v] of Object.entries(campos)) r = r.field(k, v);
        return r.attach('archivo', buf, 'c.png');
      },
    };
    return { paciente, cuenta, enlace, s, h, base };
  }

  async function cargarTramos() {
    if (tramos.length) return;
    const p = await portal();
    const hoy = new Date();
    const f = (d: Date) => d.toISOString().slice(0, 10);
    const hasta = new Date(hoy.getTime() + 20 * 86_400_000);
    const r = cuerpo(
      await p.h
        .get(`/espacios?desde=${f(hoy)}&hasta=${f(hasta)}&doctorId=${doctorId}`)
        .expect(200),
    );
    tramos = r.dias.flatMap((d: any) => d.tramos.map((t: any) => t.inicio));
    expect(tramos.length).toBeGreaterThan(40);
  }
  /** Tramos separados (de 6 en 6) para que las pruebas no compitan por el mismo horario. */
  async function tramoNuevo() {
    await cargarTramos();
    siguiente += 6;
    return tramos[siguiente];
  }

  const apartar = (
    p: Awaited<ReturnType<typeof portal>>,
    inicio: string,
    extra: Record<string, unknown> = {},
  ) =>
    p.h.post('/citas', {
      opId: nuevoId(),
      id: nuevoId(),
      inicio,
      doctorId,
      ...extra,
    });

  const datosPago = (extra: Record<string, string> = {}) => ({
    monto: '200.00',
    pagadoEn: new Date().toISOString(),
    medio: 'TRANSFERENCIA',
    referencia: `REF-${randomUUID().slice(0, 8)}`,
    ...extra,
  });

  describe('matriz de rutas y aislamiento', () => {
    it('sin token 401; personal no entra al portal; paciente no entra a rutas del personal', async () => {
      const p = await portal();
      await ctx
        .http()
        .get(`${p.base}/citas`)
        .set('X-Forwarded-For', ipNueva())
        .expect(401);
      await ctx
        .http()
        .get(`${p.base}/citas`)
        .set('Authorization', bearer(e.s.doctor))
        .set('X-Forwarded-For', ipNueva())
        .expect(403);
      for (const ruta of ['/agenda/citas', '/admin-portal/comprobantes']) {
        await ctx
          .http()
          .get(`/api/v1${ruta}`)
          .set('Authorization', bearerPaciente(p.s))
          .set('X-Forwarded-For', ipNueva())
          .expect(403);
      }
    });

    it('un paciente no ve enlaces ajenos ni ids mal formados (404 uniforme) y las lecturas son no-store', async () => {
      const a = await portal();
      const b = await portal();
      const ajeno = await ctx
        .http()
        .get(`/api/v1/portal/enlaces/${b.enlace.id}/citas`)
        .set('Authorization', bearerPaciente(a.s))
        .set('X-Forwarded-For', ipNueva());
      expect(ajeno.status).toBe(404);
      expect(cuerpo(ajeno).codigo).toBe('NO_ENCONTRADO');
      const mal = await ctx
        .http()
        .get(`/api/v1/portal/enlaces/no-es-uuid/citas`)
        .set('Authorization', bearerPaciente(a.s))
        .set('X-Forwarded-For', ipNueva());
      expect(mal.status).toBe(404);
      const propio = await a.h.get('/citas');
      expect(propio.status).toBe(200);
      expect(propio.headers['cache-control']).toBe('no-store');
      for (const r of ['/perfil', '/historia', '/notas', '/estado-cuenta']) {
        const x = await a.h.get(r);
        expect([r, x.status]).toEqual([r, 200]);
        expect(x.headers['cache-control']).toBe('no-store');
      }
    });
  });

  describe('apartar una cita (SOLICITADA)', () => {
    it('paciente nuevo: SOLICITADA por PORTAL, ocupa el horario y genera el anticipo; el opId es idempotente', async () => {
      const p = await portal();
      const inicio = await tramoNuevo();
      const opId = nuevoId();
      const id = nuevoId();
      const r = await p.h.post('/citas', {
        opId,
        id,
        inicio,
        doctorId,
        motivo: 'Dolor',
      });
      expect(r.status).toBe(201);
      const c = cuerpo(r);
      expect(c.cita).toMatchObject({
        id,
        estado: 'SOLICITADA',
        estadoPortal: 'APARTADA_PAGO_PENDIENTE',
        cobroPendiente: expect.anything(),
      });
      expect(c.cargo).toMatchObject({ tipo: 'ANTICIPO', monto: '200.00' });
      const db = await ctx.prisma.cita.findUniqueOrThrow({ where: { id } });
      expect(db).toMatchObject({
        estado: 'SOLICITADA',
        canal: 'PORTAL',
        pacienteId: p.paciente.id,
        doctorId,
        creadoPorId: p.cuenta.id,
      });
      const aud = await ctx.prisma.auditoria.findFirst({
        where: { accion: 'CITA_SOLICITADA', entidadId: id },
      });
      expect(aud?.cuentaPacienteId).toBe(p.cuenta.id);
      expect(aud?.usuarioId).toBeNull();
      // reintento con el mismo opId: misma respuesta, sin segunda cita ni segundo cargo
      const otra = await p.h.post('/citas', {
        opId,
        id,
        inicio,
        doctorId,
        motivo: 'Dolor',
      });
      expect(otra.status).toBe(201);
      expect(cuerpo(otra).cita.id).toBe(id);
      expect(
        await ctx.prisma.cita.count({ where: { pacienteId: p.paciente.id } }),
      ).toBe(1);
      expect(
        await ctx.prisma.cargo.count({ where: { pacienteId: p.paciente.id } }),
      ).toBe(1);
      // mismo opId con otro contenido: 409
      const dist = await p.h.post('/citas', {
        opId,
        id,
        inicio,
        doctorId,
        motivo: 'Otro',
      });
      expect(dist.status).toBe(409);
      expect(cuerpo(dist).codigo).toBe('OP_ID_EN_USO');
      const lista = cuerpo(await p.h.get('/citas').expect(200));
      expect(lista).toHaveLength(1);
      expect(Object.keys(lista[0]).sort()).not.toContain('creadoPorId');
    });

    it('la SOLICITADA ocupa el horario: otra solicitud, el espacio y el personal ya no lo tienen', async () => {
      const a = await portal();
      const b = await portal();
      const inicio = await tramoNuevo();
      await apartar(a, inicio).expect(201);
      const r = await apartar(b, inicio);
      expect(r.status).toBe(409);
      expect(cuerpo(r).codigo).toBe('HORARIO_NO_DISPONIBLE');
      const dia = inicio.slice(0, 10);
      const esp = cuerpo(
        await b.h
          .get(`/espacios?desde=${dia}&hasta=${dia}&doctorId=${doctorId}`)
          .expect(200),
      );
      const libres = esp.dias.flatMap((d: any) =>
        d.tramos.map((t: any) => t.inicio),
      );
      expect(libres).not.toContain(inicio);
      const staff = await api(e, 'doctor').post('/agenda/citas', {
        opId: nuevoId(),
        id: nuevoId(),
        pacienteId: (await crearPaciente(ctx, cl)).id,
        doctorId,
        inicio,
      });
      expect(staff.status).toBe(409);
    });

    it('paciente con atención previa paga RESERVA; un id de cita ajeno o inválido no pasa', async () => {
      const p = await portal({ nuevo: false });
      const inicio = await tramoNuevo();
      const r = await apartar(p, inicio);
      expect(r.status).toBe(201);
      expect(cuerpo(r).cargo).toMatchObject({
        tipo: 'RESERVA',
        monto: '200.00',
      });
      const mal = await p.h.post('/citas', {
        opId: nuevoId(),
        id: 'no-uuid',
        inicio: await tramoNuevo(),
        doctorId,
      });
      expect(mal.status).toBe(422);
      const fuera = await apartar(await portal(), '2020-01-01T15:00:00.000Z');
      expect(fuera.status).toBe(409);
      expect(cuerpo(fuera).codigo).toBe('HORARIO_NO_DISPONIBLE');
    });

    it('una cuenta no puede crear citas para otro paciente (el paciente sale del enlace)', async () => {
      const a = await portal();
      const b = await portal();
      const inicio = await tramoNuevo();
      const r = await apartar(a, inicio, { pacienteId: b.paciente.id });
      expect(r.status).toBe(400);
      expect(
        await ctx.prisma.cita.count({ where: { pacienteId: b.paciente.id } }),
      ).toBe(0);
    });

    it('la búsqueda del personal muestra la próxima cita aunque esté SOLICITADA', async () => {
      const p = await portal();
      const clave = `busq${randomUUID().slice(0, 8)}`;
      await ctx.prisma.paciente.update({
        where: { id: p.paciente.id },
        data: { busqueda: clave },
      });
      await apartar(p, await tramoNuevo()).expect(201);
      const r = cuerpo(
        await api(e, 'asistente').get(`/pacientes?q=${clave}`).expect(200),
      );
      expect(r).toHaveLength(1);
      expect(r[0].proximaCita).not.toBeNull();
    });

    it('límite de 1 SOLICITADA por paciente (LIMITE_CITAS)', async () => {
      const p = await portal();
      await apartar(p, await tramoNuevo()).expect(201);
      const r = await apartar(p, await tramoNuevo());
      expect(r.status).toBe(409);
      expect(cuerpo(r).codigo).toBe('LIMITE_CITAS');
    });

    it('tope de 2 SOLICITADA por cuenta en la clínica, sumando todos sus enlaces', async () => {
      const cuenta = await crearCuenta(ctx);
      // titular + dos hijos menores (el enlace TUTOR solo vale con un menor de edad)
      const menor = { fechaNacimiento: '2018-05-10' };
      const pacientes = [
        await crearPaciente(ctx, cl),
        await crearPaciente(ctx, cl, menor),
        await crearPaciente(ctx, cl, menor),
      ];
      const enlaces = [
        await enlazar(ctx, cl, cuenta.id, pacientes[0].id),
        await enlazar(ctx, cl, cuenta.id, pacientes[1].id, 'TUTOR'),
        await enlazar(ctx, cl, cuenta.id, pacientes[2].id, 'TUTOR'),
      ];
      const s = await loginPaciente(ctx, cuenta.celularNormalizado!);
      const pedir = async (enlaceId: string) =>
        ctx
          .http()
          .post(`/api/v1/portal/enlaces/${enlaceId}/citas`)
          .set('Authorization', bearerPaciente(s))
          .set('X-Forwarded-For', ipNueva())
          .send({
            opId: nuevoId(),
            id: nuevoId(),
            inicio: await tramoNuevo(),
            doctorId,
          });
      expect((await pedir(enlaces[0].id)).status).toBe(201);
      expect((await pedir(enlaces[1].id)).status).toBe(201);
      const r = await pedir(enlaces[2].id);
      expect(r.status).toBe(409);
      expect(cuerpo(r).codigo).toBe('LIMITE_CITAS');
      expect(
        await ctx.prisma.cita.count({ where: { pacienteId: pacientes[2].id } }),
      ).toBe(0);
    });

    it('reenviar el mismo opId no gasta el cupo de 5 citas/h de la cuenta', async () => {
      const p = await portal();
      const cuerpoOp = {
        opId: nuevoId(),
        id: nuevoId(),
        inicio: await tramoNuevo(),
        doctorId,
      };
      // 1 operación nueva + 6 reenvíos: con el cupo gastado en cada uno, el 6.º daría 429.
      for (let i = 0; i < 7; i++) {
        const r = await p.h.post('/citas', cuerpoOp);
        expect([i, r.status]).toEqual([i, 201]);
      }
      expect(
        await ctx.prisma.cita.count({ where: { pacienteId: p.paciente.id } }),
      ).toBe(1);
    });

    it('la 6.ª solicitud NUEVA de la cuenta en la misma hora recibe 429 (cupo de 5/h)', async () => {
      const p = await portal();
      await apartar(p, await tramoNuevo()).expect(201);
      // el mismo tramo basta: PP-24 rechaza antes de mirar el horario (no gasta tramos de otras pruebas)
      const otro = await tramoNuevo();
      // 2.ª a 5.ª: operaciones nuevas que gastan cupo aunque choquen con PP-24 (409)
      for (let i = 2; i <= 5; i++) {
        const r = await apartar(p, otro);
        expect([i, r.status, cuerpo(r).codigo]).toEqual([
          i,
          409,
          'LIMITE_CITAS',
        ]);
      }
      const sexta = await apartar(p, otro);
      expect(sexta.status).toBe(429);
      expect(cuerpo(sexta).codigo).toBe('DEMASIADOS_INTENTOS');
      expect(
        await ctx.prisma.cita.count({ where: { pacienteId: p.paciente.id } }),
      ).toBe(1);
    });

    it('paciente nuevo: el anticipo ya aplicado como abono no cuenta como vigente (paga RESERVA)', async () => {
      const cargoAnticipo = (pacienteId: string, aplicado: boolean) =>
        ctx.prisma.cargo.create({
          data: {
            id: randomUUID(),
            clinicaId: cl.clinicaId,
            pacienteId,
            tipo: 'ANTICIPO',
            origen: 'PACIENTE_NUEVO',
            montoSugerido: '200.00',
            monto: '200.00',
            estado: aplicado ? 'PAGADO' : 'PENDIENTE',
            aplicadoComoAbonoEn: aplicado ? new Date() : null,
            generadoPorId: doctorId,
          },
        });
      const aplicado = await portal();
      await cargoAnticipo(aplicado.paciente.id, true);
      const r = cuerpo(await apartar(aplicado, await tramoNuevo()).expect(201));
      expect(r.cargo).toMatchObject({ tipo: 'RESERVA' });
      // control: con el anticipo vigente (sin aplicar) no se cobra nada más
      const vigente = await portal();
      await cargoAnticipo(vigente.paciente.id, false);
      const v = cuerpo(await apartar(vigente, await tramoNuevo()).expect(201));
      expect(v.cargo).toBeUndefined();
      expect(
        await ctx.prisma.cargo.count({
          where: { pacienteId: vigente.paciente.id },
        }),
      ).toBe(1);
    });
  });

  describe('comprobantes: subir, validar y rechazar', () => {
    async function conCita(opciones: { nuevo?: boolean } = {}) {
      const p = await portal(opciones);
      const r = await apartar(p, await tramoNuevo()).expect(201);
      const c = cuerpo(r);
      return {
        ...p,
        citaId: c.cita.id as string,
        cargoId: c.cargo.id as string,
      };
    }
    const pendientes = (staff: 'doctor' | 'asistente' = 'asistente') =>
      api(e, staff).get('/admin-portal/comprobantes');

    it('sube un comprobante PNG: queda PENDIENTE y la cita en revisión; un segundo se rechaza', async () => {
      const p = await conCita();
      const campos = datosPago();
      const r = await p.h.subir(p.citaId, await png(), campos);
      expect(r.status).toBe(201);
      const comp = await ctx.prisma.comprobantePortal.findFirstOrThrow({
        where: { citaId: p.citaId },
      });
      expect(comp).toMatchObject({
        estado: 'PENDIENTE',
        cuentaPacienteId: p.cuenta.id,
        pacienteId: p.paciente.id,
        cargoId: p.cargoId,
        referencia: campos.referencia.toUpperCase(),
      });
      const a = await ctx.prisma.archivo.findUniqueOrThrow({
        where: { id: comp.archivoId },
      });
      expect(a).toMatchObject({
        proposito: 'COMPROBANTE',
        pacienteId: p.paciente.id,
        subidoPorCuentaId: p.cuenta.id,
        mime: 'image/png',
        estado: 'LISTO',
      });
      expect(cuerpo(await p.h.get('/citas').expect(200))[0]).toMatchObject({
        estadoPortal: 'APARTADA_EN_REVISION',
      });
      const dup = await p.h.subir(p.citaId, await png(), datosPago());
      expect(dup.status).toBe(409);
      expect(cuerpo(dup).codigo).toBe('COMPROBANTE_EN_REVISION');
      const aud = await ctx.prisma.auditoria.findFirst({
        where: { accion: 'PORTAL_COMPROBANTE_SUBIDO', entidadId: comp.id },
      });
      expect(aud?.cuentaPacienteId).toBe(p.cuenta.id);
    });

    it('valida por bytes (no por extensión), rechaza EFECTIVO y la cita o cargo ajenos', async () => {
      const p = await conCita();
      const otro = await portal();
      const falso = await p.h.subir(
        p.citaId,
        Buffer.from('%PDF-1.4 hola'),
        datosPago(),
      );
      expect(falso.status).toBeGreaterThanOrEqual(400);
      expect(falso.status).toBeLessThan(500);
      const efectivo = await p.h.subir(
        p.citaId,
        await png(),
        datosPago({ medio: 'EFECTIVO' }),
      );
      expect(efectivo.status).toBe(400);
      const ajena = await otro.h.subir(p.citaId, await png(), datosPago());
      expect(ajena.status).toBe(404);
      expect(
        await ctx.prisma.comprobantePortal.count({
          where: { citaId: p.citaId },
        }),
      ).toBe(0);
    });

    it('el personal valida: pago registrado con comprobante, cargo PAGADO, cita CONFIRMADA y aviso al paciente', async () => {
      const p = await conCita();
      const campos = datosPago();
      await p.h.subir(p.citaId, await png(), campos).expect(201);
      const lista = cuerpo(await pendientes().expect(200));
      const fila = lista.find((x: any) => x.cita.id === p.citaId);
      expect(fila).toMatchObject({
        estado: 'PENDIENTE',
        monto: '200.00',
        paciente: { id: p.paciente.id },
      });
      expect(Object.keys(fila.paciente).sort()).toEqual([
        'apellidos',
        'id',
        'nombres',
      ]);
      const opId = nuevoId();
      const v = await api(e, 'asistente').post(
        `/admin-portal/comprobantes/${fila.id}/validar`,
        {
          opId,
          versionEsperada: fila.version,
          ...campos,
        },
      );
      expect(v.status).toBe(200);
      const cita = await ctx.prisma.cita.findUniqueOrThrow({
        where: { id: p.citaId },
      });
      expect(cita.estado).toBe('CONFIRMADA');
      const cargo = await ctx.prisma.cargo.findUniqueOrThrow({
        where: { id: p.cargoId },
      });
      expect(cargo.estado).toBe('PAGADO');
      const comp = await ctx.prisma.comprobantePortal.findUniqueOrThrow({
        where: { id: fila.id },
      });
      expect(comp).toMatchObject({
        estado: 'VALIDADO',
        revisadoPorId: e.a.usuarios.asistente.id,
      });
      const pago = await ctx.prisma.pago.findUniqueOrThrow({
        where: { id: comp.pagoId! },
      });
      expect(pago).toMatchObject({
        cargoId: p.cargoId,
        comprobanteArchivoId: comp.archivoId,
        referencia: campos.referencia.toUpperCase(),
      });
      const n = await ctx.prisma.notificacionPaciente.findMany({
        where: { citaId: p.citaId, cuentaPacienteId: p.cuenta.id },
      });
      expect(n.map((x) => x.tipo)).toEqual(
        expect.arrayContaining(['COMPROBANTE_RECIBIDO', 'CITA_CONFIRMADA']),
      );
      expect(cuerpo(await p.h.get('/citas').expect(200))[0].estadoPortal).toBe(
        'CONFIRMADA',
      );
      // ya revisado: otro intento 409 (y no duplica el pago)
      const otra = await api(e, 'asistente').post(
        `/admin-portal/comprobantes/${fila.id}/validar`,
        {
          opId: nuevoId(),
          versionEsperada: comp.version,
          ...campos,
        },
      );
      expect(otra.status).toBe(409);
      expect(
        await ctx.prisma.pago.count({ where: { cargoId: p.cargoId } }),
      ).toBe(1);
      for (const accion of [
        'PORTAL_COMPROBANTE_VALIDADO',
        'PAGO_REGISTRADO',
        'CITA_CONFIRMADA',
      ] as const) {
        const a = await ctx.prisma.auditoria.findFirst({
          where: { accion, usuarioId: e.a.usuarios.asistente.id },
        });
        expect([accion, !!a]).toEqual([accion, true]);
      }
    });

    it('el personal rechaza: la cita sigue SOLICITADA y el paciente puede subir otro; otra clínica no puede', async () => {
      const p = await conCita();
      await p.h.subir(p.citaId, await png(), datosPago()).expect(201);
      const fila = cuerpo(await pendientes('doctor').expect(200)).find(
        (x: any) => x.cita.id === p.citaId,
      )!;
      const ajeno = await api(e, 'otro').post(
        `/admin-portal/comprobantes/${fila.id}/rechazar`,
        {
          versionEsperada: fila.version,
          motivo: 'OTRO',
        },
      );
      expect(ajeno.status).toBe(404);
      const r = await api(e, 'doctor').post(
        `/admin-portal/comprobantes/${fila.id}/rechazar`,
        {
          versionEsperada: fila.version,
          motivo: 'OTRO',
        },
      );
      expect(r.status).toBe(200);
      expect(
        (await ctx.prisma.cita.findUniqueOrThrow({ where: { id: p.citaId } }))
          .estado,
      ).toBe('SOLICITADA');
      const lista = cuerpo(await p.h.get('/citas').expect(200));
      expect(lista[0]).toMatchObject({
        estadoPortal: 'APARTADA_PAGO_PENDIENTE',
      });
      expect(lista[0].comprobante).toMatchObject({ estado: 'RECHAZADO' });
      expect(
        await ctx.prisma.notificacionPaciente.count({
          where: { citaId: p.citaId, tipo: 'COMPROBANTE_RECHAZADO' },
        }),
      ).toBe(1);
      await p.h.subir(p.citaId, await png(), datosPago()).expect(201);
    });

    it('permisos: el paciente no usa la bandeja y ADMIN_TECNICO no la ve', async () => {
      const p = await portal();
      await ctx
        .http()
        .post(`/api/v1/admin-portal/comprobantes/${randomUUID()}/validar`)
        .set('Authorization', bearerPaciente(p.s))
        .set('X-Forwarded-For', ipNueva())
        .send({})
        .expect(403);
      await api(e, 'admin').get('/admin-portal/comprobantes').expect(403);
    });

    it('dos validaciones simultáneas del mismo comprobante: una gana y la otra recibe 409', async () => {
      const p = await conCita();
      const campos = datosPago();
      await p.h.subir(p.citaId, await png(), campos).expect(201);
      const comp = await ctx.prisma.comprobantePortal.findFirstOrThrow({
        where: { citaId: p.citaId, estado: 'PENDIENTE' },
      });
      const validar = (staff: 'doctor' | 'asistente') =>
        api(e, staff).post(`/admin-portal/comprobantes/${comp.id}/validar`, {
          opId: nuevoId(),
          versionEsperada: comp.version,
          ...campos,
        });
      const rs = await Promise.all([validar('doctor'), validar('asistente')]);
      expect(rs.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(
        await ctx.prisma.pago.count({ where: { cargoId: p.cargoId } }),
      ).toBe(1);
      expect(
        (await ctx.prisma.cita.findUniqueOrThrow({ where: { id: p.citaId } }))
          .estado,
      ).toBe('CONFIRMADA');
    });

    it('tope de 5 comprobantes rechazados por cita: el siguiente responde 409 COMPROBANTE_RECHAZOS_AGOTADOS', async () => {
      const p = await conCita();
      for (let i = 0; i < 5; i++) {
        await p.h.subir(p.citaId, await png(), datosPago()).expect(201);
        const comp = await ctx.prisma.comprobantePortal.findFirstOrThrow({
          where: { citaId: p.citaId, estado: 'PENDIENTE' },
        });
        await api(e, 'doctor')
          .post(`/admin-portal/comprobantes/${comp.id}/rechazar`, {
            versionEsperada: comp.version,
            motivo: 'ILEGIBLE',
          })
          .expect(200);
      }
      const r = await p.h.subir(p.citaId, await png(), datosPago());
      expect(r.status).toBe(409);
      expect(cuerpo(r).codigo).toBe('COMPROBANTE_RECHAZOS_AGOTADOS');
      expect(
        await ctx.prisma.comprobantePortal.count({
          where: { citaId: p.citaId },
        }),
      ).toBe(5);
    });
  });

  describe('solicitudes sin pago, rechazo de solicitud y abono aplicado', () => {
    /** `nuevo: false` → paciente con atención previa: la cita lleva RESERVA; por defecto, ANTICIPO. */
    async function solicitud(opciones: { nuevo?: boolean } = {}) {
      const p = await portal(opciones);
      const c = cuerpo(await apartar(p, await tramoNuevo()).expect(201));
      expect(c.cargo.tipo).toBe(
        opciones.nuevo === false ? 'RESERVA' : 'ANTICIPO',
      );
      return {
        ...p,
        citaId: c.cita.id as string,
        cargoId: c.cargo.id as string,
      };
    }

    /** Sube y valida el comprobante: el cargo queda PAGADO y la cita CONFIRMADA. */
    async function pagada(opciones: { nuevo?: boolean } = {}) {
      const p = await solicitud(opciones);
      const campos = datosPago();
      await p.h.subir(p.citaId, await png(), campos).expect(201);
      const comp = await ctx.prisma.comprobantePortal.findFirstOrThrow({
        where: { citaId: p.citaId, estado: 'PENDIENTE' },
      });
      await api(e, 'doctor')
        .post(`/admin-portal/comprobantes/${comp.id}/validar`, {
          opId: nuevoId(),
          versionEsperada: comp.version,
          ...campos,
        })
        .expect(200);
      return p;
    }
    const cita = (id: string) =>
      ctx.prisma.cita.findUniqueOrThrow({ where: { id } });
    const cargo = (id: string) =>
      ctx.prisma.cargo.findUniqueOrThrow({ where: { id } });
    const cancelaciones = (pacienteId: string) =>
      ctx.prisma.cargo.count({ where: { pacienteId, tipo: 'CANCELACION' } });
    /** Lleva la cita al pasado (3 h antes, lejos del tramo que usa la prueba de atender) para marcar NO_ASISTIO. */
    const alPasado = (id: string) => {
      const pasado =
        Math.floor((Date.now() - 3 * 3_600_000) / 1_800_000) * 1_800_000;
      return ctx.prisma.cita.update({
        where: { id },
        data: { inicio: new Date(pasado), fin: new Date(pasado + 1_800_000) },
      });
    };
    const cancelar = async (id: string, canceladaPor: 'PACIENTE' | 'CLINICA') =>
      api(e, 'doctor')
        .post(`/agenda/citas/${id}/cancelar`, {
          opId: nuevoId(),
          versionEsperada: (await cita(id)).version,
          canceladaPor,
          motivoCancelacionId: motivoId,
        })
        .expect(200);

    it('aceptar sin pago: CONFIRMADA, reserva sigue PENDIENTE; rechazar-solicitud: CANCELADA sin cobro', async () => {
      const a = await solicitud();
      const v = (
        await ctx.prisma.cita.findUniqueOrThrow({ where: { id: a.citaId } })
      ).version;
      const r = await api(e, 'asistente').post(
        `/agenda/citas/${a.citaId}/aceptar-sin-pago`,
        {
          opId: nuevoId(),
          versionEsperada: v,
        },
      );
      expect(r.status).toBe(200);
      expect(
        (await ctx.prisma.cita.findUniqueOrThrow({ where: { id: a.citaId } }))
          .estado,
      ).toBe('CONFIRMADA');
      expect(
        (await ctx.prisma.cargo.findUniqueOrThrow({ where: { id: a.cargoId } }))
          .estado,
      ).toBe('PENDIENTE');
      expect(
        await ctx.prisma.auditoria.count({
          where: { accion: 'CITA_ACEPTADA_SIN_PAGO', entidadId: a.citaId },
        }),
      ).toBe(1);

      const b = await solicitud({ nuevo: false });
      const vb = (
        await ctx.prisma.cita.findUniqueOrThrow({ where: { id: b.citaId } })
      ).version;
      const x = await api(e, 'asistente').post(
        `/agenda/citas/${b.citaId}/rechazar-solicitud`,
        {
          opId: nuevoId(),
          versionEsperada: vb,
          motivoCancelacionId: motivoId,
        },
      );
      expect(x.status).toBe(200);
      const cita = await ctx.prisma.cita.findUniqueOrThrow({
        where: { id: b.citaId },
      });
      expect(cita).toMatchObject({
        estado: 'CANCELADA',
        canceladaPor: 'CLINICA',
      });
      expect(
        (await ctx.prisma.cargo.findUniqueOrThrow({ where: { id: b.cargoId } }))
          .estado,
      ).toBe('ANULADO');
      expect(
        await ctx.prisma.cargo.count({
          where: { pacienteId: b.paciente.id, tipo: 'CANCELACION' },
        }),
      ).toBe(0);
      expect(cuerpo(await b.h.get('/citas').expect(200))[0].estadoPortal).toBe(
        'CANCELADA',
      );
      // ya no admite aceptar
      const otra = await api(e, 'asistente').post(
        `/agenda/citas/${b.citaId}/aceptar-sin-pago`,
        {
          opId: nuevoId(),
          versionEsperada: cita.version,
        },
      );
      expect(otra.status).toBe(409);
    });

    it('atender aplica el pago como abono y corregir-estado lo limpia', async () => {
      const p = await solicitud();
      const campos = datosPago();
      await p.h.subir(p.citaId, await png(), campos).expect(201);
      const fila = cuerpo(
        await api(e, 'doctor').get('/admin-portal/comprobantes').expect(200),
      ).find((x: any) => x.cita.id === p.citaId)!;
      await api(e, 'doctor')
        .post(`/admin-portal/comprobantes/${fila.id}/validar`, {
          opId: nuevoId(),
          versionEsperada: fila.version,
          ...campos,
        })
        .expect(200);
      // llevar la cita al pasado para poder atenderla
      const pasado =
        Math.floor((Date.now() - 3_600_000) / 1_800_000) * 1_800_000;
      await ctx.prisma.cita.update({
        where: { id: p.citaId },
        data: {
          inicio: new Date(pasado),
          fin: new Date(pasado + 1_800_000),
        },
      });
      let cita = await ctx.prisma.cita.findUniqueOrThrow({
        where: { id: p.citaId },
      });
      const at = await api(e, 'doctor').post(
        `/agenda/citas/${p.citaId}/atender`,
        {
          opId: nuevoId(),
          versionEsperada: cita.version,
        },
      );
      expect(at.status).toBe(200);
      expect(
        (await ctx.prisma.cargo.findUniqueOrThrow({ where: { id: p.cargoId } }))
          .aplicadoComoAbonoEn,
      ).not.toBeNull();
      cita = await ctx.prisma.cita.findUniqueOrThrow({
        where: { id: p.citaId },
      });
      const co = await api(e, 'doctor').post(
        `/agenda/citas/${p.citaId}/corregir-estado`,
        {
          opId: nuevoId(),
          versionEsperada: cita.version,
          estadoNuevo: 'CONFIRMADA',
          motivo: 'Marcada por error',
        },
      );
      expect(co.status).toBe(200);
      expect(
        (await ctx.prisma.cargo.findUniqueOrThrow({ where: { id: p.cargoId } }))
          .aplicadoComoAbonoEn,
      ).toBeNull();
    });

    it('aceptar sin pago con un comprobante en revisión: 409 COMPROBANTE_PENDIENTE y la cita sigue SOLICITADA', async () => {
      const p = await solicitud({ nuevo: false });
      await p.h.subir(p.citaId, await png(), datosPago()).expect(201);
      const r = await api(e, 'doctor').post(
        `/agenda/citas/${p.citaId}/aceptar-sin-pago`,
        { opId: nuevoId(), versionEsperada: (await cita(p.citaId)).version },
      );
      expect(r.status).toBe(409);
      expect(cuerpo(r).codigo).toBe('COMPROBANTE_PENDIENTE');
      expect((await cita(p.citaId)).estado).toBe('SOLICITADA');
    });

    it('RESERVA pagada: si cancela la clínica queda como abono aplicado, sin cobro de cancelación', async () => {
      const p = await pagada({ nuevo: false });
      await cancelar(p.citaId, 'CLINICA');
      const c = await cargo(p.cargoId);
      expect(c.estado).toBe('PAGADO');
      expect(c.aplicadoComoAbonoEn).not.toBeNull();
      expect(await cancelaciones(p.paciente.id)).toBe(0);
    });

    it('RESERVA pagada: si cancela el paciente se RETIENE y no hay cargo de cancelación', async () => {
      const p = await pagada({ nuevo: false });
      await cancelar(p.citaId, 'PACIENTE');
      expect((await cargo(p.cargoId)).estado).toBe('RETENIDO');
      expect(await cancelaciones(p.paciente.id)).toBe(0);
    });

    it('RESERVA pagada: NO_ASISTIO la RETIENE sin cargo de cancelación', async () => {
      const p = await pagada({ nuevo: false });
      await alPasado(p.citaId);
      await api(e, 'doctor')
        .post(`/agenda/citas/${p.citaId}/no-asistio`, {
          opId: nuevoId(),
          versionEsperada: (await cita(p.citaId)).version,
        })
        .expect(200);
      expect((await cargo(p.cargoId)).estado).toBe('RETENIDO');
      expect(await cancelaciones(p.paciente.id)).toBe(0);
    });

    it('RESERVA pagada: reprogramar como cancelación la RETIENE sin cargo de cancelación', async () => {
      const p = await pagada({ nuevo: false });
      await api(e, 'asistente')
        .post(`/agenda/citas/${p.citaId}/reprogramar`, {
          opId: nuevoId(),
          versionEsperada: (await cita(p.citaId)).version,
          inicio: await tramoNuevo(),
          cuentaComoCancelacion: true,
        })
        .expect(200);
      expect((await cargo(p.cargoId)).estado).toBe('RETENIDO');
      expect(await cancelaciones(p.paciente.id)).toBe(0);
    });

    it('ANTICIPO pagado (regla anterior): si cancela el paciente se RETIENE y además se genera la cancelación', async () => {
      const p = await pagada();
      await cancelar(p.citaId, 'PACIENTE');
      expect((await cargo(p.cargoId)).estado).toBe('RETENIDO');
      expect(await cancelaciones(p.paciente.id)).toBe(1);
    });

    it('ANTICIPO: si cancela o rechaza la clínica no se toca (sin abono ni anulación) y no hay cobro', async () => {
      const p = await pagada();
      await cancelar(p.citaId, 'CLINICA');
      const c = await cargo(p.cargoId);
      expect(c.estado).toBe('PAGADO');
      expect(c.aplicadoComoAbonoEn).toBeNull();
      expect(await cancelaciones(p.paciente.id)).toBe(0);
      // rechazar la solicitud con el anticipo sin pagar: sigue PENDIENTE (sirve para la siguiente cita)
      const s2 = await solicitud();
      await api(e, 'asistente')
        .post(`/agenda/citas/${s2.citaId}/rechazar-solicitud`, {
          opId: nuevoId(),
          versionEsperada: (await cita(s2.citaId)).version,
          motivoCancelacionId: motivoId,
        })
        .expect(200);
      expect((await cargo(s2.cargoId)).estado).toBe('PENDIENTE');
      expect(await cancelaciones(s2.paciente.id)).toBe(0);
    });

    it('RESERVA sin pagar anulada al cancelar el paciente: corregir-estado la restaura por la marca estructural', async () => {
      const p = await solicitud({ nuevo: false });
      await api(e, 'doctor')
        .post(`/agenda/citas/${p.citaId}/aceptar-sin-pago`, {
          opId: nuevoId(),
          versionEsperada: (await cita(p.citaId)).version,
        })
        .expect(200);
      await cancelar(p.citaId, 'PACIENTE');
      const anulado = await cargo(p.cargoId);
      expect(anulado).toMatchObject({
        estado: 'ANULADO',
        anuladoPorCita: true,
      });
      expect(await cancelaciones(p.paciente.id)).toBe(1);
      await api(e, 'doctor')
        .post(`/agenda/citas/${p.citaId}/corregir-estado`, {
          opId: nuevoId(),
          versionEsperada: (await cita(p.citaId)).version,
          estadoNuevo: 'CONFIRMADA',
          motivo: 'Cita cancelada',
        })
        .expect(200);
      expect(await cargo(p.cargoId)).toMatchObject({
        estado: 'PENDIENTE',
        anuladoPorCita: false,
        anuladoMotivo: null,
      });
      // la CANCELACION pendiente se anula con el texto 'Cita cancelada', pero no lleva la marca: no se restaura
      const canc = await ctx.prisma.cargo.findFirstOrThrow({
        where: { pacienteId: p.paciente.id, tipo: 'CANCELACION' },
      });
      expect(canc).toMatchObject({ estado: 'ANULADO', anuladoPorCita: false });
    });
  });

  describe('lecturas del paciente', () => {
    it('estado de cuenta del paciente: sin pagoId, pagoVersion, tieneComprobante ni comprobanteArchivoId (solo son del personal)', async () => {
      const p = await portal();
      const pacienteId = p.paciente.id;
      const archivoId = randomUUID();
      await ctx.prisma.archivo.create({
        data: {
          id: archivoId,
          clinicaId: cl.clinicaId,
          proposito: 'COMPROBANTE',
          pacienteId,
          claveObjeto: `${cl.clinicaId}/COMPROBANTE/${archivoId}`,
          mime: 'image/jpeg',
          bytes: 10,
          sha256: '0'.repeat(64),
          subidoPorUsuarioId: doctorId,
          estado: 'LISTO',
        },
      });
      const cargoId = randomUUID();
      await ctx.prisma.cargo.create({
        data: {
          id: cargoId,
          clinicaId: cl.clinicaId,
          pacienteId,
          tipo: 'CANCELACION',
          origen: 'NO_ASISTIO',
          montoSugerido: '100.00',
          monto: '100.00',
          generadoPorId: doctorId,
        },
      });
      const pagoId = randomUUID();
      const abonoId = randomUUID();
      for (const [id, cId, monto] of [
        [pagoId, cargoId, '40.00'],
        [abonoId, null, '10.00'],
      ] as const) {
        await ctx.prisma.pago.create({
          data: {
            id,
            clinicaId: cl.clinicaId,
            cargoId: cId,
            pacienteId,
            monto,
            pagadoEn: new Date(),
            medio: 'EFECTIVO',
            registradoPorId: doctorId,
            comprobanteArchivoId: archivoId,
          },
        });
      }
      const r = await p.h.get('/estado-cuenta').expect(200);
      const ec = cuerpo(r);
      expect(ec.saldo).toBe('50.00');
      expect(ec.movimientos.map((m: any) => m.tipo).sort()).toEqual([
        'ABONO',
        'CARGO',
        'PAGO',
      ]);
      for (const m of ec.movimientos) {
        expect(m).not.toHaveProperty('pagoId');
        expect(m).not.toHaveProperty('pagoVersion');
        expect(m).not.toHaveProperty('comprobanteArchivoId');
        expect(m).not.toHaveProperty('tieneComprobante');
      }
      const txt = JSON.stringify(r.body);
      for (const secreto of [pagoId, abonoId, archivoId, 'COMPROBANTE/']) {
        expect(txt).not.toContain(secreto);
      }
      // el personal sí los recibe para el mismo paciente
      const personal = cuerpo(
        await api(e, 'encargada')
          .get(`/pacientes/${pacienteId}/estado-cuenta`)
          .expect(200),
      );
      expect(
        personal.movimientos.find((m: any) => m.pagoId === pagoId),
      ).toMatchObject({
        tieneComprobante: true,
        comprobanteArchivoId: archivoId,
      });
    });

    it('perfil sin DPI completo, historia solo con bloques visibles, notas COMPARTIDA, estado de cuenta; todo auditado con la cuenta', async () => {
      const p = await portal();
      await ctx.prisma.historiaClinica.create({
        data: {
          clinicaId: cl.clinicaId,
          pacienteId: p.paciente.id,
          datos: {
            antecedentesMedicos: { diabetes: true },
            alergias: { penicilina: true },
            medicamentos: { tomaActual: 'ninguno' },
            observacionInterna: 'SECRETO-CLINICO',
          },
          alertas: [
            {
              clave: 'ALERGIA_PENICILINA',
              origen: 'MANUAL',
              visiblePaciente: true,
            },
            { clave: 'INTERNA', origen: 'MANUAL', visiblePaciente: false },
          ],
          actualizadoPorId: doctorId,
        },
      });
      const perfil = await p.h.get('/perfil').expect(200);
      const txt = JSON.stringify(perfil.body);
      expect(cuerpo(perfil)).toMatchObject({
        id: p.paciente.id,
        nombres: 'Lucia',
      });
      expect(txt).not.toContain('dpiCifrado');
      expect(txt).not.toContain('dpiHmac');
      expect(txt).not.toContain('busqueda');
      const h = cuerpo(await p.h.get('/historia').expect(200));
      expect(h.alertas).toEqual(['ALERGIA_PENICILINA']);
      expect(JSON.stringify(h)).not.toContain('SECRETO-CLINICO');
      expect(h.alergias).toBeDefined();
      const n = cuerpo(await p.h.get('/notas').expect(200));
      expect(n.items).toEqual([]);
      const ec = cuerpo(await p.h.get('/estado-cuenta').expect(200));
      expect(ec).toMatchObject({ saldo: '0.00', movimientos: [] });
      for (const accion of [
        'PACIENTE_PERFIL_LEIDO',
        'HISTORIA_LEIDA',
        'NOTAS_LEIDAS',
        'ESTADO_CUENTA_LEIDO',
      ]) {
        const a = await ctx.prisma.auditoria.findFirst({
          where: { accion: accion as any, cuentaPacienteId: p.cuenta.id },
        });
        expect([accion, !!a]).toEqual([accion, true]);
        expect(a?.usuarioId).toBeNull();
      }
    });

    it('plan: lista blanca sin motivos internos, solo del propio paciente, auditado con la cuenta', async () => {
      const a = await portal();
      const b = await portal();
      const trat = cuerpo(
        await api(e, 'encargada')
          .post('/tratamientos', {
            nombre: `Resina ${randomUUID()}`,
            precioSugerido: '300',
          })
          .expect(201),
      );
      const mk = async (pacienteId: string) => {
        const id = nuevoId();
        await api(e, 'doctor')
          .post(`/pacientes/${pacienteId}/planes`, {
            opId: nuevoId(),
            id,
            doctorTratanteId: doctorId,
            lineas: [
              {
                catalogoId: trat.id,
                precio: '250',
                precioMotivo: 'MOTIVO-INTERNO',
              },
            ],
          })
          .expect(201);
        return id;
      };
      const planA = await mk(a.paciente.id);
      const planB = await mk(b.paciente.id);
      const lista = await a.h.get('/planes');
      expect(lista.status).toBe(200);
      expect(lista.headers['cache-control']).toBe('no-store');
      expect(cuerpo(lista)).toHaveLength(1);
      expect(JSON.stringify(lista.body)).not.toContain('MOTIVO-INTERNO');
      expect(JSON.stringify(lista.body)).not.toContain('precioMotivo');
      const uno = await a.h.get(`/planes/${planA}`);
      expect(uno.status).toBe(200);
      expect(cuerpo(uno).lineas[0]).toMatchObject({ precio: '250.00' });
      expect((await a.h.get(`/planes/${planB}`)).status).toBe(404);
      expect(
        await ctx.prisma.auditoria.count({
          where: { accion: 'PLAN_LEIDO', cuentaPacienteId: a.cuenta.id },
        }),
      ).toBe(2);
    });

    it('URL de archivo: solo los comprobantes propios; el de otro paciente o un id ajeno es 404', async () => {
      const a = await portal();
      const b = await portal();
      const ca = cuerpo(await apartar(a, await tramoNuevo()).expect(201));
      const cb = cuerpo(await apartar(b, await tramoNuevo()).expect(201));
      await a.h.subir(ca.cita.id, await png(), datosPago()).expect(201);
      await b.h.subir(cb.cita.id, await png(), datosPago()).expect(201);
      const archA = (
        await ctx.prisma.comprobantePortal.findFirstOrThrow({
          where: { citaId: ca.cita.id },
        })
      ).archivoId;
      const archB = (
        await ctx.prisma.comprobantePortal.findFirstOrThrow({
          where: { citaId: cb.cita.id },
        })
      ).archivoId;
      const ok = await a.h.get(`/archivos/${archA}/url`);
      expect(ok.status).toBe(200);
      expect(cuerpo(ok).url).toContain(archA);
      expect(ok.headers['cache-control']).toBe('no-store');
      expect((await a.h.get(`/archivos/${archB}/url`)).status).toBe(404);
      expect((await a.h.get(`/archivos/${randomUUID()}/url`)).status).toBe(404);
      const aud = await ctx.prisma.auditoria.findFirst({
        where: { accion: 'ARCHIVO_URL_EMITIDA', entidadId: archA },
      });
      expect(aud?.cuentaPacienteId).toBe(a.cuenta.id);
    });
  });
});
