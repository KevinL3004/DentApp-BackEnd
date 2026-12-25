import { randomUUID } from 'node:crypto';
import { cargoIdDeOp } from '../src/common/uuid';
import { PlanesService } from '../src/modules/plan-tratamiento/planes.service';
import { CuentaService } from '../src/modules/pagos/cuenta.service';
import { bearer, Contexto, crearApp } from './helpers/app';
import { bearerPaciente, crearCuenta, loginPaciente } from './helpers/portal';
import {
  api,
  crearPaciente,
  cuerpo,
  Entorno,
  nuevoId,
  prepararEntorno,
} from './helpers/agenda';

/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call */

describe('Plan de tratamiento (B2-plan, e2e)', () => {
  let ctx: Contexto;
  let e: Entorno;
  let resina: string; // catálogo Q 150.00
  let endo: string; // catálogo Q 1,000.00

  beforeAll(async () => {
    ctx = await crearApp();
    e = await prepararEntorno(ctx, 'pt');
    const mk = async (nombre: string, precio: string) =>
      cuerpo(
        await api(e, 'doctor')
          .post('/tratamientos', {
            nombre: `${nombre} ${randomUUID()}`,
            precioSugerido: precio,
          })
          .expect(201),
      ).id as string;
    resina = await mk('Resina', '150.00');
    endo = await mk('Endodoncia', '1000.00');
  });
  afterAll(() => ctx.app.close());

  const doctorId = () => e.a.usuarios.doctor.id;

  async function nuevoPlan(
    quien: keyof Entorno['s'] = 'doctor',
    lineas: object[] = [{ catalogoId: resina }],
  ) {
    const { id: pacienteId } = await crearPaciente(e, 'asistente');
    const id = nuevoId();
    const r = await api(e, quien).post(`/pacientes/${pacienteId}/planes`, {
      opId: nuevoId(),
      id,
      doctorTratanteId: doctorId(),
      lineas,
    });
    return { pacienteId, id, r };
  }
  const plan = async (id: string, quien: keyof Entorno['s'] = 'doctor') =>
    cuerpo(await api(e, quien).get(`/planes/${id}`).expect(200));

  describe('catálogo de tratamientos', () => {
    it('G crea y edita; la ASISTENTE solo lee; nombre repetido → 409 (sin distinguir mayúsculas)', async () => {
      const nombre = `Limpieza ${randomUUID()}`;
      const t = cuerpo(
        await api(e, 'encargada')
          .post('/tratamientos', { nombre, precioSugerido: '80' })
          .expect(201),
      );
      expect(t.precioSugerido).toBe('80.00');
      await api(e, 'asistente')
        .post('/tratamientos', { nombre: 'X', precioSugerido: '1.00' })
        .expect(403);
      await api(e, 'asistente').get('/tratamientos').expect(200);
      await api(e, 'admin').get('/tratamientos').expect(403);
      const dup = await api(e, 'doctor')
        .post('/tratamientos', {
          nombre: nombre.toUpperCase(),
          precioSugerido: '1.00',
        })
        .expect(409);
      expect(cuerpo(dup).codigo).toBe('NOMBRE_DUPLICADO');
      await api(e, 'doctor')
        .patch(`/tratamientos/${t.id}`, {
          versionEsperada: 1,
          precioSugerido: '90.50',
          activo: false,
        })
        .expect(200);
      const v = await api(e, 'doctor')
        .patch(`/tratamientos/${t.id}`, { versionEsperada: 1, activo: true })
        .expect(409);
      expect(cuerpo(v).codigo).toBe('VERSION_DESACTUALIZADA');
      await api(e, 'doctor')
        .post('/tratamientos', { nombre: 'Mal precio', precioSugerido: '1e3' })
        .expect(422);
    });
    it('clínica ajena: ni lo ve ni lo edita (404)', async () => {
      const lista = cuerpo(
        await api(e, 'otro').get('/tratamientos').expect(200),
      );
      expect(lista.find((x: any) => x.id === resina)).toBeUndefined();
      await api(e, 'otro')
        .patch(`/tratamientos/${resina}`, { versionEsperada: 1, activo: false })
        .expect(404);
    });
    it('el catálogo MOTIVO_RECHAZO_PLAN viene sembrado con los 4 motivos', async () => {
      const l = cuerpo(
        await api(e, 'doctor')
          .get('/agenda/catalogos/MOTIVO_RECHAZO_PLAN')
          .expect(200),
      );
      expect(l.map((x: any) => x.codigo).sort()).toEqual([
        'LO_PENSARA',
        'OTRO',
        'PRECIO',
        'SEGUNDA_OPINION',
      ]);
    });
  });

  describe('crear y editar el plan', () => {
    it('la ASISTENTE crea con precio de catálogo; el plan queda PROPUESTO con totales y una versión', async () => {
      const { id, r } = await nuevoPlan('asistente', [
        { catalogoId: resina, piezas: [18, 11] },
        { catalogoId: endo },
      ]);
      expect(r.status).toBe(201);
      const p = cuerpo(r);
      expect(p.estado).toBe('PROPUESTO');
      expect(p.version).toBe(1);
      expect(p.lineas.map((l: any) => l.piezas)).toEqual([[11, 18], []]);
      expect(p.totales).toMatchObject({
        total: '1150.00',
        descuento: '0.00',
        realizado: '0.00',
        pendientePorRealizar: '1150.00',
        pagado: '0.00',
        saldo: '0.00',
      });
      expect(p.venceEn).toBeTruthy();
      const v = await ctx.prisma.planVersion.count({ where: { planId: id } });
      expect(v).toBe(1);
    });
    it('descuento o precio distinto: ASISTENTE 403; DOCTOR exige motivo (422) y recalcula', async () => {
      const x = await nuevoPlan('asistente', [
        { catalogoId: resina, descuento: '10.00', precioMotivo: 'x' },
      ]);
      expect(x.r.status).toBe(403);
      expect(cuerpo(x.r).codigo).toBe('ACCION_NO_PERMITIDA');
      const y = await nuevoPlan('doctor', [
        { catalogoId: resina, descuento: '10.00' },
      ]);
      expect(y.r.status).toBe(422);
      expect(cuerpo(y.r).codigo).toBe('MOTIVO_REQUERIDO');
      const z = await nuevoPlan('encargada', [
        { catalogoId: resina, montoCobrar: '120.00', precioMotivo: 'Convenio' },
      ]);
      expect(z.r.status).toBe(201);
      expect(cuerpo(z.r).lineas[0]).toMatchObject({
        precio: '150.00',
        descuento: '30.00',
        montoCobrar: '120.00',
      });
      const w = await nuevoPlan('doctor', [
        {
          catalogoId: resina,
          descuento: '10.00',
          montoCobrar: '100.00',
          precioMotivo: 'm',
        },
      ]);
      expect(cuerpo(w.r).codigo).toBe('MONTO_INCOHERENTE');
    });
    it('un segundo plan activo con el mismo doctor → 409 PLAN_ACTIVO_EXISTE', async () => {
      const { pacienteId } = await nuevoPlan();
      const r = await api(e, 'doctor').post(`/pacientes/${pacienteId}/planes`, {
        opId: nuevoId(),
        id: nuevoId(),
        doctorTratanteId: doctorId(),
        lineas: [{ catalogoId: resina }],
      });
      expect(r.status).toBe(409);
      expect(cuerpo(r).codigo).toBe('PLAN_ACTIVO_EXISTE');
    });
    it('otro doctor puede tener su propio plan; un no-doctor como tratante → 422', async () => {
      const { pacienteId } = await nuevoPlan();
      await api(e, 'doctor')
        .post(`/pacientes/${pacienteId}/planes`, {
          opId: nuevoId(),
          id: nuevoId(),
          doctorTratanteId: e.a.usuarios.doctor2.id,
          lineas: [{ catalogoId: resina }],
        })
        .expect(201);
      const r = await api(e, 'doctor').post(`/pacientes/${pacienteId}/planes`, {
        opId: nuevoId(),
        id: nuevoId(),
        doctorTratanteId: e.a.usuarios.asistente.id,
        lineas: [{ catalogoId: resina }],
      });
      expect(r.status).toBe(422);
    });
    it('idempotencia: mismo opId y contenido devuelve el mismo plan; con otro contenido → 409 OP_ID_EN_USO', async () => {
      const { id: pacienteId } = await crearPaciente(e, 'asistente');
      const cuerpoReq = {
        opId: nuevoId(),
        id: nuevoId(),
        doctorTratanteId: doctorId(),
        lineas: [{ catalogoId: resina }],
      };
      const a = cuerpo(
        await api(e, 'doctor')
          .post(`/pacientes/${pacienteId}/planes`, cuerpoReq)
          .expect(201),
      );
      const b = cuerpo(
        await api(e, 'doctor')
          .post(`/pacientes/${pacienteId}/planes`, cuerpoReq)
          .expect(201),
      );
      expect(b.id).toBe(a.id);
      expect(b.version).toBe(1);
      const c = await api(e, 'doctor').post(`/pacientes/${pacienteId}/planes`, {
        ...cuerpoReq,
        lineas: [{ catalogoId: endo }],
      });
      expect(c.status).toBe(409);
      expect(cuerpo(c).codigo).toBe('OP_ID_EN_USO');
    });
    it('clínica ajena: paciente y plan → 404', async () => {
      const { pacienteId, id } = await nuevoPlan();
      await api(e, 'otro').get(`/planes/${id}`).expect(404);
      await api(e, 'otro').get(`/pacientes/${pacienteId}/planes`).expect(404);
      await api(e, 'otro')
        .post(`/planes/${id}/aceptar`, {
          opId: nuevoId(),
          versionEsperada: 1,
          medio: 'EN_PERSONA',
        })
        .expect(404);
      await api(e, 'otro').get(`/planes/${id}/pdf`).expect(404);
      const r = await api(e, 'otro').post(`/pacientes/${pacienteId}/planes`, {
        opId: nuevoId(),
        id: nuevoId(),
        doctorTratanteId: e.b.usuarios.doctor.id,
        lineas: [{ catalogoId: resina }],
      });
      expect(r.status).toBe(404);
    });
    it('agregar, editar y quitar líneas generan versión; la versión desactualizada → 409', async () => {
      const { id } = await nuevoPlan();
      const nueva = nuevoId();
      let p = cuerpo(
        await api(e, 'asistente')
          .post(`/planes/${id}/lineas`, {
            opId: nuevoId(),
            id: nueva,
            versionEsperada: 1,
            catalogoId: endo,
            piezas: [36],
          })
          .expect(201),
      );
      expect(p.version).toBe(2);
      const viejo = await api(e, 'asistente').post(`/planes/${id}/lineas`, {
        opId: nuevoId(),
        versionEsperada: 1,
        catalogoId: endo,
      });
      expect(viejo.status).toBe(409);
      expect(cuerpo(viejo).codigo).toBe('VERSION_DESACTUALIZADA');
      p = cuerpo(
        await api(e, 'asistente')
          .patch(`/planes/${id}/lineas/${nueva}`, {
            opId: nuevoId(),
            versionEsperada: 2,
            fechaProgramada: '2027-01-15',
            piezas: [37],
          })
          .expect(200),
      );
      expect(p.lineas.find((l: any) => l.id === nueva)).toMatchObject({
        piezas: [37],
        fechaProgramada: '2027-01-15',
      });
      const d = await api(e, 'asistente').patch(
        `/planes/${id}/lineas/${nueva}`,
        {
          opId: nuevoId(),
          versionEsperada: 3,
          descuento: '5.00',
          precioMotivo: 'm',
        },
      );
      expect(d.status).toBe(403);
      p = cuerpo(
        await api(e, 'asistente')
          .post(`/planes/${id}/lineas/${nueva}/quitar`, {
            opId: nuevoId(),
            versionEsperada: 3,
            motivo: 'Ya no',
          })
          .expect(200),
      );
      expect(p.lineas.find((l: any) => l.id === nueva).estado).toBe('QUITADA');
      expect(p.totales.total).toBe('150.00');
      const q = await api(e, 'asistente').post(
        `/planes/${id}/lineas/${nueva}/quitar`,
        { opId: nuevoId(), versionEsperada: 4, motivo: 'otra vez' },
      );
      expect(q.status).toBe(409);
      expect(cuerpo(q).codigo).toBe('LINEA_NO_EDITABLE');
      expect(
        await ctx.prisma.planVersion.count({ where: { planId: id } }),
      ).toBe(p.version);
    });
    it('GET /planes/:id y la lista quedan auditados (PLAN_LEIDO) sin texto clínico', async () => {
      const { id, pacienteId } = await nuevoPlan();
      await plan(id);
      await api(e, 'asistente')
        .get(`/pacientes/${pacienteId}/planes`)
        .expect(200);
      const a = await ctx.prisma.auditoria.findMany({
        where: {
          clinicaId: e.a.clinicaId,
          accion: 'PLAN_LEIDO',
          entidadId: { in: [id, pacienteId] },
        },
      });
      expect(a.length).toBe(2);
    });
  });

  describe('estados', () => {
    it('aceptar: PROPUESTO → ACEPTADO con medio; repetir → 409 TRANSICION_INVALIDA; medio no válido → 400', async () => {
      const { id } = await nuevoPlan();
      await api(e, 'asistente')
        .post(`/planes/${id}/aceptar`, {
          opId: nuevoId(),
          versionEsperada: 1,
          medio: 'WHATSAPP',
        })
        .expect(400);
      const p = cuerpo(
        await api(e, 'asistente')
          .post(`/planes/${id}/aceptar`, {
            opId: nuevoId(),
            versionEsperada: 1,
            medio: 'LLAMADA',
          })
          .expect(200),
      );
      expect(p).toMatchObject({
        estado: 'ACEPTADO',
        aceptadoMedio: 'LLAMADA',
        aceptadoPorId: e.a.usuarios.asistente.id,
      });
      const r = await api(e, 'asistente').post(`/planes/${id}/aceptar`, {
        opId: nuevoId(),
        versionEsperada: 2,
        medio: 'LLAMADA',
      });
      expect(cuerpo(r).codigo).toBe('TRANSICION_INVALIDA');
    });
    it('rechazar exige un motivo del catálogo; OTRO pide texto; ya no se edita', async () => {
      const { id } = await nuevoPlan();
      const cat = cuerpo(
        await api(e, 'doctor')
          .get('/agenda/catalogos/MOTIVO_RECHAZO_PLAN')
          .expect(200),
      );
      const precio = cat.find((x: any) => x.codigo === 'PRECIO').id;
      const otro = cat.find((x: any) => x.codigo === 'OTRO').id;
      const mal = await api(e, 'doctor').post(`/planes/${id}/rechazar`, {
        opId: nuevoId(),
        versionEsperada: 1,
        motivoId: otro,
      });
      expect(cuerpo(mal).codigo).toBe('TEXTO_REQUERIDO');
      const cancel = cuerpo(
        await api(e, 'doctor')
          .get('/agenda/catalogos/MOTIVO_CANCELACION')
          .expect(200),
      )[0].id;
      const ajeno = await api(e, 'doctor').post(`/planes/${id}/rechazar`, {
        opId: nuevoId(),
        versionEsperada: 1,
        motivoId: cancel,
      });
      expect(ajeno.status).toBe(422);
      const p = cuerpo(
        await api(e, 'asistente')
          .post(`/planes/${id}/rechazar`, {
            opId: nuevoId(),
            versionEsperada: 1,
            motivoId: precio,
          })
          .expect(200),
      );
      expect(p.estado).toBe('RECHAZADO');
      expect(p.rechazoMotivoId).toBe(precio);
      const ed = await api(e, 'asistente').post(`/planes/${id}/lineas`, {
        opId: nuevoId(),
        versionEsperada: 2,
        catalogoId: endo,
      });
      expect(cuerpo(ed).codigo).toBe('PLAN_NO_EDITABLE');
      // liberado el cupo: se puede crear otro plan activo para el mismo paciente y doctor
    });
    it('reactivar: solo G y solo desde VENCIDO; si ya hay otro activo → 409', async () => {
      const { id, pacienteId } = await nuevoPlan();
      const r0 = await api(e, 'doctor').post(`/planes/${id}/reactivar`, {
        opId: nuevoId(),
        versionEsperada: 1,
      });
      expect(cuerpo(r0).codigo).toBe('TRANSICION_INVALIDA');
      await ctx.prisma.planTratamiento.update({
        where: { id },
        data: { estado: 'VENCIDO', vencidoEn: new Date() },
      });
      await api(e, 'asistente')
        .post(`/planes/${id}/reactivar`, {
          opId: nuevoId(),
          versionEsperada: 1,
        })
        .expect(403);
      const p = cuerpo(
        await api(e, 'encargada')
          .post(`/planes/${id}/reactivar`, {
            opId: nuevoId(),
            versionEsperada: 1,
          })
          .expect(200),
      );
      expect(p.estado).toBe('PROPUESTO');
      expect(p.reactivadoEn).toBeTruthy();
      // otro plan vencido del mismo paciente/doctor: no puede reactivarse mientras este siga activo
      const otro = nuevoId();
      await ctx.prisma.planTratamiento.create({
        data: {
          id: otro,
          clinicaId: e.a.clinicaId,
          pacienteId,
          doctorTratanteId: doctorId(),
          creadoPorId: doctorId(),
          estado: 'VENCIDO',
          vencidoEn: new Date(),
        },
      });
      const c = await api(e, 'doctor').post(`/planes/${otro}/reactivar`, {
        opId: nuevoId(),
        versionEsperada: 1,
      });
      expect(c.status).toBe(409);
      expect(cuerpo(c).codigo).toBe('PLAN_ACTIVO_EXISTE');
    });
  });

  describe('realizar y corregir', () => {
    async function aceptado(
      lineas: object[] = [{ catalogoId: resina }, { catalogoId: endo }],
    ) {
      const x = await nuevoPlan('doctor', lineas);
      await api(e, 'doctor')
        .post(`/planes/${x.id}/aceptar`, {
          opId: nuevoId(),
          versionEsperada: 1,
          medio: 'EN_PERSONA',
        })
        .expect(200);
      return { ...x, p: await plan(x.id) };
    }
    const hoy = () =>
      new Date(Date.now() - 6 * 3600_000).toISOString().slice(0, 10);

    it('no se realiza con el plan sin aceptar (409 PLAN_NO_ACEPTADO)', async () => {
      const { id, r } = await nuevoPlan();
      const linea = cuerpo(r).lineas[0].id;
      const x = await api(e, 'doctor').post(
        `/planes/${id}/lineas/${linea}/realizar`,
        { opId: nuevoId(), versionEsperada: 1, realizadaEn: hoy() },
      );
      expect(cuerpo(x).codigo).toBe('PLAN_NO_ACEPTADO');
    });
    it('realizar genera UN cargo TRATAMIENTO con id uuidv5(opId), es idempotente y completa el plan al final', async () => {
      const { id, p } = await aceptado();
      const [l1, l2] = p.lineas;
      const opId = nuevoId();
      const cuerpoReq = {
        opId,
        versionEsperada: p.version,
        realizadaEn: hoy(),
      };
      const a = cuerpo(
        await api(e, 'asistente')
          .post(`/planes/${id}/lineas/${l1.id}/realizar`, cuerpoReq)
          .expect(200),
      );
      const b = cuerpo(
        await api(e, 'asistente')
          .post(`/planes/${id}/lineas/${l1.id}/realizar`, cuerpoReq)
          .expect(200),
      );
      expect(b.version).toBe(a.version);
      expect(a.lineas[0]).toMatchObject({
        estado: 'REALIZADA',
        cargoId: cargoIdDeOp(opId),
        realizadaPorId: doctorId(),
      });
      expect(a.estado).toBe('ACEPTADO');
      expect(a.totales).toMatchObject({
        realizado: '150.00',
        pendientePorRealizar: '1000.00',
        saldo: '150.00',
        pagado: '0.00',
      });
      const cargos = await ctx.prisma.cargo.findMany({
        where: { planLineaId: l1.id },
      });
      expect(cargos).toHaveLength(1);
      expect(cargos[0]).toMatchObject({
        tipo: 'TRATAMIENTO',
        origen: 'PLAN_TRATAMIENTO',
        estado: 'PENDIENTE',
        clinicaId: e.a.clinicaId,
      });
      expect(cargos[0].monto.toString()).toBe('150');
      // línea ya realizada: no se edita ni se vuelve a realizar
      const ed = await api(e, 'asistente').patch(
        `/planes/${id}/lineas/${l1.id}`,
        { opId: nuevoId(), versionEsperada: a.version, piezas: [11] },
      );
      expect(cuerpo(ed).codigo).toBe('LINEA_NO_EDITABLE');
      const re = await api(e, 'asistente').post(
        `/planes/${id}/lineas/${l1.id}/realizar`,
        { opId: nuevoId(), versionEsperada: a.version, realizadaEn: hoy() },
      );
      expect(cuerpo(re).codigo).toBe('LINEA_NO_PENDIENTE');
      const fin = cuerpo(
        await api(e, 'doctor')
          .post(`/planes/${id}/lineas/${l2.id}/realizar`, {
            opId: nuevoId(),
            versionEsperada: a.version,
            realizadaEn: hoy(),
            realizadaPorId: e.a.usuarios.doctor2.id,
          })
          .expect(200),
      );
      expect(fin.estado).toBe('COMPLETADO');
      expect(fin.lineas[1].realizadaPorId).toBe(e.a.usuarios.doctor2.id);
      expect(
        await ctx.prisma.planVersion.count({ where: { planId: id } }),
      ).toBe(fin.version);
    });
    it('fecha futura, anterior a la creación del plan o doctor ajeno → 422/404', async () => {
      const { id, p } = await aceptado([{ catalogoId: resina }]);
      const normal = p.lineas[0];
      const intento = (extra: object) =>
        api(e, 'doctor').post(`/planes/${id}/lineas/${normal.id}/realizar`, {
          opId: nuevoId(),
          versionEsperada: p.version,
          realizadaEn: hoy(),
          ...extra,
        });
      expect((await intento({ realizadaEn: '2999-01-01' })).status).toBe(422);
      expect((await intento({ realizadaEn: '2000-01-01' })).status).toBe(422);
      expect(
        (await intento({ realizadaPorId: e.b.usuarios.doctor.id })).status,
      ).toBe(404);
    });
    it('el tope CARGO_TRATAMIENTO_MAXIMO se valida al crear/editar líneas y en el catálogo (422)', async () => {
      const grande = await nuevoPlan('doctor', [
        { catalogoId: resina, precio: '150000.01', precioMotivo: 'Ortodoncia' },
      ]);
      expect(grande.r.status).toBe(422);
      expect(cuerpo(grande.r).codigo).toBe('MONTO_INVALIDO');
      const ok = await nuevoPlan('doctor', [
        { catalogoId: resina, precio: '150000.00', precioMotivo: 'Ortodoncia' },
      ]);
      expect(ok.r.status).toBe(201);
      const p = cuerpo(ok.r);
      const ed = await api(e, 'doctor').patch(
        `/planes/${ok.id}/lineas/${p.lineas[0].id}`,
        { opId: nuevoId(), versionEsperada: p.version, precio: '150000.01' },
      );
      expect(ed.status).toBe(422);
      await api(e, 'doctor')
        .post('/tratamientos', {
          nombre: `Caro ${randomUUID()}`,
          precioSugerido: '150000.01',
        })
        .expect(422);
    });
    it('cambiar el precio del catálogo no obliga a justificar al editar otra cosa de la línea (RN-PT-01)', async () => {
      const cat = cuerpo(
        await api(e, 'doctor')
          .post('/tratamientos', {
            nombre: `Corona ${randomUUID()}`,
            precioSugerido: '500.00',
          })
          .expect(201),
      );
      const { id, r } = await nuevoPlan('doctor', [
        { catalogoId: cat.id },
        {
          catalogoId: cat.id,
          precio: '450.00',
          precioMotivo: 'Convenio',
        },
      ]);
      const p = cuerpo(r);
      await api(e, 'doctor')
        .patch(`/tratamientos/${cat.id}`, {
          versionEsperada: 1,
          precioSugerido: '600.00',
        })
        .expect(200);
      let v = p.version;
      for (const l of p.lineas) {
        const x = cuerpo(
          await api(e, 'asistente')
            .patch(`/planes/${id}/lineas/${l.id}`, {
              opId: nuevoId(),
              versionEsperada: v,
              fechaProgramada: '2027-02-01',
              precioMotivo: 'cambio no autorizado',
            })
            .expect(200),
        );
        v = x.version;
      }
      const x = cuerpo(
        await api(e, 'asistente').get(`/planes/${id}`).expect(200),
      );
      expect(x.lineas.map((l: any) => l.precio)).toEqual(['500.00', '450.00']);
      expect(x.lineas[1].precioMotivo).toBe('Convenio');
      // pero cambiar el precio sí requiere gestor
      await api(e, 'asistente')
        .patch(`/planes/${id}/lineas/${p.lineas[0].id}`, {
          opId: nuevoId(),
          versionEsperada: v,
          precio: '510.00',
        })
        .expect(403);
    });
    it('el mismo opId de realizar desde otro dispositivo y otra línea → 409, nunca 500', async () => {
      const { id, p } = await aceptado([
        { catalogoId: resina },
        { catalogoId: endo },
      ]);
      const [l1, l2] = p.lineas;
      const opId = nuevoId();
      const a = cuerpo(
        await api(e, 'doctor')
          .post(`/planes/${id}/lineas/${l1.id}/realizar`, {
            opId,
            versionEsperada: p.version,
            realizadaEn: hoy(),
          })
          .expect(200),
      );
      const otro = await ctx
        .http()
        .post(`/api/v1/planes/${id}/lineas/${l2.id}/realizar`)
        .set('Authorization', bearer(e.s.doctor))
        .set('X-Dispositivo-Id', randomUUID())
        .send({ opId, versionEsperada: a.version, realizadaEn: hoy() });
      expect(otro.status).toBe(409);
      expect(cuerpo(otro).codigo).toBe('OP_ID_EN_USO');
    });
    it('el pago de un cargo cuenta en pagado y saldo del plan', async () => {
      const { id, p } = await aceptado([{ catalogoId: endo }]);
      const l = p.lineas[0];
      const r = cuerpo(
        await api(e, 'doctor')
          .post(`/planes/${id}/lineas/${l.id}/realizar`, {
            opId: nuevoId(),
            versionEsperada: p.version,
            realizadaEn: hoy(),
          })
          .expect(200),
      );
      await api(e, 'asistente')
        .post(`/cargos/${r.lineas[0].cargoId}/pagos`, {
          opId: nuevoId(),
          id: nuevoId(),
          monto: '300.00',
          pagadoEn: new Date().toISOString(),
          medio: 'EFECTIVO',
        })
        .expect(201);
      const t = (await plan(id)).totales;
      expect(t).toMatchObject({
        realizado: '1000.00',
        pagado: '300.00',
        saldo: '700.00',
      });
    });
    it('un abono cubre el plan (FIFO) y corregir un cargo cubierto por abono no lo bloquea ni pierde dinero', async () => {
      const { id, pacienteId, p } = await aceptado([{ catalogoId: endo }]);
      const l = p.lineas[0];
      const r = cuerpo(
        await api(e, 'doctor')
          .post(`/planes/${id}/lineas/${l.id}/realizar`, {
            opId: nuevoId(),
            versionEsperada: p.version,
            realizadaEn: hoy(),
          })
          .expect(200),
      );
      await api(e, 'asistente')
        .post(`/pacientes/${pacienteId}/abonos`, {
          opId: nuevoId(),
          id: nuevoId(),
          monto: '400.00',
          pagadoEn: new Date().toISOString(),
          medio: 'EFECTIVO',
        })
        .expect(201);
      let t = (await plan(id)).totales;
      expect(t).toMatchObject({ pagado: '400.00', saldo: '600.00' });
      const c = cuerpo(
        await api(e, 'doctor')
          .post(`/planes/${id}/lineas/${l.id}/corregir`, {
            opId: nuevoId(),
            versionEsperada: r.version,
            motivo: 'Ajuste',
            montoCobrar: '900.00',
          })
          .expect(200),
      );
      expect(c.totales).toMatchObject({ pagado: '400.00', saldo: '500.00' });
      t = (await plan(id)).totales;
      expect(t.saldo).toBe('500.00');
      const cuenta = cuerpo(
        await api(e, 'doctor')
          .get(`/pacientes/${pacienteId}/estado-cuenta`)
          .expect(200),
      );
      expect(String(cuenta.saldo)).toBe('500.00');
    });
    it('dos planes del mismo paciente y un abono: sin doble conteo y totales = estado de cuenta', async () => {
      const { id: pacienteId } = await crearPaciente(e, 'asistente');
      const ids: string[] = [];
      for (const [doc, cat] of [
        [doctorId(), resina],
        [e.a.usuarios.doctor2.id, endo],
      ] as const) {
        const id = nuevoId();
        const c = cuerpo(
          await api(e, 'doctor')
            .post(`/pacientes/${pacienteId}/planes`, {
              opId: nuevoId(),
              id,
              doctorTratanteId: doc,
              lineas: [{ catalogoId: cat }],
            })
            .expect(201),
        );
        const a = cuerpo(
          await api(e, 'doctor')
            .post(`/planes/${id}/aceptar`, {
              opId: nuevoId(),
              versionEsperada: c.version,
              medio: 'EN_PERSONA',
            })
            .expect(200),
        );
        await api(e, 'doctor')
          .post(`/planes/${id}/lineas/${a.lineas[0].id}/realizar`, {
            opId: nuevoId(),
            versionEsperada: a.version,
            realizadaEn: hoy(),
          })
          .expect(200);
        ids.push(id);
      }
      await api(e, 'asistente')
        .post(`/pacientes/${pacienteId}/abonos`, {
          opId: nuevoId(),
          id: nuevoId(),
          monto: '400.00',
          pagadoEn: new Date().toISOString(),
          medio: 'EFECTIVO',
        })
        .expect(201);
      const [t1, t2] = [
        (await plan(ids[0])).totales,
        (await plan(ids[1])).totales,
      ];
      // FIFO: el abono cubre primero el cargo más antiguo (Q150) y el resto (Q250) el siguiente.
      expect(t1).toMatchObject({ pagado: '150.00', saldo: '0.00' });
      expect(t2).toMatchObject({ pagado: '250.00', saldo: '750.00' });
      const lista = cuerpo(
        await api(e, 'doctor')
          .get(`/pacientes/${pacienteId}/planes`)
          .expect(200),
      );
      const suma = lista.reduce(
        (s: number, p: any) => s + Number(p.totales.saldo),
        0,
      );
      const cuenta = cuerpo(
        await api(e, 'doctor')
          .get(`/pacientes/${pacienteId}/estado-cuenta`)
          .expect(200),
      );
      expect(suma.toFixed(2)).toBe(String(cuenta.saldo));
    });
    it('cubiertoPorAbono: con la tx del llamador ve sus cambios sin confirmar; sin ella lee un snapshot propio', async () => {
      const { id: pacienteId } = await crearPaciente(e, 'asistente');
      const svc = ctx.app.get(PlanesService);
      const abono = nuevoId();
      const dentro = await ctx.prisma.$transaction(async (tx) => {
        await tx.pago.create({
          data: {
            id: abono,
            clinicaId: e.a.clinicaId,
            pacienteId,
            monto: '50.00',
            pagadoEn: new Date(),
            medio: 'EFECTIVO',
            registradoPorId: doctorId(),
          },
        });
        await tx.cargo.create({
          data: {
            id: nuevoId(),
            clinicaId: e.a.clinicaId,
            pacienteId,
            tipo: 'ANTICIPO',
            origen: 'PACIENTE_NUEVO',
            montoSugerido: '200.00',
            monto: '200.00',
            generadoPorId: doctorId(),
          },
        });
        return [
          ...(await svc.cubiertoPorAbono(
            tx,
            e.a.clinicaId,
            pacienteId,
          ))!.values(),
        ];
      });
      expect(dentro).toEqual([5000]);
      // ya confirmado, `resumen` sin tx ve lo mismo
      const fuera = await ctx.app
        .get(CuentaService)
        .resumen(e.a.clinicaId, pacienteId);
      expect([...fuera.cubiertoPorAbono.values()]).toEqual([5000]);
    });
    it('corregir: solo G; con pagos → 409 CARGO_CON_PAGOS; sin pagos anula el cargo y genera otro', async () => {
      const { id, p } = await aceptado([
        { catalogoId: resina },
        { catalogoId: endo },
      ]);
      const [l1, l2] = p.lineas;
      let v = p.version;
      for (const l of [l1, l2]) {
        v = cuerpo(
          await api(e, 'doctor')
            .post(`/planes/${id}/lineas/${l.id}/realizar`, {
              opId: nuevoId(),
              versionEsperada: v,
              realizadaEn: hoy(),
            })
            .expect(200),
        ).version;
      }
      const pl = await plan(id);
      expect(pl.estado).toBe('COMPLETADO');
      await api(e, 'asistente')
        .post(`/planes/${id}/lineas/${l1.id}/corregir`, {
          opId: nuevoId(),
          versionEsperada: v,
          motivo: 'm',
          montoCobrar: '100.00',
        })
        .expect(403);
      const c2 = pl.lineas[1].cargoId;
      await api(e, 'asistente')
        .post(`/cargos/${c2}/pagos`, {
          opId: nuevoId(),
          id: nuevoId(),
          monto: '10.00',
          pagadoEn: new Date().toISOString(),
          medio: 'EFECTIVO',
        })
        .expect(201);
      const con = await api(e, 'doctor').post(
        `/planes/${id}/lineas/${l2.id}/corregir`,
        {
          opId: nuevoId(),
          versionEsperada: v,
          motivo: 'm',
          montoCobrar: '900.00',
        },
      );
      expect(con.status).toBe(409);
      expect(cuerpo(con).codigo).toBe('CARGO_CON_PAGOS');
      const sin = await api(e, 'doctor').post(
        `/planes/${id}/lineas/${l1.id}/corregir`,
        {
          opId: nuevoId(),
          versionEsperada: v,
          motivo: 'Error de digitación',
          montoCobrar: '100.00',
        },
      );
      expect(sin.status).toBe(200);
      const n = cuerpo(sin);
      expect(n.estado).toBe('COMPLETADO');
      expect(n.lineas[0]).toMatchObject({
        precio: '150.00',
        descuento: '50.00',
        montoCobrar: '100.00',
      });
      expect(n.lineas[0].cargoId).not.toBe(pl.lineas[0].cargoId);
      const cargos = await ctx.prisma.cargo.findMany({
        where: { planLineaId: l1.id },
        orderBy: { creadoEn: 'asc' },
      });
      expect(cargos.map((c) => c.estado)).toEqual(['ANULADO', 'PENDIENTE']);
      expect(cargos[1].monto.toString()).toBe('100');
      const ninguno = await api(e, 'doctor').post(
        `/planes/${id}/lineas/${l1.id}/corregir`,
        {
          opId: nuevoId(),
          versionEsperada: n.version,
          motivo: 'm',
          montoCobrar: '100.00',
        },
      );
      expect(cuerpo(ninguno).codigo).toBe('SIN_CAMBIOS');
    });
  });

  describe('PDF', () => {
    it('devuelve application/pdf con no-store, sin guardar nada; el personal sí, ADMIN no; se audita', async () => {
      const { id } = await nuevoPlan('doctor', [
        { catalogoId: resina, piezas: [11] },
        { catalogoId: endo },
      ]);
      const r = await api(e, 'asistente')
        .get(`/planes/${id}/pdf`)
        .buffer(true)
        .parse((res, cb) => {
          const t: Buffer[] = [];
          res.on('data', (c: Buffer) => t.push(c));
          res.on('end', () => cb(null, Buffer.concat(t)));
        })
        .expect(200);
      expect(r.headers['content-type']).toContain('application/pdf');
      expect(r.headers['cache-control']).toBe('no-store');
      expect((r.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
      expect((r.body as Buffer).length).toBeGreaterThan(1000);
      await api(e, 'admin').get(`/planes/${id}/pdf`).expect(403);
      const aud = await ctx.prisma.auditoria.findMany({
        where: { entidadId: id, accion: 'PLAN_LEIDO' },
      });
      expect(aud.some((a) => (a.cambio as any)?.via === 'PDF')).toBe(true);
    });
  });

  it('el PDF tiene límite propio: 10 por minuto y usuario → 429', async () => {
    let ultimo = 0;
    for (let i = 0; i < 11; i++) {
      ultimo = (await api(e, 'encargada').get(`/planes/${nuevoId()}/pdf`))
        .status;
    }
    expect(ultimo).toBe(429);
  });

  describe('GET /planes/opciones (B2-ajustes)', () => {
    it('todo PERSONAL ve solo id y nombre de doctores activos y motivos de rechazo activos de su clínica, con no-store', async () => {
      const c = e.a.clinicaId;
      const baja = await ctx.prisma.usuario.create({
        data: {
          clinicaId: c,
          nombre: `Doctor de baja ${randomUUID()}`,
          correo: `baja.${randomUUID()}@prueba.gt`,
          passwordHash: 'x',
          rol: 'DOCTOR',
          borradoEn: new Date(),
        },
      });
      const inactivo = await ctx.prisma.catalogoEntrada.create({
        data: {
          clinicaId: c,
          catalogo: 'MOTIVO_RECHAZO_PLAN',
          codigo: `INACT_${Date.now()}`,
          nombre: 'Inactivo',
          activo: false,
        },
      });
      const borrado = await ctx.prisma.catalogoEntrada.create({
        data: {
          clinicaId: c,
          catalogo: 'MOTIVO_RECHAZO_PLAN',
          codigo: `BORR_${Date.now()}`,
          nombre: 'Borrado',
          borradoEn: new Date(),
        },
      });
      for (const quien of ['asistente', 'encargada', 'doctor'] as const) {
        const r = await api(e, quien).get('/planes/opciones').expect(200);
        expect(r.headers['cache-control']).toBe('no-store');
        const o = cuerpo<Record<string, any[]>>(r);
        expect(Object.keys(o).sort()).toEqual(['doctores', 'motivosRechazo']);
        const ids = o.doctores.map((d: any) => d.id);
        expect(ids).toEqual(
          expect.arrayContaining([doctorId(), e.a.usuarios.doctor2.id]),
        );
        expect(ids).not.toContain(baja.id);
        expect(ids).not.toContain(e.b.usuarios.doctor.id);
        expect(ids).not.toContain(e.a.usuarios.encargada.id);
        for (const d of o.doctores as object[]) {
          expect(Object.keys(d).sort()).toEqual(['id', 'nombre']);
        }
        const motivos = o.motivosRechazo as object[];
        for (const m of motivos) {
          expect(Object.keys(m).sort()).toEqual(['id', 'nombre', 'pideTexto']);
        }
        const mids = motivos.map((m: any) => m.id);
        expect(mids).not.toContain(inactivo.id);
        expect(mids).not.toContain(borrado.id);
        expect(motivos).toHaveLength(4);
        expect(motivos.filter((m: any) => m.pideTexto)).toHaveLength(1);
        expect(JSON.stringify(o)).not.toMatch(/correo|colegiado|@prueba/);
      }
    });

    it('la ASISTENTE puede rechazar con un motivo de las opciones', async () => {
      const { id } = await nuevoPlan('asistente');
      const { motivosRechazo } = cuerpo(
        await api(e, 'asistente').get('/planes/opciones').expect(200),
      );
      const m = motivosRechazo.find((x: any) => !x.pideTexto);
      const p = await plan(id, 'asistente');
      await api(e, 'asistente')
        .post(`/planes/${id}/rechazar`, {
          opId: nuevoId(),
          versionEsperada: p.version,
          motivoId: m.id,
        })
        .expect(200);
    });

    it('otra clínica solo ve lo suyo; ADMIN y PACIENTE 403; sin sesión 401', async () => {
      const o = cuerpo(
        await api(e, 'otro').get('/planes/opciones').expect(200),
      );
      expect(o.doctores.map((d: any) => d.id)).toEqual([
        e.b.usuarios.doctor.id,
      ]);
      const propios = await ctx.prisma.catalogoEntrada.findMany({
        where: { clinicaId: e.b.clinicaId, catalogo: 'MOTIVO_RECHAZO_PLAN' },
        select: { id: true },
      });
      expect(o.motivosRechazo.map((m: any) => m.id).sort()).toEqual(
        propios.map((m) => m.id).sort(),
      );
      await api(e, 'admin').get('/planes/opciones').expect(403);
      await ctx.http().get('/api/v1/planes/opciones').expect(401);
      const cuenta = await crearCuenta(ctx);
      const ses = await loginPaciente(ctx, cuenta.celularNormalizado!);
      await ctx
        .http()
        .get('/api/v1/planes/opciones')
        .set('Authorization', bearerPaciente(ses))
        .expect(403);
    });
  });

  it('no-store en la lista y el detalle de planes y en el catálogo con precios', async () => {
    const { pacienteId, id, r } = await nuevoPlan();
    expect(r.status).toBe(201);
    for (const ruta of [
      `/pacientes/${pacienteId}/planes`,
      `/planes/${id}`,
      '/tratamientos',
    ]) {
      const res = await api(e, 'asistente').get(ruta).expect(200);
      expect(res.headers['cache-control']).toBe('no-store');
    }
  });

  it('sin token: 401; roles no permitidos: 403', async () => {
    await ctx.http().get('/api/v1/tratamientos').expect(401);
    await api(e, 'admin').get(`/planes/${nuevoId()}`).expect(403);
  });
});
