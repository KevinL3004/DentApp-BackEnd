/** Argumento (por defecto el primero) de una llamada concreta a un mock, con tipo explícito. */
export function argLlamada<T>(mock: jest.Mock, llamada = 0, arg = 0): T {
  const llamadas = mock.mock.calls as unknown[][];
  return llamadas[llamada][arg] as T;
}

/** `expect.objectContaining` devuelve `any`; este envoltorio conserva el tipo. */
export function contiene<T extends object>(parcial: T): T {
  return expect.objectContaining(parcial) as T;
}

/** `expect.any(Number)` con tipo `number`. */
export const cualquierNumero = (): number => expect.any(Number) as number;

/** Estado HTTP con el que falla `fn`, o null si no lanza. */
export function estadoDeError(fn: () => unknown): number | null {
  try {
    fn();
    return null;
  } catch (e) {
    return (e as { status?: number }).status ?? null;
  }
}
