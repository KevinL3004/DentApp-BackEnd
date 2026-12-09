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
