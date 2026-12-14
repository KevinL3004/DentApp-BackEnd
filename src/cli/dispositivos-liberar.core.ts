import { AuditoriaService } from '../modules/auditoria/auditoria.service';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Libera cupo de dispositivos de sincronización de un usuario (todos, o uno). Devuelve cuántos
 * borró. La auditoría lleva solo el origen (CLI) y la cantidad, nunca identificadores del dispositivo.
 */
export async function liberarDispositivos(
  prisma: Pick<PrismaService, '$transaction'>,
  auditoria: Pick<AuditoriaService, 'registrar'>,
  usuarioId: string,
  dispositivoId?: string,
): Promise<number> {
  return prisma.$transaction(async (tx) => {
    const u = await tx.usuario.findUnique({
      where: { id: usuarioId },
      select: { clinicaId: true },
    });
    if (!u) return 0;
    const r = await tx.dispositivoSync.deleteMany({
      where: {
        clinicaId: u.clinicaId,
        usuarioId,
        ...(dispositivoId ? { dispositivoId } : {}),
      },
    });
    if (r.count > 0) {
      await auditoria.registrar(
        {
          clinicaId: u.clinicaId,
          usuarioId: null,
          accion: 'SYNC_DISPOSITIVO_LIBERADO',
          entidad: 'DispositivoSync',
          entidadId: usuarioId,
          cambio: { origen: 'CLI', cantidad: r.count },
        },
        tx,
      );
    }
    return r.count;
  });
}
