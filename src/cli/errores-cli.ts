/** Error de uso del comando (argumentos): su mensaje es nuestro y se muestra tal cual. */
export class UsoError extends Error {}

/**
 * Texto que imprime un CLI ante un error. Los errores de uso muestran su mensaje; cualquier otro
 * solo clase y código, nunca `message` (los errores de Prisma pueden incluir valores de la consulta).
 */
export function mensajeDeError(e: unknown): string {
  if (e instanceof UsoError) return e.message;
  const clase =
    (e as { constructor?: { name?: string } } | null)?.constructor?.name ??
    'desconocido';
  const codigo = (e as { code?: unknown } | null)?.code;
  return `Error al ejecutar el comando (${clase}${typeof codigo === 'string' ? ` ${codigo}` : ''}). Revisa los registros del servidor.`;
}
