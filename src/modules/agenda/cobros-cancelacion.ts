/**
 * Regla única de cobro al perderse una cita con reserva o anticipo (contrato lanzamiento §6; decisiones
 * del CTO §10.1 y §10.2). Función pura: REST, push de sincronización y el móvil la aplican igual
 * (casos compartidos en `docs/agenda/cobros-casos.json`).
 *
 * | Reserva/anticipo vivo      | Paciente cancela / NO_ASISTIO / reprogramar | Clínica cancela        |
 * | sin pagos vigentes         | ANULADO + cobro CANCELACION                 | ANULADO, sin cobro     |
 * | con algún pago vigente     | RETENIDO, sin cobro CANCELACION             | saldo a favor (abono)  |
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
  if (causa === 'CLINICA') {
    if (!reserva) return { reserva: 'NINGUNA', generaCancelacion: false };
    return {
      reserva: reserva.conPagoVigente ? 'APLICAR_COMO_ABONO' : 'ANULAR',
      generaCancelacion: false,
    };
  }
  if (!reserva) return { reserva: 'NINGUNA', generaCancelacion: true };
  return reserva.conPagoVigente
    ? { reserva: 'RETENER', generaCancelacion: false }
    : { reserva: 'ANULAR', generaCancelacion: true };
}
