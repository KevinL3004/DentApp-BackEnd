import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  bloquearClinica,
  codigoPg,
  nombreRestriccion,
} from '../../../common/bloquear-clinica';
import {
  centavosATexto,
  decimalATexto,
  montoACentavos,
} from '../../../common/dinero';
import { LimiteUsuarioService } from '../../../common/limite-usuario.service';
import type { Clinica } from '../../../generated/prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { conReintento } from '../../agenda/comando';
import { errorAgenda, versionDesactualizada } from '../../agenda/errores';
import type { UsuarioAutenticado } from '../../auth/auth.tipos';
import { AuditoriaService } from '../../auditoria/auditoria.service';
import type { ConfiguracionPortalDto } from './configuracion-portal.dto';

type Campos = Pick<
  Clinica,
  | 'portalActivo'
  | 'portalSlug'
  | 'portalMediosPago'
  | 'portalTelefono'
  | 'portalAnticipacionMinHoras'
> & { montoReserva: string };

const configuracionDto = (c: Clinica) => ({
  portalActivo: c.portalActivo,
  portalSlug: c.portalSlug,
  portalMediosPago: c.portalMediosPago,
  portalTelefono: c.portalTelefono,
  montoReserva: decimalATexto(c.montoReserva),
  portalAnticipacionMinHoras: c.portalAnticipacionMinHoras,
  version: c.version,
});

/**
 * Configuración del portal de la clínica (PP-43, solo DOCTOR y ENCARGADA). La clínica sale de la
 * sesión. Cambiar `montoReserva` no altera reservas ya generadas (cada cargo copia su monto, RN-AG-13).
 * Sin cambio de valor no hay escritura ni versión nueva. Auditado sin textos libres.
 */
@Injectable()
export class ConfiguracionPortalService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly auditoria: AuditoriaService,
    private readonly limite: LimiteUsuarioService,
  ) {}

  async obtener(clinicaId: string) {
    const c = await this.prisma.clinica.findUniqueOrThrow({
      where: { id: clinicaId },
    });
    return configuracionDto(c);
  }

  async guardar(
    actor: UsuarioAutenticado,
    dto: ConfiguracionPortalDto,
    ctx: { ip: string | null; userAgent: string | null },
  ) {
    this.limite.consumir('portal-configuracion', actor.id, 1, 10, 60_000);
    const maximo = this.config.getOrThrow<number>('PAGO_MONTO_MAXIMO') * 100;
    const nuevo: Campos = {
      portalActivo: dto.portalActivo,
      portalSlug: dto.portalSlug,
      portalMediosPago: dto.portalMediosPago,
      portalTelefono: dto.portalTelefono,
      montoReserva: centavosATexto(montoACentavos(dto.montoReserva, maximo)),
      portalAnticipacionMinHoras: dto.portalAnticipacionMinHoras,
    };
    try {
      return await conReintento(() =>
        this.prisma.$transaction(
          async (tx) => {
            await bloquearClinica(tx, actor.clinicaId);
            const c = await tx.clinica.findUniqueOrThrow({
              where: { id: actor.clinicaId },
            });
            if (c.version !== dto.versionEsperada) {
              throw versionDesactualizada(configuracionDto(c));
            }
            const actual: Campos = {
              ...configuracionDto(c),
              montoReserva: decimalATexto(c.montoReserva),
            };
            const campos = (Object.keys(nuevo) as (keyof Campos)[]).filter(
              (k) => nuevo[k] !== actual[k],
            );
            if (campos.length === 0) return configuracionDto(c);
            const n = await tx.clinica.update({
              where: { id: actor.clinicaId },
              data: { ...nuevo, version: { increment: 1 } },
            });
            await this.auditoria.registrar(
              {
                clinicaId: actor.clinicaId,
                usuarioId: actor.id,
                accion: 'PORTAL_CONFIGURACION_EDITADA',
                entidad: 'Clinica',
                entidadId: actor.clinicaId,
                // Sin textos libres (medios de pago): solo qué cambió y los valores estructurados.
                cambio: {
                  campos,
                  portalActivo: {
                    anterior: c.portalActivo,
                    nuevo: n.portalActivo,
                  },
                  montoReserva: {
                    anterior: actual.montoReserva,
                    nuevo: nuevo.montoReserva,
                  },
                  portalAnticipacionMinHoras: {
                    anterior: c.portalAnticipacionMinHoras,
                    nuevo: n.portalAnticipacionMinHoras,
                  },
                },
                ip: ctx.ip,
                cliente: actor.cliente,
                userAgent: ctx.userAgent,
              },
              tx,
            );
            return configuracionDto(n);
          },
          { maxWait: 5_000, timeout: 20_000 },
        ),
      );
    } catch (e) {
      if (
        (codigoPg(e) === '23505' ||
          (e as { code?: string })?.code === 'P2002') &&
        nombreRestriccion(e).includes('portalSlug')
      ) {
        throw errorAgenda(409, 'SLUG_EN_USO', 'Ese enlace ya está en uso');
      }
      throw e;
    }
  }
}
