import { errorAgenda } from './errores';

export type EstadoCita =
  | 'SOLICITADA'
  | 'AGENDADA'
  | 'CONFIRMADA'
  | 'ATENDIDA'
  | 'NO_ASISTIO'
  | 'CANCELADA';
export type AccionCita =
  | 'CONFIRMAR'
  | 'ATENDER'
  | 'NO_ASISTIO'
  | 'CANCELAR'
  | 'EDITAR'
  | 'REPROGRAMAR'
  /** SOLICITADA → CONFIRMADA: validar el comprobante o aceptar sin pago (B4). */
  | 'ACEPTAR'
  /** SOLICITADA → CANCELADA por la clínica, sin cobro (B4). */
  | 'RECHAZAR_SOLICITUD';

export const TOLERANCIA_NO_ASISTIO_MIN = 15;
const ACTIVOS: EstadoCita[] = ['AGENDADA', 'CONFIRMADA'];
const FINALES: EstadoCita[] = ['ATENDIDA', 'NO_ASISTIO', 'CANCELADA'];
/** SOLICITADA ocupa horario (doctor y sillón) aunque aún no esté confirmada ni se pueda atender. */
const OCUPAN_HORARIO: EstadoCita[] = ['SOLICITADA', 'AGENDADA', 'CONFIRMADA'];
export const ocupaHorario = (e: string) =>
  OCUPAN_HORARIO.includes(e as EstadoCita);
export const esEstadoActivo = (e: string) => ACTIVOS.includes(e as EstadoCita);
export const esEstadoFinal = (e: string) => FINALES.includes(e as EstadoCita);

/** Resultado de aplicar `accion` a una cita en `estado`: null = permitido, o el código de error. */
export function resultadoAccion(
  estado: EstadoCita,
  accion: AccionCita,
): 'TRANSICION_INVALIDA' | 'CITA_NO_EDITABLE' | null {
  switch (accion) {
    case 'CONFIRMAR':
      return estado === 'AGENDADA' ? null : 'TRANSICION_INVALIDA';
    case 'ATENDER':
    case 'NO_ASISTIO':
    case 'CANCELAR':
      return esEstadoActivo(estado) ? null : 'TRANSICION_INVALIDA';
    case 'ACEPTAR':
    case 'RECHAZAR_SOLICITUD':
      return estado === 'SOLICITADA' ? null : 'TRANSICION_INVALIDA';
    case 'EDITAR':
      // PATCH de sillón, doctor y motivo también vale para una SOLICITADA.
      if (esEstadoActivo(estado) || estado === 'SOLICITADA') return null;
      return esEstadoFinal(estado) ? 'CITA_NO_EDITABLE' : 'TRANSICION_INVALIDA';
    case 'REPROGRAMAR':
      if (esEstadoActivo(estado)) return null;
      return esEstadoFinal(estado) ? 'CITA_NO_EDITABLE' : 'TRANSICION_INVALIDA';
  }
}

export function exigirAccion(estado: EstadoCita, accion: AccionCita) {
  const r = resultadoAccion(estado, accion);
  if (r) throw errorAgenda(409, r, 'La cita no admite esta acción');
}

/** Corrección de un estado final (AG-38). */
export function correccionValida(
  desde: EstadoCita,
  hacia: EstadoCita,
): boolean {
  return esEstadoFinal(desde) && desde !== hacia && hacia !== 'SOLICITADA';
}

/** Hora (servidor) desde la que se puede ejecutar la acción, o null si no hay restricción. */
export function desdeCuando(
  accion: 'ATENDER' | 'NO_ASISTIO',
  inicioMs: number,
): number {
  return accion === 'ATENDER'
    ? inicioMs
    : inicioMs + TOLERANCIA_NO_ASISTIO_MIN * 60_000;
}

export function exigirTiempo(
  accion: 'ATENDER' | 'NO_ASISTIO',
  inicioMs: number,
  ahoraMs: number,
) {
  const desde = desdeCuando(accion, inicioMs);
  if (ahoraMs < desde) {
    throw errorAgenda(409, 'DEMASIADO_PRONTO', 'Todavía es pronto', {
      desde: new Date(desde).toISOString(),
    });
  }
}
