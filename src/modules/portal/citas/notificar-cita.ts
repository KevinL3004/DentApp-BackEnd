import type { Prisma } from '../../../generated/prisma/client';
import type { TipoNotificacionPaciente } from '../../../generated/prisma/enums';

type Tx = Pick<
  Prisma.TransactionClient,
  'enlacePortal' | 'notificacionPaciente'
>;

/**
 * Avisa a TODAS las cuentas con enlace vigente al paciente (titular y tutores) de un cambio en su
 * cita: solo tipo e ids, sin texto (RN-PP-08). Idempotente por `claveDedupe`, que incluye el enlace
 * y la versión de la cita. Se llama dentro de la transacción que produce el cambio.
 */
export async function notificarCitaAlPaciente(
  tx: Tx,
  p: {
    clinicaId: string;
    pacienteId: string;
    citaId: string;
    tipo: TipoNotificacionPaciente;
    version: number;
  },
): Promise<void> {
  const enlaces = await tx.enlacePortal.findMany({
    where: {
      clinicaId: p.clinicaId,
      pacienteId: p.pacienteId,
      revocadoEn: null,
      borradoEn: null,
    },
    select: { id: true, cuentaPacienteId: true },
  });
  if (enlaces.length === 0) return;
  await tx.notificacionPaciente.createMany({
    data: enlaces.map((e) => ({
      cuentaPacienteId: e.cuentaPacienteId,
      clinicaId: p.clinicaId,
      enlaceId: e.id,
      citaId: p.citaId,
      tipo: p.tipo,
      claveDedupe: `${p.tipo}:${p.citaId}:${p.version}:${e.id}`.slice(0, 120),
    })),
    skipDuplicates: true,
  });
}
