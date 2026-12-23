import { createHmac } from 'node:crypto';
import { cifrarSecreto, descifrarSecreto } from '../modules/auth/cripto';

/** DPI = exactamente 13 dígitos (espacios y guiones se ignoran al normalizar). */
const REGEX_DPI = /^\d{13}$/;

/** Quita espacios y guiones; devuelve los 13 dígitos o null si no es un DPI válido. */
export function normalizarDpi(valor: string): string | null {
  const limpio = valor.replace(/[\s-]/g, '');
  return REGEX_DPI.test(limpio) ? limpio : null;
}

/**
 * Índice ciego del DPI: HMAC-SHA256(DPI_HMAC_KEY en bytes, 13 dígitos) en hex, SIN dominio.
 * Es la MISMA fórmula que `hmacDpi` de `src/common/identificadores.ts` (B3): nunca dos fórmulas.
 */
export const hmacDpi = (claveBase64: string, dpi: string): string =>
  createHmac('sha256', Buffer.from(claveBase64, 'base64'))
    .update(dpi)
    .digest('hex');

/** `**** ***** 0101` a partir de los 4 últimos dígitos (sin descifrar nada). */
export const dpiParcial = (final4: string | null | undefined): string | null =>
  final4 ? `**** ***** ${final4}` : null;

/** AES-256-GCM con `DATOS_PERSONALES_KEY`; el AAD ata el texto cifrado a su dueño. */
export const cifrarDato = (
  clave: string,
  aad: string,
  textoPlano: string,
): string => cifrarSecreto(clave, aad, textoPlano);

export const descifrarDato = (
  clave: string,
  aad: string,
  token: string,
): string => descifrarSecreto(clave, aad, token);

export const aadPaciente = (id: string) => `paciente:${id}`;
export const aadTutor = (id: string) => `tutor:${id}`;
