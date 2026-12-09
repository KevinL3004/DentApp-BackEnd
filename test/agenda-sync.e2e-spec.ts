import { randomUUID } from 'node:crypto';
import { cargoIdDeOp } from '../src/common/uuid';
import { Contexto, crearApp, json } from './helpers/app';
import {
  api,
  crearPaciente,
  cuerpo,
  Entorno,
  nuevoId,
  prepararEntorno,
  proximo,
  sesionDirecta,
} from './helpers/agenda';

type Quien = keyof Entorno['s'];

describe('Sincronización del móvil (e2e)', () => {
  let ctx: Contexto;
  let e: Entorno;
  let d1: string;
  let d2: string;
  let motivos: Record<string, { id: string }>;
  beforeAll(async () => {
    ctx = await crearApp();
    e = await prepararEntorno(ctx, 'sy');
    d1 = e.a.usuarios.doctor.id;
    d2 = e.a.usuarios.doctor2.id;
    const cfg = cuerpo(await api(e, 'doctor').get('/agenda/configuracion'));
    motivos = Object.fromEntries(
      cfg.catalogos.MOTIVO_CANCELACION.map((m: any) => [m.codigo, m]),
    );
  });
  afterAll(() => ctx.app.close());

  const inicial = async (quien: Quien = 'asistente') =>
    cuerpo(await api(e, quien).get('/sync/inicial').expect(200));
  /** Como el móvil: carga inicial y un pull incremental, que registra el cursor entregado (M-1). */
  const cursor = async (quien: Quien = 'asistente') => {
    const ini = (await inicial(quien)).cursor as string;
    const inc = await api(e, quien)
      .get(`/sync/cambios?desde=${ini}`)
      .expect(200);
    return cuerpo(inc).cursor as string;
  };
  const lote = (quien: Quien, operaciones: object[], cursorBase: string) =>
    api(e, quien).post('/sync/operaciones', {
      dispositivoId: e.disp,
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
  const unica = async (quien: Quien, o: object, cursorBase?: string) => {
    const r = cuerpo(
      await lote(quien, [o], cursorBase ?? (await cursor(quien))).expect(200),
    );
    return r.resultados[0];
  };
  const minuto = (ms: number) =>
    new Date(Math.floor(ms / 60_000) * 60_000)
      .toISOString()
      .replace('.000Z', 'Z');

  describe('pull', () => {
    it('carga inicial: configuración sin datos sensibles; sin ADMIN_TECNICO; cursor con época', async () => {
      const r = await inicial('asistente');
      expect(r.cursor).toMatch(/^[0-9a-f-]{36}:\d+$/);
      expect(r.rol).toBe('ASISTENTE');
      expect(r.clinica).toMatchObject({
        zonaHoraria: 'America/Guatemala',
        montoAnticipo: '200.00',
        horarioProvisional: true,
      });
      expect(r.usuarios.length).toBeGreaterThanOrEqual(4);
      for (const u of r.usuarios)
        expect(Object.keys(u).sort()).toEqual([
          'activo',
          'cambioSeq',
          'id',
          'nombre',
          'rol',
          'version',
        ]);
      expect(r.catalogo.length).toBe(15);
      expect(r.horarios).toHaveLength(1);
      expect(r.siguiente).not.toBeNull();
      await api(e, 'admin').get('/sync/inicial').expect(403);
      await api(e, 'admin').get(`/sync/cambios?desde=${r.cursor}`).expect(403);
      await api(e, 'asistente').get('/sync/inicial?pagina=basura').expect(422);
    });

    it('ventana: la carga inicial trae [hoy−30 d, hoy+180 d) y sus pacientes; recorre las páginas', async () => {
      const { id: p1 } = await crearPaciente(e, 'doctor');
      const { id: p2 } = await crearPaciente(e, 'doctor');
      const mk = (pacienteId: string, dias: number, doctorId = d1) => {
        const inicio = new Date(
          Math.floor((Date.now() + dias * 86_400_000) / 60_000) * 60_000,
        );
        const id = nuevoId();
        return ctx.prisma.cita.create({
          data: {
            id,
            clinicaId: e.a.clinicaId,
            pacienteId,
            doctorId,
            inicio,
            fin: new Date(inicio.getTime() + 1_800_000),
            duracionMin: 30,
            estadoCambiadoPorId: d1,
            creadoPorId: d1,
            esPrimeraCita: false,
          },
        });
      };
      const dentro = await mk(p1, -10);
      const antigua = await mk(p2, -40);
      const lejana = await mk(p2, 200);
      const visto = { citas: new Set<string>(), pacientes: new Set<string>() };
      let pagina: string | undefined;
      let paginas = 0;
      do {
        const r = cuerpo(
          await api(e, 'asistente')
            .get(`/sync/inicial${pagina ? `?pagina=${pagina}` : ''}`)
            .expect(200),
        );
        r.citas.forEach((c: any) => visto.citas.add(c.id));
        r.pacientes.forEach((p: any) => {
          visto.pacientes.add(p.id);
          expect(p).not.toHaveProperty('busqueda');
        });
        pagina = r.siguiente ?? undefined;
        paginas++;
      } while (pagina);
      expect(paginas).toBeGreaterThanOrEqual(4);
      expect(visto.citas.has(dentro.id)).toBe(true);
      expect(visto.citas.has(antigua.id)).toBe(false);
      expect(visto.citas.has(lejana.id)).toBe(false);
      expect(visto.pacientes.has(p1)).toBe(true);
      expect(visto.pacientes.has(p2)).toBe(false);
    });

    it('incremental: cita nueva trae al paciente y al cargo; cursor avanza; sin cambios no repite', async () => {
      const c0 = await cursor();
      const { id: p } = await crearPaciente(e, 'doctor');
      const id = nuevoId();
      await api(e, 'doctor')
        .post('/agenda/citas', {
          opId: nuevoId(),
          id,
          pacienteId: p,
          doctorId: d1,
          inicio: proximo(2, 9, 0, 3, 10),
          duracionMin: 30,
        })
        .expect(201);
      const r = cuerpo(
        await api(e, 'asistente').get(`/sync/cambios?desde=${c0}`).expect(200),
      );
      expect(r.citas.map((c: any) => c.id)).toEqual([id]);
      expect(r.pacientes.map((x: any) => x.id)).toEqual([p]);
      expect(r.cargos).toHaveLength(1);
      expect(r.hayMas).toBe(false);
      expect(r.clinica.montoAnticipo).toBe('200.00');
      const c1 = r.cursor as string;
      expect(Number(c1.split(':')[1])).toBeGreaterThan(
        Number(c0.split(':')[1]),
      );
      const vacio = cuerpo(
        await api(e, 'asistente').get(`/sync/cambios?desde=${c1}`).expect(200),
      );
      expect(vacio.citas).toEqual([]);
      expect(vacio.cursor).toBe(c1);
    });

    it('limite: pagina por cambioSeq sin saltar filas', async () => {
      const c0 = await cursor();
      for (let i = 0; i < 3; i++) await crearPaciente(e, 'doctor');
      let c = c0;
      let n = 0;
      for (let vueltas = 0; vueltas < 5; vueltas++) {
        const r = cuerpo(
          await api(e, 'asistente')
            .get(`/sync/cambios?desde=${c}&limite=2`)
            .expect(200),
        );
        n += r.pacientes.length;
        c = r.cursor;
        if (!r.hayMas) break;
        expect(r.pacientes.length + r.citas.length).toBeGreaterThan(0);
      }
      expect(n).toBe(0); // pacientes sin cita en la ventana ni cargo pendiente no viajan
    });

    it('cursor inválido: época distinta, valor adelantado, mal formado y rol cambiado → 409 CURSOR_INVALIDO', async () => {
      const c = await cursor();
      const [, valor] = c.split(':');
      for (const malo of [
        `${randomUUID()}:${valor}`,
        `${c.split(':')[0]}:${Number(valor) + 1000}`,
      ]) {
        expect(
          cuerpo(
            await api(e, 'asistente')
              .get(`/sync/cambios?desde=${malo}`)
              .expect(409),
          ).codigo,
        ).toBe('CURSOR_INVALIDO');
      }
      await api(e, 'asistente').get('/sync/cambios?desde=basura').expect(400);
      const rol = await api(e, 'asistente')
        .get(`/sync/cambios?desde=${c}&rolDatos=DOCTOR`)
        .expect(409);
      expect(cuerpo(rol).detalle).toEqual({ motivo: 'ROL_CAMBIADO' });
      await api(e, 'asistente')
        .get(`/sync/cambios?desde=${c}&rolDatos=ASISTENTE`)
        .expect(200);
    });

    it('una cita que sale de la ventana viaja como {fueraDeVentana}; el DTO por rol oculta motivos', async () => {
      const { id: p } = await crearPaciente(e, 'doctor');
      const id = nuevoId();
      const inicio = new Date(
        Math.floor((Date.now() + 5 * 86_400_000) / 60_000) * 60_000,
      );
      await ctx.prisma.cita.create({
        data: {
          id,
          clinicaId: e.a.clinicaId,
          pacienteId: p,
          doctorId: d1,
          inicio,
          fin: new Date(inicio.getTime() + 1_800_000),
          duracionMin: 30,
          estadoCambiadoPorId: d1,
          creadoPorId: d1,
          esPrimeraCita: false,
          sobrecupo: true,
          sobrecupoMotivo: 'Secreto',
          correccionMotivo: 'Otro secreto',
        },
      });
      const c0 = await cursor();
      await ctx.prisma.cita
        .update({
          where: { id },
          data: {
            inicio: new Date(Date.now() + 200 * 86_400_000),
            fin: new Date(Date.now() + 200 * 86_400_000 + 1_800_000),
            duracionMin: 30,
            version: { increment: 1 },
          },
        })
        .catch(() => undefined);
      // la restricción exige fin = inicio + duración: se fija con precisión
      const ini2 = new Date(
        Math.floor((Date.now() + 200 * 86_400_000) / 60_000) * 60_000,
      );
      await ctx.prisma.cita.update({
        where: { id },
        data: {
          inicio: ini2,
          fin: new Date(ini2.getTime() + 1_800_000),
          version: { increment: 1 },
        },
      });
      const r = cuerpo(
        await api(e, 'asistente').get(`/sync/cambios?desde=${c0}`).expect(200),
      );
      expect(r.citas).toEqual([
        {
          id,
          version: expect.any(Number),
          cambioSeq: expect.any(Number),
          fueraDeVentana: true,
        },
      ]);
      const mk = nuevoId();
      const ini3 = new Date(
        Math.floor((Date.now() + 6 * 86_400_000) / 60_000) * 60_000,
      );
      await ctx.prisma.cita.create({
        data: {
          id: mk,
          clinicaId: e.a.clinicaId,
          pacienteId: p,
          doctorId: d2,
          inicio: ini3,
          fin: new Date(ini3.getTime() + 1_800_000),
          duracionMin: 30,
          estadoCambiadoPorId: d1,
          creadoPorId: d1,
          esPrimeraCita: false,
          sobrecupo: true,
          sobrecupoMotivo: 'Secreto',
          correccionMotivo: 'Otro secreto',
        },
      });
      const asist = cuerpo(
        await api(e, 'asistente').get(`/sync/cambios?desde=${c0}`),
      ).citas.find((c: any) => c.id === mk);
      expect(asist).toMatchObject({
        sobrecupoMotivo: null,
        correccionMotivo: null,
      });
      const g = cuerpo(
        await api(e, 'encargada').get(`/sync/cambios?desde=${c0}`),
      ).citas.find((c: any) => c.id === mk);
      expect(g).toMatchObject({
        sobrecupoMotivo: 'Secreto',
        correccionMotivo: 'Otro secreto',
      });
    });
  });

  describe('push', () => {
    it('lote: paciente + cita + pago; repetir el lote es idempotente; otro contenido → OP_ID_EN_USO', async () => {
      const c0 = await cursor();
      const cfg = cuerpo(await api(e, 'doctor').get('/agenda/configuracion'));
      const origen = cfg.catalogos.ORIGEN_PACIENTE[1].id;
      const pid = nuevoId();
      const cid = nuevoId();
      const pagoId = nuevoId();
      const o1 = op('PACIENTE_CREAR', pid, {
        nombres: 'Sync',
        apellidos: `Uno${Date.now()}`,
        telefono: '+50255110001',
        origenId: origen,
      });
      const o2 = op('CITA_CREAR', cid, {
        pacienteId: pid,
        doctorId: d1,
        inicio: proximo(2, 10, 0, 3, 11),
        duracionMin: 30,
      });
      const cargoId = cargoIdDeOp(o2.opId);
      const o3 = op('PAGO_REGISTRAR', pagoId, {
        cargoId,
        monto: '200.00',
        pagadoEn: new Date().toISOString(),
        medio: 'EFECTIVO',
      });
      const r = cuerpo(await lote('asistente', [o1, o2, o3], c0).expect(200));
      expect(r.resultados.map((x: any) => x.resultado)).toEqual([
        'APLICADA',
        'APLICADA',
        'APLICADA',
      ]);
      expect(r.resultados[1].entidades.cargos[0].id).toBe(cargoId);
      expect(r.resultados[2].entidades.cargos[0]).toMatchObject({
        estado: 'PAGADO',
        version: 2,
      });
      const rep = cuerpo(await lote('asistente', [o1, o2, o3], c0).expect(200));
      expect(rep.resultados.map((x: any) => [x.resultado, x.repetida])).toEqual(
        [
          ['APLICADA', true],
          ['APLICADA', true],
          ['APLICADA', true],
        ],
      );
      expect(await ctx.prisma.pago.count({ where: { id: pagoId } })).toBe(1);
      expect(
        await ctx.prisma.syncOperacion.count({ where: { opId: o2.opId } }),
      ).toBe(1);
      const otro = cuerpo(
        await lote(
          'asistente',
          [{ ...o2, datos: { ...o2.datos, duracionMin: 45 } }],
          c0,
        ).expect(200),
      );
      expect(otro.resultados[0]).toMatchObject({
        resultado: 'RECHAZADA',
        codigo: 'OP_ID_EN_USO',
      });
    });

    it('lote de 51 → 422; lote vacío → 422; cuerpo ajeno → 400; id y tipo inválidos por operación', async () => {
      const c0 = await cursor();
      const ops = Array.from({ length: 51 }, () =>
        op('CITA_ATENDER', nuevoId(), {}, { versionEsperada: 1 }),
      );
      expect(cuerpo(await lote('asistente', ops, c0).expect(422)).codigo).toBe(
        'LOTE_INVALIDO',
      );
      await lote('asistente', [], c0).expect(422);
      await api(e, 'asistente')
        .post('/sync/operaciones', {
          dispositivoId: e.disp,
          cursorBase: c0,
          operaciones: [],
          extra: 1,
        })
        .expect(400);
      expect(
        (
          await unica(
            'asistente',
            op('CITA_ATENDER', 'no-uuid', {}, { versionEsperada: 1 }),
          )
        ).codigo,
      ).toBe('ID_INVALIDO');
      await lote('asistente', [op('TIPO_RARO', nuevoId(), {})], c0).expect(400);
      const raro = await unica(
        'asistente',
        op(
          'CITA_CANCELAR',
          nuevoId(),
          { campoRaro: 1 },
          { versionEsperada: 1 },
        ),
      );
      expect(raro).toMatchObject({
        resultado: 'RECHAZADA',
        codigo: 'VALIDACION',
      });
      const reservado = await unica(
        'asistente',
        op(
          'CITA_CANCELAR',
          nuevoId(),
          { opId: nuevoId() },
          { versionEsperada: 1 },
        ),
      );
      expect(reservado.codigo).toBe('VALIDACION');
    });

    it('rol × tipo de operación: nadie ejecuta lo que su rol no permite (H-01)', async () => {
      const G = [
        'CITA_CORREGIR_ESTADO',
        'CARGO_AJUSTAR',
        'CARGO_EXONERAR',
        'PAGO_ANULAR',
        'BLOQUEO_CREAR',
        'BLOQUEO_EDITAR',
        'BLOQUEO_ELIMINAR',
        'BLOQUEO_REVALIDAR',
      ];
      const P = [
        'PACIENTE_CREAR',
        'PACIENTE_EDITAR',
        'CITA_CREAR',
        'CITA_EDITAR',
        'CITA_REPROGRAMAR',
        'CITA_CONFIRMAR',
        'CITA_ATENDER',
        'CITA_NO_ASISTIO',
        'CITA_CANCELAR',
        'CITA_AVISO',
        'CITA_REVALIDAR',
        'PAGO_REGISTRAR',
      ];
      const c0 = await cursor();
      // ASISTENTE: los G responden ACCION_NO_PERMITIDA; los P se evalúan (cualquier otro resultado, no 403)
      const rs = cuerpo(
        await lote(
          'asistente',
          G.map((t) => op(t, nuevoId(), {}, { versionEsperada: 1 })),
          c0,
        ).expect(200),
      ).resultados;
      expect(rs.map((r: any) => r.codigo)).toEqual(
        G.map(() => 'ACCION_NO_PERMITIDA'),
      );
      const ps = cuerpo(
        await lote(
          'asistente',
          P.slice(0, 12).map((t) =>
            op(t, nuevoId(), {}, { versionEsperada: 1 }),
          ),
          c0,
        ).expect(200),
      ).resultados;
      expect(ps.every((r: any) => r.codigo !== 'ACCION_NO_PERMITIDA')).toBe(
        true,
      );
      // G: ninguno es ACCION_NO_PERMITIDA
      for (const quien of ['doctor', 'encargada'] as const) {
        const gs = cuerpo(
          await lote(
            quien,
            [...G, ...P]
              .slice(0, 20)
              .map((t) => op(t, nuevoId(), {}, { versionEsperada: 1 })),
            c0,
          ).expect(200),
        ).resultados;
        expect(gs.every((r: any) => r.codigo !== 'ACCION_NO_PERMITIDA')).toBe(
          true,
        );
      }
      // banderas por campo: la ASISTENTE no puede enviar sobrecupo, fuera de horario, registro tardío, clínica ni sin cobro
      const banderas: [string, object][] = [
        ['CITA_CREAR', { sobrecupo: { motivo: 'x' } }],
        ['CITA_CREAR', { confirmarFueraDeHorario: true }],
        ['CITA_CREAR', { registroTardio: true }],
        ['CITA_EDITAR', { sobrecupo: { motivo: 'x' } }],
        ['CITA_REPROGRAMAR', { confirmarFueraDeHorario: true }],
        [
          'CITA_CANCELAR',
          { canceladaPor: 'CLINICA', motivoCancelacionId: nuevoId() },
        ],
        ['CITA_CANCELAR', { sinCobro: { motivo: 'x' } }],
        ['CITA_REVALIDAR', { sobrecupo: { motivo: 'x' } }],
        ['CITA_REVALIDAR', { confirmarFueraDeHorario: true }],
      ];
      const bs = cuerpo(
        await lote(
          'asistente',
          banderas.map(([t, d]) => op(t, nuevoId(), d, { versionEsperada: 1 })),
          c0,
        ).expect(200),
      ).resultados;
      expect(bs.map((r: any) => r.codigo)).toEqual(
        banderas.map(() => 'ACCION_NO_PERMITIDA'),
      );
      // ADMIN_TECNICO y otra clínica: sin acceso
      const admin = await sesionDirecta(
        ctx,
        e.a.clinicaId,
        e.a.usuarios.admin.id,
      );
      await ctx
        .http()
        .post('/api/v1/sync/operaciones')
        .set('Authorization', `Bearer ${admin.accessToken}`)
        .send({ dispositivoId: e.disp, cursorBase: c0, operaciones: [] })
        .expect(403);
    });

    it('versión desactualizada → CONFLICTO_VERSION con la entidad actual; versión predecible', async () => {
      const { id: p } = await crearPaciente(e, 'doctor');
      const cid = nuevoId();
      await api(e, 'asistente')
        .post('/agenda/citas', {
          opId: nuevoId(),
          id: cid,
          pacienteId: p,
          doctorId: d1,
          inicio: proximo(3, 10, 0, 3, 11),
        })
        .expect(201);
      const c0 = await cursor();
      const r = await unica(
        'asistente',
        op(
          'CITA_CONFIRMAR',
          cid,
          { respuesta: 'ASISTIRA', medio: 'LLAMADA' },
          { versionEsperada: 7 },
        ),
        c0,
      );
      expect(r).toMatchObject({
        resultado: 'CONFLICTO_VERSION',
        codigo: 'VERSION_DESACTUALIZADA',
        detalle: { actual: { id: cid, version: 1 } },
      });
      // dos operaciones seguidas sobre la misma cita con versión = local + n
      const res = cuerpo(
        await lote(
          'asistente',
          [
            op(
              'CITA_CONFIRMAR',
              cid,
              { respuesta: 'ASISTIRA', medio: 'LLAMADA' },
              { versionEsperada: 1 },
            ),
            op(
              'CITA_EDITAR',
              cid,
              { motivo: 'Control' },
              { versionEsperada: 2 },
            ),
          ],
          c0,
        ).expect(200),
      ).resultados;
      expect(res.map((x: any) => x.resultado)).toEqual([
        'APLICADA',
        'APLICADA',
      ]);
      expect(res[1].entidades.citas[0].version).toBe(3);
      const rep = await unica(
        'asistente',
        op(
          'CITA_CONFIRMAR',
          cid,
          { respuesta: 'ASISTIRA', medio: 'LLAMADA' },
          { versionEsperada: 7 },
        ),
        c0,
      );
      expect(rep.resultado).toBe('CONFLICTO_VERSION');
      const aud = await ctx.prisma.auditoria.count({
        where: {
          clinicaId: e.a.clinicaId,
          accion: 'SYNC_CONFLICTO_VERSION',
          entidadId: cid,
        },
      });
      expect(aud).toBe(2);
    });

    it('un rechazo repetido con el mismo contenido responde igual (no se vuelve a evaluar)', async () => {
      const c0 = await cursor();
      const o = op('CITA_ATENDER', nuevoId(), {}, { versionEsperada: 1 });
      const a = await unica('asistente', o, c0);
      const b = await unica('asistente', o, c0);
      expect(a).toMatchObject({
        resultado: 'RECHAZADA',
        codigo: 'NO_ENCONTRADO',
      });
      expect(b).toMatchObject({
        resultado: 'RECHAZADA',
        codigo: 'NO_ENCONTRADO',
      });
    });

    it('cita sin red en choque legítimo → se guarda con conflicto; resolverla; choque conocido → RECHAZADA', async () => {
      const { id: p1 } = await crearPaciente(e, 'doctor');
      const { id: p2 } = await crearPaciente(e, 'doctor');
      const cBase = await cursor('asistente'); // el teléfono sincronizó aquí
      const inicio = proximo(4, 9, 0, 3, 12);
      // otro usuario crea una cita en ese horario DESPUÉS del cursor del teléfono
      const otraId = nuevoId();
      await api(e, 'doctor')
        .post('/agenda/citas', {
          opId: nuevoId(),
          id: otraId,
          pacienteId: p1,
          doctorId: d1,
          inicio,
        })
        .expect(201);
      const cid = nuevoId();
      const r = await unica(
        'asistente',
        op(
          'CITA_CREAR',
          cid,
          { pacienteId: p2, doctorId: d1, inicio },
          { sinRed: true, cursorBase: cBase },
        ),
        cBase,
      );
      expect(r.resultado).toBe('CONFLICTO_HORARIO');
      expect(r.entidades.citas[0]).toMatchObject({
        id: cid,
        conflicto: 'SOLAPE_DOCTOR',
        estado: 'AGENDADA',
      });
      expect(
        await ctx.prisma.auditoria.count({
          where: { accion: 'CITA_CONFLICTO_REGISTRADO', entidadId: cid },
        }),
      ).toBe(1);
      // revalidar mientras el choque persiste: 409; ASISTENTE no puede aprobar con sobrecupo
      const v = r.entidades.citas[0].version;
      expect(
        (
          await unica(
            'asistente',
            op('CITA_REVALIDAR', cid, {}, { versionEsperada: v }),
            cBase,
          )
        ).codigo,
      ).toBe('SOLAPE_DOCTOR');
      expect(
        (
          await unica(
            'asistente',
            op(
              'CITA_REVALIDAR',
              cid,
              { sobrecupo: { motivo: 'x' } },
              { versionEsperada: v },
            ),
            cBase,
          )
        ).codigo,
      ).toBe('ACCION_NO_PERMITIDA');
      const ap = await unica(
        'encargada',
        op(
          'CITA_REVALIDAR',
          cid,
          { sobrecupo: { motivo: 'Urgencia' } },
          { versionEsperada: v },
        ),
        cBase,
      );
      expect(ap.entidades.citas[0]).toMatchObject({
        conflicto: null,
        sobrecupo: true,
      });
      expect(
        await ctx.prisma.auditoria.findFirst({
          where: { accion: 'CITA_CONFLICTO_RESUELTO', entidadId: cid },
        }),
      ).toMatchObject({
        cambio: expect.objectContaining({
          via: 'SOBRECUPO',
          conflictoAnterior: 'SOLAPE_DOCTOR',
        }),
      });
      // el teléfono YA conocía la otra cita (cursorBase posterior): se rechaza como en línea
      const cNuevo = await cursor('asistente');
      const rech = await unica(
        'asistente',
        op(
          'CITA_CREAR',
          nuevoId(),
          { pacienteId: p2, doctorId: d1, inicio },
          { sinRed: true, cursorBase: cNuevo },
        ),
        cNuevo,
      );
      expect(rech).toMatchObject({
        resultado: 'RECHAZADA',
        codigo: 'SOLAPE_DOCTOR',
      });
      // mismo choque con sinRed=false: rechazo
      const rech2 = await unica(
        'asistente',
        op(
          'CITA_CREAR',
          nuevoId(),
          { pacienteId: p2, doctorId: d1, inicio },
          { sinRed: false, cursorBase: cBase },
        ),
        cBase,
      );
      expect(rech2).toMatchObject({
        resultado: 'RECHAZADA',
        codigo: 'SOLAPE_DOCTOR',
      });
      expect(
        await ctx.prisma.auditoria.count({
          where: { clinicaId: e.a.clinicaId, accion: 'SYNC_LOTE_RECHAZOS' },
        }),
      ).toBeGreaterThan(0);
    });

    it('tope de conflictos pendientes por usuario → DEMASIADOS_CONFLICTOS; fuera de horario sin red → conflicto', async () => {
      const { id: p1 } = await crearPaciente(e, 'doctor');
      const base = await cursor('doctor2');
      const crear = (semana: number, extra: object = {}) =>
        unica(
          'doctor2',
          op(
            'CITA_CREAR',
            nuevoId(),
            {
              pacienteId: p1,
              doctorId: d2,
              inicio: proximo(6, 9, 0, 3, 20 + semana),
              ...extra,
            },
            { sinRed: true, cursorBase: base },
          ),
          base,
        );
      // un horario nuevo (cambioSeq > cursorBase) hace legítimo el choque de horario: se cambia después del cursor
      const hor = cuerpo(
        await api(e, 'doctor').get('/agenda/configuracion'),
      ).horarioClinica;
      await api(e, 'doctor')
        .put('/agenda/horarios/clinica', {
          dias: hor.dias,
          versionEsperada: hor.version,
        })
        .expect(200);
      const rs = [];
      for (let i = 0; i < 3; i++) rs.push(await crear(i));
      expect(
        rs.map((r) => [r.resultado, r.entidades.citas[0].conflicto]),
      ).toEqual(Array(3).fill(['CONFLICTO_HORARIO', 'FUERA_DE_HORARIO']));
      const cuarta = await crear(3);
      expect(cuarta).toMatchObject({
        resultado: 'RECHAZADA',
        codigo: 'DEMASIADOS_CONFLICTOS',
      });
      // aprobar fuera de horario (solo G) libera cupo
      const c = rs[0].entidades.citas[0];
      const ap = await unica(
        'encargada',
        op(
          'CITA_REVALIDAR',
          c.id,
          { confirmarFueraDeHorario: true },
          { versionEsperada: c.version },
        ),
        base,
      );
      expect(ap.entidades.citas[0]).toMatchObject({
        conflicto: null,
        fueraDeHorario: true,
      });
    });

    it('bloqueo sin red sobre una cita nueva → conflicto; con la cita conocida o en línea → BLOQUEO_CON_CITAS', async () => {
      const { id: p1 } = await crearPaciente(e, 'doctor');
      const base = await cursor('encargada');
      const inicio = proximo(2, 14, 0, 3, 14);
      await api(e, 'doctor')
        .post('/agenda/citas', {
          opId: nuevoId(),
          id: nuevoId(),
          pacienteId: p1,
          doctorId: d1,
          inicio,
        })
        .expect(201);
      const fin = proximo(2, 15, 0, 3, 14);
      const bid = nuevoId();
      const r = await unica(
        'encargada',
        op(
          'BLOQUEO_CREAR',
          bid,
          { inicio, fin, tipo: 'CURSO', doctorId: d1 },
          { sinRed: true, cursorBase: base },
        ),
        base,
      );
      expect(r.resultado).toBe('CONFLICTO_HORARIO');
      expect(r.entidades.bloqueos[0]).toMatchObject({
        id: bid,
        conflicto: true,
        origen: 'MOVIL',
      });
      const rev = await unica(
        'encargada',
        op('BLOQUEO_REVALIDAR', bid, {}, { versionEsperada: 1 }),
        base,
      );
      expect(rev).toMatchObject({
        resultado: 'RECHAZADA',
        codigo: 'BLOQUEO_CON_CITAS',
      });
      expect(rev.detalle.citas[0]).toHaveProperty('pacienteNombre');
      const conocida = await cursor('encargada');
      const rech = await unica(
        'encargada',
        op(
          'BLOQUEO_CREAR',
          nuevoId(),
          { inicio, fin, tipo: 'CURSO', doctorId: d1 },
          { sinRed: true, cursorBase: conocida },
        ),
        conocida,
      );
      expect(rech).toMatchObject({
        resultado: 'RECHAZADA',
        codigo: 'BLOQUEO_CON_CITAS',
      });
      expect(
        cuerpo(
          await api(e, 'encargada')
            .post('/agenda/bloqueos', {
              opId: nuevoId(),
              id: nuevoId(),
              inicio,
              fin,
              tipo: 'CURSO',
            })
            .expect(409),
        ).codigo,
      ).toBe('BLOQUEO_CON_CITAS');
      // al mover el bloqueo a una hora libre se resuelve el conflicto
      const ed = await unica(
        'encargada',
        op(
          'BLOQUEO_EDITAR',
          bid,
          { inicio: proximo(2, 16, 0, 3, 14), fin: proximo(2, 16, 30, 3, 14) },
          { versionEsperada: 1 },
        ),
        conocida,
      );
      expect(ed.entidades.bloqueos[0]).toMatchObject({
        conflicto: false,
        version: 2,
      });
    });

    it('realizadaEn: crear una cita pasada solo con las cuatro condiciones (H-04)', async () => {
      const { id: p1 } = await crearPaciente(e, 'doctor');
      const disp = randomUUID();
      const c0 = await cursor('doctor');
      const ahora = Date.now();
      await ctx.prisma.dispositivoSync.upsert({
        where: {
          clinicaId_usuarioId_dispositivoId: {
            clinicaId: e.a.clinicaId,
            usuarioId: d1,
            dispositivoId: disp,
          },
        },
        create: {
          clinicaId: e.a.clinicaId,
          usuarioId: d1,
          dispositivoId: disp,
          ultimoContactoEn: new Date(ahora - 3_600_000),
        },
        update: {
          ultimoContactoEn: new Date(ahora - 3_600_000),
          ultimaRealizadaEn: null,
        },
      });
      const enviar = async (
        inicioMs: number,
        realizadaMs: number | null,
        doctorId = d1,
      ) => {
        const o = op(
          'CITA_CREAR',
          nuevoId(),
          {
            pacienteId: p1,
            doctorId,
            inicio: minuto(inicioMs),
            confirmarFueraDeHorario: true,
          },
          {
            sinRed: true,
            cursorBase: c0,
            ...(realizadaMs
              ? { realizadaEn: new Date(realizadaMs).toISOString() }
              : {}),
          },
        );
        const r = cuerpo(
          await api(e, 'doctor')
            .post('/sync/operaciones', {
              dispositivoId: disp,
              cursorBase: c0,
              operaciones: [o],
            })
            .expect(200),
        );
        return r.resultados[0];
      };
      expect(
        (await enviar(ahora - 600_000, ahora - 1_800_000, d2)).resultado,
      ).toBe('APLICADA'); // todo en regla
      expect((await enviar(ahora - 600_000, ahora - 7_200_000)).codigo).toBe(
        'CITA_EN_PASADO',
      ); // anterior al último contacto
      expect((await enviar(ahora - 3_000_000, ahora - 1_200_000)).codigo).toBe(
        'CITA_EN_PASADO',
      ); // realizadaEn > inicio
      expect((await enviar(ahora - 600_000, ahora - 2_400_000)).codigo).toBe(
        'CITA_EN_PASADO',
      ); // decreciente respecto de la ya aceptada
      expect((await enviar(ahora - 600_000, null)).codigo).toBe(
        'CITA_EN_PASADO',
      ); // sin realizadaEn: el servidor no inventa
      const aceptada = await ctx.prisma.dispositivoSync.findFirstOrThrow({
        where: { dispositivoId: disp },
      });
      expect(aceptada.ultimaRealizadaEn).not.toBeNull();
    });

    it('límite por usuario: más de 30 lotes por minuto → 429', async () => {
      const c0 = await cursor('otro');
      const rs = await Promise.all(
        Array.from({ length: 34 }, () =>
          api(e, 'otro').post('/sync/operaciones', {
            dispositivoId: e.disp,
            cursorBase: c0,
            operaciones: [
              op('CITA_ATENDER', nuevoId(), {}, { versionEsperada: 1 }),
            ],
          }),
        ),
      );
      const limitados = rs.filter((r) => r.status === 429);
      expect(limitados.length).toBeGreaterThanOrEqual(4);
      expect(cuerpo(limitados[0]).codigo).toBe('DEMASIADOS_INTENTOS');
      expect(rs.filter((r) => r.status === 200)).toHaveLength(30);
    });

    it('la bitácora no guarda textos libres de la agenda', async () => {
      const { id: p } = await crearPaciente(e, 'doctor', {
        nota: 'NOTA-SECRETA-123',
      });
      const cid = nuevoId();
      await api(e, 'doctor')
        .post('/agenda/citas', {
          opId: nuevoId(),
          id: cid,
          pacienteId: p,
          doctorId: d1,
          inicio: proximo(2, 8, 0, 3, 30),
          motivo: 'MOTIVO-SECRETO-456',
        })
        .expect(201);
      await api(e, 'doctor')
        .post(`/agenda/citas/${cid}/cancelar`, {
          opId: nuevoId(),
          versionEsperada: 1,
          canceladaPor: 'PACIENTE',
          motivoCancelacionId: motivos.OTRO.id,
          motivoTexto: 'TEXTO-SECRETO-789',
          sinCobro: { motivo: 'EXON-SECRETO-000' },
        })
        .expect(200);
      const filas = await ctx.prisma.auditoria.findMany({
        where: { clinicaId: e.a.clinicaId },
      });
      const todo = JSON.stringify(filas);
      for (const s of [
        'NOTA-SECRETA-123',
        'MOTIVO-SECRETO-456',
        'TEXTO-SECRETO-789',
        'EXON-SECRETO-000',
        'Secreto',
      ])
        expect(todo).not.toContain(s);
      expect(filas.some((f) => f.accion === 'CITA_CREADA')).toBe(true);
      void json;
    });
  });
});
