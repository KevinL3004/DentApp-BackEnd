import { Prisma } from '../../generated/prisma/client';

const TIPOS_ANTICIPO = ['ANTICIPO', 'RESERVA'] as const;

/**
 * Los ANTICIPO/RESERVA de la cita con pagos vigentes pasan a contar como crédito (abono): al ATENDER la
 * cita o cuando la CLÍNICA la cancela con el anticipo pagado. Idempotente. Devuelve los ids de los cargos
 * tocados (el llamador audita `CARGO_APLICADO_COMO_ABONO`). Solo cargos PENDIENTE/PAGADO: RETENIDO nunca.
 * Llamar dentro de la transacción del comando (ya con `bloquearClinica`).
 */
export async function marcarAplicadoComoAbono(
  tx: Prisma.TransactionClient,
  clinicaId: string,
  citaId: string,
  ahora: Date,
): Promise<string[]> {
  const cargos = await tx.cargo.findMany({
    where: {
      clinicaId,
      citaId,
      tipo: { in: [...TIPOS_ANTICIPO] },
      estado: { in: ['PENDIENTE', 'PAGADO'] },
      aplicadoComoAbonoEn: null,
      borradoEn: null,
      pagos: { some: { anuladoEn: null, borradoEn: null } },
    },
    select: { id: true },
  });
  if (cargos.length === 0) return [];
  const ids = cargos.map((c) => c.id);
  await tx.cargo.updateMany({
    where: { id: { in: ids }, clinicaId, aplicadoComoAbonoEn: null },
    data: { aplicadoComoAbonoEn: ahora, version: { increment: 1 } },
  });
  return ids;
}

/** Revierte `marcarAplicadoComoAbono` (p. ej. `corregir-estado` saca la cita de ATENDIDA). Idempotente; devuelve los ids tocados. */
export async function limpiarAplicadoComoAbono(
  tx: Prisma.TransactionClient,
  clinicaId: string,
  citaId: string,
): Promise<string[]> {
  const cargos = await tx.cargo.findMany({
    where: {
      clinicaId,
      citaId,
      tipo: { in: [...TIPOS_ANTICIPO] },
      aplicadoComoAbonoEn: { not: null },
      borradoEn: null,
    },
    select: { id: true },
  });
  if (cargos.length === 0) return [];
  const ids = cargos.map((c) => c.id);
  await tx.cargo.updateMany({
    where: { id: { in: ids }, clinicaId },
    data: { aplicadoComoAbonoEn: null, version: { increment: 1 } },
  });
  return ids;
}
