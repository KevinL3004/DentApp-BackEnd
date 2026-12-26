/**
 * Regla única de cobro al perderse una cita con reserva o anticipo (contrato lanzamiento §6; diseño
 * §1.5, criterios H.7). Función pura: REST, push de sincronización y el móvil la aplican igual
 * (casos compartidos en `docs/agenda/cobros-casos.json`).
 *
 * RESERVA (portal, paciente existente): la reserva pagada reemplaza el cobro de cancelación.
 * | RESERVA                    | Paciente cancela / NO_ASISTIO / reprogramar como cancelación | Clínica cancela       |
 * | sin pagos vigentes         | ANULADO + cobro CANCELACION                                  | ANULADO, sin cobro    |
 * | con algún pago vigente     | RETENIDO, sin cobro CANCELACION                              | saldo a favor (abono) |
 *
 * ANTICIPO (paciente nuevo): se conserva la regla de la agenda (docs/api/agenda.md §5.4, AG-50).
 * | ANTICIPO                   | Paciente cancela / NO_ASISTIO   | Reprogramar como cancelación | Clínica cancela |
 * | sin pagos vigentes         | ANULADO + cobro CANCELACION     | sin cambio + CANCELACION     | sin cambio      |
 * | con algún pago vigente     | RETENIDO + cobro CANCELACION    | sin cambio + CANCELACION     | sin cambio      |
 */
export type CausaPerdida =
  'PACIENTE' | 'NO_ASISTIO' | 'REPROGRAMACION_COMO_CANCELACION' | 'CLINICA';

export interface ReservaViva {
  tipo: 'ANTICIPO' | 'RESERVA';
  estado: 'PENDIENTE' | 'PAGADO';
  conPagoVigente: boolean;
}

export type AccionReserva =
  'NINGUNA' | 'ANULAR' | 'RETENER' | 'APLICAR_COMO_ABONO';

export interface DecisionCobro {
  reserva: AccionReserva;
  generaCancelacion: boolean;
}

export function decidirCobroPorPerdida(
  causa: CausaPerdida,
  reserva: ReservaViva | null,
): DecisionCobro {
  // La clínica nunca cobra cancelación.
  const generaCancelacion = causa !== 'CLINICA';
  if (!reserva) return { reserva: 'NINGUNA', generaCancelacion };
  if (reserva.tipo === 'ANTICIPO') {
    // El anticipo sigue ligado a la cita al reprogramar y sirve para la siguiente si cancela la clínica.
    if (causa === 'CLINICA' || causa === 'REPROGRAMACION_COMO_CANCELACION') {
      return { reserva: 'NINGUNA', generaCancelacion };
    }
    return {
      reserva: reserva.conPagoVigente ? 'RETENER' : 'ANULAR',
      generaCancelacion,
    };
  }
  if (causa === 'CLINICA') {
    return {
      reserva: reserva.conPagoVigente ? 'APLICAR_COMO_ABONO' : 'ANULAR',
      generaCancelacion,
    };
  }
  return reserva.conPagoVigente
    ? { reserva: 'RETENER', generaCancelacion: false }
    : { reserva: 'ANULAR', generaCancelacion };
}
