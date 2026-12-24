import { Injectable } from '@nestjs/common';
import { TipoNotificacionPaciente } from '../../../generated/prisma/enums';
import { truncarIp } from '../../../common/identificadores';
import { PrismaService } from '../../../prisma/prisma.service';
import type { AccionAuditoria } from '../../auditoria/acciones';
import { AuditoriaService } from '../../auditoria/auditoria.service';

type Tx = Pick<
  PrismaService,
  'notificacionPaciente' | 'enlacePortal' | 'auditoria'
>;

/** Utilidades compartidas del portal: notificaciones de cuenta y avisos al personal vía bitácora. */
@Injectable()
export class PortalComunService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditoria: AuditoriaService,
  ) {}

  /** Idempotente por `claveDedupe`. Sin texto: solo tipo e ids (RN-PP-06). */
  async notificar(
    tx: Pick<Tx, 'notificacionPaciente'>,
    datos: {
      cuentaId: string;
      tipo: TipoNotificacionPaciente;
      claveDedupe: string;
      clinicaId?: string | null;
      enlaceId?: string | null;
      sesionPortalId?: string | null;
    },
  ): Promise<void> {
    await tx.notificacionPaciente.createMany({
      data: [
        {
          cuentaPacienteId: datos.cuentaId,
          tipo: datos.tipo,
          claveDedupe: datos.claveDedupe.slice(0, 120),
          clinicaId: datos.clinicaId ?? null,
          enlaceId: datos.enlaceId ?? null,
          sesionPortalId: datos.sesionPortalId ?? null,
        },
      ],
      skipDuplicates: true,
    });
  }

  /** Clínicas donde la cuenta tiene (o tuvo suspendido) un enlace: a ellas se avisa de cambios. */
  async clinicasEnlazadas(
    tx: Pick<Tx, 'enlacePortal'>,
    cuentaId: string,
  ): Promise<string[]> {
    const filas = await tx.enlacePortal.findMany({
      where: {
        cuentaPacienteId: cuentaId,
        borradoEn: null,
        OR: [
          { revocadoEn: null },
          { revocadoMotivo: 'SUSPENDIDO_RESTABLECIMIENTO' },
        ],
      },
      select: { clinicaId: true },
      distinct: ['clinicaId'],
    });
    return filas.map((f) => f.clinicaId);
  }

  /**
   * Un evento por clínica enlazada (sin identificadores en `cambio`): es lo que el personal ve en
   * `/avisos` (cambios de credenciales, M8).
   */
  async auditarEnClinicas(
    tx: Pick<Tx, 'enlacePortal' | 'auditoria'>,
    cuentaId: string,
    accion: AccionAuditoria,
    cambio: Record<string, unknown>,
    ctx: { ip?: string | null; cliente?: 'WEB' | 'MOVIL' | null },
  ): Promise<void> {
    for (const clinicaId of await this.clinicasEnlazadas(tx, cuentaId)) {
      await this.auditoria.registrar(
        {
          clinicaId,
          cuentaPacienteId: cuentaId,
          accion,
          entidad: 'CuentaPaciente',
          entidadId: cuentaId,
          cambio,
          ip: truncarIp(ctx.ip),
          cliente: ctx.cliente ?? null,
        },
        tx,
      );
    }
  }
}
