import { createHash } from 'node:crypto';

/** JSON canónico: claves ordenadas recursivamente, sin espacios, sin claves indefinidas. */
export function canonico(valor: unknown): string {
  if (Array.isArray(valor))
    return `[${valor.map((v) => canonico(v ?? null)).join(',')}]`;
  if (valor !== null && typeof valor === 'object') {
    const o = valor as Record<string, unknown>;
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonico(o[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(valor);
}

export interface SobreOperacion {
  tipo: string;
  entidadId: string;
  versionEsperada?: number | null;
  realizadaEn?: string | null;
  sinRed?: boolean | null;
  cursorBase?: string | null;
  datos: Record<string, unknown>;
}

export function hashOperacion(op: SobreOperacion): string {
  const sobre = {
    tipo: op.tipo,
    entidadId: op.entidadId,
    versionEsperada: op.versionEsperada ?? null,
    realizadaEn: op.realizadaEn ?? null,
    sinRed: op.sinRed ?? false,
    cursorBase: op.cursorBase ?? null,
    datos: op.datos,
  };
  return createHash('sha256').update(canonico(sobre), 'utf8').digest('hex');
}
