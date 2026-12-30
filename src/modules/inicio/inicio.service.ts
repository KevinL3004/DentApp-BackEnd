import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import type { EstadoCita, Rol } from '../../generated/prisma/enums';
import { centavosATexto, decimalACentavos } from '../../common/dinero';
import { PrismaService } from '../../prisma/prisma.service';
import type { UsuarioAutenticado } from '../auth/auth.tipos';
import {
  horaLocal,
  puedeVerFinanzas,
  rangosInicio,
  saldoPendienteTotal,
} from './inicio-reglas';

/** Máximo de próximas citas que muestra el inicio (la agenda tiene la lista completa). */
export const MAX_PROXIMAS = 5;
const ACTIVAS: EstadoCita[] = ['SOLICITADA', 'AGENDADA', 'CONFIRMADA'];
/** Estados de cargo cuyos pagos cuentan para el saldo (`pagos/saldo.ts`). */
const CARGO_CUENTA = ['PENDIENTE', 'PAGADO'] as const;

export interface ProximaCitaDto {
  id: string;
  inicio: string;
  hora: string;
  pacienteNombre: string;
  motivo: string | null;
  estado: EstadoCita;
  sillon: string | null;
  doctorNombre: string;
}

export interface ResumenInicioDto {
  generadoEn: string;
  usuario: { nombre: string; rol: Rol };
  clinica: { nombre: string };
  hoy: {
    fecha: string;
    citasTotal: number;
    citasPendientes: number;
    citasAtendidas: number;
    citasNoAsistio: number;
    citasCanceladas: number;
    proximasCitas: ProximaCitaDto[];
  };
  pendientes: {
    comprobantesPorRevisar: number;
    solicitudesAccesoPortal: number;
    citasPorAceptar: number;
  };
  finanzas?: {
    cobradoHoy: string;
    cobradoMes: string;
    saldoPendienteTotal: string;
    moneda: string;
  };
  pacientes: { nuevosMes: number; totalActivos: number };
  semana: { fecha: string; citas: number }[];
}

const sumaCentavos = (v: { toString(): string } | null | undefined) =>
  v ? decimalACentavos(v) : 0;

/**
 * Pantalla de inicio del personal (`GET /inicio/resumen`, decisión de Kevin del 2026-12-30). Solo
 * contadores y, en las próximas citas, el nombre del paciente (sin teléfono, DPI ni datos clínicos).
 * Todo filtrado por la clínica de la sesión y en UNA transacción REPEATABLE READ (una foto coherente).
 * `finanzas` solo para DOCTOR/ENCARGADA: para los demás ni se consulta ni aparece la clave.
 */
@Injectable()
export class InicioService {
  constructor(private readonly prisma: PrismaService) {}

  resumen(
    actor: UsuarioAutenticado,
    ahora = new Date(),
  ): Promise<ResumenInicioDto> {
    const clinicaId = actor.clinicaId;
    const conFinanzas = puedeVerFinanzas(actor.rol);
    return this.prisma.$transaction(
      async (tx) => {
        // Las consultas van una tras otra: una transacción interactiva usa UNA conexión y `pg` no admite
        // consultas simultáneas en el mismo cliente (Promise.all aquí no paraleliza y pg@9 lo prohíbe).
        const usuario = await tx.usuario.findFirstOrThrow({
          where: { id: actor.id, clinicaId },
          select: { nombre: true },
        });
        const clinica = await tx.clinica.findUniqueOrThrow({
          where: { id: clinicaId },
          select: { nombre: true, zonaHoraria: true, moneda: true },
        });
        const zona = clinica.zonaHoraria;
        const r = rangosInicio(ahora.getTime(), zona);
        const enRango = (x: { desde: number; hasta: number }) => ({
          gte: new Date(x.desde),
          lt: new Date(x.hasta),
        });
        const citaViva = { clinicaId, borradoEn: null };

        const porEstado = await tx.cita.groupBy({
          by: ['estado'],
          where: { ...citaViva, inicio: enRango(r.hoy) },
          _count: { _all: true },
        });
        // Desde ahora hasta el fin del día: incluye la que está en curso (fin > ahora) sin atender.
        const proximas = await tx.cita.findMany({
          where: {
            ...citaViva,
            estado: { in: ACTIVAS },
            fin: { gt: ahora },
            inicio: { lt: new Date(r.hoy.hasta) },
          },
          select: {
            id: true,
            inicio: true,
            motivo: true,
            estado: true,
            paciente: { select: { nombres: true, apellidos: true } },
            sillon: { select: { nombre: true } },
            doctor: { select: { nombre: true } },
          },
          orderBy: [{ inicio: 'asc' }, { id: 'asc' }],
          take: MAX_PROXIMAS,
        });
        const comprobantes = await tx.comprobantePortal.count({
          where: { clinicaId, estado: 'PENDIENTE', borradoEn: null },
        });
        const solicitudes = await tx.solicitudPortal.count({
          where: { clinicaId, estado: 'PENDIENTE', borradoEn: null },
        });
        const solicitadas = await tx.cita.count({
          where: { ...citaViva, estado: 'SOLICITADA' },
        });
        const nuevosMes = await tx.paciente.count({
          where: { clinicaId, borradoEn: null, creadoEn: enRango(r.mes) },
        });
        const totalActivos = await tx.paciente.count({
          where: { clinicaId, borradoEn: null },
        });
        // Una sola consulta para la semana; se agrupa por fecha local abajo (las canceladas no cuentan).
        const citasSemana = await tx.cita.findMany({
          where: {
            ...citaViva,
            estado: { not: 'CANCELADA' },
            inicio: {
              gte: new Date(r.semana[0].desde),
              lt: new Date(r.semana[r.semana.length - 1].hasta),
            },
          },
          select: { inicio: true },
        });

        const cuenta = (estados: EstadoCita[]) =>
          porEstado
            .filter((g) => estados.includes(g.estado))
            .reduce((s, g) => s + g._count._all, 0);

        const semana = r.semana.map((d) => ({
          fecha: d.fecha,
          citas: citasSemana.filter((c) => {
            const t = c.inicio.getTime();
            return t >= d.desde && t < d.hasta;
          }).length,
        }));

        const dto: ResumenInicioDto = {
          generadoEn: ahora.toISOString(),
          usuario: { nombre: usuario.nombre, rol: actor.rol },
          clinica: { nombre: clinica.nombre },
          hoy: {
            fecha: r.fecha,
            citasTotal: porEstado.reduce((s, g) => s + g._count._all, 0),
            citasPendientes: cuenta(ACTIVAS),
            citasAtendidas: cuenta(['ATENDIDA']),
            citasNoAsistio: cuenta(['NO_ASISTIO']),
            citasCanceladas: cuenta(['CANCELADA']),
            proximasCitas: proximas.map((c) => ({
              id: c.id,
              inicio: c.inicio.toISOString(),
              hora: horaLocal(c.inicio.getTime(), zona),
              pacienteNombre:
                `${c.paciente.nombres} ${c.paciente.apellidos}`.trim(),
              motivo: c.motivo,
              estado: c.estado,
              sillon: c.sillon?.nombre ?? null,
              doctorNombre: c.doctor.nombre,
            })),
          },
          pendientes: {
            comprobantesPorRevisar: comprobantes,
            solicitudesAccesoPortal: solicitudes,
            citasPorAceptar: solicitadas,
          },
          pacientes: { nuevosMes, totalActivos },
          semana,
        };
        if (conFinanzas) {
          dto.finanzas = await this.finanzas(tx, clinicaId, r, clinica.moneda);
        }
        return dto;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  private async finanzas(
    tx: Prisma.TransactionClient,
    clinicaId: string,
    r: ReturnType<typeof rangosInicio>,
    moneda: string,
  ): Promise<NonNullable<ResumenInicioDto['finanzas']>> {
    const pagoVigente = { clinicaId, anuladoEn: null, borradoEn: null };
    const cobrado = (desde: number, hasta: number) =>
      tx.pago.aggregate({
        where: {
          ...pagoVigente,
          pagadoEn: { gte: new Date(desde), lt: new Date(hasta) },
        },
        _sum: { monto: true },
      });
    const hoy = await cobrado(r.hoy.desde, r.hoy.hasta);
    const mes = await cobrado(r.mes.desde, r.mes.hasta);
    // Cargos vigentes (`esVigente`): PENDIENTE/PAGADO y no aplicados como abono.
    const cargos = await tx.cargo.groupBy({
      by: ['pacienteId'],
      where: {
        clinicaId,
        borradoEn: null,
        estado: { in: [...CARGO_CUENTA] },
        aplicadoComoAbonoEn: null,
      },
      _sum: { monto: true },
    });
    // Pagos que restan: abonos sin cargo + pagos de cargos PENDIENTE/PAGADO (aplicados o no).
    const pagos = await tx.pago.groupBy({
      by: ['pacienteId'],
      where: {
        ...pagoVigente,
        OR: [
          { cargoId: null },
          {
            cargo: {
              borradoEn: null,
              estado: { in: [...CARGO_CUENTA] },
            },
          },
        ],
      },
      _sum: { monto: true },
    });
    const aMontos = (
      filas: { pacienteId: string; _sum: { monto: unknown } }[],
    ) =>
      filas.map((f) => ({
        pacienteId: f.pacienteId,
        centavos: sumaCentavos(f._sum.monto as { toString(): string } | null),
      }));
    return {
      cobradoHoy: centavosATexto(sumaCentavos(hoy._sum.monto)),
      cobradoMes: centavosATexto(sumaCentavos(mes._sum.monto)),
      saldoPendienteTotal: centavosATexto(
        saldoPendienteTotal(aMontos(cargos), aMontos(pagos)),
      ),
      moneda,
    };
  }
}
