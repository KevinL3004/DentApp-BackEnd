/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument -- respuestas HTTP dinámicas, como en las pruebas de agenda */
import { randomBytes, randomUUID } from 'node:crypto';
import { Rol } from '../src/generated/prisma/enums';
import type { UsuarioAutenticado } from '../src/modules/auth/auth.tipos';
import { InicioService } from '../src/modules/inicio/inicio.service';
import { CuentaService } from '../src/modules/pagos/cuenta.service';
import {
  bearer,
  Contexto,
  crearApp,
  iniciarSesion,
  ipNueva,
  prefijoUnico,
  sembrarClinica,
  Sesion,
} from './helpers/app';
import { sesionDirecta } from './helpers/agenda';
import {
  bearerPaciente,
  celularAleatorio,
  ClinicaPortal,
  crearCuenta,
  crearPaciente,
  enlazar,
  loginPaciente,
  sembrarClinicaPortal,
} from './helpers/portal';

/** Instante fijo: 2031-03-15 10:00 en Guatemala (UTC−6). Clínicas nuevas, sin datos de otras pruebas. */
const AHORA = new Date('2031-03-15T16:00:00Z');
/** Hora local de Guatemala del 2031-03-15 → instante UTC. */
const gt = (hhmm: string, dia = '2031-03-15') =>
  new Date(Date.parse(`${dia}T${hhmm}:00-06:00`));

const CLAVES_BASE = [
  'clinica',
  'generadoEn',
  'hoy',
  'pacientes',
  'pendientes',
  'semana',
  'usuario',
];

describe('Inicio: GET /inicio/resumen (bienvenida y resumen del personal)', () => {
  let ctx: Contexto;
  let a: ClinicaPortal;
  let b: ClinicaPortal;
  let s: Record<'doctor' | 'encargada' | 'asistente' | 'doctorB', Sesion>;
  let inicio: InicioService;
  const pacientesA: string[] = [];
  /** Citas y cuenta sembradas en A que las pruebas comprueban. */
  let fx: {
    enCurso: string;
    c4: string;
    c5: string;
    masTarde: string[];
    celularCuenta: string;
  };

  const get = (sesion: { accessToken: string }, paciente = false) =>
    ctx
      .http()
      .get('/api/v1/inicio/resumen')
      .set(
        'Authorization',
        paciente ? bearerPaciente(sesion) : bearer(sesion as Sesion),
      )
      .set('X-Forwarded-For', ipNueva());

  const actor = (cl: ClinicaPortal, quien: string, rol: Rol) =>
    ({
      id: cl.usuarios[quien].id,
      clinicaId: cl.clinicaId,
      rol,
      sesionId: randomUUID(),
      cliente: 'WEB',
      debeCambiarPassword: false,
    }) satisfies UsuarioAutenticado;

  async function cita(
    cl: ClinicaPortal,
    pacienteId: string,
    inicioEn: Date,
    estado:
      | 'SOLICITADA'
      | 'AGENDADA'
      | 'CONFIRMADA'
      | 'ATENDIDA'
      | 'NO_ASISTIO'
      | 'CANCELADA',
    extra: { duracionMin?: number; sillonId?: string; borrada?: boolean } = {},
  ) {
    const doctorId = cl.usuarios.doctor.id;
    const duracionMin = extra.duracionMin ?? 15;
    return ctx.prisma.cita.create({
      data: {
        id: randomUUID(),
        clinicaId: cl.clinicaId,
        pacienteId,
        doctorId,
        sillonId: extra.sillonId ?? null,
        inicio: inicioEn,
        fin: new Date(inicioEn.getTime() + duracionMin * 60_000),
        duracionMin,
        motivo: 'Limpieza',
        estado,
        canceladaPor: estado === 'CANCELADA' ? 'PACIENTE' : null,
        estadoCambiadoPorId: doctorId,
        creadoPorId: doctorId,
        esPrimeraCita: false,
        borradoEn: extra.borrada ? AHORA : null,
      },
    });
  }

  const cargo = (
    cl: ClinicaPortal,
    pacienteId: string,
    datos: {
      tipo: 'ANTICIPO' | 'CANCELACION' | 'RESERVA';
      monto: string;
      estado?: 'PENDIENTE' | 'PAGADO' | 'RETENIDO' | 'EXONERADO';
      aplicado?: boolean;
      borrado?: boolean;
      citaId?: string;
    },
  ) =>
    ctx.prisma.cargo.create({
      data: {
        id: randomUUID(),
        clinicaId: cl.clinicaId,
        pacienteId,
        citaId: datos.citaId ?? null,
        tipo: datos.tipo,
        origen:
          datos.tipo === 'ANTICIPO'
            ? 'PACIENTE_NUEVO'
            : datos.tipo === 'RESERVA'
              ? 'RESERVA_PORTAL'
              : 'CANCELACION_PACIENTE',
        montoSugerido: datos.monto,
        monto: datos.monto,
        estado: datos.estado ?? 'PENDIENTE',
        aplicadoComoAbonoEn: datos.aplicado ? AHORA : null,
        borradoEn: datos.borrado ? AHORA : null,
        generadoPorId: cl.usuarios.doctor.id,
      },
    });

  const pago = (
    cl: ClinicaPortal,
    pacienteId: string,
    monto: string,
    pagadoEn: Date,
    extra: { cargoId?: string; anulado?: boolean } = {},
  ) =>
    ctx.prisma.pago.create({
      data: {
        id: randomUUID(),
        clinicaId: cl.clinicaId,
        pacienteId,
        cargoId: extra.cargoId ?? null,
        monto,
        pagadoEn,
        medio: 'EFECTIVO',
        registradoPorId: cl.usuarios.doctor.id,
        anuladoEn: extra.anulado ? AHORA : null,
        anuladoMotivo: extra.anulado ? 'error' : null,
      },
    });

  const solicitud = (cl: ClinicaPortal) =>
    ctx.prisma.solicitudPortal.create({
      data: {
        clinicaId: cl.clinicaId,
        tipo: 'TITULAR',
        nombres: 'Rosa',
        apellidos: 'Lopez',
        fechaNacimiento: new Date('1991-02-03'),
        celular: celularAleatorio(),
      },
    });

  beforeAll(async () => {
    ctx = await crearApp();
    a = await sembrarClinicaPortal(ctx, 'inia');
    b = await sembrarClinicaPortal(ctx, 'inib');
    s = {
      doctor: await iniciarSesion(ctx, a.usuarios.doctor),
      encargada: await iniciarSesion(ctx, a.usuarios.encargada),
      asistente: await iniciarSesion(ctx, a.usuarios.asistente),
      doctorB: await iniciarSesion(ctx, b.usuarios.doctor),
    };
    inicio = ctx.app.get(InicioService);

    // ---------------- Clínica A: pacientes (p6 borrado)
    const nuevo = async (creadoEn?: Date, borrado = false) => {
      const p = await crearPaciente(ctx, a, { nombres: 'Lucia' });
      await ctx.prisma.paciente.update({
        where: { id: p.id },
        data: {
          ...(creadoEn ? { creadoEn } : {}),
          ...(borrado ? { borradoEn: AHORA } : {}),
        },
      });
      if (!borrado) pacientesA.push(p.id);
      return p.id;
    };
    const p1 = await nuevo(gt('09:00', '2031-03-02')); // del mes
    const p2 = await nuevo(gt('23:30', '2031-02-28')); // 1 mar 05:30 UTC: aún febrero en Guatemala
    const p3 = await nuevo(gt('00:00', '2031-03-01')); // primer instante del mes
    const p4 = await nuevo();
    const p5 = await nuevo();
    await nuevo(gt('09:00', '2031-03-03'), true); // borrado: no cuenta

    // ---------------- Clínica A: citas
    const sillon = await ctx.prisma.sillon.create({
      data: { clinicaId: a.clinicaId, nombre: 'Sillón 1' },
    });
    await cita(a, p1, gt('23:50', '2031-03-14'), 'AGENDADA'); // ayer en Guatemala
    await cita(a, p1, gt('07:00'), 'AGENDADA'); // hoy, ya terminó: cuenta, no es próxima
    await cita(a, p1, gt('08:00'), 'ATENDIDA');
    await cita(a, p1, gt('09:00'), 'NO_ASISTIO');
    const enCurso = await cita(a, p1, gt('09:45'), 'CONFIRMADA', {
      duracionMin: 30,
      sillonId: sillon.id,
    });
    const c4 = await cita(a, p2, gt('11:00'), 'AGENDADA');
    const c5 = await cita(a, p3, gt('12:00'), 'SOLICITADA');
    await cita(a, p1, gt('13:00'), 'CANCELADA');
    const masTarde: string[] = [];
    for (const h of ['14:00', '14:30', '15:00', '15:30', '16:00']) {
      masTarde.push((await cita(a, p1, gt(h), 'AGENDADA')).id);
    }
    await cita(a, p1, gt('17:00'), 'AGENDADA', { borrada: true });
    await cita(a, p1, gt('23:45'), 'AGENDADA'); // 16 mar 05:45 UTC: sigue siendo hoy en Guatemala
    await cita(a, p1, gt('10:00', '2031-03-16'), 'AGENDADA');
    await cita(a, p1, gt('11:00', '2031-03-16'), 'CANCELADA');
    await cita(a, p1, gt('23:30', '2031-03-21'), 'AGENDADA'); // último día de la semana
    await cita(a, p1, gt('00:30', '2031-03-22'), 'AGENDADA'); // fuera de la semana

    // ---------------- Clínica A: pendientes (comprobante PENDIENTE de una SOLICITADA fuera de la semana)
    const p7 = await nuevo();
    const cuenta = await crearCuenta(ctx);
    await enlazar(ctx, a, cuenta.id, p7);
    fx = {
      enCurso: enCurso.id,
      c4: c4.id,
      c5: c5.id,
      masTarde,
      celularCuenta: cuenta.celularNormalizado!,
    };
    const solicitada = await cita(
      a,
      p7,
      gt('10:00', '2031-04-01'),
      'SOLICITADA',
    );
    const reserva = await cargo(a, p7, {
      tipo: 'RESERVA',
      monto: '0.00', // neutral para el saldo
      citaId: solicitada.id,
    });
    const archivoId = randomUUID();
    await ctx.prisma.archivo.create({
      data: {
        id: archivoId,
        clinicaId: a.clinicaId,
        proposito: 'COMPROBANTE',
        pacienteId: p7,
        claveObjeto: `${a.clinicaId}/COMPROBANTE/${archivoId}`,
        mime: 'image/png',
        bytes: 100,
        sha256: 'a'.repeat(64),
        subidoPorCuentaId: cuenta.id,
        estado: 'LISTO',
      },
    });
    await ctx.prisma.comprobantePortal.create({
      data: {
        id: randomUUID(),
        clinicaId: a.clinicaId,
        pacienteId: p7,
        citaId: solicitada.id,
        cargoId: reserva.id,
        archivoId,
        cuentaPacienteId: cuenta.id,
        monto: '200.00',
        pagadoEn: AHORA,
        medio: 'TRANSFERENCIA',
        referencia: `R${randomBytes(4).toString('hex')}`.toUpperCase(),
      },
    });
    await solicitud(a);
    await solicitud(a);

    // ---------------- Clínica A: dinero
    // p1: cargo 300 con pago 100 hoy → debe 200.
    const c1 = await cargo(a, p1, { tipo: 'CANCELACION', monto: '300.00' });
    await pago(a, p1, '100.00', gt('09:00'), { cargoId: c1.id });
    // p2: solo abono 100 (ayer en Guatemala, este mes) → a favor 100: no resta la deuda de otros.
    await pago(a, p2, '100.00', gt('23:30', '2031-03-14'));
    // p3: anticipo aplicado como abono con 120 (pagado en febrero local) + cargo 150 → debe 30.
    const ant = await cargo(a, p3, {
      tipo: 'ANTICIPO',
      monto: '200.00',
      aplicado: true,
    });
    await pago(a, p3, '120.00', gt('23:30', '2031-02-28'), { cargoId: ant.id });
    await cargo(a, p3, { tipo: 'CANCELACION', monto: '150.00' });
    // p4: anticipo RETENIDO pagado (no suma ni resta), cargo EXONERADO, abono anulado hoy → 0.
    const ret = await cargo(a, p4, {
      tipo: 'ANTICIPO',
      monto: '200.00',
      estado: 'RETENIDO',
    });
    await pago(a, p4, '200.00', gt('12:00', '2031-03-10'), { cargoId: ret.id });
    await cargo(a, p4, {
      tipo: 'CANCELACION',
      monto: '100.00',
      estado: 'EXONERADO',
    });
    await pago(a, p4, '500.00', gt('08:00'), { anulado: true });
    // p5: cargo borrado → 0.
    await cargo(a, p5, { tipo: 'CANCELACION', monto: '60.00', borrado: true });

    // ---------------- Clínica B (no debe aparecer en A)
    const pb = await crearPaciente(ctx, b);
    await cita(b, pb.id, gt('10:30'), 'AGENDADA');
    await cita(b, pb.id, gt('11:30'), 'SOLICITADA');
    await solicitud(b);
    const cb = await cargo(b, pb.id, { tipo: 'CANCELACION', monto: '999.00' });
    await pago(b, pb.id, '999.00', gt('09:30'), { cargoId: cb.id });
    await pago(b, pb.id, '50.00', gt('09:40'));
    await cargo(b, pb.id, { tipo: 'CANCELACION', monto: '777.00' });
  });
  afterAll(() => ctx.app.close());

  describe('roles y cabeceras', () => {
    it('DOCTOR y ENCARGADA: 200, no-store y con finanzas', async () => {
      for (const quien of ['doctor', 'encargada'] as const) {
        const r = await get(s[quien]).expect(200);
        expect(r.headers['cache-control']).toBe('no-store');
        expect(Object.keys(r.body).sort()).toEqual(
          [...CLAVES_BASE, 'finanzas'].sort(),
        );
        expect(Object.keys(r.body.finanzas).sort()).toEqual(
          ['cobradoHoy', 'cobradoMes', 'moneda', 'saldoPendienteTotal'].sort(),
        );
      }
    });

    it('ASISTENTE: 200 sin la clave finanzas (matriz de Auth: Reportes BI sin acceso)', async () => {
      const r = await get(s.asistente).expect(200);
      expect(r.headers['cache-control']).toBe('no-store');
      expect(Object.keys(r.body).sort()).toEqual([...CLAVES_BASE].sort());
      expect(r.body.usuario).toEqual({
        nombre: expect.stringContaining('Persona asistente'),
        rol: 'ASISTENTE',
      });
    });

    it('cuenta de paciente → 403 ACCESO_DENEGADO; ADMIN_TECNICO → 403; sin token → 401', async () => {
      const sp = await loginPaciente(ctx, fx.celularCuenta);
      const r = await get(sp, true).expect(403);
      expect(r.body.codigo).toBe('ACCESO_DENEGADO');

      const adminId = randomUUID();
      await ctx.prisma.usuario.create({
        data: {
          id: adminId,
          clinicaId: a.clinicaId,
          nombre: 'Soporte',
          correo: `soporte.${randomBytes(4).toString('hex')}@prueba.gt`,
          passwordHash: 'x',
          rol: Rol.ADMIN_TECNICO,
        },
      });
      const admin = await sesionDirecta(ctx, a.clinicaId, adminId);
      await get(admin).expect(403);
      await ctx.http().get('/api/v1/inicio/resumen').expect(401);
    });
  });

  describe('aislamiento por clínica (HTTP)', () => {
    it('cada doctor ve su clínica y solo sus pendientes', async () => {
      const ra = (await get(s.doctor).expect(200)).body;
      const rb = (await get(s.doctorB).expect(200)).body;
      expect(ra.clinica.nombre).toMatch(/^Clínica inia/);
      expect(rb.clinica.nombre).toMatch(/^Clínica inib/);
      expect(rb.pendientes).toEqual({
        comprobantesPorRevisar: 0,
        solicitudesAccesoPortal: 1,
        citasPorAceptar: 1,
      });
      expect(ra.pendientes).toEqual({
        comprobantesPorRevisar: 1,
        solicitudesAccesoPortal: 2,
        citasPorAceptar: 2,
      });
      // B tiene un solo paciente; A no lo cuenta.
      expect(rb.pacientes.totalActivos).toBe(1);
    });
  });

  describe('contenido con un instante fijo (servicio sobre la BD real)', () => {
    it('hoy, próximas citas, semana y pacientes en la zona de la clínica; sin datos de B', async () => {
      const r = await inicio.resumen(
        actor(a, 'asistente', Rol.ASISTENTE),
        AHORA,
      );
      expect('finanzas' in r).toBe(false);
      expect(r.hoy).toMatchObject({
        fecha: '2031-03-15',
        // 07:00, 08:00, 09:00, 09:45, 11:00, 12:00, 13:00 (cancelada), 5 de la tarde y 23:45.
        citasTotal: 13,
        citasPendientes: 10,
        citasAtendidas: 1,
        citasNoAsistio: 1,
        citasCanceladas: 1,
      });
      expect(r.hoy.proximasCitas.map((c) => c.id)).toEqual([
        fx.enCurso,
        fx.c4,
        fx.c5,
        fx.masTarde[0],
        fx.masTarde[1],
      ]);
      const primera = r.hoy.proximasCitas[0];
      expect(primera).toEqual({
        id: fx.enCurso,
        inicio: '2031-03-15T15:45:00.000Z',
        hora: '09:45',
        pacienteNombre: 'Lucia Gomez',
        motivo: 'Limpieza',
        estado: 'CONFIRMADA',
        sillon: 'Sillón 1',
        doctorNombre: expect.stringContaining('Persona doctor'),
      });
      expect(r.hoy.proximasCitas[2]).toMatchObject({
        estado: 'SOLICITADA',
        sillon: null,
      });
      expect(r.semana).toEqual([
        { fecha: '2031-03-15', citas: 12 },
        { fecha: '2031-03-16', citas: 1 },
        { fecha: '2031-03-17', citas: 0 },
        { fecha: '2031-03-18', citas: 0 },
        { fecha: '2031-03-19', citas: 0 },
        { fecha: '2031-03-20', citas: 0 },
        { fecha: '2031-03-21', citas: 1 },
      ]);
      expect(r.pacientes).toEqual({
        nuevosMes: 2,
        totalActivos: pacientesA.length,
      });
    });

    it('finanzas (DOCTOR): cobrado de hoy y del mes en hora local; saldo = Σ saldos deudores de CuentaService', async () => {
      const r = await inicio.resumen(actor(a, 'doctor', Rol.DOCTOR), AHORA);
      expect(r.finanzas).toEqual({
        cobradoHoy: '100.00',
        cobradoMes: '400.00', // 100 hoy + 100 abono de ayer + 200 del anticipo retenido
        saldoPendienteTotal: '230.00',
        moneda: 'GTQ',
      });
      // Oráculo independiente: la fórmula única del saldo por paciente.
      const cuentas = ctx.app.get(CuentaService);
      let esperado = 0;
      for (const id of pacientesA) {
        const c = await cuentas.resumen(a.clinicaId, id);
        esperado += Math.max(0, c.saldoCentavos);
      }
      expect(esperado).toBe(23_000);
    });

    it('ENCARGADA también recibe finanzas; B solo ve su dinero', async () => {
      const ra = await inicio.resumen(
        actor(a, 'encargada', Rol.ASISTENTE_ENCARGADA),
        AHORA,
      );
      expect(ra.finanzas?.saldoPendienteTotal).toBe('230.00');
      const rb = await inicio.resumen(actor(b, 'doctor', Rol.DOCTOR), AHORA);
      expect(rb.finanzas).toEqual({
        cobradoHoy: '1049.00',
        cobradoMes: '1049.00',
        saldoPendienteTotal: '727.00', // 999 + 777 − 999 − 50 de abono
        moneda: 'GTQ',
      });
      expect(rb.hoy.citasTotal).toBe(2);
      expect(rb.semana[0].citas).toBe(2);
    });
  });

  describe('límite por usuario', () => {
    it('30/min por usuario: la 31.ª → 429 DEMASIADOS_INTENTOS; otro usuario sigue entrando', async () => {
      const c = await sembrarClinica(ctx, prefijoUnico('inil'), {
        asistente: Rol.ASISTENTE,
      });
      const sl = await iniciarSesion(ctx, c.usuarios.asistente);
      for (let i = 0; i < 30; i++) await get(sl).expect(200);
      const r = await get(sl).expect(429);
      expect(r.body.codigo).toBe('DEMASIADOS_INTENTOS');
      await get(s.doctor).expect(200);
    });
  });
});
