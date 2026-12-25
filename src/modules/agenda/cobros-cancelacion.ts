/**
 * Regla única de cobro al perderse una cita con reserva o anticipo (contrato lanzamiento §6; decisiones
 * del CTO §10.1 y §10.2). Función pura: REST, push de sincronización y el móvil la aplican igual
 * (casos compartidos en `docs/agenda/cobros-casos.json`).
 *
 * | Reserva/anticipo vivo      | Paciente cancela / NO_ASISTIO / reprogramar | Clínica cancela        |
 * | sin pagos vigentes         | ANULADO + cobro CANCELACION                 | RESERVA: ANULADO; ANTICIPO: sin cambio |
 * | RESERVA con pago vigente   | RETENIDO, sin cobro CANCELACION             | saldo a favor (abono)  |
 * | ANTICIPO con pago vigente  | RETENIDO + cobro CANCELACION                | PAGADO, sin tocar      |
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
  if (!reserva) {
    return { reserva: 'NINGUNA', generaCancelacion: causa !== 'CLINICA' };
  }
  if (causa === 'CLINICA') {
    // La clínica nunca cobra cancelación. El ANTICIPO del paciente nuevo no se toca (sigue
    // vigente para su siguiente cita); solo la RESERVA pagada pasa a saldo a favor.
    if (reserva.tipo === 'ANTICIPO') {
      return { reserva: 'NINGUNA', generaCancelacion: false };
    }
    return {
      reserva: reserva.conPagoVigente ? 'APLICAR_COMO_ABONO' : 'ANULAR',
      generaCancelacion: false,
    };
  }
  if (!reserva.conPagoVigente) {
    return { reserva: 'ANULAR', generaCancelacion: true };
  }
  // Con pago vigente: solo la RESERVA pagada reemplaza el cobro de cancelación (§1.5, H.7);
  // el ANTICIPO queda RETENIDO y además se genera la CANCELACION.
  return {
    reserva: 'RETENER',
    generaCancelacion: reserva.tipo === 'ANTICIPO',
  };
}
