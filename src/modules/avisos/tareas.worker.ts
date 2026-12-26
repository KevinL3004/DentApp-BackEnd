import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '../../generated/prisma/client';
import { bloquearClinica } from '../../common/bloquear-clinica';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditoriaService } from '../auditoria/auditoria.service';
import {
  claveAvisoTutor,
  cotaPreseleccionPlanes,
  DIAS_AVISO_TUTOR,
  estadoTutor,
  limiteCaducidadSolicitud,
  planDebeVencer,
} from './avisos-reglas';

type Tx = Prisma.TransactionClient;

/** Filas por tarea y pasada: acota la duración de un tick; lo pendiente sale en el siguiente. */
const LOTE = 200;
const D = 86_400_000;

export interface ResultadoTick {
  planesVencidos: number;
  solicitudesVencidas: number;
  avisosTutor: number;
  enlacesMayoriaEdad: number;
}

/**
 * Tareas periódicas dentro de la API (sin colas, §4): vencer planes (PT-10), caducar solicitudes del
 * portal y el ciclo del tutor (PP-38). Se activa con `TAREAS_WORKER_ACTIVO` cada `TAREAS_INTERVALO_MS`;
 * los e2e lo apagan y llaman a `tick`.
 *
 * Varias instancias: cada pasada toma un candado asesor de transacción (`pg_try_advisory_xact_lock`)
 * en una conexión propia que se mantiene abierta mientras dura; si otra instancia lo tiene, la pasada
 * se salta. Además cada cambio es idempotente por sí solo (UPDATE condicionado al estado y
 * `claveDedupe` única), así que aunque el candado se perdiera no habría efectos dobles.
 * Si una pasada dura más que el `timeout` de su transacción (10 min), Prisma la revierte y el candado
 * se libera aunque las tareas sigan: otra instancia puede empezar una pasada en paralelo. Se acepta
 * porque cada elemento se confirma en su propia transacción y es idempotente (lo ya hecho no se
 * repite); `LOTE` acota cada pasada para que eso no ocurra en condiciones normales.
 * Nunca toca citas: una SOLICITADA no cambia sola (D3); el aviso de 24 h es una consulta de `/avisos`.
 * Logs sin datos de pacientes: solo conteos y el tipo de error.
 */
@Injectable()
export class TareasWorker implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger('TareasWorker');
  private temporizador?: NodeJS.Timeout;
  private enCurso = false;

  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly auditoria: AuditoriaService,
  ) {}

  onApplicationBootstrap() {
    if (this.config.get<boolean>('TAREAS_WORKER_ACTIVO') === false) return;
    const cada = this.config.getOrThrow<number>('TAREAS_INTERVALO_MS');
    this.temporizador = setInterval(() => void this.tick(), cada);
    this.temporizador.unref();
  }

  onModuleDestroy() {
    if (this.temporizador) clearInterval(this.temporizador);
  }

  /**
   * Una pasada. Devuelve `null` si ya había una en curso (en este proceso o, por el candado, en otra
   * instancia). Nunca lanza: un fallo se registra y la siguiente pasada lo reintenta.
   */
  async tick(ahora = new Date()): Promise<ResultadoTick | null> {
    if (this.enCurso) return null;
    this.enCurso = true;
    try {
      return await this.prisma.$transaction(
        async (candado) => {
          const [fila] = await candado.$queryRaw<{ ok: boolean }[]>`
            SELECT pg_try_advisory_xact_lock(hashtextextended('dentapp:tareas-worker', 0)) AS ok`;
          if (!fila?.ok) return null;
          const r = await this.ejecutar(ahora);
          if (Object.values(r).some((n) => n > 0)) {
            this.log.log(
              `tick: planes=${r.planesVencidos} solicitudes=${r.solicitudesVencidas} ` +
                `avisosTutor=${r.avisosTutor} mayoriaEdad=${r.enlacesMayoriaEdad}`,
            );
          }
          return r;
        },
        { maxWait: 5_000, timeout: 10 * 60_000 },
      );
    } catch (e) {
      this.log.error(`tick: ${(e as Error)?.constructor?.name ?? 'error'}`);
      return null;
    } finally {
      this.enCurso = false;
    }
  }

  /** Las tareas, sin el candado global (las pruebas de idempotencia lo llaman directamente). */
  async ejecutar(ahora: Date): Promise<ResultadoTick> {
    const planesVencidos = await this.vencerPlanes(ahora);
    const solicitudesVencidas = await this.caducarSolicitudes(ahora);
    const tutor = await this.cicloTutor(ahora);
    return { planesVencidos, solicitudesVencidas, ...tutor };
  }

  // ---------- 1. Planes → VENCIDO (PT-10, RN-PT-04) ----------

  private async vencerPlanes(ahora: Date): Promise<number> {
    const cota = cotaPreseleccionPlanes(ahora);
    const candidatos = await this.prisma.planTratamiento.findMany({
      where: {
        estado: { in: ['PROPUESTO', 'ACEPTADO'] },
        borradoEn: null,
        // Si cualquier componente de la base es posterior a la cota, el plan no puede vencer: así el
        // lote solo trae planes que de verdad vencen y ninguno se queda sin procesar detrás de otros.
        creadoEn: { lte: cota },
        OR: [{ reactivadoEn: null }, { reactivadoEn: { lte: cota } }],
        lineas: { some: { estado: 'PENDIENTE', borradoEn: null } },
        paciente: {
          citas: {
            none: { estado: 'ATENDIDA', borradoEn: null, inicio: { gt: cota } },
          },
        },
      },
      select: { id: true, clinicaId: true },
      orderBy: { creadoEn: 'asc' },
      take: LOTE,
    });
    let n = 0;
    for (const c of candidatos) {
      if (await this.paso(() => this.vencerPlan(c.clinicaId, c.id, ahora))) n++;
    }
    return n;
  }

  /** Bajo el candado de la clínica (como todo comando de plan): relee y decide con datos frescos. */
  private vencerPlan(clinicaId: string, planId: string, ahora: Date) {
    return this.prisma.$transaction(
      async (tx) => {
        await bloquearClinica(tx, clinicaId);
        const plan = await tx.planTratamiento.findFirst({
          where: { id: planId, clinicaId, borradoEn: null },
          include: {
            lineas: {
              where: { estado: 'PENDIENTE', borradoEn: null },
              select: { id: true },
              take: 1,
            },
          },
        });
        if (!plan) return false;
        const ultima = await tx.cita.findFirst({
          where: {
            clinicaId,
            pacienteId: plan.pacienteId,
            estado: 'ATENDIDA',
            borradoEn: null,
          },
          orderBy: { inicio: 'desc' },
          select: { inicio: true },
        });
        const vence = planDebeVencer(
          {
            estado: plan.estado,
            tienePendientes: plan.lineas.length > 0,
            creadoEn: plan.creadoEn,
            reactivadoEn: plan.reactivadoEn,
          },
          ultima?.inicio ?? null,
          ahora,
        );
        if (!vence) return false;
        const r = await tx.planTratamiento.updateMany({
          where: { id: plan.id, clinicaId, version: plan.version },
          data: {
            estado: 'VENCIDO',
            vencidoEn: ahora,
            version: { increment: 1 },
          },
        });
        if (r.count === 0) return false;
        await this.snapshotPlan(tx, clinicaId, plan.id, plan.version + 1);
        await this.auditoria.registrar(
          {
            clinicaId,
            accion: 'PLAN_VENCIDO',
            entidad: 'PlanTratamiento',
            entidadId: plan.id,
            cambio: { estadoAnterior: plan.estado, origen: 'SISTEMA' },
          },
          tx,
        );
        return true;
      },
      { maxWait: 5_000, timeout: 20_000 },
    );
  }

  /** Mismo snapshot que los comandos de plan (PT-05); `autorId` NULL = sistema. */
  private async snapshotPlan(
    tx: Tx,
    clinicaId: string,
    planId: string,
    version: number,
  ) {
    const p = await tx.planTratamiento.findFirstOrThrow({
      where: { id: planId, clinicaId },
      include: { lineas: { orderBy: [{ orden: 'asc' }, { creadoEn: 'asc' }] } },
    });
    await tx.planVersion.create({
      data: {
        clinicaId,
        planId,
        version,
        snapshot: JSON.parse(JSON.stringify(p)) as Prisma.InputJsonValue,
        autorId: null,
      },
    });
  }

  // ---------- 2. Solicitudes PENDIENTE de más de 30 días → VENCIDA ----------

  private async caducarSolicitudes(ahora: Date): Promise<number> {
    const candidatas = await this.prisma.solicitudPortal.findMany({
      where: {
        estado: 'PENDIENTE',
        borradoEn: null,
        creadoEn: { lt: limiteCaducidadSolicitud(ahora) },
      },
      select: { id: true, clinicaId: true },
      orderBy: { creadoEn: 'asc' },
      take: LOTE,
    });
    let n = 0;
    for (const s of candidatas) {
      const hecho = await this.paso(() =>
        this.prisma.$transaction(async (tx) => {
          // Condicionado al estado: si el personal la resolvió entretanto, o la venció otra pasada, 0 filas.
          const r = await tx.solicitudPortal.updateMany({
            where: { id: s.id, clinicaId: s.clinicaId, estado: 'PENDIENTE' },
            data: {
              estado: 'VENCIDA',
              resueltaEn: ahora,
              version: { increment: 1 },
            },
          });
          if (r.count === 0) return false;
          await this.auditoria.registrar(
            {
              clinicaId: s.clinicaId,
              accion: 'PORTAL_SOLICITUD_VENCIDA',
              entidad: 'SolicitudPortal',
              entidadId: s.id,
              cambio: { origen: 'SISTEMA' },
            },
            tx,
          );
          return true;
        }),
      );
      if (hecho) n++;
    }
    return n;
  }

  // ---------- 3. Tutor: aviso 30 días antes y fin del acceso a los 18 (PP-38) ----------

  private async cicloTutor(
    ahora: Date,
  ): Promise<Pick<ResultadoTick, 'avisosTutor' | 'enlacesMayoriaEdad'>> {
    // Preselección amplia (UTC, +1 día de margen por la zona): nacidos hasta hace 18 años − 31 días.
    const hace18 = (dias: number) => {
      const t = new Date(ahora.getTime() + dias * D);
      t.setUTCFullYear(t.getUTCFullYear() - 18);
      return t;
    };
    const enlaces = await this.prisma.enlacePortal.findMany({
      where: {
        relacion: 'TUTOR',
        revocadoEn: null,
        borradoEn: null,
        paciente: {
          fechaNacimiento: { not: null, lte: hace18(DIAS_AVISO_TUTOR + 1) },
        },
        // Los ya avisados solo vuelven cuando el menor cumple (o está por cumplir) los 18: el lote no se
        // llena de enlaces que ya no tienen nada pendiente.
        OR: [
          { notificaciones: { none: { tipo: 'TUTOR_ACCESO_POR_TERMINAR' } } },
          { paciente: { fechaNacimiento: { lte: hace18(1) } } },
        ],
      },
      select: {
        id: true,
        clinicaId: true,
        cuentaPacienteId: true,
        paciente: {
          select: {
            fechaNacimiento: true,
            clinica: { select: { zonaHoraria: true } },
          },
        },
      },
      orderBy: { creadoEn: 'asc' },
      take: LOTE,
    });
    let avisosTutor = 0;
    let enlacesMayoriaEdad = 0;
    for (const e of enlaces) {
      const estado = estadoTutor(
        e.paciente.fechaNacimiento,
        e.paciente.clinica.zonaHoraria,
        ahora.getTime(),
      );
      if (estado === 'POR_CUMPLIR') {
        const r = await this.paso(() =>
          this.prisma.notificacionPaciente
            .createMany({
              data: [
                {
                  cuentaPacienteId: e.cuentaPacienteId,
                  clinicaId: e.clinicaId,
                  enlaceId: e.id,
                  tipo: 'TUTOR_ACCESO_POR_TERMINAR',
                  claveDedupe: claveAvisoTutor(e.id),
                },
              ],
              skipDuplicates: true,
            })
            .then((x) => x.count > 0),
        );
        if (r) avisosTutor++;
      } else if (estado === 'MAYOR') {
        const r = await this.paso(() =>
          this.prisma.$transaction(async (tx) => {
            const u = await tx.enlacePortal.updateMany({
              where: { id: e.id, clinicaId: e.clinicaId, revocadoEn: null },
              data: {
                revocadoEn: ahora,
                revocadoMotivo: 'MAYORIA_EDAD',
                revocadoPorId: null,
                version: { increment: 1 },
              },
            });
            if (u.count === 0) return false;
            await this.auditoria.registrar(
              {
                clinicaId: e.clinicaId,
                accion: 'PORTAL_ENLACE_REVOCADO',
                entidad: 'EnlacePortal',
                entidadId: e.id,
                cambio: { motivo: 'MAYORIA_EDAD', origen: 'SISTEMA' },
              },
              tx,
            );
            return true;
          }),
        );
        if (r) enlacesMayoriaEdad++;
      }
    }
    return { avisosTutor, enlacesMayoriaEdad };
  }

  /** Aísla cada elemento: un fallo no detiene el resto de la pasada (se reintenta en la siguiente). */
  private async paso(fn: () => Promise<boolean>): Promise<boolean> {
    try {
      return await fn();
    } catch (e) {
      this.log.warn(`paso: ${(e as Error)?.constructor?.name ?? 'error'}`);
      return false;
    }
  }
}
