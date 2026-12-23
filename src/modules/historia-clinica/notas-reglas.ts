import { Rol, VisibilidadNota } from '../../generated/prisma/enums';

/** Piezas FDI válidas: permanentes 11-48 y temporales 51-85. */
const FDI = new Set([
  11, 12, 13, 14, 15, 16, 17, 18, 21, 22, 23, 24, 25, 26, 27, 28, 31, 32, 33,
  34, 35, 36, 37, 38, 41, 42, 43, 44, 45, 46, 47, 48, 51, 52, 53, 54, 55, 61,
  62, 63, 64, 65, 71, 72, 73, 74, 75, 81, 82, 83, 84, 85,
]);

export const piezaFdiValida = (n: number) => FDI.has(n);

/** Quita repetidas y ordena; devuelve null si alguna no es FDI o hay más de 32. */
export function normalizarPiezas(
  piezas: number[] | undefined,
): number[] | null {
  const unicas = [...new Set(piezas ?? [])].sort((a, b) => a - b);
  if (unicas.length > 32 || !unicas.every(piezaFdiValida)) return null;
  return unicas;
}

export const HORAS_EDICION = 24;
export const editableHasta = (creadoEn: Date) =>
  new Date(creadoEn.getTime() + HORAS_EDICION * 3_600_000);

/** El texto de la nota solo se edita hasta `editableHasta`; después solo adendas (PE-13). */
export const textoEditable = (ahora: Date, hasta: Date) => ahora <= hasta;

/** Visibilidades que un rol del personal puede leer (PE-15): la API no devuelve SOLO_DOCTORES a los demás. */
export function visibilidadesLegibles(rol: Rol): VisibilidadNota[] {
  return rol === Rol.DOCTOR
    ? ['EQUIPO', 'SOLO_DOCTORES', 'COMPARTIDA']
    : ['EQUIPO', 'COMPARTIDA'];
}

/** Cursor opaco de la lista de notas (orden fecha desc, creadoEn desc, id desc). */
export interface CursorNotas {
  f: string;
  c: string;
  i: string;
}
export const codificarCursor = (c: CursorNotas) =>
  Buffer.from(JSON.stringify(c)).toString('base64url');

export function decodificarCursor(texto: string): CursorNotas | null {
  try {
    const c = JSON.parse(
      Buffer.from(texto, 'base64url').toString('utf8'),
    ) as Partial<CursorNotas>;
    if (
      typeof c.f === 'string' &&
      /^\d{4}-\d{2}-\d{2}$/.test(c.f) &&
      typeof c.c === 'string' &&
      !Number.isNaN(Date.parse(c.c)) &&
      typeof c.i === 'string' &&
      /^[0-9a-f-]{36}$/i.test(c.i)
    ) {
      return { f: c.f, c: c.c, i: c.i };
    }
  } catch {
    /* cursor mal formado */
  }
  return null;
}
