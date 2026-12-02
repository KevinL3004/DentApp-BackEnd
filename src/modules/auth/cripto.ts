import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  randomInt,
} from 'node:crypto';

const VERSION = 'v1';
const ALFABETO_CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
/** Sin caracteres ambiguos (0/O, 1/l/I) para que se pueda dictar o copiar sin errores. */
const ALFABETO_TEMPORAL =
  'ABCDEFGHJKMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';

function claveDe(base64: string): Buffer {
  const clave = Buffer.from(base64, 'base64');
  if (clave.length !== 32) throw new Error('Clave de cifrado inválida');
  return clave;
}

/**
 * Cifra con AES-256-GCM. `aad` (el id del usuario) ata el texto cifrado a su dueño:
 * copiarlo a otra fila no permite descifrarlo. Formato `v1.<iv>.<tag>.<ct>` en base64url;
 * el prefijo permite rotar la clave más adelante.
 */
export function cifrarSecreto(
  claveBase64: string,
  aad: string,
  textoPlano: string,
): string {
  const iv = randomBytes(12);
  const cifrador = createCipheriv('aes-256-gcm', claveDe(claveBase64), iv);
  cifrador.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([
    cifrador.update(textoPlano, 'utf8'),
    cifrador.final(),
  ]);
  return [
    VERSION,
    iv.toString('base64url'),
    cifrador.getAuthTag().toString('base64url'),
    ct.toString('base64url'),
  ].join('.');
}

/** Descifra o lanza error (fail secure): nunca devuelve datos si algo no cuadra. */
export function descifrarSecreto(
  claveBase64: string,
  aad: string,
  token: string,
): string {
  const partes = token.split('.');
  if (partes.length !== 4 || partes[0] !== VERSION) {
    throw new Error('Formato de secreto cifrado inválido');
  }
  const [, iv, tag, ct] = partes;
  const descifrador = createDecipheriv(
    'aes-256-gcm',
    claveDe(claveBase64),
    Buffer.from(iv, 'base64url'),
  );
  descifrador.setAAD(Buffer.from(aad));
  descifrador.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([
    descifrador.update(Buffer.from(ct, 'base64url')),
    descifrador.final(),
  ]).toString('utf8');
}

export function sha256Hex(texto: string): string {
  return createHash('sha256').update(texto).digest('hex');
}

/** Token opaco de 32 bytes (refresh token). Solo se guarda su SHA-256. */
export function generarTokenOpaco(): string {
  return randomBytes(32).toString('base64url');
}

export function normalizarCodigoRecuperacion(codigo: string): string {
  return codigo.replace(/[\s-]/g, '').toUpperCase();
}

/** 10 bytes (80 bits) → 16 caracteres Crockford base32 con formato XXXX-XXXX-XXXX-XXXX. */
function codigoRecuperacion(): string {
  const bytes = randomBytes(10);
  let bits = 0n;
  for (const b of bytes) bits = (bits << 8n) | BigInt(b);
  let texto = '';
  for (let i = 15; i >= 0; i--) {
    texto += ALFABETO_CROCKFORD[Number((bits >> BigInt(i * 5)) & 31n)];
  }
  return texto.match(/.{4}/g)!.join('-');
}

export function generarCodigosRecuperacion(cantidad = 10): {
  visibles: string[];
  hashes: string[];
} {
  const visibles = Array.from({ length: cantidad }, codigoRecuperacion);
  return {
    visibles,
    hashes: visibles.map((c) => sha256Hex(normalizarCodigoRecuperacion(c))),
  };
}

/** Contraseña temporal de 16 caracteres con `randomInt` (CSPRNG, sin sesgo). */
export function generarPasswordTemporal(): string {
  return Array.from(
    { length: 16 },
    () => ALFABETO_TEMPORAL[randomInt(ALFABETO_TEMPORAL.length)],
  ).join('');
}
