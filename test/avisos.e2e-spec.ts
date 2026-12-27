/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument -- respuestas HTTP dinámicas, como en las pruebas de agenda */
import { randomBytes, randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { AuditoriaService } from '../src/modules/auditoria/auditoria.service';
import { TareasWorker } from '../src/modules/avisos/tareas.worker';
import { PrismaService } from '../src/prisma/prisma.service';
import {
  bearer,
  Contexto,
  crearApp,
  iniciarSesion,
  ipNueva,
  Sesion,
} from './helpers/app';
import {
  bearerPaciente,
  celularAleatorio,
  ClinicaPortal,
  crearCuenta,
  crearPaciente,
  enlazar,
  loginPaciente,
  SesionPaciente,
  sembrarClinicaPortal,
} from './helpers/portal';

const H = 3_600_000;
const D = 24 * H;
const aMinuto = (ms: number) => new Date(Math.floor(ms / 60_000) * 60_000);

/** Fecha de nacimiento (calendario) para que el menor cumpla 18 dentro de `dias` días (negativo: ya los cumplió). */
function nacidoPara18En(dias: number): Date {
  const local = new Date(Date.now() - 6 * H + dias * D); // Guatemala, UTC−6
  return new Date(
    Date.UTC(
      local.getUTCFullYear() - 18,
      local.getUTCMonth(),
      local.getUTCDate(),
    ),
  );
}

describe('B5: avisos del personal, notificaciones del paciente, configuración y worker (e2e)', () => {
  let ctx: Contexto;
  let a: ClinicaPortal;
  let b: ClinicaPortal;
  let s: Record<'doctor' | 'encargada' | 'asistente' | 'doctorB', Sesion>;
  let worker: TareasWorker;
  let worker2: TareasWorker;

  beforeAll(async () => {
    ctx = await crearApp();
    a = await sembrarClinicaPortal(ctx, 'b5a');
    b = await sembrarClinicaPortal(ctx, 'b5b');
    s = {
      doctor: await iniciarSesion(ctx, a.usuarios.doctor),
      encargada: await iniciarSesion(ctx, a.usuarios.encargada),
      asistente: await iniciarSesion(ctx, a.usuarios.asistente),
      doctorB: await iniciarSesion(ctx, b.usuarios.doctor),
    };
    worker = ctx.app.get(TareasWorker);
    // Segunda «instancia» del worker con el mismo pool: simula dos réplicas de la API.
    worker2 = new TareasWorker(
      ctx.app.get(ConfigService),
      ctx.app.get(PrismaService),
      ctx.app.get(AuditoriaService),
    );
  });
  afterAll(() => ctx.app.close());

  const personal = (sesion: Sesion) => ({
    get: (ruta: string) =>
      ctx
        .http()
        .get(`/api/v1${ruta}`)
        .set('Authorization', bearer(sesion))
        .set('X-Forwarded-For', ipNueva()),
    put: (ruta: string, cuerpo: object) =>
      ctx
        .http()
        .put(`/api/v1${ruta}`)
        .set('Authorization', bearer(sesion))
        .set('X-Forwarded-For', ipNueva())
        .send(cuerpo),
  });
  const paciente = (sesion: SesionPaciente) => ({
    get: (ruta: string) =>
      ctx
        .http()
        .get(`/api/v1${ruta}`)
        .set('Authorization', bearerPaciente(sesion))
        .set('X-Forwarded-For', ipNueva()),
    post: (ruta: string, cuerpo: object) =>
      ctx
        .http()
        .post(`/api/v1${ruta}`)
        .set('Authorization', bearerPaciente(sesion))
        .set('X-Forwarded-For', ipNueva())
        .send(cuerpo),
  });

  async function cita(
    cl: ClinicaPortal,
    pacienteId: string,
    inicioMs: number,
    estado: 'SOLICITADA' | 'CONFIRMADA' | 'ATENDIDA' = 'SOLICITADA',
  ) {
    const inicio = aMinuto(inicioMs);
    const doctorId = cl.usuarios.doctor.id;
    return ctx.prisma.cita.create({
      data: {
        id: randomUUID(),
        clinicaId: cl.clinicaId,
        pacienteId,
        doctorId,
        inicio,
        fin: new Date(inicio.getTime() + 15 * 60_000),
        duracionMin: 15,
        estado,
        canal: 'PORTAL',
        estadoCambiadoPorId: doctorId,
        creadoPorId: doctorId,
        esPrimeraCita: false,
      },
    });
  }

  /** Comprobante PENDIENTE de una cita SOLICITADA (con su RESERVA y su archivo). */
  async function comprobantePendiente(
    cl: ClinicaPortal,
    pacienteId: string,
    cuentaId: string,
    citaId: string,
  ) {
    const cargo = await ctx.prisma.cargo.create({
      data: {
        id: randomUUID(),
        clinicaId: cl.clinicaId,
        pacienteId,
        citaId,
        tipo: 'RESERVA',
        origen: 'RESERVA_PORTAL',
        montoSugerido: '200.00',
        monto: '200.00',
        generadoPorId: cuentaId,
      },
    });
    const archivoId = randomUUID();
    await ctx.prisma.archivo.create({
      data: {
        id: archivoId,
        clinicaId: cl.clinicaId,
        proposito: 'COMPROBANTE',
        pacienteId,
        claveObjeto: `${cl.clinicaId}/COMPROBANTE/${archivoId}`,
        mime: 'image/png',
        bytes: 100,
        sha256: 'a'.repeat(64),
        subidoPorCuentaId: cuentaId,
        estado: 'LISTO',
      },
    });
    return ctx.prisma.comprobantePortal.create({
      data: {
        id: randomUUID(),
        clinicaId: cl.clinicaId,
        pacienteId,
        citaId,
        cargoId: cargo.id,
        archivoId,
        cuentaPacienteId: cuentaId,
        monto: '200.00',
        pagadoEn: new Date(),
        medio: 'TRANSFERENCIA',
        referencia: `R${randomBytes(4).toString('hex')}`.toUpperCase(),
      },
    });
  }

  async function planViejo(
    cl: ClinicaPortal,
    pacienteId: string,
    creadoEn: Date,
  ) {
    const catalogo = await ctx.prisma.catalogoTratamiento.create({
      data: {
        clinicaId: cl.clinicaId,
        nombre: `Resina ${randomUUID().slice(0, 8)}`,
        precioSugerido: '100.00',
      },
    });
    const planId = randomUUID();
    await ctx.prisma.planTratamiento.create({
      data: {
        id: planId,
        clinicaId: cl.clinicaId,
        pacienteId,
        doctorTratanteId: cl.usuarios.doctor.id,
        creadoPorId: cl.usuarios.doctor.id,
        creadoEn,
      },
    });
    await ctx.prisma.planLinea.create({
      data: {
        id: randomUUID(),
        clinicaId: cl.clinicaId,
        planId,
        catalogoId: catalogo.id,
        nombre: 'Resina',
        precio: '100.00',
        descuento: '0.00',
        montoCobrar: '100.00',
      },
    });
    return planId;
  }

  // ------------------------------------------------------------------ /avisos

  describe('GET /avisos (campana del personal)', () => {
    it('roles: todo el personal lee (no-store); la cuenta de paciente → 403; sin token → 401', async () => {
      for (const quien of ['doctor', 'encargada', 'asistente'] as const) {
        const r = await personal(s[quien]).get('/avisos').expect(200);
        expect(r.headers['cache-control']).toBe('no-store');
        expect(Object.keys(r.body).sort()).toEqual(
          [
            'accesosFallidosRepetidos',
            'actividadInusual',
            'cambiosDeCredenciales',
            'citasSinPago',
            'comprobantesPorValidar',
            'generadoEn',
            'planesVencidos',
            'reactivacionesPendientes',
            'solicitudesBorrado',
            'solicitudesPortal',
          ].sort(),
        );
      }
      const cuenta = await crearCuenta(ctx);
      await enlazar(ctx, a, cuenta.id, (await crearPaciente(ctx, a)).id);
      const sp = await loginPaciente(ctx, cuenta.celularNormalizado!);
      const r = await paciente(sp).get('/avisos').expect(403);
      expect(r.body.codigo).toBe('ACCESO_DENEGADO');
      await ctx.http().get('/api/v1/avisos').expect(401);
    });

    it('regla de 24 h: SOLICITADA a ≤ 24 h (y las pasadas) entra en citasSinPago; nunca se cancela sola', async () => {
      const ahora = Date.now();
      const p = await crearPaciente(ctx, a);
      const cuenta = await crearCuenta(ctx);
      await enlazar(ctx, a, cuenta.id, p.id);
      const en23h = await cita(a, p.id, ahora + 23 * H);
      const en25h = await cita(a, p.id, ahora + 25 * H);
      const pasada = await cita(a, p.id, ahora - 2 * H);
      const confirmada = await cita(a, p.id, ahora + 1 * H, 'CONFIRMADA');
      const conComprobante = await cita(a, p.id, ahora + 3 * H);
      const comp = await comprobantePendiente(
        a,
        p.id,
        cuenta.id,
        conComprobante.id,
      );
      const enB = await cita(
        b,
        (await crearPaciente(ctx, b)).id,
        ahora + 2 * H,
      );

      const r = await personal(s.asistente).get('/avisos').expect(200);
      const ids = r.body.citasSinPago.map((c: any) => c.citaId);
      expect(ids).toEqual(
        expect.arrayContaining([en23h.id, pasada.id, conComprobante.id]),
      );
      expect(ids).not.toContain(en25h.id);
      expect(ids).not.toContain(confirmada.id);
      expect(ids).not.toContain(enB.id); // aislamiento entre clínicas
      const item = (id: string) =>
        r.body.citasSinPago.find((c: any) => c.citaId === id);
      expect(item(en23h.id)).toEqual({
        citaId: en23h.id,
        inicio: en23h.inicio.toISOString(),
        doctorId: a.usuarios.doctor.id,
        paciente: { id: p.id, nombres: p.nombres, apellidos: p.apellidos },
        comprobantePendiente: false,
      });
      expect(item(conComprobante.id).comprobantePendiente).toBe(true);
      expect(r.body.comprobantesPorValidar.map((c: any) => c.id)).toContain(
        comp.id,
      );

      // El worker no toca citas: siguen SOLICITADAS aunque la hora ya pasó (D3, RN-PP-05).
      await worker.tick();
      const tras = await ctx.prisma.cita.findMany({
        where: { id: { in: [en23h.id, pasada.id, conComprobante.id] } },
        select: { estado: true, version: true },
      });
      expect(
        tras.every((c) => c.estado === 'SOLICITADA' && c.version === 1),
      ).toBe(true);

      const rb = await personal(s.doctorB).get('/avisos').expect(200);
      expect(rb.body.citasSinPago.map((c: any) => c.citaId)).toEqual([enB.id]);
    });

    it('más de 100 SOLICITADA pasadas no tapan la de las próximas 24 h (tope propio por grupo)', async () => {
      const c = await sembrarClinicaPortal(ctx, 'b5c');
      const sc = await iniciarSesion(ctx, c.usuarios.asistente);
      const p = await crearPaciente(ctx, c);
      const ahora = Date.now();
      const doctorId = c.usuarios.doctor.id;
      const pasadas = Array.from({ length: 101 }, (_, i) => {
        const inicio = aMinuto(ahora - H - i * 15 * 60_000);
        return {
          id: randomUUID(),
          clinicaId: c.clinicaId,
          pacienteId: p.id,
          doctorId,
          inicio,
          fin: new Date(inicio.getTime() + 15 * 60_000),
          duracionMin: 15,
          estado: 'SOLICITADA' as const,
          canal: 'PORTAL' as const,
          estadoCambiadoPorId: doctorId,
          creadoPorId: doctorId,
          esPrimeraCita: false,
        };
      });
      await ctx.prisma.cita.createMany({ data: pasadas });
      const futura = await cita(c, p.id, ahora + 5 * H);

      const r = await personal(sc).get('/avisos').expect(200);
      const ids = r.body.citasSinPago.map((x: any) => x.citaId);
      expect(ids[0]).toBe(futura.id); // las próximas primero
      expect(ids).toHaveLength(101); // 1 próxima + 100 pasadas (tope propio)
      // Pasadas: las más recientes primero; la más antigua queda fuera del tope.
      expect(ids.slice(1)).toEqual(pasadas.slice(0, 100).map((x) => x.id));
      expect(ids).not.toContain(pasadas[100].id);
    });

    it('solicitudes (vencida72h), borrado, reactivaciones, credenciales, bloqueos y actividad inusual (solo DOCTOR); aislado por clínica', async () => {
      const ahora = Date.now();
      const sol = await ctx.prisma.solicitudPortal.create({
        data: {
          clinicaId: a.clinicaId,
          tipo: 'TITULAR',
          nombres: 'Rosa',
          apellidos: 'Lopez',
          fechaNacimiento: new Date('1991-02-03'),
          celular: celularAleatorio(),
          creadoEn: new Date(ahora - 4 * D),
        },
      });
      const solNueva = await ctx.prisma.solicitudPortal.create({
        data: {
          clinicaId: a.clinicaId,
          tipo: 'TITULAR',
          nombres: 'Ana',
          apellidos: 'Lopez',
          fechaNacimiento: new Date('1991-02-03'),
          celular: celularAleatorio(),
        },
      });
      const solB = await ctx.prisma.solicitudPortal.create({
        data: {
          clinicaId: b.clinicaId,
          tipo: 'TITULAR',
          nombres: 'Beto',
          apellidos: 'B',
          fechaNacimiento: new Date('1991-02-03'),
          celular: celularAleatorio(),
        },
      });
      const borrado = await ctx.prisma.solicitudBorradoPortal.create({
        data: {
          clinicaId: a.clinicaId,
          identificadorHmac: randomBytes(32).toString('hex'),
        },
      });
      // Reactivación pendiente: suspendido por restablecimiento y la persona ya cambió la contraseña.
      const pSus = await crearPaciente(ctx, a, { nombres: 'Suspendida' });
      const cSus = await crearCuenta(ctx);
      const eSus = await enlazar(ctx, a, cSus.id, pSus.id);
      await ctx.prisma.enlacePortal.update({
        where: { id: eSus.id },
        data: {
          revocadoEn: new Date(),
          revocadoMotivo: 'SUSPENDIDO_RESTABLECIMIENTO',
        },
      });
      // Cambio de contraseña (M8) y 3 bloqueos en 24 h (MP-11) de una cuenta enlazada en A.
      const pCred = await crearPaciente(ctx, a, { nombres: 'Credencial' });
      const cCred = await crearCuenta(ctx);
      await enlazar(ctx, a, cCred.id, pCred.id);
      await ctx.prisma.auditoria.create({
        data: {
          clinicaId: a.clinicaId,
          cuentaPacienteId: cCred.id,
          accion: 'PORTAL_PASSWORD_CAMBIADO',
          entidad: 'CuentaPaciente',
          entidadId: cCred.id,
        },
      });
      for (let i = 0; i < 3; i++) {
        await ctx.prisma.auditoria.create({
          data: {
            cuentaPacienteId: cCred.id,
            accion: 'PORTAL_CUENTA_BLOQUEADA',
            entidad: 'CuentaPaciente',
            entidadId: cCred.id,
          },
        });
      }
      await ctx.prisma.auditoria.create({
        data: {
          clinicaId: a.clinicaId,
          usuarioId: a.usuarios.encargada.id,
          accion: 'PORTAL_ACTIVIDAD_LIMITADA',
          entidad: 'Usuario',
          entidadId: a.usuarios.encargada.id,
        },
      });

      const r = await personal(s.doctor).get('/avisos').expect(200);
      const solicitudes = r.body.solicitudesPortal;
      expect(solicitudes.find((x: any) => x.id === sol.id)).toEqual({
        id: sol.id,
        tipo: 'TITULAR',
        nombres: 'Rosa',
        apellidos: 'Lopez',
        creadoEn: sol.creadoEn.toISOString(),
        vencida72h: true,
      });
      expect(
        solicitudes.find((x: any) => x.id === solNueva.id).vencida72h,
      ).toBe(false);
      expect(solicitudes.map((x: any) => x.id)).not.toContain(solB.id);
      expect(r.body.solicitudesBorrado).toEqual([
        { id: borrado.id, creadoEn: borrado.creadoEn.toISOString() },
      ]);
      expect(r.body.reactivacionesPendientes).toEqual([
        expect.objectContaining({
          enlaceId: eSus.id,
          relacion: 'TITULAR',
          paciente: { id: pSus.id, nombres: 'Suspendida', apellidos: 'Gomez' },
        }),
      ]);
      expect(r.body.cambiosDeCredenciales).toEqual([
        expect.objectContaining({
          tipo: 'PASSWORD',
          pacientes: [
            { id: pCred.id, nombres: 'Credencial', apellidos: 'Gomez' },
          ],
        }),
      ]);
      expect(r.body.accesosFallidosRepetidos).toEqual([
        expect.objectContaining({
          bloqueos: 3,
          pacientes: [
            { id: pCred.id, nombres: 'Credencial', apellidos: 'Gomez' },
          ],
        }),
      ]);
      expect(r.body.actividadInusual).toEqual([
        expect.objectContaining({
          usuarioId: a.usuarios.encargada.id,
          eventos: 1,
        }),
      ]);
      // Ningún identificador de acceso en la campana.
      const texto = JSON.stringify(r.body);
      for (const c of [cSus, cCred]) {
        expect(texto).not.toContain(c.celularNormalizado!);
        expect(texto).not.toContain(c.id);
      }

      const enc = await personal(s.encargada).get('/avisos').expect(200);
      expect(enc.body.actividadInusual).toEqual([]);

      const rb = await personal(s.doctorB).get('/avisos').expect(200);
      const textoB = JSON.stringify(rb.body);
      for (const id of [sol.id, borrado.id, eSus.id, pCred.id]) {
        expect(textoB).not.toContain(id);
      }
      expect(rb.body.accesosFallidosRepetidos).toEqual([]);
      expect(rb.body.cambiosDeCredenciales).toEqual([]);
    });

    it('matriz rol → sección: bloqueos y actividad inusual solo DOCTOR; borrado, reactivaciones y credenciales solo gestores; ASISTENTE nada de eso', async () => {
      const borrado = await ctx.prisma.solicitudBorradoPortal.create({
        data: {
          clinicaId: a.clinicaId,
          identificadorHmac: randomBytes(32).toString('hex'),
        },
      });
      const pSus = await crearPaciente(ctx, a, { nombres: 'Suspendida2' });
      const cSus = await crearCuenta(ctx);
      const eSus = await enlazar(ctx, a, cSus.id, pSus.id);
      await ctx.prisma.enlacePortal.update({
        where: { id: eSus.id },
        data: {
          revocadoEn: new Date(),
          revocadoMotivo: 'SUSPENDIDO_RESTABLECIMIENTO',
        },
      });
      const pCred = await crearPaciente(ctx, a, { nombres: 'Credencial2' });
      const cCred = await crearCuenta(ctx);
      await enlazar(ctx, a, cCred.id, pCred.id);
      await ctx.prisma.auditoria.create({
        data: {
          clinicaId: a.clinicaId,
          cuentaPacienteId: cCred.id,
          accion: 'PORTAL_PASSWORD_CAMBIADO',
          entidad: 'CuentaPaciente',
          entidadId: cCred.id,
        },
      });
      for (let i = 0; i < 3; i++) {
        await ctx.prisma.auditoria.create({
          data: {
            cuentaPacienteId: cCred.id,
            accion: 'PORTAL_CUENTA_BLOQUEADA',
            entidad: 'CuentaPaciente',
            entidadId: cCred.id,
          },
        });
      }
      await ctx.prisma.auditoria.create({
        data: {
          clinicaId: a.clinicaId,
          usuarioId: a.usuarios.asistente.id,
          accion: 'PORTAL_ACTIVIDAD_LIMITADA',
          entidad: 'Usuario',
          entidadId: a.usuarios.asistente.id,
        },
      });

      const contiene = (seccion: unknown, id: string) =>
        JSON.stringify(seccion).includes(id);
      const ver = async (quien: 'doctor' | 'encargada' | 'asistente') =>
        (await personal(s[quien]).get('/avisos').expect(200)).body;

      const d = await ver('doctor');
      expect(contiene(d.solicitudesBorrado, borrado.id)).toBe(true);
      expect(contiene(d.reactivacionesPendientes, eSus.id)).toBe(true);
      expect(contiene(d.cambiosDeCredenciales, pCred.id)).toBe(true);
      expect(contiene(d.accesosFallidosRepetidos, pCred.id)).toBe(true);
      expect(contiene(d.actividadInusual, a.usuarios.asistente.id)).toBe(true);

      const e = await ver('encargada');
      expect(contiene(e.solicitudesBorrado, borrado.id)).toBe(true);
      expect(contiene(e.reactivacionesPendientes, eSus.id)).toBe(true);
      expect(contiene(e.cambiosDeCredenciales, pCred.id)).toBe(true);
      expect(e.accesosFallidosRepetidos).toEqual([]);
      expect(e.actividadInusual).toEqual([]);

      const x = await ver('asistente');
      expect(x.solicitudesBorrado).toEqual([]);
      expect(x.reactivacionesPendientes).toEqual([]);
      expect(x.cambiosDeCredenciales).toEqual([]);
      expect(x.accesosFallidosRepetidos).toEqual([]);
      expect(x.actividadInusual).toEqual([]);
      // Las secciones de trabajo diario siguen para toda la plantilla.
      expect(Array.isArray(x.solicitudesPortal)).toBe(true);
      expect(Array.isArray(x.citasSinPago)).toBe(true);
    });
  });

  // ------------------------------------------------------------------ worker

  describe('TareasWorker', () => {
    it('vence el plan a los 6 meses una sola vez, aunque corran dos instancias a la vez', async () => {
      const p = await crearPaciente(ctx, a);
      const viejo = await planViejo(a, p.id, new Date(Date.now() - 200 * D));
      // Control: misma antigüedad, pero el paciente tuvo una cita ATENDIDA hace 10 días.
      const pAtendido = await crearPaciente(ctx, a);
      await cita(a, pAtendido.id, Date.now() - 10 * D, 'ATENDIDA');
      const control = await planViejo(
        a,
        pAtendido.id,
        new Date(Date.now() - 200 * D),
      );

      const [r1, r2] = await Promise.all([worker.tick(), worker2.tick()]);
      // Una de las dos encuentra el candado tomado (o llega cuando ya no queda nada).
      expect([r1, r2].filter((r) => r && r.planesVencidos > 0).length).toBe(1);
      // Sin el candado global, dos pasadas simultáneas tampoco duplican efectos.
      await Promise.all([
        worker.ejecutar(new Date()),
        worker2.ejecutar(new Date()),
      ]);
      await worker.tick();

      const plan = await ctx.prisma.planTratamiento.findUniqueOrThrow({
        where: { id: viejo },
      });
      expect(plan.estado).toBe('VENCIDO');
      expect(plan.version).toBe(2);
      expect(plan.vencidoEn).not.toBeNull();
      const versiones = await ctx.prisma.planVersion.findMany({
        where: { planId: viejo },
      });
      expect(versiones).toHaveLength(1);
      expect(versiones[0]).toEqual(
        expect.objectContaining({ version: 2, autorId: null }),
      );
      expect(
        await ctx.prisma.auditoria.count({
          where: { accion: 'PLAN_VENCIDO', entidadId: viejo },
        }),
      ).toBe(1);
      expect(
        (
          await ctx.prisma.planTratamiento.findUniqueOrThrow({
            where: { id: control },
          })
        ).estado,
      ).toBe('PROPUESTO');

      const r = await personal(s.asistente).get('/avisos').expect(200);
      expect(r.body.planesVencidos).toEqual([
        expect.objectContaining({
          planId: viejo,
          paciente: { id: p.id, nombres: p.nombres, apellidos: p.apellidos },
        }),
      ]);
    });

    it('con el candado asesor tomado por otra conexión, tick() devuelve null y no vence nada', async () => {
      const p = await crearPaciente(ctx, a);
      const viejo = await planViejo(a, p.id, new Date(Date.now() - 200 * D));
      let tomado!: () => void;
      let liberar!: () => void;
      const listo = new Promise<void>((r) => (tomado = r));
      const fin = new Promise<void>((r) => (liberar = r));
      // Otra «instancia» sostiene el mismo candado de transacción que usa el worker.
      const sostener = ctx.prisma.$transaction(
        async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('dentapp:tareas-worker', 0))`;
          tomado();
          await fin;
        },
        { maxWait: 5_000, timeout: 60_000 },
      );
      await listo;
      try {
        expect(await worker.tick()).toBeNull();
        expect(await worker2.tick()).toBeNull();
        expect(
          (
            await ctx.prisma.planTratamiento.findUniqueOrThrow({
              where: { id: viejo },
            })
          ).estado,
        ).toBe('PROPUESTO');
      } finally {
        liberar();
        await sostener;
      }
      // Liberado el candado, la siguiente pasada sí lo vence.
      const r = await worker.tick();
      expect(r?.planesVencidos).toBeGreaterThanOrEqual(1);
      expect(
        (
          await ctx.prisma.planTratamiento.findUniqueOrThrow({
            where: { id: viejo },
          })
        ).estado,
      ).toBe('VENCIDO');
    });

    it('solicitud PENDIENTE de más de 30 días → VENCIDA una sola vez', async () => {
      const vieja = await ctx.prisma.solicitudPortal.create({
        data: {
          clinicaId: a.clinicaId,
          tipo: 'TITULAR',
          nombres: 'Vieja',
          apellidos: 'X',
          fechaNacimiento: new Date('1991-02-03'),
          celular: celularAleatorio(),
          creadoEn: new Date(Date.now() - 31 * D),
        },
      });
      const reciente = await ctx.prisma.solicitudPortal.create({
        data: {
          clinicaId: a.clinicaId,
          tipo: 'TITULAR',
          nombres: 'Reciente',
          apellidos: 'X',
          fechaNacimiento: new Date('1991-02-03'),
          celular: celularAleatorio(),
          creadoEn: new Date(Date.now() - 29 * D),
        },
      });
      await Promise.all([
        worker.ejecutar(new Date()),
        worker2.ejecutar(new Date()),
      ]);
      await worker.tick();
      const v = await ctx.prisma.solicitudPortal.findUniqueOrThrow({
        where: { id: vieja.id },
      });
      expect(v.estado).toBe('VENCIDA');
      expect(v.version).toBe(2);
      expect(
        (
          await ctx.prisma.solicitudPortal.findUniqueOrThrow({
            where: { id: reciente.id },
          })
        ).estado,
      ).toBe('PENDIENTE');
      expect(
        await ctx.prisma.auditoria.count({
          where: { accion: 'PORTAL_SOLICITUD_VENCIDA', entidadId: vieja.id },
        }),
      ).toBe(1);
    });

    it('tutor: aviso único 30 días antes de los 18 y fin del acceso al cumplirlos (auditado una vez)', async () => {
      const tutorCuenta = await crearCuenta(ctx);
      const porCumplir = await crearPaciente(ctx, a, {
        fechaNacimiento: nacidoPara18En(10).toISOString().slice(0, 10),
      });
      const yaAdulto = await crearPaciente(ctx, a, {
        fechaNacimiento: nacidoPara18En(-2).toISOString().slice(0, 10),
      });
      const menor = await crearPaciente(ctx, a, {
        fechaNacimiento: '2016-04-01',
      });
      const ePor = await enlazar(
        ctx,
        a,
        tutorCuenta.id,
        porCumplir.id,
        'TUTOR',
      );
      const eAdulto = await enlazar(
        ctx,
        a,
        tutorCuenta.id,
        yaAdulto.id,
        'TUTOR',
      );
      const eMenor = await enlazar(ctx, a, tutorCuenta.id, menor.id, 'TUTOR');

      await Promise.all([worker.tick(), worker2.tick()]);
      await Promise.all([
        worker.ejecutar(new Date()),
        worker2.ejecutar(new Date()),
      ]);
      await worker.tick();

      const notif = await ctx.prisma.notificacionPaciente.findMany({
        where: {
          cuentaPacienteId: tutorCuenta.id,
          tipo: 'TUTOR_ACCESO_POR_TERMINAR',
        },
      });
      expect(notif.map((n) => n.enlaceId)).toEqual([ePor.id]);
      const adulto = await ctx.prisma.enlacePortal.findUniqueOrThrow({
        where: { id: eAdulto.id },
      });
      expect(adulto.revocadoMotivo).toBe('MAYORIA_EDAD');
      expect(adulto.revocadoPorId).toBeNull();
      expect(adulto.version).toBe(2);
      expect(
        await ctx.prisma.auditoria.count({
          where: { accion: 'PORTAL_ENLACE_REVOCADO', entidadId: eAdulto.id },
        }),
      ).toBe(1);
      for (const id of [ePor.id, eMenor.id]) {
        expect(
          (await ctx.prisma.enlacePortal.findUniqueOrThrow({ where: { id } }))
            .revocadoEn,
        ).toBeNull();
      }
    });
  });

  // ------------------------------------------------------------------ /portal/notificaciones

  describe('GET /portal/notificaciones · POST /portal/notificaciones/leidas', () => {
    it('lista blanca, no-store, solo las propias y visibles; marcar leídas es idempotente y sin oráculo', async () => {
      const cuenta = await crearCuenta(ctx);
      const pA = await crearPaciente(ctx, a);
      const eA = await enlazar(ctx, a, cuenta.id, pA.id);
      const pB = await crearPaciente(ctx, b);
      const eB = await enlazar(ctx, b, cuenta.id, pB.id);
      const sp = await loginPaciente(ctx, cuenta.celularNormalizado!); // crea NUEVO_INICIO_SESION
      const otra = await crearCuenta(ctx);
      const eOtra = await enlazar(
        ctx,
        a,
        otra.id,
        (await crearPaciente(ctx, a)).id,
      );

      const crear = (cuentaId: string, enlaceId: string, clinicaId: string) =>
        ctx.prisma.notificacionPaciente.create({
          data: {
            cuentaPacienteId: cuentaId,
            enlaceId,
            clinicaId,
            tipo: 'CITA_CONFIRMADA',
            citaId: randomUUID(),
            claveDedupe: `PRUEBA:${randomUUID()}`,
          },
        });
      const nA = await crear(cuenta.id, eA.id, a.clinicaId);
      const nB = await crear(cuenta.id, eB.id, b.clinicaId);
      const ajena = await crear(otra.id, eOtra.id, a.clinicaId);
      // La clínica B revoca el enlace: su notificación deja de verse (§11.2).
      await ctx.prisma.enlacePortal.update({
        where: { id: eB.id },
        data: { revocadoEn: new Date(), revocadoMotivo: 'PERSONAL' },
      });

      const r = await paciente(sp).get('/portal/notificaciones').expect(200);
      expect(r.headers['cache-control']).toBe('no-store');
      const ids = r.body.map((n: any) => n.id);
      expect(ids).toContain(nA.id);
      expect(ids).not.toContain(nB.id);
      expect(ids).not.toContain(ajena.id);
      expect(r.body.map((n: any) => n.tipo)).toContain('NUEVO_INICIO_SESION');
      for (const n of r.body) {
        expect(Object.keys(n).sort()).toEqual(
          [
            'citaId',
            'clinicaId',
            'creadoEn',
            'enlaceId',
            'id',
            'leidaEn',
            'sesionPortalId',
            'tipo',
          ].sort(),
        );
      }

      await paciente(sp)
        .post('/portal/notificaciones/leidas', {
          ids: [nA.id, ajena.id, randomUUID()],
        })
        .expect(204);
      await paciente(sp)
        .post('/portal/notificaciones/leidas', { ids: [nA.id] })
        .expect(204);
      const leida = await ctx.prisma.notificacionPaciente.findUniqueOrThrow({
        where: { id: nA.id },
      });
      expect(leida.leidaEn).not.toBeNull();
      expect(
        (
          await ctx.prisma.notificacionPaciente.findUniqueOrThrow({
            where: { id: ajena.id },
          })
        ).leidaEn,
      ).toBeNull();
      const r2 = await paciente(sp).get('/portal/notificaciones').expect(200);
      expect(r2.body.find((n: any) => n.id === nA.id).leidaEn).toBe(
        leida.leidaEn!.toISOString(),
      );

      await paciente(sp)
        .post('/portal/notificaciones/leidas', { ids: ['no-es-uuid'] })
        .expect(400);
      await paciente(sp)
        .post('/portal/notificaciones/leidas', { ids: [] })
        .expect(400);
    });

    it('roles: el personal → 403; con contraseña temporal → 403 CAMBIO_PASSWORD_REQUERIDO; sin token → 401', async () => {
      const r = await personal(s.doctor)
        .get('/portal/notificaciones')
        .expect(403);
      expect(r.body.codigo).toBe('ACCESO_DENEGADO');
      await ctx.http().get('/api/v1/portal/notificaciones').expect(401);

      const cuenta = await crearCuenta(ctx);
      await enlazar(ctx, a, cuenta.id, (await crearPaciente(ctx, a)).id);
      await ctx.prisma.cuentaPaciente.update({
        where: { id: cuenta.id },
        data: {
          debeCambiarPassword: true,
          passwordTemporalExpiraEn: new Date(Date.now() + H),
        },
      });
      const sp = await loginPaciente(ctx, cuenta.celularNormalizado!);
      const t = await paciente(sp).get('/portal/notificaciones').expect(403);
      expect(t.body.codigo).toBe('CAMBIO_PASSWORD_REQUERIDO');
    });
  });

  // ------------------------------------------------------------------ /admin-portal/configuracion

  describe('GET/PUT /admin-portal/configuracion (PP-43)', () => {
    const base = async (sesion: Sesion) =>
      (await personal(sesion).get('/admin-portal/configuracion').expect(200))
        .body;
    const cuerpo = (actual: any, cambios: object = {}) => ({
      versionEsperada: actual.version,
      portalActivo: actual.portalActivo,
      portalSlug: actual.portalSlug,
      portalMediosPago: actual.portalMediosPago,
      portalTelefono: actual.portalTelefono,
      montoReserva: actual.montoReserva,
      portalAnticipacionMinHoras: actual.portalAnticipacionMinHoras,
      ...cambios,
    });

    it('roles: DOCTOR y ENCARGADA; ASISTENTE y paciente → 403; no-store', async () => {
      const r = await personal(s.encargada)
        .get('/admin-portal/configuracion')
        .expect(200);
      expect(r.headers['cache-control']).toBe('no-store');
      expect(r.body).toEqual({
        portalActivo: true,
        portalSlug: a.slug,
        portalMediosPago: null,
        portalTelefono: null,
        montoReserva: '200.00',
        portalAnticipacionMinHoras: 2,
        version: expect.any(Number),
      });
      await personal(s.asistente)
        .get('/admin-portal/configuracion')
        .expect(403);
      await personal(s.asistente)
        .put('/admin-portal/configuracion', cuerpo(r.body))
        .expect(403);
      const cuenta = await crearCuenta(ctx);
      await enlazar(ctx, a, cuenta.id, (await crearPaciente(ctx, a)).id);
      const sp = await loginPaciente(ctx, cuenta.celularNormalizado!);
      await paciente(sp).get('/admin-portal/configuracion').expect(403);
    });

    it('guarda, audita, no reescribe sin cambios y valida versión, slug, monto y texto', async () => {
      const antes = await base(s.doctor);
      const r = await personal(s.doctor)
        .put(
          '/admin-portal/configuracion',
          cuerpo(antes, {
            portalMediosPago:
              '  Banco Industrial cta 123-456\nDepósito a nombre de la clínica  ',
            portalTelefono: '5555 1234',
            montoReserva: '150.50',
            portalAnticipacionMinHoras: 24,
          }),
        )
        .expect(200);
      expect(r.body).toEqual(
        expect.objectContaining({
          portalMediosPago:
            'Banco Industrial cta 123-456\nDepósito a nombre de la clínica',
          portalTelefono: '+50255551234',
          montoReserva: '150.50',
          portalAnticipacionMinHoras: 24,
          version: antes.version + 1,
        }),
      );
      const audit = await ctx.prisma.auditoria.findFirstOrThrow({
        where: {
          clinicaId: a.clinicaId,
          accion: 'PORTAL_CONFIGURACION_EDITADA',
        },
        orderBy: { creadoEn: 'desc' },
      });
      expect(audit.usuarioId).toBe(a.usuarios.doctor.id);
      expect(JSON.stringify(audit.cambio)).not.toContain('Banco');

      // Mismo contenido: sin escritura ni versión nueva.
      const igual = await personal(s.encargada)
        .put('/admin-portal/configuracion', cuerpo(r.body))
        .expect(200);
      expect(igual.body.version).toBe(r.body.version);

      // Versión vieja → 409 con la configuración actual.
      const vieja = await personal(s.doctor)
        .put(
          '/admin-portal/configuracion',
          cuerpo(antes, { montoReserva: '10.00' }),
        )
        .expect(409);
      expect(vieja.body.codigo).toBe('VERSION_DESACTUALIZADA');
      expect(vieja.body.detalle.actual.version).toBe(r.body.version);

      // Slug de otra clínica → 409 SLUG_EN_USO.
      const slug = await personal(s.doctor)
        .put(
          '/admin-portal/configuracion',
          cuerpo(r.body, { portalSlug: b.slug }),
        )
        .expect(409);
      expect(slug.body.codigo).toBe('SLUG_EN_USO');

      const invalidos: [object, number][] = [
        [{ portalMediosPago: '<script>alert(1)</script>' }, 400],
        [{ portalMediosPago: 'x'.repeat(501) }, 400],
        [{ portalSlug: 'Con Espacios' }, 400],
        [{ portalActivo: true, portalSlug: null }, 400],
        [{ portalTelefono: '123' }, 400],
        [{ portalAnticipacionMinHoras: -1 }, 400],
        [{ montoReserva: '-5.00' }, 422],
        [{ montoReserva: '12.345' }, 422],
        [{ campoExtra: 1 }, 400],
      ];
      for (const [cambio, estado] of invalidos) {
        const x = await personal(s.doctor).put(
          '/admin-portal/configuracion',
          cuerpo(r.body, cambio),
        );
        expect([cambio, x.status]).toEqual([cambio, estado]);
      }
      const { portalMediosPago: _omitido, ...sinCampo } = cuerpo(r.body);
      void _omitido;
      await personal(s.doctor)
        .put('/admin-portal/configuracion', sinCampo)
        .expect(400);

      // Monto 0 permitido (sin cargo al apartar) y el portal se puede desactivar.
      const cero = await personal(s.doctor)
        .put(
          '/admin-portal/configuracion',
          cuerpo(r.body, { montoReserva: '0', portalActivo: false }),
        )
        .expect(200);
      expect(cero.body.montoReserva).toBe('0.00');
      // Restaura el portal activo para no afectar a otras pruebas de esta clínica.
      await personal(s.doctor)
        .put(
          '/admin-portal/configuracion',
          cuerpo(cero.body, { portalActivo: true }),
        )
        .expect(200);
    });

    it('texto con caracteres de formato invisibles o de control → 400; monto > PAGO_MONTO_MAXIMO → 422', async () => {
      const actual = await base(s.encargada);
      for (const medios of [
        'Banco\u202Eabc', // RLO: invierte el texto mostrado
        'Banco\u200Bxyz', // espacio de ancho cero
        'Banco\u2028Industrial', // separador de línea
        'Banco\u0007', // control (campana)
      ]) {
        const x = await personal(s.encargada).put(
          '/admin-portal/configuracion',
          cuerpo(actual, { portalMediosPago: medios }),
        );
        expect([JSON.stringify(medios), x.status]).toEqual([
          JSON.stringify(medios),
          400,
        ]);
      }
      const monto = await personal(s.encargada)
        .put(
          '/admin-portal/configuracion',
          cuerpo(actual, { montoReserva: '20000.01' }),
        )
        .expect(422);
      expect(monto.body.codigo).toBe('MONTO_INVALIDO');
      expect((await base(s.encargada)).version).toBe(actual.version);
    });
  });

  // ------------------------------------------------------------------ límites por usuario (429)

  describe('límites por usuario: 429 DEMASIADOS_INTENTOS', () => {
    let l: ClinicaPortal;
    beforeAll(async () => {
      l = await sembrarClinicaPortal(ctx, 'b5l');
    });

    const agotar = async (
      max: number,
      peticion: () => Promise<{ status: number; body: any }>,
    ) => {
      for (let i = 0; i < max; i++) {
        const x = await peticion();
        expect([i, x.status < 300]).toEqual([i, true]); // las primeras `max` pasan
      }
      const ultima = await peticion();
      expect(ultima.status).toBe(429);
      expect(ultima.body.codigo).toBe('DEMASIADOS_INTENTOS');
    };

    it('GET /avisos: 30/min por usuario', async () => {
      const sl = await iniciarSesion(ctx, l.usuarios.asistente);
      await agotar(30, () => personal(sl).get('/avisos'));
    });

    it('GET /portal/notificaciones y POST /leidas: 30/min por cuenta cada uno', async () => {
      const cuenta = await crearCuenta(ctx);
      await enlazar(ctx, l, cuenta.id, (await crearPaciente(ctx, l)).id);
      const sp = await loginPaciente(ctx, cuenta.celularNormalizado!);
      await agotar(30, () => paciente(sp).get('/portal/notificaciones'));
      await agotar(30, () =>
        paciente(sp).post('/portal/notificaciones/leidas', {
          ids: [randomUUID()],
        }),
      );
    });

    it('PUT /admin-portal/configuracion: 10/min por usuario', async () => {
      const sl = await iniciarSesion(ctx, l.usuarios.doctor);
      const actual = (
        await personal(sl).get('/admin-portal/configuracion').expect(200)
      ).body;
      const igual = {
        versionEsperada: actual.version,
        portalActivo: actual.portalActivo,
        portalSlug: actual.portalSlug,
        portalMediosPago: actual.portalMediosPago,
        portalTelefono: actual.portalTelefono,
        montoReserva: actual.montoReserva,
        portalAnticipacionMinHoras: actual.portalAnticipacionMinHoras,
      };
      await agotar(10, () =>
        personal(sl).put('/admin-portal/configuracion', igual),
      );
    });
  });
});
