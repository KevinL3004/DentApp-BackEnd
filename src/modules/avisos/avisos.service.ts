import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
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
        const citas = await tx.cita.findMany({
          where: {
            clinicaId,
            estado: 'SOLICITADA',
            borradoEn: null,
            inicio: { lte: limiteCitasSinPago(ahora) },
          },
          select: {
            id: true,
            inicio: true,
            doctorId: true,
            paciente: nombre,
            comprobantesPortal: {
              where: { estado: 'PENDIENTE', borradoEn: null },
              select: { id: true },
              take: 1,
            },
          },
          orderBy: { inicio: 'asc' },
          take: MAX,
        });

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

        const borrados = await tx.solicitudBorradoPortal.findMany({
          where: { clinicaId, estado: 'PENDIENTE', borradoEn: null },
          select: { id: true, creadoEn: true },
          orderBy: { creadoEn: 'asc' },
          take: MAX,
        });

        // A2: suspendido por una contraseña temporal de otra clínica y la persona ya la cambió.
        const reactivaciones = await tx.enlacePortal.findMany({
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
        });

        // M8: la bitácora de la clínica (`auditarEnClinicas`, sin usuario del personal).
        const cambios = await tx.auditoria.findMany({
          where: {
            clinicaId,
            usuarioId: null,
            cuentaPacienteId: { not: null },
            accion: { in: Object.keys(CAMBIOS) },
            creadoEn: {
              gte: new Date(ahora.getTime() - DIAS_CAMBIOS_CREDENCIALES * D),
            },
          },
          select: { accion: true, cuentaPacienteId: true, creadoEn: true },
          orderBy: { creadoEn: 'desc' },
          take: MAX,
        });

        // MP-11: los bloqueos son eventos de cuenta (sin clínica); solo cuentan las enlazadas aquí.
        const bloqueos = await tx.auditoria.groupBy({
          by: ['cuentaPacienteId'],
          where: {
            // `clinicaId IS NULL` + `creadoEn` usa el índice (clinicaId, creadoEn) de la bitácora.
            clinicaId: null,
            accion: 'PORTAL_CUENTA_BLOQUEADA',
            cuentaPacienteId: { not: null },
            creadoEn: { gte: new Date(ahora.getTime() - D) },
          },
          _count: { _all: true },
          _max: { creadoEn: true },
        });
        const repetidos = bloqueos.filter(
          (b) => b._count._all >= BLOQUEOS_REPETIDOS,
        );

        const cuentas = [
          ...new Set([
            ...cambios.map((c) => c.cuentaPacienteId!),
            ...repetidos.map((b) => b.cuentaPacienteId!),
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

        const actividadInusual =
          actor.rol === 'DOCTOR'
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
              bloqueos: b._count._all,
              ultimoEn: b._max.creadoEn,
              pacientes: pacientesDe(b.cuentaPacienteId!, true),
            }))
            .filter((a) => a.pacientes.length > 0)
            .slice(0, MAX),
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
