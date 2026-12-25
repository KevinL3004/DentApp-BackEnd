import { randomUUID } from 'node:crypto';
import { Contexto, crearApp } from './helpers/app';
import {
  api,
  crearPaciente,
  cuerpo,
  Entorno,
  nuevoId,
  prepararEntorno,
  proximo,
} from './helpers/agenda';
import { renovarEpoca } from '../src/cli/nueva-epoca-sync.core';
import { AuditoriaService } from '../src/modules/auditoria/auditoria.service';

type Quien = keyof Entorno['s'];

describe('Agenda: endurecimiento tras la revisión (e2e)', () => {
  let ctx: Contexto;
  let e: Entorno;
  let d1: string;
  let motivos: Record<string, { id: string }>;
  beforeAll(async () => {
    ctx = await crearApp();
    e = await prepararEntorno(ctx, 'en');
    d1 = e.a.usuarios.doctor.id;
    const cfg = cuerpo(await api(e, 'doctor').get('/agenda/configuracion'));
    motivos = Object.fromEntries(
      cfg.catalogos.MOTIVO_CANCELACION.map((m: any) => [m.codigo, m]),
    );
  });
  afterAll(() => ctx.app.close());

  const pull = (quien: Quien, disp = e.disp) =>
    ctx
      .http()
      .get('/api/v1/sync/inicial')
      .set('Authorization', `Bearer ${e.s[quien].accessToken}`)
      .set('X-Dispositivo-Id', disp);
  /** Descarga como lo haría el móvil: la carga inicial y un pull incremental (que registra el cursor entregado). */
  const cursor = async (quien: Quien, disp = e.disp) => {
    const ini = cuerpo(await pull(quien, disp).expect(200)).cursor as string;
    const inc = await ctx
      .http()
      .get(`/api/v1/sync/cambios?desde=${ini}`)
      .set('Authorization', `Bearer ${e.s[quien].accessToken}`)
      .set('X-Dispositivo-Id', disp)
      .expect(200);
    return cuerpo(inc).cursor as string;
  };
  const lote = (
    quien: Quien,
    operaciones: object[],
    cursorBase: string,
    disp = e.disp,
  ) =>
    api(e, quien).post('/sync/operaciones', {
      dispositivoId: disp,
      cursorBase,
      operaciones,
    });
  const op = (
    tipo: string,
    entidadId: string,
    datos: object,
    extra: object = {},
  ) => ({
    opId: nuevoId(),
    tipo,
    entidadId,
    sinRed: false,
    realizadaEn: new Date().toISOString(),
    datos,
    ...extra,
  });
  const una = async (
    quien: Quien,
    o: object,
    cursorBase: string,
    disp = e.disp,
  ) =>
    cuerpo(await lote(quien, [o], cursorBase, disp).expect(200)).resultados[0];

  describe('M-1: el servidor no cree el cursorBase del teléfono', () => {
    it('un choque que el teléfono ya había descargado se rechaza aunque declare un cursorBase viejo; uno posterior sí es conflicto', async () => {
      const { id: p1 } = await crearPaciente(e, 'doctor');
      const { id: p2 } = await crearPaciente(e, 'doctor');
      const inicio = proximo(2, 9, 0, 3, 50);
      await api(e, 'doctor')
        .post('/agenda/citas', {
          opId: nuevoId(),
          id: nuevoId(),
          pacienteId: p1,
          doctorId: d1,
          inicio,
        })
        .expect(201);
      const c = await cursor('asistente'); // el teléfono ya descargó la cita que choca
      const epoca = c.split(':')[0];
      const mentira = await una(
        'asistente',
        op(
          'CITA_CREAR',
          nuevoId(),
          { pacienteId: p2, doctorId: d1, inicio },
          { sinRed: true, cursorBase: `${epoca}:0` },
        ),
        `${epoca}:0`,
      );
      expect(mentira).toMatchObject({
        resultado: 'RECHAZADA',
        codigo: 'SOLAPE_DOCTOR',
      });
      // una cita que llega DESPUÉS de lo descargado sí es un conflicto legítimo
      const inicio2 = proximo(2, 10, 0, 3, 50);
      await api(e, 'doctor')
        .post('/agenda/citas', {
          opId: nuevoId(),
          id: nuevoId(),
          pacienteId: p1,
          doctorId: d1,
          inicio: inicio2,
        })
        .expect(201);
      const ok = await una(
        'asistente',
        op(
          'CITA_CREAR',
          nuevoId(),
          { pacienteId: p2, doctorId: d1, inicio: inicio2 },
          { sinRed: true, cursorBase: c },
        ),
        c,
      );
      expect(ok.resultado).toBe('CONFLICTO_HORARIO');
    });

    it('un dispositivo que nunca descargó nada, o un cursorBase mayor que lo descargado, no se creen', async () => {
      const { id: p1 } = await crearPaciente(e, 'doctor');
      const { id: p2 } = await crearPaciente(e, 'doctor');
      const c = await cursor('asistente');
      const inicio = proximo(2, 11, 0, 3, 50);
      await api(e, 'doctor')
        .post('/agenda/citas', {
          opId: nuevoId(),
          id: nuevoId(),
          pacienteId: p1,
          doctorId: d1,
          inicio,
        })
        .expect(201);
      const sinPull = randomUUID();
      const r1 = await una(
        'asistente',
        op(
          'CITA_CREAR',
          nuevoId(),
          { pacienteId: p2, doctorId: d1, inicio },
          { sinRed: true, cursorBase: c },
        ),
        c,
        sinPull,
      );
      expect(r1).toMatchObject({
        resultado: 'RECHAZADA',
        codigo: 'SOLAPE_DOCTOR',
      });
      const [epoca, valor] = c.split(':');
      const adelantado = `${epoca}:${Number(valor) + 5}`;
      const r2 = await una(
        'asistente',
        op(
          'CITA_CREAR',
          nuevoId(),
          { pacienteId: p2, doctorId: d1, inicio },
          { sinRed: true, cursorBase: adelantado },
        ),
        adelantado,
      );
      expect(r2).toMatchObject({
        resultado: 'RECHAZADA',
        codigo: 'SOLAPE_DOCTOR',
      });
    });
  });

  describe('B-1: los rechazos guardados no llevan datos personales', () => {
    it('BLOQUEO_CON_CITAS rechazado en el push no guarda nombres y al repetirlo responde solo el código', async () => {
      const { id: p } = await crearPaciente(e, 'doctor', {
        nombres: 'Nombrequeno',
        apellidos: 'Apellidoraro',
      });
      const inicio = proximo(3, 9, 0, 3, 51);
      const fin = proximo(3, 10, 0, 3, 51);
      await api(e, 'doctor')
        .post('/agenda/citas', {
          opId: nuevoId(),
          id: nuevoId(),
          pacienteId: p,
          doctorId: d1,
          inicio,
        })
        .expect(201);
      const c = await cursor('encargada');
      const o = op('BLOQUEO_CREAR', nuevoId(), {
        inicio,
        fin,
        tipo: 'CURSO',
        doctorId: d1,
      });
      const r = await una('encargada', o, c);
      expect(r).toMatchObject({
        resultado: 'RECHAZADA',
        codigo: 'BLOQUEO_CON_CITAS',
      });
      expect(JSON.stringify(r.detalle)).toContain('Nombrequeno'); // la respuesta en vivo sí lo trae (la ve un gestor)
      const fila = await ctx.prisma.syncOperacion.findFirstOrThrow({
        where: { opId: o.opId },
      });
      expect(JSON.stringify(fila.respuesta)).not.toMatch(
        /Nombrequeno|Apellidoraro|pacienteNombre/,
      );
      const rep = await una('encargada', o, c);
      expect(rep).toMatchObject({
        resultado: 'RECHAZADA',
        codigo: 'BLOQUEO_CON_CITAS',
      });
      expect(rep.detalle).toBeUndefined();
    });
  });

  describe('B-3 y B-4: incidentes y dispositivos', () => {
    it('incidentes: tope de operacionesPerdidas y 5 por hora y usuario', async () => {
      const cuerpoInc = {
        tipo: 'DATOS_LOCALES_DESCARTADOS',
        motivo: 'LLAVE_PERDIDA',
        operacionesPerdidas: 3,
      };
      await api(e, 'otro')
        .post('/sync/incidentes', { ...cuerpoInc, operacionesPerdidas: 1001 })
        .expect(400);
      for (let i = 0; i < 5; i++)
        await api(e, 'otro').post('/sync/incidentes', cuerpoInc).expect(204);
      const r = await api(e, 'otro')
        .post('/sync/incidentes', cuerpoInc)
        .expect(429);
      expect(cuerpo(r).codigo).toBe('DEMASIADOS_INTENTOS');
    });

    it('un usuario no puede registrar más de 10 dispositivos', async () => {
      const ya = await ctx.prisma.dispositivoSync.count({
        where: { usuarioId: e.a.usuarios.encargada.id },
      });
      for (let i = ya; i < 10; i++)
        await pull('encargada', randomUUID()).expect(200);
      const r = await pull('encargada', randomUUID()).expect(422);
      expect(cuerpo(r).codigo).toBe('DEMASIADOS_DISPOSITIVOS');
      // un dispositivo ya conocido sigue funcionando
      await pull('encargada', e.disp).expect(200);
    });
  });

  describe('B-6, I-2 y menores: restricciones de la BD', () => {
    it('FK compuestas: bloqueos y horarios no apuntan a usuarios de otra clínica', async () => {
      const otroDoctor = e.b.usuarios.doctor.id;
      const ahora = Date.now() + 5 * 86_400_000;
      const base = {
        clinicaId: e.a.clinicaId,
        inicio: new Date(Math.floor(ahora / 60_000) * 60_000),
        fin: new Date(Math.floor(ahora / 60_000) * 60_000 + 3_600_000),
        tipo: 'CURSO' as const,
        origen: 'WEB' as const,
        creadoPorId: d1,
      };
      await expect(
        ctx.prisma.bloqueo.create({
          data: { ...base, id: nuevoId(), doctorId: otroDoctor },
        }),
      ).rejects.toThrow();
      await expect(
        ctx.prisma.bloqueo.create({
          data: { ...base, id: nuevoId(), creadoPorId: otroDoctor },
        }),
      ).rejects.toThrow();
      await expect(
        ctx.prisma.horarioAtencion.create({
          data: { clinicaId: e.a.clinicaId, doctorId: otroDoctor, dias: [] },
        }),
      ).rejects.toThrow();
      await ctx.prisma.bloqueo.create({
        data: { ...base, id: nuevoId(), doctorId: d1 },
      });
    });

    it('CHECK de minutos exactos, referencia en blanco e índices nuevos', async () => {
      const { id: p } = await crearPaciente(e, 'doctor');
      const t = new Date(
        Math.floor((Date.now() + 9 * 86_400_000) / 60_000) * 60_000 + 30_000,
      );
      const base = {
        clinicaId: e.a.clinicaId,
        pacienteId: p,
        doctorId: d1,
        estadoCambiadoPorId: d1,
        creadoPorId: d1,
        esPrimeraCita: false,
        duracionMin: 30,
      };
      await expect(
        ctx.prisma.cita.create({
          data: {
            ...base,
            id: nuevoId(),
            inicio: t,
            fin: new Date(t.getTime() + 1_800_000),
          },
        }),
      ).rejects.toThrow();
      await expect(
        ctx.prisma.bloqueo.create({
          data: {
            id: nuevoId(),
            clinicaId: e.a.clinicaId,
            inicio: t,
            fin: new Date(t.getTime() + 3_600_000),
            tipo: 'CURSO',
            origen: 'WEB',
            creadoPorId: d1,
          },
        }),
      ).rejects.toThrow();
      const idx = await ctx.prisma.$queryRaw<
        { indexname: string }[]
      >`SELECT indexname FROM pg_indexes WHERE tablename IN ('citas','bloqueos','cargos','pagos')`;
      const nombres = idx.map((x) => x.indexname);
      for (const n of [
        'citas_activas_inicio_idx',
        'bloqueos_clinicaId_fin_idx',
        'cargos_clinicaId_citaId_idx',
        'pagos_clinicaId_cargoId_idx',
      ])
        expect(nombres).toContain(n);
    });
  });

  describe('B-7 y B-8: token de página y horizonte', () => {
    it('un token de página con id mal formado → 422, no 500', async () => {
      const c = await cursor('asistente');
      const token = Buffer.from(
        JSON.stringify({
          c,
          h: '2026-12-01',
          s: 'pacientes',
          k: { id: '------------------------------------' },
        }),
      ).toString('base64url');
      const r = await api(e, 'asistente')
        .get(`/sync/inicial?pagina=${token}`)
        .expect(422);
      expect(cuerpo(r).codigo).toBe('CURSOR_INVALIDO');
    });

    it('citas y bloqueos más allá de 2 años → 422 FECHA_FUERA_DE_RANGO', async () => {
      const { id: p } = await crearPaciente(e, 'doctor');
      const lejos = new Date(Date.now() + 3 * 365 * 86_400_000);
      lejos.setUTCHours(15, 0, 0, 0);
      const inicio = lejos.toISOString();
      const r = await api(e, 'doctor')
        .post('/agenda/citas', {
          opId: nuevoId(),
          id: nuevoId(),
          pacienteId: p,
          doctorId: d1,
          inicio,
          confirmarFueraDeHorario: true,
        })
        .expect(422);
      expect(cuerpo(r).codigo).toBe('FECHA_FUERA_DE_RANGO');
      const b = await api(e, 'doctor')
        .post('/agenda/bloqueos', {
          opId: nuevoId(),
          id: nuevoId(),
          inicio,
          fin: new Date(lejos.getTime() + 3_600_000).toISOString(),
          tipo: 'CURSO',
        })
        .expect(422);
      expect(cuerpo(b).codigo).toBe('FECHA_FUERA_DE_RANGO');
    });
  });

  describe('I-1 y M-3: conflictos y cancelación por la clínica', () => {
    it('cancelar, atender o no asistir una cita en conflicto lo resuelve y libera cupo', async () => {
      const { id: p1 } = await crearPaciente(e, 'doctor');
      const { id: p2 } = await crearPaciente(e, 'doctor');
      const inicio = proximo(4, 9, 0, 3, 52);
      const c0 = await cursor('doctor2');
      await api(e, 'doctor')
        .post('/agenda/citas', {
          opId: nuevoId(),
          id: nuevoId(),
          pacienteId: p1,
          doctorId: d1,
          inicio,
        })
        .expect(201);
      const cid = nuevoId();
      const r = await una(
        'doctor2',
        op(
          'CITA_CREAR',
          cid,
          { pacienteId: p2, doctorId: d1, inicio },
          { sinRed: true, cursorBase: c0 },
        ),
        c0,
      );
      expect(r.resultado).toBe('CONFLICTO_HORARIO');
      const enConflicto = () =>
        ctx.prisma.cita.count({
          where: {
            creadoPorId: e.a.usuarios.doctor2.id,
            conflicto: { not: null },
            estado: { in: ['AGENDADA', 'CONFIRMADA'] },
          },
        });
      expect(await enConflicto()).toBe(1);
      const can = cuerpo(
        await api(e, 'doctor')
          .post(`/agenda/citas/${cid}/cancelar`, {
            opId: nuevoId(),
            versionEsperada: r.entidades.citas[0].version,
            canceladaPor: 'CLINICA',
            motivoCancelacionId: motivos.ENFERMEDAD.id,
          })
          .expect(200),
      );
      expect(can.entidades.citas[0]).toMatchObject({
        estado: 'CANCELADA',
        conflicto: null,
      });
      const aud = await ctx.prisma.auditoria.findFirst({
        where: { accion: 'CITA_CONFLICTO_RESUELTO', entidadId: cid },
      });
      expect(aud?.cambio).toMatchObject({
        conflictoAnterior: 'SOLAPE_DOCTOR',
        via: 'CANCELADA',
      });
      expect(await enConflicto()).toBe(0);
    });

    it('cancelar por la clínica con el anticipo pagado lo deja como saldo a favor (B4)', async () => {
      const { id: p } = await crearPaciente(e, 'doctor');
      const a = cuerpo(
        await api(e, 'asistente')
          .post('/agenda/citas', {
            opId: nuevoId(),
            id: nuevoId(),
            pacienteId: p,
            doctorId: d1,
            inicio: proximo(5, 9, 0, 3, 53),
          })
          .expect(201),
      );
      const anticipo = a.entidades.cargos[0];
      await api(e, 'asistente')
        .post(`/cargos/${anticipo.id}/pagos`, {
          opId: nuevoId(),
          id: nuevoId(),
          monto: '200.00',
          pagadoEn: new Date().toISOString(),
          medio: 'EFECTIVO',
        })
        .expect(201);
      const c = cuerpo(
        await api(e, 'doctor')
          .post(`/agenda/citas/${a.entidades.citas[0].id}/cancelar`, {
            opId: nuevoId(),
            versionEsperada: 1,
            canceladaPor: 'CLINICA',
            motivoCancelacionId: motivos.ENFERMEDAD.id,
          })
          .expect(200),
      );
      // ni cobro de cancelación ni anticipo perdido: el pago pasa a contar como abono
      expect(c.entidades.cargos.map((x: any) => x.id)).toEqual([anticipo.id]);
      const guardado = await ctx.prisma.cargo.findUniqueOrThrow({
        where: { id: anticipo.id },
      });
      expect(guardado.estado).toBe('PAGADO');
      expect(guardado.aplicadoComoAbonoEn).not.toBeNull();
      const b = cuerpo(
        await api(e, 'asistente')
          .post('/agenda/citas', {
            opId: nuevoId(),
            id: nuevoId(),
            pacienteId: p,
            doctorId: d1,
            inicio: proximo(5, 10, 0, 3, 53),
          })
          .expect(201),
      );
      expect(b.entidades.cargos).toEqual([]); // el anticipo vigente sirve para la nueva cita
    });
  });

  describe('I-3: nueva época del cursor', () => {
    it('renovarEpoca invalida los cursores anteriores y audita', async () => {
      const c = await cursor('asistente');
      await api(e, 'asistente').get(`/sync/cambios?desde=${c}`).expect(200);
      const n = await renovarEpoca(
        ctx.prisma,
        ctx.app.get(AuditoriaService),
        e.a.clinicaId,
      );
      expect(n).toBe(1);
      const r = await api(e, 'asistente')
        .get(`/sync/cambios?desde=${c}`)
        .expect(409);
      expect(cuerpo(r).codigo).toBe('CURSOR_INVALIDO');
      expect(
        await ctx.prisma.auditoria.count({
          where: { clinicaId: e.a.clinicaId, accion: 'SYNC_EPOCA_RENOVADA' },
        }),
      ).toBe(1);
      await pull('asistente').expect(200);
    });
  });

  it('la búsqueda de pacientes exige 3 caracteres', async () => {
    await api(e, 'asistente').get('/pacientes?q=ab').expect(400);
    await api(e, 'asistente').get('/pacientes?q=abc').expect(200);
  });
});
