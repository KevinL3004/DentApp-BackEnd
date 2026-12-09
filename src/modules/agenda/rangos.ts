import { errorAgenda } from './errores';

const ISO =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

/**
 * Instante de un parámetro de consulta. Falta el parámetro → 400 (validación del DTO);
 * presente pero mal formado → 422 RANGO_INVALIDO (mismo código que un rango inválido).
 */
export function instanteDeConsulta(texto: string): Date {
  const d = ISO.test(texto) ? new Date(texto) : new Date(NaN);
  if (Number.isNaN(d.getTime())) {
    throw errorAgenda(422, 'RANGO_INVALIDO', 'Rango de fechas no válido');
  }
  return d;
}

/** Tope de horizonte para citas y bloqueos: ≤ 2 años hacia el futuro (B-8). */
export const HORIZONTE_MAX_MS = 2 * 365 * 86_400_000;

export function exigirDentroDelHorizonte(instante: Date): void {
  if (instante.getTime() > Date.now() + HORIZONTE_MAX_MS) {
    throw errorAgenda(
      422,
      'FECHA_FUERA_DE_RANGO',
      'La fecha está demasiado lejos en el futuro',
    );
  }
}

/** Cota inferior de las consultas de solape: ninguna cita dura más de 240 min (CHECK de la BD). */
export const MARGEN_DURACION_MAX_MS = 240 * 60_000;
