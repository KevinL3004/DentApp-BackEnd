import { randomUUID } from 'node:crypto';
import { Contexto, crearApp } from './helpers/app';
import {
  api,
  crearPaciente,
  cuerpo,
  Entorno,
  prepararEntorno,
} from './helpers/agenda';

/** Lanzamiento: lo nuevo del plan y la cuenta es solo en línea y NO debe llegar al móvil por sync. */
describe('Lanzamiento: la sincronización no expone plan, cargos TRATAMIENTO ni abonos (e2e)', () => {
  let ctx: Contexto;
  let e: Entorno;
  beforeAll(async () => {
    ctx = await crearApp();
    e = await prepararEntorno(ctx, 'ls');
  });
  afterAll(() => ctx.app.close());

  it('pull inicial e incremental ignoran cargos TRATAMIENTO, abonos y el catálogo MOTIVO_RECHAZO_PLAN', async () => {
    const clinicaId = e.a.clinicaId;
    const doctorId = e.a.usuarios.doctor.id;
    const ini = cuerpo(
      await api(e, 'asistente').get('/sync/inicial').expect(200),
    );
    const c0 = cuerpo(
      await api(e, 'asistente')
        .get(`/sync/cambios?desde=${ini.cursor}`)
        .expect(200),
    ).cursor as string;

    // Paciente sin citas cuyo único cargo es un TRATAMIENTO pendiente (si se filtrara mal, entraría al sync).
    const { id: pacienteId } = await crearPaciente(e, 'asistente');
    const catalogo = await ctx.prisma.catalogoTratamiento.create({
      data: {
        clinicaId,
        nombre: `Resina ${randomUUID()}`,
        precioSugerido: '100.00',
      },
    });
    const planId = randomUUID();
    await ctx.prisma.planTratamiento.create({
      data: {
        id: planId,
        clinicaId,
        pacienteId,
        doctorTratanteId: doctorId,
        creadoPorId: doctorId,
      },
    });
    const lineaId = randomUUID();
    await ctx.prisma.planLinea.create({
      data: {
        id: lineaId,
        clinicaId,
        planId,
        catalogoId: catalogo.id,
        nombre: 'Resina',
        precio: '100.00',
        descuento: '0.00',
        montoCobrar: '100.00',
      },
    });
    const cargoId = randomUUID();
    await ctx.prisma.cargo.create({
      data: {
        id: cargoId,
        clinicaId,
        pacienteId,
        tipo: 'TRATAMIENTO',
        origen: 'PLAN_TRATAMIENTO',
        montoSugerido: '100.00',
        monto: '100.00',
        planLineaId: lineaId,
        generadoPorId: doctorId,
      },
    });
    const pagoCargo = randomUUID();
    await ctx.prisma.pago.create({
      data: {
        id: pagoCargo,
        clinicaId,
        cargoId,
        pacienteId,
        monto: '50.00',
        pagadoEn: new Date(),
        medio: 'EFECTIVO',
        registradoPorId: doctorId,
      },
    });
    const abono = randomUUID();
    await ctx.prisma.pago.create({
      data: {
        id: abono,
        clinicaId,
        cargoId: null,
        pacienteId,
        monto: '25.00',
        pagadoEn: new Date(),
        medio: 'EFECTIVO',
        registradoPorId: doctorId,
      },
    });

    // Incremental: nada de lo anterior llega (el paciente tampoco: no tiene citas ni cargos de agenda).
    const inc = cuerpo(
      await api(e, 'asistente').get(`/sync/cambios?desde=${c0}`).expect(200),
    );
    expect(inc.cargos.map((c: any) => c.id)).not.toContain(cargoId);
    expect(inc.pagos.map((p: any) => p.id)).not.toEqual(
      expect.arrayContaining([pagoCargo]),
    );
    expect(inc.pagos.map((p: any) => p.id)).not.toContain(abono);
    expect(inc.pacientes.map((p: any) => p.id)).not.toContain(pacienteId);

    // Inicial paginado: tampoco.
    const vistos = {
      cargos: new Set<string>(),
      pagos: new Set<string>(),
      pacientes: new Set<string>(),
    };
    let pagina: string | undefined;
    do {
      const r = cuerpo(
        await api(e, 'asistente')
          .get(`/sync/inicial${pagina ? `?pagina=${pagina}` : ''}`)
          .expect(200),
      );
      r.cargos.forEach((c: any) => vistos.cargos.add(c.id));
      r.pagos.forEach((p: any) => vistos.pagos.add(p.id));
      r.pacientes.forEach((p: any) => vistos.pacientes.add(p.id));
      expect(
        r.catalogo.every((c: any) => c.catalogo !== 'MOTIVO_RECHAZO_PLAN'),
      ).toBe(true);
      pagina = r.siguiente ?? undefined;
    } while (pagina);
    expect(vistos.cargos.has(cargoId)).toBe(false);
    expect(vistos.pagos.has(pagoCargo)).toBe(false);
    expect(vistos.pagos.has(abono)).toBe(false);
    expect(vistos.pacientes.has(pacienteId)).toBe(false);
  });
});
