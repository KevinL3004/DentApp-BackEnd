/** Minúsculas, sin tildes y con espacios colapsados (búsqueda y detección de duplicados). */
export function normalizar(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** Escapa `%`, `_` y `\` para un patrón LIKE con ESCAPE '\'. */
export const escaparLike = (t: string) => t.replace(/[\\%_]/g, (c) => `\\${c}`);
