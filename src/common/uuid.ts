import { createHash } from 'node:crypto';

const REGEX_UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const esUuidV4 = (v: unknown): v is string =>
  typeof v === 'string' && REGEX_UUID_V4.test(v);

/** UUID v5 (RFC 4122) con SHA-1: namespace = bytes del UUID dado. */
export function uuidv5(namespace: string, nombre: string): string {
  const ns = Buffer.from(namespace.replace(/-/g, ''), 'hex');
  const h = createHash('sha1')
    .update(ns)
    .update(Buffer.from(nombre, 'utf8'))
    .digest();
  const b = Buffer.from(h.subarray(0, 16));
  b[6] = (b[6] & 0x0f) | 0x50;
  b[8] = (b[8] & 0x3f) | 0x80;
  const x = b.toString('hex');
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}

/** Id del cargo que genera el comando con ese opId (contrato §9.5). */
export const cargoIdDeOp = (opId: string) => uuidv5(opId, 'cargo');
