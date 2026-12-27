import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { ROLES_GESTORES } from '../auth/auth.constants';
import type { UsuarioAutenticado } from '../auth/auth.tipos';
import {
  BLOQUEOS_REPETIDOS,
  DIAS_CAMBIOS_CREDENCIALES,
  DIAS_PLANES_VENCIDOS,
  limiteCitasSinPago,
  solicitudVencida72h,
} from './avisos-reglas';

const H = 3_600_000;
const D = 24 * H;
/** Tope por sección: la campana resume; las bandejas tienen la lista completa. */
const MAX = 100;

const CAMBIOS: Record<
  string,
  'PASSWORD' | 'IDENTIFICADOR' | 'CUENTA_ELIMINADA'
> = {
  PORTAL_PASSWORD_CAMBIADO: 'PASSWORD',
  PORTAL_CUENTA_EDITADA: 'IDENTIFICADOR',
  PORTAL_CUENTA_ELIMINADA: 'CUENTA_ELIMINADA',
};

const nombre = { select: { id: true, nombres: true, apellidos: true } };

/**
 * Campana del personal (`GET /avisos`, §4): todo se calcula en vivo, sin tabla ni «leído»; cada aviso
 * desaparece al resolverse. Una sola transacción REPEATABLE READ (una foto coherente). Solo ids,
 * fechas y nombres de pacientes que el personal ya ve: nada clínico, ni identificadores de acceso.
 */
@Injectable()
export class AvisosService {
  constructor(private readonly prisma: PrismaService) {}

  calcular(actor: UsuarioAutenticado, ahora = new Date()) {
    const clinicaId = actor.clinicaId;
    // Matriz rol → sección (diseño web A6 + CTO): bloqueos repetidos y actividad inusual solo DOCTOR;
    // borrado, reactivaciones y credenciales solo gestores. A los demás, [] sin consultar.
    const esDoctor = actor.rol === 'DOCTOR';
    const esGestor = ROLES_GESTORES.includes(actor.rol);
    return this.prisma.$transaction(
      async (tx) => {
        const solicitudes = await tx.solicitudPortal.findMany({
          where: { clinicaId, estado: 'PENDIENTE', borradoEn: null },
          select: {
            id: true,
            tipo: true,
            nombres: true,
            apellidos: true,
            creadoEn: true,
          },
          orderBy: { creadoEn: 'asc' },
          take: MAX,
        });

        const comprobantes = await tx.comprobantePortal.findMany({
          where: { clinicaId, estado: 'PENDIENTE', borradoEn: null },
          select: {
            id: true,
            creadoEn: true,
            cita: { select: { id: true, inicio: true } },
            paciente: nombre,
          },
          orderBy: { creadoEn: 'asc' },
          take: MAX,
        });

        // PP-28 / RN-PP-06: SOLICITADA a ≤ 24 h del inicio, incluidas las pasadas (nunca se cancela sola).
        // Dos consultas con tope propio: las futuras (las urgentes) primero y luego las pasadas, más
        // recientes primero; así las pasadas sin resolver nunca tapan a las de las próximas 24 h.
        const selectCita = {
          id: true,
          inicio: true,
          doctorId: true,
          paciente: nombre,
          comprobantesPortal: {
            where: { estado: 'PENDIENTE' as const, borradoEn: null },
            select: { id: true },
            take: 1,
          },
        };
        const citaSolicitada = {
          clinicaId,
          estado: 'SOLICITADA' as const,
          borradoEn: null,
        };
        const citasProximas = await tx.cita.findMany({
          where: {
            ...citaSolicitada,
            inicio: { gt: ahora, lte: limiteCitasSinPago(ahora) },
          },
          select: selectCita,
          orderBy: { inicio: 'asc' },
          take: MAX,
        });
        const citasPasadas = await tx.cita.findMany({
          where: { ...citaSolicitada, inicio: { lte: ahora } },
          select: selectCita,
          orderBy: { inicio: 'desc' },
          take: MAX,
        });
        const citas = [...citasProximas, ...citasPasadas];

        const planes = await tx.planTratamiento.findMany({
          where: {
            clinicaId,
            estado: 'VENCIDO',
            borradoEn: null,
            vencidoEn: {
              gte: new Date(ahora.getTime() - DIAS_PLANES_VENCIDOS * D),
            },
          },
          select: {
            id: true,
            vencidoEn: true,
            doctorTratanteId: true,
            paciente: nombre,
          },
          orderBy: { vencidoEn: 'desc' },
          take: MAX,
        });

        const borrados = esGestor
          ? await tx.solicitudBorradoPortal.findMany({
              where: { clinicaId, estado: 'PENDIENTE', borradoEn: null },
              select: { id: true, creadoEn: true },
              orderBy: { creadoEn: 'asc' },
              take: MAX,
            })
          : [];

        // A2: suspendido por una contraseña temporal de otra clínica y la persona ya la cambió.
        const reactivaciones = esGestor
          ? await tx.enlacePortal.findMany({
              where: {
                clinicaId,
                revocadoMotivo: 'SUSPENDIDO_RESTABLECIMIENTO',
                revocadoEn: { not: null },
                borradoEn: null,
                cuenta: { debeCambiarPassword: false },
              },
              select: {
                id: true,
                relacion: true,
                revocadoEn: true,
                paciente: nombre,
              },
              orderBy: { revocadoEn: 'asc' },
              take: MAX,
            })
          : [];

        // M8: la bitácora de la clínica (`auditarEnClinicas`, sin usuario del personal).
        const cambios = esGestor
          ? await tx.auditoria.findMany({
              where: {
                clinicaId,
                usuarioId: null,
                cuentaPacienteId: { not: null },
                accion: { in: Object.keys(CAMBIOS) },
                creadoEn: {
                  gte: new Date(
                    ahora.getTime() - DIAS_CAMBIOS_CREDENCIALES * D,
                  ),
                },
              },
              select: { accion: true, cuentaPacienteId: true, creadoEn: true },
              orderBy: { creadoEn: 'desc' },
              take: MAX,
            })
          : [];

        // MP-11: los bloqueos son eventos de cuenta (sin clínica); solo cuentan las enlazadas aquí.
        // El filtro por enlace va en SQL para no recorrer los bloqueos de todas las clínicas.
        const desdeBloqueos = new Date(ahora.getTime() - D).toISOString();
        const repetidos = esDoctor
          ? await tx.$queryRaw<
              { cuentaPacienteId: string; bloqueos: number; ultimoEn: Date }[]
            >`
          SELECT a."cuentaPacienteId", count(*)::int AS bloqueos, max(a."creadoEn") AS "ultimoEn"
          FROM auditoria a
          WHERE a."clinicaId" IS NULL
            AND a.accion = 'PORTAL_CUENTA_BLOQUEADA'
            AND a."creadoEn" >= ${desdeBloqueos}::timestamp
            AND a."cuentaPacienteId" IN (
              SELECT e."cuentaPacienteId" FROM enlaces_portal e
              WHERE e."clinicaId" = ${clinicaId}::uuid
                AND e."revocadoEn" IS NULL
                AND e."borradoEn" IS NULL
            )
          GROUP BY a."cuentaPacienteId"
          HAVING count(*) >= ${BLOQUEOS_REPETIDOS}
          ORDER BY max(a."creadoEn") DESC
          LIMIT ${MAX}`
          : [];

        const cuentas = [
          ...new Set([
            ...cambios.map((c) => c.cuentaPacienteId!),
            ...repetidos.map((b) => b.cuentaPacienteId),
          ]),
        ];
        const enlaces = cuentas.length
          ? await tx.enlacePortal.findMany({
              where: {
                clinicaId,
                cuentaPacienteId: { in: cuentas },
                borradoEn: null,
              },
              select: {
                cuentaPacienteId: true,
                revocadoEn: true,
                paciente: nombre,
              },
            })
          : [];
        const pacientesDe = (cuenta: string, soloVigentes: boolean) =>
          enlaces
            .filter(
              (e) =>
                e.cuentaPacienteId === cuenta &&
                (!soloVigentes || !e.revocadoEn),
            )
            .map((e) => e.paciente);

        const actividadInusual = esDoctor
          ? await this.actividadInusual(tx, clinicaId, ahora)
          : [];

        return {
          generadoEn: ahora,
          solicitudesPortal: solicitudes.map((s) => ({
            id: s.id,
            tipo: s.tipo,
            nombres: s.nombres,
            apellidos: s.apellidos,
            creadoEn: s.creadoEn,
            vencida72h: solicitudVencida72h(s.creadoEn, ahora),
          })),
          comprobantesPorValidar: comprobantes.map((c) => ({
            id: c.id,
            citaId: c.cita.id,
            inicio: c.cita.inicio,
            paciente: c.paciente,
            creadoEn: c.creadoEn,
          })),
          citasSinPago: citas.map((c) => ({
            citaId: c.id,
            inicio: c.inicio,
            doctorId: c.doctorId,
            paciente: c.paciente,
            comprobantePendiente: c.comprobantesPortal.length > 0,
          })),
          planesVencidos: planes.map((p) => ({
            planId: p.id,
            vencidoEn: p.vencidoEn,
            doctorTratanteId: p.doctorTratanteId,
            paciente: p.paciente,
          })),
          solicitudesBorrado: borrados,
          reactivacionesPendientes: reactivaciones.map((e) => ({
            enlaceId: e.id,
            relacion: e.relacion,
            suspendidoEn: e.revocadoEn,
            paciente: e.paciente,
          })),
          cambiosDeCredenciales: cambios.map((c) => ({
            tipo: CAMBIOS[c.accion],
            creadoEn: c.creadoEn,
            // Una cuenta eliminada ya no tiene enlaces: la lista queda vacía.
            pacientes: pacientesDe(c.cuentaPacienteId!, false),
          })),
          accesosFallidosRepetidos: repetidos
            .map((b) => ({
              bloqueos: b.bloqueos,
              ultimoEn: b.ultimoEn,
              pacientes: pacientesDe(b.cuentaPacienteId, true),
            }))
            .filter((a) => a.pacientes.length > 0),
          actividadInusual,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  /** A1: acciones sensibles del portal frenadas por el límite de 5/h (solo DOCTOR), últimas 24 h. */
  private async actividadInusual(
    tx: Prisma.TransactionClient,
    clinicaId: string,
    ahora: Date,
  ) {
    const filas = await tx.auditoria.groupBy({
      by: ['usuarioId'],
      where: {
        clinicaId,
        accion: 'PORTAL_ACTIVIDAD_LIMITADA',
        usuarioId: { not: null },
        creadoEn: { gte: new Date(ahora.getTime() - D) },
      },
      _count: { _all: true },
      _max: { creadoEn: true },
    });
    if (filas.length === 0) return [];
    const usuarios = await tx.usuario.findMany({
      where: { clinicaId, id: { in: filas.map((f) => f.usuarioId!) } },
      select: { id: true, nombre: true },
    });
    return filas.map((f) => ({
      usuarioId: f.usuarioId!,
      nombre: usuarios.find((u) => u.id === f.usuarioId)?.nombre ?? null,
      eventos: f._count._all,
      ultimoEn: f._max.creadoEn,
    }));
  }
}
