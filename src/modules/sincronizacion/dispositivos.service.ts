import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import type { UsuarioAutenticado } from '../auth/auth.tipos';
import { errorAgenda } from '../agenda/errores';

export const MAX_DISPOSITIVOS_POR_USUARIO = 10;
/** Un dispositivo sin contacto en este plazo deja de contar para el cupo. */
const EXPIRACION_MS = 90 * 86_400_000;
const cupoAgotado = () =>
  errorAgenda(
    422,
    'DEMASIADOS_DISPOSITIVOS',
    'Demasiados dispositivos registrados para este usuario',
  );

/** `<época>:<valor>` → partes (null si no tiene la forma). */
export function partesCursor(c: string | null | undefined) {
  const m = /^([0-9a-fA-F-]{36}):(\d{1,10})$/.exec(c ?? '');
  return m ? { epoca: m[1].toLowerCase(), valor: Number(m[2]) } : null;
}

/**
 * Estado de sincronización por dispositivo: último contacto y último cursor que el servidor
 * entregó en un pull. Es lo único que el servidor cree sobre lo que el teléfono conoce (M-1).
 */
@Injectable()
export class DispositivosService {
  constructor(private readonly prisma: PrismaService) {}

  private clave(actor: UsuarioAutenticado, dispositivoId: string) {
    return {
      clinicaId_usuarioId_dispositivoId: {
        clinicaId: actor.clinicaId,
        usuarioId: actor.id,
        dispositivoId,
      },
    };
  }

  leer(actor: UsuarioAutenticado, dispositivoId: string) {
    return this.prisma.dispositivoSync.findUnique({
      where: this.clave(actor, dispositivoId),
    });
  }

  /** Dispositivos del usuario con contacto en los últimos 90 días (los demás no cuentan para el cupo). */
  private activos(
    db: Pick<PrismaService, 'dispositivoSync'>,
    actor: UsuarioAutenticado,
  ) {
    return db.dispositivoSync.count({
      where: {
        clinicaId: actor.clinicaId,
        usuarioId: actor.id,
        ultimoContactoEn: { gte: new Date(Date.now() - EXPIRACION_MS) },
      },
    });
  }

  /** ¿Ocupa un cupo nuevo? Un dispositivo desconocido o vencido (sin contacto en 90 días) sí. */
  private ocupaCupoNuevo(previo: { ultimoContactoEn: Date } | null) {
    return (
      !previo || previo.ultimoContactoEn.getTime() < Date.now() - EXPIRACION_MS
    );
  }

  /** Comprobación temprana (sin candado) del tope de dispositivos (B-4); la definitiva es atómica. */
  async exigirCupo(actor: UsuarioAutenticado, dispositivoId: string) {
    if (!this.ocupaCupoNuevo(await this.leer(actor, dispositivoId))) return;
    if (
      (await this.activos(this.prisma, actor)) >= MAX_DISPOSITIVOS_POR_USUARIO
    ) {
      throw cupoAgotado();
    }
  }

  /**
   * Registra el contacto; el cursor solo avanza (misma época) o se reemplaza (época nueva). El cupo
   * se comprueba y se ocupa dentro de una transacción con un candado asesor por usuario, así que
   * peticiones simultáneas no pueden superar el tope.
   */
  async registrarContacto(
    actor: UsuarioAutenticado,
    dispositivoId: string,
    cursor?: string,
  ) {
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`dispositivos:${actor.id}`}, 0))`;
      const previo = await tx.dispositivoSync.findUnique({
        where: this.clave(actor, dispositivoId),
      });
      if (
        this.ocupaCupoNuevo(previo) &&
        (await this.activos(tx, actor)) >= MAX_DISPOSITIVOS_POR_USUARIO
      ) {
        throw cupoAgotado();
      }
      const nuevo = partesCursor(cursor);
      const viejo = partesCursor(previo?.ultimoCursorPull);
      const avanza =
        nuevo &&
        (!viejo || viejo.epoca !== nuevo.epoca || nuevo.valor > viejo.valor);
      const ahora = new Date();
      await tx.dispositivoSync.upsert({
        where: this.clave(actor, dispositivoId),
        create: {
          clinicaId: actor.clinicaId,
          usuarioId: actor.id,
          dispositivoId,
          ultimoContactoEn: ahora,
          ultimoCursorPull: avanza ? cursor : null,
        },
        update: {
          ultimoContactoEn: ahora,
          ...(avanza ? { ultimoCursorPull: cursor } : {}),
        },
      });
    });
  }
}
