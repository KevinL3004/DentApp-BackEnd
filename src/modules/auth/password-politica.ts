import { dictionary } from '@zxcvbn-ts/language-common';

export type ErrorPassword = 'PASSWORD_DEBIL' | 'PASSWORD_COMUN';

export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 128;
/** Fragmentos más cortos que esto (p. ej. "Dr", "Ana") no se comparan: darían falsos rechazos. */
const FRAGMENTO_MIN = 4;

const COMUNES: ReadonlySet<string> = new Set(
  dictionary['passwords-common'].map((p) => String(p).toLowerCase()),
);

const sinAcentos = (t: string) =>
  t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/**
 * Política de contraseñas (NIST 800-63B): longitud 12..128, sin reglas de composición,
 * rechaza comunes y las que contienen el correo o el nombre del usuario.
 * "Igual a la actual" se comprueba en el servicio (necesita el hash).
 */
export function validarPassword(
  password: string,
  usuario: { correo: string; nombre: string },
): ErrorPassword | null {
  if (password.length < PASSWORD_MIN || password.length > PASSWORD_MAX) {
    return 'PASSWORD_DEBIL';
  }
  if (COMUNES.has(password.toLowerCase())) return 'PASSWORD_COMUN';

  const normalizada = sinAcentos(password);
  const fragmentos = [
    sinAcentos(usuario.correo.split('@')[0] ?? ''),
    ...sinAcentos(usuario.nombre).split(/[^a-z0-9]+/),
  ].filter((f) => f.length >= FRAGMENTO_MIN);
  if (fragmentos.some((f) => normalizada.includes(f))) return 'PASSWORD_DEBIL';
  return null;
}
