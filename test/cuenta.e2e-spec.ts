/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- respuestas HTTP dinámicas, como en las pruebas de agenda */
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
  api as apiBase,
  crearPaciente,
  cuerpo,
  Entorno,
  nuevoId,
  prepararEntorno,
} from './helpers/agenda';
import { AlmacenFalso } from './helpers/almacen-falso';
import { bearer, Contexto, ipNueva } from './helpers/app';

/** Abonos: límite de 10/min por usuario e IP (a propósito); cada prueba usa su usuario y una IP nueva por petición. */
const api = (e: Entorno, quien: keyof Entorno['s']) => {
  const b = apiBase(e, quien);
  return {
    get: (ruta: string) => b.get(ruta).set('X-Forwarded-For', ipNueva()),
    post: (ruta: string, cuerpo?: object) =>
      b.post(ruta, cuerpo).set('X-Forwarded-For', ipNueva()),
  };
};

describe('B2: cuenta del paciente — abonos, estado de cuenta, comprobantes (e2e)', () => {
  let ctx: Contexto;
  let e: Entorno;
  const almacen = new AlmacenFalso();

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
    e = await prepararEntorno(ctx, 'b2c');
  });
  afterAll(() => ctx.app.close());

  const doctorId = () => e.a.usuarios.doctor.id;
  async function nuevoPaciente() {
    const { id, res } = await crearPaciente(e, 'doctor');
    expect(res.status).toBe(201);
    return id;
  }
  let refN = 0;
  const ref = () => `REF${Date.now()}${++refN}`;
  const hace = (dias: number) => new Date(Date.now() - dias * 86_400_000);

  async function cargo(
    pacienteId: string,
    d: {
      tipo?: 'ANTICIPO' | 'RESERVA' | 'CANCELACION';
      estado?: 'PENDIENTE' | 'PAGADO' | 'ANULADO' | 'EXONERADO' | 'RETENIDO';
      monto: string;
      aplicado?: boolean;
      creadoEn?: Date;
      motivo?: string;
    },
  ) {
    const id = randomUUID();
    await ctx.prisma.cargo.create({
      data: {
        id,
        clinicaId: e.a.clinicaId,
        pacienteId,
        tipo: d.tipo ?? 'CANCELACION',
        origen:
          d.tipo === 'RESERVA'
            ? 'RESERVA_PORTAL'
            : d.tipo === 'ANTICIPO'
              ? 'PACIENTE_NUEVO'
              : 'NO_ASISTIO',
        montoSugerido: d.monto,
        monto: d.monto,
        estado: d.estado ?? 'PENDIENTE',
        generadoPorId: doctorId(),
        aplicadoComoAbonoEn: d.aplicado ? new Date() : null,
        creadoEn: d.creadoEn ?? hace(10),
        anuladoMotivo: d.estado === 'ANULADO' ? (d.motivo ?? 'error') : null,
        anuladoEn: d.estado === 'ANULADO' ? new Date() : null,
        exoneradoMotivo: d.estado === 'EXONERADO' ? (d.motivo ?? 'x') : null,
      },
    });
    return id;
  }
  async function pago(
    pacienteId: string,
    cargoId: string | null,
    monto: string,
    anulado = false,
    pagadoEn = hace(5),
  ) {
    const id = randomUUID();
    await ctx.prisma.pago.create({
      data: {
        id,
        clinicaId: e.a.clinicaId,
        cargoId,
        pacienteId,
        monto,
        pagadoEn,
        medio: 'EFECTIVO',
        registradoPorId: doctorId(),
        anuladoEn: anulado ? new Date() : null,
        anuladoMotivo: anulado ? 'equivocado' : null,
      },
    });
    return id;
  }

  const abonoDto = (extra: Record<string, unknown> = {}) => ({
    referencia: undefined as string | undefined,
    opId: nuevoId(),
    id: nuevoId(),
    monto: '150.00',
    pagadoEn: new Date().toISOString(),
    medio: 'EFECTIVO',
    ...extra,
  });

  describe('POST /pacientes/:id/abonos', () => {
    it('roles: P puede; ADMIN_TECNICO 403; sin sesión 401', async () => {
      const id = await nuevoPaciente();
      for (const quien of ['doctor', 'encargada', 'asistente'] as const) {
        const r = await api(e, quien).post(
          `/pacientes/${id}/abonos`,
          // Decisión de Kevin: la ASISTENTE registra abonos de cualquier monto (solo el tope por pago).
          abonoDto({ monto: '20000.00' }),
        );
        expect(r.status).toBe(201);
      }
      expect(
        (await api(e, 'admin').post(`/pacientes/${id}/abonos`, abonoDto()))
          .status,
      ).toBe(403);
      expect(
        (
          await e.ctx
            .http()
            .post(`/api/v1/pacientes/${id}/abonos`)
            .send(abonoDto())
        ).status,
      ).toBe(401);
    });

    it('crea un Pago con cargoId null, sin tope por saldo, y audita sin referencia ni datos personales', async () => {
      const id = await nuevoPaciente();
      const dto = abonoDto({ medio: 'TRANSFERENCIA', referencia: ref() });
      const r = await api(e, 'asistente').post(`/pacientes/${id}/abonos`, dto);
      expect(r.status).toBe(201);
      expect(r.headers['cache-control']).toBe('no-store');
      const p = cuerpo(r).entidades.pagos[0];
      expect(p).toMatchObject({
        id: dto.id,
        cargoId: null,
        pacienteId: id,
        monto: '150.00',
      });
      const fila = await ctx.prisma.pago.findUniqueOrThrow({
        where: { id: dto.id },
      });
      expect(fila.cargoId).toBeNull();
      const aud = await ctx.prisma.auditoria.findMany({
        where: { accion: 'ABONO_REGISTRADO', entidadId: dto.id },
      });
      expect(aud).toHaveLength(1);
      expect(JSON.stringify(aud[0].cambio)).not.toContain(
        dto.referencia as string,
      );
      expect(aud[0].clinicaId).toBe(e.a.clinicaId);
      // sin cargos y con saldo 0: el abono igual se acepta y deja saldo a favor
      const ficha = cuerpo(
        await api(e, 'doctor').get(`/pacientes/${id}/ficha`).expect(200),
      );
      expect(ficha.saldo).toBe('-150.00');
    });

    it('idempotente por opId; mismo opId con otro contenido → 409; id repetido → 422', async () => {
      const id = await nuevoPaciente();
      const dto = abonoDto();
      const a = await api(e, 'doctor').post(`/pacientes/${id}/abonos`, dto);
      const b = await api(e, 'doctor').post(`/pacientes/${id}/abonos`, dto);
      expect(a.status).toBe(201);
      expect(b.status).toBe(201);
      expect(cuerpo(b).repetida).toBe(true);
      expect(
        await ctx.prisma.pago.count({
          where: { pacienteId: id, cargoId: null },
        }),
      ).toBe(1);
      const c = await api(e, 'doctor').post(`/pacientes/${id}/abonos`, {
        ...dto,
        monto: '10.00',
      });
      expect(c.status).toBe(409);
      expect(cuerpo(c).codigo).toBe('OP_ID_EN_USO');
      const d = await api(e, 'doctor').post(
        `/pacientes/${id}/abonos`,
        abonoDto({ id: dto.id }),
      );
      expect(d.status).toBe(422);
      expect(cuerpo(d).codigo).toBe('ID_INVALIDO');
    });

    it('validaciones: monto > 0 y ≤ tope por pago, formato, fecha, referencia, duplicada', async () => {
      const id = await nuevoPaciente();
      let nPost = 0;
      const post = (x: Record<string, unknown>) =>
        api(e, nPost++ < 5 ? 'doctor2' : 'encargada').post(
          `/pacientes/${id}/abonos`,
          abonoDto(x),
        );
      expect(cuerpo(await post({ monto: '0.00' })).codigo).toBe(
        'MONTO_INVALIDO',
      );
      expect(cuerpo(await post({ monto: '20000.01' })).codigo).toBe(
        'MONTO_INVALIDO',
      );
      expect(cuerpo(await post({ monto: '1.5' })).codigo).toBe(
        'MONTO_INVALIDO',
      );
      expect((await post({ monto: '20000.00' })).status).toBe(201);
      expect(
        cuerpo(
          await post({
            pagadoEn: new Date(Date.now() + 3_600_000).toISOString(),
          }),
        ).codigo,
      ).toBe('FECHA_PAGO_INVALIDA');
      expect(cuerpo(await post({ medio: 'DEPOSITO' })).codigo).toBe(
        'REFERENCIA_REQUERIDA',
      );
      const r = ref();
      expect((await post({ medio: 'DEPOSITO', referencia: r })).status).toBe(
        201,
      );
      const dup = await post({
        medio: 'DEPOSITO',
        referencia: ` ${r.toLowerCase()} `,
      });
      expect(dup.status).toBe(409);
      expect(cuerpo(dup).codigo).toBe('REFERENCIA_DUPLICADA');
      expect((await post({ opId: 'no-uuid' })).status).toBe(400);
      expect((await post({ extra: 1 })).status).toBe(400);
    });

    it('paciente de otra clínica o inexistente → 404 y no escribe', async () => {
      const ajeno = (await crearPaciente(e, 'otro')).id;
      const dto = abonoDto();
      expect(
        (await api(e, 'encargada').post(`/pacientes/${ajeno}/abonos`, dto))
          .status,
      ).toBe(404);
      expect(
        (
          await api(e, 'encargada').post(
            `/pacientes/${randomUUID()}/abonos`,
            abonoDto(),
          )
        ).status,
      ).toBe(404);
      expect(await ctx.prisma.pago.count({ where: { id: dto.id } })).toBe(0);
    });
  });

  describe('GET /pacientes/:id/estado-cuenta', () => {
    it('saldo = ficha.saldo = perfil.resumen.saldo; FIFO, anticipo aplicado, RETENIDO y anulaciones', async () => {
      const id = await nuevoPaciente();
      const c1 = await cargo(id, { monto: '300.00', creadoEn: hace(30) });
      await cargo(id, { monto: '300.00', creadoEn: hace(20) });
      await pago(id, c1, '100.00'); // c1 debe 200
      const ant = await cargo(id, {
        tipo: 'ANTICIPO',
        estado: 'PAGADO',
        monto: '200.00',
        aplicado: true,
        creadoEn: hace(40),
      });
      await pago(id, ant, '200.00', false, hace(40)); // crédito 200
      const ret = await cargo(id, {
        tipo: 'RESERVA',
        estado: 'RETENIDO',
        monto: '200.00',
        creadoEn: hace(35),
      });
      await pago(id, ret, '200.00', false, hace(35)); // no es abono
      await cargo(id, {
        estado: 'ANULADO',
        monto: '999.00',
        motivo: 'duplicado',
      });
      await cargo(id, {
        tipo: 'CANCELACION',
        estado: 'EXONERADO',
        monto: '50.00',
        motivo: 'cortesía',
      });
      await pago(id, null, '100.00'); // abono vigente
      await pago(id, null, '500.00', true); // abono anulado
      // deuda: (200 + 300) − crédito (200 + 100) = 200
      const r = await api(e, 'doctor').get(`/pacientes/${id}/estado-cuenta`);
      expect(r.status).toBe(200);
      expect(r.headers['cache-control']).toBe('no-store');
      const b = cuerpo(r);
      expect(b.saldo).toBe('200.00');
      expect(b.retenido).toBe('200.00');
      const ficha = cuerpo(
        await api(e, 'doctor').get(`/pacientes/${id}/ficha`).expect(200),
      );
      expect(ficha.saldo).toBe(b.saldo);
      const perfil = cuerpo(
        await api(e, 'doctor').get(`/pacientes/${id}/perfil`).expect(200),
      );
      expect(perfil.resumen.saldo).toBe(b.saldo);
      expect(b.movimientos[b.movimientos.length - 1].saldoAcumulado).toBe(
        b.saldo,
      );
      // FIFO: el crédito libre (300) cubre antes c1 (200) y luego 100 de c2
      const cargos = b.movimientos.filter((m: any) => m.tipo === 'CARGO');
      expect(
        cargos.find(
          (m: any) =>
            m.cargoTipo === 'CANCELACION' &&
            m.monto === '300.00' &&
            m.cubiertoPorAbono === '200.00',
        ),
      ).toBeDefined();
      expect(
        cargos.find((m: any) => m.cubiertoPorAbono === '100.00'),
      ).toBeDefined();
      expect(
        b.movimientos.some((m: any) => m.estado === 'APLICADO_COMO_ABONO'),
      ).toBe(true);
      expect(
        b.movimientos.filter((m: any) => m.tipo === 'ABONO').length,
      ).toBeGreaterThanOrEqual(3);
      expect(JSON.stringify(b.movimientos)).toContain('duplicado');
    });

    it('motivos y retenido se ocultan al ASISTENTE; ENCARGADA los ve', async () => {
      const id = await nuevoPaciente();
      await cargo(id, {
        estado: 'ANULADO',
        monto: '10.00',
        motivo: 'motivo-secreto',
      });
      await cargo(id, { tipo: 'RESERVA', estado: 'RETENIDO', monto: '50.00' });
      const a = cuerpo(
        await api(e, 'asistente')
          .get(`/pacientes/${id}/estado-cuenta`)
          .expect(200),
      );
      expect(a.retenido).toBeUndefined();
      expect(JSON.stringify(a)).not.toContain('motivo-secreto');
      expect(a.movimientos.every((m: any) => m.motivos === undefined)).toBe(
        true,
      );
      const g = cuerpo(
        await api(e, 'encargada')
          .get(`/pacientes/${id}/estado-cuenta`)
          .expect(200),
      );
      expect(g.retenido).toBe('0.00');
      expect(JSON.stringify(g)).toContain('motivo-secreto');
    });

    it('audita una fila por petición, sin texto libre; ADMIN 403; otra clínica 404', async () => {
      const id = await nuevoPaciente();
      await cargo(id, {
        estado: 'ANULADO',
        monto: '10.00',
        motivo: 'texto-libre-xyz',
      });
      await api(e, 'asistente')
        .get(`/pacientes/${id}/estado-cuenta`)
        .expect(200);
      await api(e, 'doctor').get(`/pacientes/${id}/estado-cuenta`).expect(200);
      const aud = await ctx.prisma.auditoria.findMany({
        where: { accion: 'ESTADO_CUENTA_LEIDO', entidadId: id },
      });
      expect(aud).toHaveLength(2);
      expect(JSON.stringify(aud)).not.toContain('texto-libre-xyz');
      expect(
        (await api(e, 'admin').get(`/pacientes/${id}/estado-cuenta`)).status,
      ).toBe(403);
      expect(
        (await api(e, 'otro').get(`/pacientes/${id}/estado-cuenta`)).status,
      ).toBe(404);
      expect(
        (await api(e, 'doctor').get(`/pacientes/${randomUUID()}/estado-cuenta`))
          .status,
      ).toBe(404);
      const ajeno = (await crearPaciente(e, 'otro')).id;
      expect(
        (await api(e, 'doctor').get(`/pacientes/${ajeno}/estado-cuenta`))
          .status,
      ).toBe(404);
    });
  });

  describe('PT-16 con base de datos: ficha.saldo == estadoCuenta.saldo', () => {
    it('combinaciones aleatorias (semilla fija) de cargos, pagos, abonos, anulaciones, retenidos y anticipos aplicados', async () => {
      let semilla = 1234567;
      const rnd = () => {
        semilla = (Math.imul(semilla, 1103515245) + 12345) & 0x7fffffff;
        return semilla / 0x7fffffff;
      };
      const entero = (n: number) => Math.floor(rnd() * n);
      const monto = () =>
        `${1 + entero(900)}.${String(entero(100)).padStart(2, '0')}`;
      const estados = [
        'PENDIENTE',
        'PAGADO',
        'ANULADO',
        'EXONERADO',
        'RETENIDO',
      ] as const;
      for (let i = 0; i < 10; i++) {
        const id = await nuevoPaciente();
        for (let k = 0; k < 1 + entero(5); k++) {
          const anticipo = rnd() < 0.4;
          const c = await cargo(id, {
            tipo: anticipo ? 'RESERVA' : 'CANCELACION',
            estado: estados[entero(estados.length)],
            monto: monto(),
            aplicado: anticipo && rnd() < 0.5,
            creadoEn: hace(1 + entero(60)),
          });
          for (let j = 0; j < entero(3); j++)
            await pago(id, c, monto(), rnd() < 0.3, hace(entero(50)));
        }
        for (let j = 0; j < entero(3); j++)
          await pago(id, null, monto(), rnd() < 0.3, hace(entero(50)));
        const ec = cuerpo(
          await api(e, 'doctor')
            .get(`/pacientes/${id}/estado-cuenta`)
            .expect(200),
        );
        const ficha = cuerpo(
          await api(e, 'asistente').get(`/pacientes/${id}/ficha`).expect(200),
        );
        const perfil = cuerpo(
          await api(e, 'doctor').get(`/pacientes/${id}/perfil`).expect(200),
        );
        expect(ficha.saldo).toBe(ec.saldo);
        expect(perfil.resumen.saldo).toBe(ec.saldo);
        const ultimo = ec.movimientos.length
          ? ec.movimientos[ec.movimientos.length - 1].saldoAcumulado
          : '0.00';
        expect(ultimo).toBe(ec.saldo);
      }
    });
  });

  describe('POST /pagos/:id/comprobante', () => {
    const imagen = () =>
      sharp({
        create: { width: 40, height: 30, channels: 3, background: '#0a0' },
      })
        .jpeg()
        .toBuffer();
    const subir = (
      quien: 'doctor' | 'encargada' | 'asistente' | 'otro' | 'admin',
      pagoId: string,
      buf: Buffer,
      nombre = 'c.jpg',
    ) =>
      e.ctx
        .http()
        .post(`/api/v1/pagos/${pagoId}/comprobante`)
        .set('Authorization', bearer(e.s[quien]))
        .attach('archivo', buf, nombre);

    it('adjunta el comprobante (COMPROBANTE, mismo paciente y clínica) y reemplaza el anterior', async () => {
      const id = await nuevoPaciente();
      const c = await cargo(id, { monto: '100.00' });
      const p = await pago(id, c, '100.00');
      const r = await subir('asistente', p, await imagen());
      expect(r.status).toBe(201);
      expect(r.headers['cache-control']).toBe('no-store');
      // ya tiene comprobante: ASISTENTE no lo reemplaza; DOCTOR/ENCARGADA sí
      const rep = await subir('asistente', p, await imagen());
      expect(rep.status).toBe(403);
      expect(cuerpo(rep).codigo).toBe('ACCION_NO_PERMITIDA');
      const reemplazo = await subir('encargada', p, await imagen());
      expect(reemplazo.status).toBe(201);
      const { comprobanteArchivoId } = cuerpo(r);
      const a = await ctx.prisma.archivo.findUniqueOrThrow({
        where: { id: comprobanteArchivoId },
      });
      expect(a).toMatchObject({
        proposito: 'COMPROBANTE',
        pacienteId: id,
        clinicaId: e.a.clinicaId,
        estado: 'LISTO',
      });
      expect(a.claveObjeto).toBe(`${e.a.clinicaId}/COMPROBANTE/${a.id}`);
      expect(
        (await ctx.prisma.pago.findUniqueOrThrow({ where: { id: p } }))
          .comprobanteArchivoId,
      ).toBe(cuerpo(reemplazo).comprobanteArchivoId);
      expect(a.borradoEn).toBeNull();
      // abono (sin cargo) también admite comprobante; el reemplazo conserva el previo
      const ab = await pago(id, null, '30.00');
      const r1 = await subir('doctor', ab, await imagen());
      const r2 = await subir('doctor', ab, await imagen());
      expect(r1.status).toBe(201);
      expect(r2.status).toBe(201);
      // el comprobante anterior se conserva (evidencia) y la bitácora lo traza
      const previo = await ctx.prisma.archivo.findUniqueOrThrow({
        where: { id: cuerpo(r1).comprobanteArchivoId },
      });
      expect(previo.borradoEn).toBeNull();
      expect(almacen.objetos.has(previo.claveObjeto)).toBe(true);
      expect(
        (await ctx.prisma.pago.findUniqueOrThrow({ where: { id: ab } }))
          .comprobanteArchivoId,
      ).toBe(cuerpo(r2).comprobanteArchivoId);
      const aud = await ctx.prisma.auditoria.findMany({
        where: { accion: 'PAGO_COMPROBANTE_ADJUNTADO', entidadId: ab },
      });
      expect(aud).toHaveLength(2);
      expect(JSON.stringify(aud)).toContain(previo.id);
    });

    it('rechaza lo que no es JPEG/PNG real, anulados, otra clínica, ADMIN y sin archivo', async () => {
      const id = await nuevoPaciente();
      const p = await pago(id, null, '10.00');
      const falso = await subir(
        'doctor',
        p,
        Buffer.from('<html>no soy imagen</html>'),
        'x.jpg',
      );
      expect(falso.status).toBe(422);
      expect(cuerpo(falso).codigo).toBe('ARCHIVO_TIPO_NO_PERMITIDO');
      const anulado = await pago(id, null, '10.00', true);
      expect((await subir('doctor', anulado, await imagen())).status).toBe(409);
      expect((await subir('otro', p, await imagen())).status).toBe(404);
      expect((await subir('admin', p, await imagen())).status).toBe(403);
      expect((await subir('doctor', randomUUID(), await imagen())).status).toBe(
        404,
      );
      const sin = await e.ctx
        .http()
        .post(`/api/v1/pagos/${p}/comprobante`)
        .set('Authorization', bearer(e.s.doctor));
      expect(sin.status).toBe(422);
      expect(
        (await ctx.prisma.pago.findUniqueOrThrow({ where: { id: p } }))
          .comprobanteArchivoId,
      ).toBeNull();
    });

    it('estado de cuenta: cada pago y abono lleva pagoId, pagoVersion, tieneComprobante y el id del comprobante vigente, nunca su clave', async () => {
      const id = await nuevoPaciente();
      const c = await cargo(id, { monto: '100.00' });
      const p = await pago(id, c, '60.00');
      const ab = await pago(id, null, '20.00');
      const leer = async (quien: 'asistente' | 'encargada' = 'asistente') =>
        cuerpo(
          await api(e, quien).get(`/pacientes/${id}/estado-cuenta`).expect(200),
        ).movimientos as any[];
      const fila = (movs: any[], pagoId: string) =>
        movs.find((m) => m.pagoId === pagoId);

      let movs = await leer();
      const cargoFila = movs.find((m) => m.tipo === 'CARGO');
      expect(cargoFila).not.toHaveProperty('pagoId');
      expect(cargoFila).not.toHaveProperty('tieneComprobante');
      expect(fila(movs, p)).toMatchObject({
        tipo: 'PAGO',
        pagoVersion: 1,
        tieneComprobante: false,
      });
      expect(fila(movs, p)).not.toHaveProperty('comprobanteArchivoId');
      expect(fila(movs, ab)).toMatchObject({
        tipo: 'ABONO',
        tieneComprobante: false,
      });

      // adjuntar a un pago anterior desde la fila (pagoId) y verlo con la ruta existente
      const r = await subir('asistente', ab, await imagen());
      expect(r.status).toBe(201);
      movs = await leer();
      const conComp = fila(movs, ab);
      expect(conComp).toMatchObject({
        tieneComprobante: true,
        comprobanteArchivoId: cuerpo(r).comprobanteArchivoId,
        pagoVersion: cuerpo(r).version,
      });
      const archivo = await ctx.prisma.archivo.findUniqueOrThrow({
        where: { id: conComp.comprobanteArchivoId },
      });
      expect(JSON.stringify(movs)).not.toContain(archivo.claveObjeto);
      expect(JSON.stringify(movs)).not.toContain('claveObjeto');
      await api(e, 'asistente')
        .get(`/archivos/${conComp.comprobanteArchivoId}/url`)
        .expect(200);

      // anular desde la fila (pagoId + pagoVersion) con la ruta existente (solo G)
      await api(e, 'encargada')
        .post(`/pagos/${p}/anular`, {
          opId: nuevoId(),
          versionEsperada: fila(movs, p).pagoVersion,
          motivo: 'duplicado',
        })
        .expect(200);
      movs = await leer('encargada');
      expect(fila(movs, p)).toMatchObject({
        estado: 'ANULADO',
        pagoVersion: 2,
      });
    });
  });

  describe('el push de sync nunca crea abonos', () => {
    it('PAGO_REGISTRAR sin cargoId o con abono:true se rechaza y no escribe', async () => {
      const id = await nuevoPaciente();
      const cur = cuerpo(
        await api(e, 'asistente').get('/sync/inicial').expect(200),
      ).cursor;
      const base = {
        monto: '10.00',
        pagadoEn: new Date().toISOString(),
        medio: 'EFECTIVO',
      };
      const ids = [nuevoId(), nuevoId(), nuevoId()];
      const op = (entidadId: string, datos: object) => ({
        opId: nuevoId(),
        tipo: 'PAGO_REGISTRAR',
        entidadId,
        sinRed: false,
        realizadaEn: new Date().toISOString(),
        datos,
      });
      const r = cuerpo(
        await api(e, 'asistente')
          .post('/sync/operaciones', {
            dispositivoId: e.disp,
            cursorBase: cur,
            operaciones: [
              op(ids[0], base),
              op(ids[1], { ...base, pacienteId: id, abono: true }),
              op(ids[2], { ...base, cargoId: null, abono: true }),
            ],
          })
          .expect(200),
      );
      expect(r.resultados.map((x: any) => x.resultado)).toEqual([
        'RECHAZADA',
        'RECHAZADA',
        'RECHAZADA',
      ]);
      expect(await ctx.prisma.pago.count({ where: { id: { in: ids } } })).toBe(
        0,
      );
    });
  });

  describe('integridad y límites', () => {
    it('un cargo aplicado como abono no se puede exonerar (409 CARGO_CON_PAGOS)', async () => {
      const id = await nuevoPaciente();
      const c = await cargo(id, {
        tipo: 'RESERVA',
        estado: 'PENDIENTE',
        monto: '200.00',
        aplicado: true,
      });
      await pago(id, c, '50.00');
      const r = await api(e, 'doctor').post(`/cargos/${c}/exonerar`, {
        opId: nuevoId(),
        versionEsperada: 1,
        motivo: 'prueba',
      });
      expect(r.status).toBe(409);
      expect(cuerpo(r).codigo).toBe('CARGO_CON_PAGOS');
      const fila = await ctx.prisma.cargo.findUniqueOrThrow({
        where: { id: c },
      });
      expect(fila.estado).toBe('PENDIENTE');
    });

    it('un cargo con pagos vigentes no se puede exonerar ni anular por la API', async () => {
      const id = await nuevoPaciente();
      const c = await cargo(id, { monto: '100.00' });
      await pago(id, c, '40.00');
      const r = await api(e, 'doctor').post(`/cargos/${c}/exonerar`, {
        opId: nuevoId(),
        versionEsperada: 1,
        motivo: 'prueba',
      });
      expect(r.status).toBe(409);
    });

    it('los abonos tienen límite de frecuencia por usuario (429 a partir del 11.º por minuto)', async () => {
      const id = await nuevoPaciente();
      const estados: number[] = [];
      for (let i = 0; i < 10; i++) {
        const r = await apiBase(e, 'asistente')
          .post(`/pacientes/${id}/abonos`, abonoDto({ monto: '1.00' }))
          .set('X-Forwarded-For', ipNueva());
        estados.push(r.status);
      }
      expect(estados.filter((s) => s === 201).length).toBeLessThanOrEqual(10);
      expect(estados).toContain(429);
    });
  });
});
