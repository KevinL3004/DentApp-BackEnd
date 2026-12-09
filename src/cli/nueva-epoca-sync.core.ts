import { AuditoriaService } from '../modules/auditoria/auditoria.service';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Renueva la época del cursor de sincronización (I-3). Obligatorio tras restaurar un respaldo:
 * los teléfonos con un cursor anterior reciben 409 `CURSOR_INVALIDO` y hacen la carga inicial.
 * Devuelve cuántas clínicas se tocaron. Auditado con origen CLI (sin datos personales).
 */
export async function renovarEpoca(
  prisma: Pick<PrismaService, '$transaction'>,
  auditoria: Pick<AuditoriaService, 'registrar'>,
  clinicaId?: string,
): Promise<number> {
  return prisma.$transaction(async (tx) => {
    const filas = await tx.$queryRaw<{ clinicaId: string }[]>`
      UPDATE sync_contador SET epoca = gen_random_uuid(), "actualizadoEn" = now()
      WHERE (${clinicaId ?? null}::uuid IS NULL OR "clinicaId" = ${clinicaId ?? null}::uuid)
      RETURNING "clinicaId"`;
    for (const f of filas) {
      await auditoria.registrar(
        {
          clinicaId: f.clinicaId,
          usuarioId: null,
          accion: 'SYNC_EPOCA_RENOVADA',
          entidad: 'Sync',
          cambio: { origen: 'CLI' },
        },
        tx,
      );
    }
    return filas.length;
  });
}
