import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import type { AccionAuditoria } from '../auditoria/acciones';
import { AuditoriaService } from '../auditoria/auditoria.service';
import type { UsuarioAutenticado } from '../auth/auth.tipos';
import type { MetaComando } from './comando';

/**
 * Auditoría de agenda dentro de la misma transacción del cambio. `cambio` lleva solo ids,
 * estados, montos y banderas: nunca textos libres ni nombres (AG-92).
 */
@Injectable()
export class AuditarAgenda {
  constructor(private readonly auditoria: AuditoriaService) {}

  registrar(
    tx: Prisma.TransactionClient,
    actor: UsuarioAutenticado,
    meta: Pick<MetaComando, 'ip' | 'userAgent' | 'cliente' | 'esSync'> &
      Partial<MetaComando>,
    accion: AccionAuditoria,
    entidad: string,
    entidadId: string,
    cambio: Record<string, unknown> = {},
  ) {
    return this.auditoria.registrar(
      {
        clinicaId: actor.clinicaId,
        usuarioId: actor.id,
        accion,
        entidad,
        entidadId,
        cambio: meta.esSync
          ? {
              ...cambio,
              ...(meta.opId ? { opId: meta.opId } : {}),
              sinRed: meta.sinRed ?? false,
            }
          : cambio,
        ip: meta.ip,
        cliente: meta.cliente,
        userAgent: meta.userAgent,
      },
      tx,
    );
  }
}
