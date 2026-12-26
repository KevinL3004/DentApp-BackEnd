import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { notificacionVisible } from './avisos-reglas';

/** Las más recientes; el portal sondea al abrir y cada 2 min (§4). */
const MAX = 100;

/**
 * Notificaciones del paciente (`/portal/notificaciones`). La cuenta sale de la sesión; nunca se aceptan
 * ids de cuenta, clínica o paciente del cliente. Lista blanca de campos y sin texto (RN-PP-08): el cliente
 * compone el mensaje con ids y datos que ya puede ver.
 */
@Injectable()
export class NotificacionesPortalService {
  constructor(private readonly prisma: PrismaService) {}

  async listar(cuentaId: string, ahora = Date.now()) {
    const filas = await this.prisma.notificacionPaciente.findMany({
      where: { cuentaPacienteId: cuentaId },
      select: {
        id: true,
        tipo: true,
        clinicaId: true,
        enlaceId: true,
        citaId: true,
        sesionPortalId: true,
        creadoEn: true,
        leidaEn: true,
        enlace: {
          select: {
            relacion: true,
            revocadoEn: true,
            borradoEn: true,
            paciente: {
              select: {
                fechaNacimiento: true,
                borradoEn: true,
                clinica: { select: { portalActivo: true, zonaHoraria: true } },
              },
            },
          },
        },
      },
      orderBy: [{ creadoEn: 'desc' }, { id: 'desc' }],
      take: MAX,
    });
    return filas
      .filter((n) => notificacionVisible(n.enlace, ahora))
      .map((n) => ({
        id: n.id,
        tipo: n.tipo,
        clinicaId: n.clinicaId,
        enlaceId: n.enlaceId,
        citaId: n.citaId,
        sesionPortalId: n.sesionPortalId,
        creadoEn: n.creadoEn,
        leidaEn: n.leidaEn,
      }));
  }

  /** Idempotente y sin oráculo: ids ajenos, inexistentes o ya leídos se ignoran en silencio (204). */
  async marcarLeidas(cuentaId: string, ids: string[], ahora = new Date()) {
    await this.prisma.notificacionPaciente.updateMany({
      where: { id: { in: ids }, cuentaPacienteId: cuentaId, leidaEn: null },
      data: { leidaEn: ahora },
    });
  }
}
