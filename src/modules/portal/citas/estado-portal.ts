/**
 * Estado de una cita tal como lo ve el paciente (contrato lanzamiento §8). Función pura: la UI solo
 * pinta lo que el servidor decide; el paciente nunca ve motivos internos.
 */
export type EstadoPortal =
  | 'APARTADA_PAGO_PENDIENTE'
  | 'APARTADA_EN_REVISION'
  | 'AGENDADA'
  | 'CONFIRMADA'
  | 'ATENDIDA'
  | 'NO_ASISTIO'
  | 'CANCELADA';

export function estadoPortal(
  estado: string,
  hayComprobantePendiente: boolean,
): EstadoPortal {
  if (estado === 'SOLICITADA') {
    return hayComprobantePendiente
      ? 'APARTADA_EN_REVISION'
      : 'APARTADA_PAGO_PENDIENTE';
  }
  switch (estado) {
    case 'AGENDADA':
    case 'CONFIRMADA':
    case 'ATENDIDA':
    case 'NO_ASISTIO':
    case 'CANCELADA':
      return estado;
    default:
      // Estado desconocido: lo más neutro (fail secure, no se inventa un estado).
      return 'AGENDADA';
  }
}
