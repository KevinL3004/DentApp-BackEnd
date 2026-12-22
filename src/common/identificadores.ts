import { createHmac } from 'node:crypto';

/**
 * Normalización ÚNICA de identificadores de acceso del portal (§2.7 M3). La usan registro, login,
 * unicidad, sugerencias y límites: nunca se compara un identificador sin pasar por aquí.
 */
const REGEX_CELULAR_NORMALIZADO = /^\+502\d{8}$/;
const REGEX_CORREO = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** `+502XXXXXXXX` u `XXXXXXXX` (con espacios o guiones) → `+502XXXXXXXX`; si no es válido, null. */
export function normalizarCelular(valor: string): string | null {
  const limpio = valor.replace(/[\s-]/g, '');
  const candidato = /^\d{8}$/.test(limpio) ? `+502${limpio}` : limpio;
  return REGEX_CELULAR_NORMALIZADO.test(candidato) ? candidato : null;
}

/** trim + minúsculas + NFC; null si no tiene forma de correo o excede 254. */
export function normalizarCorreoAcceso(valor: string): string | null {
  const c = valor.normalize('NFC').trim().toLowerCase();
  return c.length <= 254 && REGEX_CORREO.test(c) ? c : null;
}

export type IdentificadorAcceso =
  { tipo: 'CELULAR'; valor: string } | { tipo: 'CORREO'; valor: string };

/** Interpreta lo que escribe la persona en el login: correo si lleva `@`, si no celular. */
export function interpretarIdentificador(
  texto: string,
): IdentificadorAcceso | null {
  if (texto.includes('@')) {
    const valor = normalizarCorreoAcceso(texto);
    return valor ? { tipo: 'CORREO', valor } : null;
  }
  const valor = normalizarCelular(texto);
  return valor ? { tipo: 'CELULAR', valor } : null;
}

/** Celular parcial para la bandeja del personal: `+502 ****-1234`. */
export const celularParcial = (c: string | null | undefined) =>
  c ? `+502 ****-${c.slice(-4)}` : null;

/** HMAC-SHA256 hex con una clave base64 del entorno y separación de dominio. */
export function hmacDominio(
  claveBase64: string,
  dominio: string,
  valor: string,
): string {
  return createHmac('sha256', Buffer.from(claveBase64, 'base64'))
    .update(`${dominio}:${valor}`)
    .digest('hex');
}

/** IP truncada para la bitácora: IPv4 → /24, IPv6 → /48 (primeros 3 grupos). */
export function truncarIp(ip: string | null | undefined): string | null {
  if (!ip) return null;
  const v4 = ip.replace(/^::ffff:/, '');
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(v4)) {
    return `${v4.split('.').slice(0, 3).join('.')}.0`;
  }
  if (ip.includes(':')) return `${ip.split(':').slice(0, 3).join(':')}::`;
  return null;
}

/**
 * Índice ciego del DPI: HMAC-SHA256(DPI_HMAC_KEY en bytes, 13 dígitos), igual que `pacientes.dpiHmac`.
 * SUPUESTO a alinear con `src/common/cripto-datos.ts` de B1 (misma fórmula, sin dominio).
 */
export const hmacDpi = (claveBase64: string, dpi: string): string =>
  createHmac('sha256', Buffer.from(claveBase64, 'base64'))
    .update(dpi)
    .digest('hex');
