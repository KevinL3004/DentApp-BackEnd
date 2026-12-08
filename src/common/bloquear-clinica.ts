import { Prisma } from '../generated/prisma/client';

/**
 * Candado de escritura de la clínica (H-07). Primera sentencia de toda transacción que escribe
 * datos sincronizables o usuarios. Orden global de candados: clinicas → sync_contador → resto.
 * También fija los tiempos máximos de la transacción (H-06).
 */
export async function bloquearClinica(
  tx: Prisma.TransactionClient,
  clinicaId: string,
): Promise<void> {
  await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;
  await tx.$executeRaw`SET LOCAL statement_timeout = '5s'`;
  await tx.$queryRaw`SELECT id FROM clinicas WHERE id = ${clinicaId}::uuid FOR NO KEY UPDATE`;
  await tx.$queryRaw`SELECT valor FROM sync_contador WHERE "clinicaId" = ${clinicaId}::uuid FOR NO KEY UPDATE`;
}

/** Código SQLSTATE de un error de Prisma con el adaptador pg (o undefined). */
export function codigoPg(e: unknown): string | undefined {
  const err = e as {
    code?: string;
    cause?: { code?: string; originalCode?: string };
    meta?: {
      code?: string;
      driverAdapterError?: { cause?: { originalCode?: string; code?: string } };
    };
  };
  return (
    err?.meta?.driverAdapterError?.cause?.originalCode ??
    err?.meta?.code ??
    err?.cause?.originalCode ??
    err?.cause?.code ??
    err?.code
  );
}

export function nombreRestriccion(e: unknown): string {
  return JSON.stringify(e, Object.getOwnPropertyNames(e as object));
}
