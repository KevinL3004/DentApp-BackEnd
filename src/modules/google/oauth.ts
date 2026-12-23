import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import { firmarToken, verificarToken } from '../../common/token-firmado';

export const COOKIE_GOAUTH = 'dentapp_goauth';
export const RUTA_COOKIE_GOAUTH = '/api/v1/agenda/google/callback';
export const VIGENCIA_ESTADO_MS = 10 * 60_000;
/** Solo lectura: listar calendarios y leer eventos. No hay escritura en Google. */
export const SCOPES_GOOGLE = [
  'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
  'https://www.googleapis.com/auth/calendar.events.readonly',
] as const;

/** Secreto del state y del verificador PKCE, derivado de la llave de tokens (no hay una variable más). */
export const secretoEstado = (llaveTokenB64: string): string =>
  createHmac('sha256', Buffer.from(llaveTokenB64, 'base64'))
    .update('google-state')
    .digest('base64');

export interface CargaEstado {
  u: string; // usuario
  s: string; // sesión
  c: string; // clínica
  n: string; // nonce (también va en la cookie)
  exp: number;
}

/** PKCE sin tabla: el verificador se deriva por HMAC del nonce y nunca sale del servidor. */
export const verificadorDe = (secreto: string, nonce: string): string =>
  createHmac('sha256', Buffer.from(secreto, 'base64'))
    .update(`pkce:${nonce}`)
    .digest('base64url');
export const desafioDe = (verificador: string): string =>
  createHash('sha256').update(verificador).digest('base64url');

export function crearEstado(
  secreto: string,
  p: { u: string; s: string; c: string },
  ahora = Date.now(),
) {
  const n = randomBytes(32).toString('base64url');
  const carga: CargaEstado = { ...p, n, exp: ahora + VIGENCIA_ESTADO_MS };
  const verificador = verificadorDe(secreto, n);
  return {
    state: firmarToken(secreto, carga),
    nonce: n,
    desafio: desafioDe(verificador),
  };
}

/** La carga si el state está firmado, no caducó y su nonce coincide con el de la cookie; si no, null. */
export function leerEstado(
  secreto: string,
  state: string,
  nonceCookie: string | undefined,
  ahora = Date.now(),
): CargaEstado | null {
  const c = verificarToken(secreto, state) as Partial<CargaEstado> | null;
  if (
    !c ||
    typeof c.u !== 'string' ||
    typeof c.s !== 'string' ||
    typeof c.c !== 'string' ||
    typeof c.n !== 'string' ||
    typeof c.exp !== 'number' ||
    ahora > c.exp
  ) {
    return null;
  }
  if (!nonceCookie) return null;
  const a = Buffer.from(c.n);
  const b = Buffer.from(nonceCookie);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  return c as CargaEstado;
}

export function urlAutorizacion(p: {
  clientId: string;
  redirectUri: string;
  state: string;
  desafio: string;
  loginHint?: string;
}): string {
  const q = new URLSearchParams({
    response_type: 'code',
    client_id: p.clientId,
    redirect_uri: p.redirectUri,
    scope: SCOPES_GOOGLE.join(' '),
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'false',
    state: p.state,
    code_challenge: p.desafio,
    code_challenge_method: 'S256',
  });
  if (p.loginHint) q.set('login_hint', p.loginHint);
  return `https://accounts.google.com/o/oauth2/v2/auth?${q}`;
}
