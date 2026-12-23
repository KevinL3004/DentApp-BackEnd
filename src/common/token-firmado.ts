import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Token firmado (HMAC-SHA256): lo usan el token de página de la carga inicial (R-1) y el state de OAuth de Google: `<carga base64url>.<firma base64url>` con
 * HMAC-SHA256 y un secreto del servidor (`SYNC_TOKEN_SECRET`, base64). El cliente no puede
 * fabricar ni alterar un token (por ejemplo, para falsear el cursor que "descargó").
 */
const firma = (secretoB64: string, carga: string) =>
  createHmac('sha256', Buffer.from(secretoB64, 'base64'))
    .update(carga)
    .digest('base64url');

export function firmarToken(secretoB64: string, carga: object): string {
  const c = Buffer.from(JSON.stringify(carga)).toString('base64url');
  return `${c}.${firma(secretoB64, c)}`;
}

/** La carga si la firma es válida; null si el token está alterado, sin firma o mal formado. */
export function verificarToken(secretoB64: string, token: string): unknown {
  const partes = token.split('.');
  if (partes.length !== 2 || !partes[0] || !partes[1]) return null;
  const esperada = Buffer.from(firma(secretoB64, partes[0]));
  const recibida = Buffer.from(partes[1]);
  if (
    esperada.length !== recibida.length ||
    !timingSafeEqual(esperada, recibida)
  )
    return null;
  try {
    return JSON.parse(
      Buffer.from(partes[0], 'base64url').toString('utf8'),
    ) as unknown;
  } catch {
    return null;
  }
}
