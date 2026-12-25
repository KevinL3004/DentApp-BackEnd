import { Injectable } from '@nestjs/common';
import { Cargo, Cita, Prisma } from '../../../generated/prisma/client';
import { decimalATexto } from '../../../common/dinero';
import { cargoIdDeOp, esUuidV4 } from '../../../common/uuid';
import { fechaLocal } from '../../../common/zona';
import { LimiteUsuarioService } from '../../../common/limite-usuario.service';
import { PrismaService } from '../../../prisma/prisma.service';
import { codigoDe, errorAgenda, idInvalido } from '../../agenda/errores';
import { evaluarAgendamiento } from '../../agenda/evaluar-agendamiento';
import { DISPOSITIVO_NULO } from '../../agenda/comando';
import { AuditoriaService } from '../../auditoria/auditoria.service';
import type { CuentaAutenticada } from '../../auth/auth.tipos';
import {
  ContextoPortal,
  ContextoPortalService,
} from '../contexto-portal.service';
import { ComandoPortalService } from './comando-portal.service';
import { CrearCitaPortalDto, EspaciosPortalDto } from './citas-portal.dto';
import { estadoPortal } from './estado-portal';
import { diaLocal, exigirRangoPortal, tramosLibres } from './espacios-portal';
import { notificarCitaAlPaciente } from './notificar-cita';

export interface MetaPortal {
  ip: string | null;
  userAgent: string | null;
  cliente: 'WEB' | 'MOVIL';
}

const MAX_SOLICITADAS = 1;
/** SOLICITADA simultáneas por cuenta y clínica, sumando todos sus enlaces (sin autoexpiración). */
const MAX_SOLICITADAS_POR_CUENTA = 2;
const MAX_FUTURAS_ACTIVAS = 3;
const DURACION_MIN = 30;
const horarioNoDisponible = () =>
  errorAgenda(
    409,
    'HORARIO_NO_DISPONIBLE',
    'Ese horario ya no está disponible',
  );
const CODIGOS_HORARIO = ['SOLAPE_DOCTOR', 'SOLAPE_SILLON', 'FUERA_DE_HORARIO'];

type CitaConCargos = Cita & {
  cargos: Cargo[];
  comprobantesPortal: { estado: string; rechazoMotivo: string | null }[];
};

@Injectable()
export class CitasPortalService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly contexto: ContextoPortalService,
    private readonly comandos: ComandoPortalService,
    private readonly auditoria: AuditoriaService,
    private readonly limite: LimiteUsuarioService,
  ) {}

  private ctx(cuenta: CuentaAutenticada, enlaceId: string) {
    return this.contexto.contextoPortal(cuenta, enlaceId);
  }

  // ---------- lecturas ----------

  /** `GET .../configuracion`: lo que el paciente necesita ver antes de apartar (PP-20). */
  async configuracion(cuenta: CuentaAutenticada, enlaceId: string) {
    const c = await this.ctx(cuenta, enlaceId);
    const [clinica, paciente] = await Promise.all([
      this.prisma.clinica.findUniqueOrThrow({ where: { id: c.clinicaId } }),
      this.prisma.paciente.findFirstOrThrow({
        where: { id: c.pacienteId, clinicaId: c.clinicaId },
        select: { primeraAtencionEn: true },
      }),
    ]);
    return {
      montoReserva: decimalATexto(clinica.montoReserva),
      esNuevo: paciente.primeraAtencionEn === null,
      montoAnticipo: decimalATexto(clinica.montoAnticipo),
      mediosPago: clinica.portalMediosPago,
      telefono: clinica.portalTelefono,
      anticipacionMinHoras: clinica.portalAnticipacionMinHoras,
    };
  }

  /** `GET .../doctores`: doctores activos (id y nombre; nada más). */
  async doctores(cuenta: CuentaAutenticada, enlaceId: string) {
    const c = await this.ctx(cuenta, enlaceId);
    const docs = await this.prisma.usuario.findMany({
      where: { clinicaId: c.clinicaId, rol: 'DOCTOR', borradoEn: null },
      select: { id: true, nombre: true },
      orderBy: [{ nombre: 'asc' }, { id: 'asc' }],
    });
    return docs;
  }

  /** `GET .../espacios`: mismos tramos que la agenda, desde `ahora + anticipación`, sin datos de pacientes. */
  async espacios(
    cuenta: CuentaAutenticada,
    enlaceId: string,
    q: EspaciosPortalDto,
  ) {
    const c = await this.ctx(cuenta, enlaceId);
    const clinica = await this.prisma.clinica.findUniqueOrThrow({
      where: { id: c.clinicaId },
      select: { zonaHoraria: true, portalAnticipacionMinHoras: true },
    });
    exigirRangoPortal(
      q.desde,
      q.hasta,
      fechaLocal(Date.now(), clinica.zonaHoraria),
    );
    if (q.doctorId) await this.exigirDoctor(this.prisma, c, q.doctorId);
    const r = await tramosLibres(this.prisma, {
      clinicaId: c.clinicaId,
      desde: q.desde,
      hasta: q.hasta,
      doctorId: q.doctorId,
      anticipacionHoras: clinica.portalAnticipacionMinHoras,
    });
    return {
      dias: r.dias.map((d) => ({
        fecha: d.fecha,
        tramos: d.tramos.map((t) => ({
          inicio: new Date(t.inicio).toISOString(),
          doctorIds: t.doctorIds,
        })),
      })),
    };
  }

  /** `GET .../citas`: citas del paciente del enlace (futuras y pasadas), con su estado para el portal. */
  async listar(cuenta: CuentaAutenticada, enlaceId: string) {
    const c = await this.ctx(cuenta, enlaceId);
    const citas = await this.prisma.cita.findMany({
      where: {
        clinicaId: c.clinicaId,
        pacienteId: c.pacienteId,
        borradoEn: null,
      },
      orderBy: [{ inicio: 'desc' }, { id: 'asc' }],
      take: 100,
      include: this.incluir(),
    });
    return this.dtos(c, citas);
  }

  // ---------- comando: apartar ----------

  /** `POST .../citas`: nace SOLICITADA, canal PORTAL, ocupa el horario y genera el cobro (PP-20..24). */
  async apartar(
    cuenta: CuentaAutenticada,
    enlaceId: string,
    dto: CrearCitaPortalDto,
    meta: MetaPortal,
  ) {
    const c = await this.ctx(cuenta, enlaceId);
    let salida;
    try {
      salida = await this.comandos.ejecutar(
        {
          clinicaId: c.clinicaId,
          cuentaId: cuenta.id,
          tipo: 'PORTAL_CITA_APARTAR',
          opId: dto.opId,
          entidadId: dto.id,
          // El paciente sale del enlace de la sesión, nunca del cuerpo: se incluye en el hash.
          datos: {
            pacienteId: c.pacienteId,
            inicio: dto.inicio,
            doctorId: dto.doctorId ?? null,
            motivo: dto.motivo ?? null,
          },
        },
        (tx) => this.crearEnTx(tx, cuenta, c, dto, meta),
        // 5 citas apartadas por hora y cuenta (§2.5; el @Throttle del controlador es el tope por IP).
        // Se consume tras validar el enlace y descartar el reenvío del mismo opId.
        () => this.limite.consumir('portal-citas', cuenta.id, 1, 5, 3_600_000),
      );
    } catch (e) {
      // Un solo código para solape, bloqueo, fuera de horario y anticipación: no revela el porqué.
      if (CODIGOS_HORARIO.includes(codigoDe(e) ?? '')) {
        throw horarioNoDisponible();
      }
      throw e;
    }
    const citaId = salida.ids.citas![0];
    const cita = await this.prisma.cita.findFirstOrThrow({
      where: { id: citaId, clinicaId: c.clinicaId, pacienteId: c.pacienteId },
      include: this.incluir(),
    });
    const [dto0] = await this.dtos(c, [cita]);
    const cargoId = salida.ids.cargos?.[0];
    const cargo = cargoId
      ? cita.cargos.find((x) => x.id === cargoId)
      : undefined;
    return {
      cita: dto0,
      ...(cargo ? { cargo: cargoDtoPortal(cargo) } : {}),
    };
  }

  private async crearEnTx(
    tx: Prisma.TransactionClient,
    cuenta: CuentaAutenticada,
    c: ContextoPortal,
    dto: CrearCitaPortalDto,
    meta: MetaPortal,
  ) {
    if (!esUuidV4(dto.id)) throw idInvalido();
    if (
      await tx.cita.findUnique({ where: { id: dto.id }, select: { id: true } })
    )
      throw idInvalido();
    const inicio = new Date(dto.inicio);
    if (Number.isNaN(inicio.getTime()) || inicio.getTime() % 60_000 !== 0) {
      throw errorAgenda(422, 'VALIDACION', 'Hora de inicio no válida');
    }
    const [clinica, paciente] = await Promise.all([
      tx.clinica.findUniqueOrThrow({ where: { id: c.clinicaId } }),
      tx.paciente.findFirstOrThrow({
        where: { id: c.pacienteId, clinicaId: c.clinicaId, borradoEn: null },
      }),
    ]);
    // PP-24: máximo 1 SOLICITADA y 3 citas futuras activas por paciente, y 2 SOLICITADA por cuenta en la
    // clínica entre todos sus enlaces (recurso agotable: cada una ocupa horario). Bajo el candado de clínica.
    const ahora = new Date();
    const [solicitadas, futuras, deLaCuenta] = await Promise.all([
      tx.cita.count({
        where: {
          clinicaId: c.clinicaId,
          pacienteId: c.pacienteId,
          estado: 'SOLICITADA',
          borradoEn: null,
        },
      }),
      tx.cita.count({
        where: {
          clinicaId: c.clinicaId,
          pacienteId: c.pacienteId,
          estado: { in: ['SOLICITADA', 'AGENDADA', 'CONFIRMADA'] },
          inicio: { gte: ahora },
          borradoEn: null,
        },
      }),
      tx.cita.count({
        where: {
          clinicaId: c.clinicaId,
          canal: 'PORTAL',
          creadoPorId: cuenta.id,
          estado: 'SOLICITADA',
          borradoEn: null,
        },
      }),
    ]);
    if (
      solicitadas >= MAX_SOLICITADAS ||
      futuras >= MAX_FUTURAS_ACTIVAS ||
      deLaCuenta >= MAX_SOLICITADAS_POR_CUENTA
    ) {
      throw errorAgenda(
        409,
        'LIMITE_CITAS',
        'Ya tienes el máximo de citas apartadas',
      );
    }
    // El tramo debe ser uno de los que el portal ofrece (horario, bloqueos, citas y anticipación).
    const dia = diaLocal(inicio.getTime(), clinica.zonaHoraria);
    const { dias } = await tramosLibres(tx, {
      clinicaId: c.clinicaId,
      desde: dia,
      hasta: dia,
      doctorId: dto.doctorId,
      anticipacionHoras: clinica.portalAnticipacionMinHoras,
    });
    const tramo = dias[0]?.tramos.find((t) => t.inicio === inicio.getTime());
    const doctorId = tramo
      ? dto.doctorId
        ? tramo.doctorIds.find((d) => d === dto.doctorId)
        : tramo.doctorIds[0]
      : undefined;
    if (!doctorId) throw horarioNoDisponible();
    const fin = new Date(inicio.getTime() + DURACION_MIN * 60_000);
    // Red de seguridad bajo el candado (y la exclusion constraint de la BD, que cuenta SOLICITADA).
    await evaluarAgendamiento(tx, {
      clinicaId: c.clinicaId,
      actor: { id: cuenta.id },
      meta: {
        dispositivoId: DISPOSITIVO_NULO,
        sinRed: false,
        realizadaEnTexto: null,
        cursorBase: null,
        cliente: meta.cliente,
        esSync: false,
      },
      pacienteId: c.pacienteId,
      doctorId,
      sillonId: null,
      inicio,
      fin,
      confirmarFueraDeHorario: false,
      permitirConflicto: false,
      maxConflictos: 0,
    });
    const esNuevo = paciente.primeraAtencionEn === null;
    await tx.cita.create({
      data: {
        id: dto.id,
        clinicaId: c.clinicaId,
        pacienteId: c.pacienteId,
        doctorId,
        sillonId: null,
        inicio,
        fin,
        duracionMin: DURACION_MIN,
        motivo: dto.motivo ?? null,
        estado: 'SOLICITADA',
        estadoCambiadoEn: ahora,
        // Sin FK: la UI distingue al paciente por `canal = PORTAL`.
        estadoCambiadoPorId: cuenta.id,
        canal: 'PORTAL',
        creadoPorId: cuenta.id,
        esPrimeraCita: esNuevo,
      },
    });
    const cargoId = await this.generarCobro(tx, c, cuenta, dto, {
      esNuevo,
      montoAnticipo: clinica.montoAnticipo,
      montoReserva: clinica.montoReserva,
    });
    await notificarCitaAlPaciente(tx, {
      clinicaId: c.clinicaId,
      pacienteId: c.pacienteId,
      citaId: dto.id,
      tipo: 'CITA_APARTADA',
      version: 1,
    });
    await this.auditoria.registrar(
      {
        clinicaId: c.clinicaId,
        cuentaPacienteId: cuenta.id,
        accion: 'CITA_SOLICITADA',
        entidad: 'Cita',
        entidadId: dto.id,
        cambio: {
          pacienteId: c.pacienteId,
          doctorId,
          inicio: inicio.toISOString(),
          cargoId,
        },
        ...meta,
      },
      tx,
    );
    return {
      citas: [dto.id],
      ...(cargoId ? { cargos: [cargoId] } : {}),
    };
  }

  /**
   * Cobro al apartar (§6): paciente nuevo sin anticipo vigente → ANTICIPO; nuevo con anticipo
   * vigente → nada; paciente existente → RESERVA. Nunca reserva y anticipo a la vez. Monto 0 = sin cargo.
   * Un anticipo ya aplicado como abono no es vigente (su pago ya es crédito): ese paciente paga RESERVA,
   * porque el índice `anticipo_unico_por_paciente` no admite un segundo ANTICIPO.
   */
  private async generarCobro(
    tx: Prisma.TransactionClient,
    c: ContextoPortal,
    cuenta: CuentaAutenticada,
    dto: CrearCitaPortalDto,
    p: {
      esNuevo: boolean;
      montoAnticipo: Prisma.Decimal;
      montoReserva: Prisma.Decimal;
    },
  ): Promise<string | null> {
    let anticipo = p.esNuevo;
    if (p.esNuevo) {
      const previo = await tx.cargo.findFirst({
        where: {
          clinicaId: c.clinicaId,
          pacienteId: c.pacienteId,
          tipo: 'ANTICIPO',
          estado: { notIn: ['ANULADO', 'RETENIDO'] },
          borradoEn: null,
        },
        select: { aplicadoComoAbonoEn: true },
      });
      // Vigente = vivo y sin aplicar como abono: cubre esta cita, no se cobra nada más.
      if (previo && previo.aplicadoComoAbonoEn === null) return null;
      if (previo) anticipo = false;
    }
    const tipo = anticipo ? 'ANTICIPO' : 'RESERVA';
    const monto = anticipo ? p.montoAnticipo : p.montoReserva;
    if (Number(monto) === 0) return null;
    const id = cargoIdDeOp(dto.opId);
    await tx.cargo.create({
      data: {
        id,
        clinicaId: c.clinicaId,
        pacienteId: c.pacienteId,
        citaId: dto.id,
        tipo,
        origen: anticipo ? 'PACIENTE_NUEVO' : 'RESERVA_PORTAL',
        montoSugerido: monto,
        monto,
        generadoPorId: cuenta.id,
      },
    });
    await this.auditoria.registrar(
      {
        clinicaId: c.clinicaId,
        cuentaPacienteId: cuenta.id,
        accion: 'CARGO_GENERADO',
        entidad: 'Cargo',
        entidadId: id,
        cambio: { tipo, monto: decimalATexto(monto), citaId: dto.id },
      },
      tx,
    );
    return id;
  }

  private async exigirDoctor(
    db: Prisma.TransactionClient | PrismaService,
    c: ContextoPortal,
    doctorId: string,
  ) {
    const d = await db.usuario.findFirst({
      where: {
        id: doctorId,
        clinicaId: c.clinicaId,
        rol: 'DOCTOR',
        borradoEn: null,
      },
      select: { id: true },
    });
    if (!d) throw errorAgenda(404, 'NO_ENCONTRADO', 'Recurso no encontrado');
  }

  // ---------- DTO del portal (lista blanca) ----------

  private incluir() {
    return {
      cargos: {
        where: {
          tipo: { in: ['ANTICIPO', 'RESERVA'] as ('ANTICIPO' | 'RESERVA')[] },
          borradoEn: null,
        },
      },
      comprobantesPortal: {
        where: { borradoEn: null },
        orderBy: { creadoEn: 'desc' as const },
        take: 1,
        select: { estado: true, rechazoMotivo: true },
      },
    };
  }

  private async dtos(c: ContextoPortal, citas: CitaConCargos[]) {
    const ids = [...new Set(citas.map((x) => x.doctorId))];
    const docs = await this.prisma.usuario.findMany({
      where: { clinicaId: c.clinicaId, id: { in: ids } },
      select: { id: true, nombre: true },
    });
    const nombre = new Map(docs.map((d) => [d.id, d.nombre]));
    return citas.map((x) => {
      const ultimo = x.comprobantesPortal[0];
      const cobro = x.cargos.find(
        (g) => g.estado === 'PENDIENTE' && g.aplicadoComoAbonoEn === null,
      );
      const activa = ['SOLICITADA', 'AGENDADA', 'CONFIRMADA'].includes(
        x.estado,
      );
      return {
        id: x.id,
        inicio: x.inicio.toISOString(),
        fin: x.fin.toISOString(),
        doctor: { id: x.doctorId, nombre: nombre.get(x.doctorId) ?? null },
        estado: x.estado,
        estadoPortal: estadoPortal(x.estado, ultimo?.estado === 'PENDIENTE'),
        ...(activa && cobro ? { cobroPendiente: cargoDtoPortal(cobro) } : {}),
        ...(ultimo && ultimo.estado !== 'VALIDADO'
          ? {
              comprobante: {
                estado: ultimo.estado,
                ...(ultimo.rechazoMotivo
                  ? { motivoRechazo: ultimo.rechazoMotivo }
                  : {}),
              },
            }
          : {}),
      };
    });
  }
}

function cargoDtoPortal(g: Cargo) {
  return {
    id: g.id,
    tipo: g.tipo,
    monto: decimalATexto(g.monto),
    estado: g.estado,
  };
}
