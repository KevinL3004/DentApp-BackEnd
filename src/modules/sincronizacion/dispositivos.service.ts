import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import type { UsuarioAutenticado } from '../auth/auth.tipos';
import { errorAgenda } from '../agenda/errores';

export const MAX_DISPOSITIVOS_POR_USUARIO = 10;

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

  /** Un usuario no registra más de 10 dispositivos (B-4). */
  async exigirCupo(actor: UsuarioAutenticado, dispositivoId: string) {
    if (await this.leer(actor, dispositivoId)) return;
    const n = await this.prisma.dispositivoSync.count({
      where: { clinicaId: actor.clinicaId, usuarioId: actor.id },
    });
    if (n >= MAX_DISPOSITIVOS_POR_USUARIO) {
      throw errorAgenda(
        422,
        'DEMASIADOS_DISPOSITIVOS',
        'Demasiados dispositivos registrados para este usuario',
      );
    }
  }

  /** Registra el contacto; el cursor solo avanza (misma época) o se reemplaza (época nueva). */
  async registrarContacto(
    actor: UsuarioAutenticado,
    dispositivoId: string,
    cursor?: string,
  ) {
    await this.exigirCupo(actor, dispositivoId);
    const ahora = new Date();
    const previo = await this.leer(actor, dispositivoId);
    const nuevo = partesCursor(cursor);
    const viejo = partesCursor(previo?.ultimoCursorPull);
    const avanza =
      nuevo &&
      (!viejo || viejo.epoca !== nuevo.epoca || nuevo.valor > viejo.valor);
    await this.prisma.dispositivoSync.upsert({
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
  }
}
