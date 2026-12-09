import { errorApi } from './error-api';

const REGEX_MONTO = /^\d{1,8}(\.\d{2})?$/;

/** "200.00" o "200" → centavos enteros; cualquier otra cosa → 422 MONTO_INVALIDO. Nunca float. */
export function montoACentavos(
  texto: unknown,
  maximoCentavos?: number,
): number {
  if (typeof texto !== 'string' || !REGEX_MONTO.test(texto)) {
    throw errorApi(422, 'MONTO_INVALIDO', 'Monto no válido');
  }
  const [enteros, decimales = '00'] = texto.split('.');
  const centavos = Number(enteros) * 100 + Number(decimales);
  if (maximoCentavos !== undefined && centavos > maximoCentavos) {
    throw errorApi(422, 'MONTO_INVALIDO', 'Monto no válido');
  }
  return centavos;
}

export function centavosATexto(centavos: number): string {
  const signo = centavos < 0 ? '-' : '';
  const abs = Math.abs(centavos);
  return `${signo}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

/** Decimal de Prisma (o string) → centavos. */
export function decimalACentavos(valor: { toString(): string }): number {
  const [e, d = ''] = valor.toString().split('.');
  const neg = e.startsWith('-');
  const c = Math.abs(Number(e)) * 100 + Number(d.padEnd(2, '0').slice(0, 2));
  return neg ? -c : c;
}

export const decimalATexto = (v: { toString(): string }) =>
  centavosATexto(decimalACentavos(v));
