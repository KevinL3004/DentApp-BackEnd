import type { Prisma } from '../../generated/prisma/client';

/** Tiempos de las transacciones de Google (con la máquina o el pool cargados, los de por defecto no bastan). */
export const OPCIONES_TX = { maxWait: 10_000, timeout: 30_000 } as const;

/** Se lanza dentro de una transacción para deshacerla sin que cuente como fallo (la situación cambió). */
export class SinEfecto extends Error {}

/**
 * Candado de la conexión de la clínica. ORDEN ÚNICO de candados en Google: conexión → clínica
 * (`bloquearClinica`) → importación. Devuelve el id de la conexión, o null si ya no existe.
 */
export async function bloquearConexion(
  tx: Prisma.TransactionClient,
  clinicaId: string,
): Promise<string | null> {
  const filas = await tx.$queryRaw<
    { id: string }[]
  >`SELECT id FROM google_conexiones WHERE "clinicaId" = ${clinicaId}::uuid FOR UPDATE`;
  return filas[0]?.id ?? null;
}

/**
 * «Disponible de inmediato» para `proximoIntento`. Se compara con `now()` de la BD: usar la hora de la
 * aplicación dejaría la tarea en espera si los relojes difieren unos segundos.
 */
export const INMEDIATO = new Date(0);
