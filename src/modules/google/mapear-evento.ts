import { uuidv5 } from '../../common/uuid';
import { inicioDelDiaUtc } from '../../common/zona';
import type { EventoGoogle } from './google-api';

/** Espacio de nombres fijo de los ids de bloqueos importados (reanudar una página no duplica). */
export const NS_GOOGLE = '6f1c3a52-8e0b-4d57-9d0f-5b2a7c4e1d90';

export type MotivoOmision =
  | 'CANCELADO'
  | 'DISPONIBLE'
  | 'PROPIO'
  | 'RECHAZADO'
  | 'DURACION'
  | 'SIN_FECHAS';
export type ResultadoMapeo =
  { inicio: Date; fin: Date } | { omitido: MotivoOmision };

const MIN = 60_000;

/** Id determinista del bloqueo: misma clínica, calendario, evento y doctor → mismo id. */
export const idBloqueoGoogle = (
  clinicaId: string,
  calendarioId: string,
  eventId: string,
  doctorId: string | null,
): string =>
  uuidv5(
    NS_GOOGLE,
    `${clinicaId}|${calendarioId}|${eventId}|${doctorId ?? 'clinica'}`,
  );

/**
 * Evento de Google → rango del bloqueo (RN: nunca se usa el título). Filtros de GC-06: se omiten los
 * cancelados, los «Disponible» (transparent), los creados por DentApp y los que la persona rechazó.
 * Con hora: `inicio` se redondea hacia abajo y `fin` hacia arriba al minuto (CHECK `bloqueos_minuto_ck`).
 * Todo el día: [00:00, 00:00) del día siguiente en la zona de la clínica (el `end.date` ya es exclusivo).
 */
export function mapearEvento(e: EventoGoogle, zona: string): ResultadoMapeo {
  if (e.status === 'cancelled') return { omitido: 'CANCELADO' };
  if (e.transparency === 'transparent') return { omitido: 'DISPONIBLE' };
  if (e.dentappId) return { omitido: 'PROPIO' };
  if (e.respuestaPropia === 'declined') return { omitido: 'RECHAZADO' };
  let inicio: number;
  let fin: number;
  if (e.start?.date && e.end?.date) {
    inicio = inicioDelDiaUtc(e.start.date, zona);
    fin = inicioDelDiaUtc(e.end.date, zona);
  } else if (e.start?.dateTime && e.end?.dateTime) {
    const i = Date.parse(e.start.dateTime);
    const f = Date.parse(e.end.dateTime);
    if (Number.isNaN(i) || Number.isNaN(f)) return { omitido: 'SIN_FECHAS' };
    inicio = Math.floor(i / MIN) * MIN;
    fin = Math.ceil(f / MIN) * MIN;
  } else {
    return { omitido: 'SIN_FECHAS' };
  }
  if (!(fin > inicio)) return { omitido: 'DURACION' };
  return { inicio: new Date(inicio), fin: new Date(fin) };
}
