import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { Cliente } from '../../generated/prisma/enums';
import { errorApi } from '../../common/error-api';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { UsuarioAutenticado } from './auth.tipos';
import { generarTokenOpaco, sha256Hex } from './cripto';
import type { ContextoPeticion } from './sesiones.service';

/** Vigencia FIJA del dispositivo de confianza: el uso no la extiende (MFA cada 90 días). */
export const DIAS_CONFIANZA = 90;
/** Máximo de dispositivos de confianza activos por usuario: el 11.º revoca el más antiguo. */
export const MAX_DISPOSITIVOS_CONFIANZA = 10;
/** Token opaco de 32 bytes en base64url (`generarTokenOpaco`). */
export const FORMATO_TOKEN_CONFIANZA = /^[A-Za-z0-9_-]{43}$/;

const MS_DIA = 86_400_000;

type ClienteDispositivos = Pick<
  PrismaService,
  'dispositivoConfianza' | 'auditoria'
>;

/** "Chrome en Windows": suficiente para reconocer el equipo, sin versión ni datos de red. */
export function resumirUserAgent(ua?: string | null): string | null {
  if (!ua) return null;
  if (/^Dart\//.test(ua) || /dentapp/i.test(ua)) return 'App móvil';
  const navegador = /Edg\//.test(ua)
    ? 'Edge'
    : /OPR\//.test(ua)
      ? 'Opera'
      : /Firefox\//.test(ua)
        ? 'Firefox'
        : /Chrome\//.test(ua)
          ? 'Chrome'
          : /Safari\//.test(ua)
            ? 'Safari'
            : 'Navegador';
  const sistema = /iPhone|iPad|iPod/.test(ua)
    ? 'iOS'
    : /Android/.test(ua)
      ? 'Android'
      : /Windows/.test(ua)
        ? 'Windows'
        : /Mac OS X|Macintosh/.test(ua)
          ? 'macOS'
          : /Linux/.test(ua)
            ? 'Linux'
            : null;
  return sistema ? `${navegador} en ${sistema}` : navegador;
}

/**
 * Revoca todos los dispositivos de confianza activos del usuario (cambio o restablecimiento de
 * contraseña, contraseña temporal, MFA restablecido, desactivación). Se audita la cantidad, nunca
 * los tokens. Va en la transacción del llamador.
 */
export async function revocarDispositivosDeUsuario(
  cliente: ClienteDispositivos,
  auditoria: AuditoriaService,
  clinicaId: string,
  usuarioId: string,
  motivo: string,
): Promise<void> {
  const r = await cliente.dispositivoConfianza.updateMany({
    where: { clinicaId, usuarioId, revocadoEn: null },
    data: { revocadoEn: new Date(), motivoRevocacion: motivo },
  });
  if (r.count === 0) return;
  // En la bitácora no se escribe "PASSWORD…" (la prueba de inmutabilidad prohíbe esas cadenas en `cambio`).
  const causa = motivo.replace(/^PASSWORD/, 'CLAVE');
  await auditoria.registrar(
    {
      clinicaId,
      usuarioId,
      accion: 'DISPOSITIVO_CONFIANZA_REVOCADO',
      entidad: 'DispositivoConfianza',
      entidadId: null,
      cambio: { motivo: causa, cantidad: r.count },
    },
    cliente,
  );
}

@Injectable()
export class DispositivosConfianzaService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditoria: AuditoriaService,
  ) {}

  /**
   * Emite el token tras un MFA correcto. Reemplaza el del mismo dispositivo y, si el usuario ya
   * tiene el máximo, revoca los más antiguos. Solo se guarda el SHA-256 del token.
   */
  async crear(
    datos: {
      usuarioId: string;
      clinicaId: string;
      cliente: Cliente;
      dispositivoId: string;
      userAgent?: string | null;
      ip?: string | null;
    },
    tx: Prisma.TransactionClient,
  ): Promise<{ token: string; expiraEn: Date }> {
    const ahora = new Date();
    await tx.dispositivoConfianza.updateMany({
      where: {
        usuarioId: datos.usuarioId,
        dispositivoId: datos.dispositivoId,
        revocadoEn: null,
      },
      data: { revocadoEn: ahora, motivoRevocacion: 'REEMPLAZADO' },
    });
    const activos = await tx.dispositivoConfianza.findMany({
      where: {
        usuarioId: datos.usuarioId,
        revocadoEn: null,
        borradoEn: null,
        expiraEn: { gt: ahora },
      },
      orderBy: [{ creadoEn: 'asc' }, { id: 'asc' }],
      select: { id: true },
    });
    const sobran = activos.length - MAX_DISPOSITIVOS_CONFIANZA + 1;
    if (sobran > 0) {
      await tx.dispositivoConfianza.updateMany({
        where: {
          id: { in: activos.slice(0, sobran).map((d) => d.id) },
          revocadoEn: null,
        },
        data: { revocadoEn: ahora, motivoRevocacion: 'LIMITE' },
      });
    }
    const token = generarTokenOpaco();
    const expiraEn = new Date(ahora.getTime() + DIAS_CONFIANZA * MS_DIA);
    const creado = await tx.dispositivoConfianza.create({
      data: {
        clinicaId: datos.clinicaId,
        usuarioId: datos.usuarioId,
        tokenHash: sha256Hex(token),
        cliente: datos.cliente,
        dispositivoId: datos.dispositivoId,
        descripcion: resumirUserAgent(datos.userAgent),
        expiraEn,
      },
    });
    await this.auditoria.registrar(
      {
        clinicaId: datos.clinicaId,
        usuarioId: datos.usuarioId,
        accion: 'DISPOSITIVO_CONFIANZA_CREADO',
        entidad: 'DispositivoConfianza',
        entidadId: creado.id,
        cambio: { revocadosPorLimite: Math.max(sobran, 0) },
        ip: datos.ip,
        cliente: datos.cliente,
        userAgent: datos.userAgent,
      },
      tx,
    );
    return { token, expiraEn };
  }

  /**
   * ¿El token permite saltar el MFA? Debe coincidir el hash (búsqueda por índice único, sin
   * comparar secretos en la aplicación), el usuario, el tipo de cliente y el dispositivo, y no
   * estar revocado ni vencido. Solo actualiza `ultimoUsoEn`: la vigencia es fija.
   */
  async usar(
    token: string | undefined,
    condiciones: { usuarioId: string; cliente: Cliente; dispositivoId: string },
    ctx: ContextoPeticion,
  ): Promise<boolean> {
    if (!token || !FORMATO_TOKEN_CONFIANZA.test(token)) return false;
    const ahora = new Date();
    const where = {
      tokenHash: sha256Hex(token),
      usuarioId: condiciones.usuarioId,
      cliente: condiciones.cliente,
      dispositivoId: condiciones.dispositivoId,
      revocadoEn: null,
      borradoEn: null,
      expiraEn: { gt: ahora },
    };
    const dispositivo = await this.prisma.dispositivoConfianza.findFirst({
      where,
      select: { id: true, clinicaId: true },
    });
    if (!dispositivo) return false;
    // Uso y bitácora en la misma transacción: si la auditoría falla, el uso tampoco cuenta.
    return this.prisma.$transaction(async (tx) => {
      // Condicionado de nuevo: si otra petición lo revocó entre la lectura y la escritura, no vale.
      const r = await tx.dispositivoConfianza.updateMany({
        where: { id: dispositivo.id, ...where },
        data: { ultimoUsoEn: ahora },
      });
      if (r.count !== 1) return false;
      await this.auditoria.registrar(
        {
          clinicaId: dispositivo.clinicaId,
          usuarioId: condiciones.usuarioId,
          accion: 'DISPOSITIVO_CONFIANZA_USADO',
          entidad: 'DispositivoConfianza',
          entidadId: dispositivo.id,
          ip: ctx.ip,
          cliente: condiciones.cliente,
          userAgent: ctx.userAgent,
        },
        tx,
      );
      return true;
    });
  }

  /** Dispositivos activos del propio usuario; `actual` = el del dispositivo de esta sesión. */
  async listar(actor: UsuarioAutenticado) {
    const ahora = new Date();
    const [sesion, dispositivos] = await Promise.all([
      this.prisma.sesion.findUnique({
        where: { id: actor.sesionId },
        select: { dispositivoId: true },
      }),
      this.prisma.dispositivoConfianza.findMany({
        where: {
          clinicaId: actor.clinicaId,
          usuarioId: actor.id,
          revocadoEn: null,
          borradoEn: null,
          expiraEn: { gt: ahora },
        },
        orderBy: { creadoEn: 'desc' },
      }),
    ]);
    return dispositivos.map((d) => ({
      id: d.id,
      cliente: d.cliente,
      descripcion: d.descripcion,
      creadoEn: d.creadoEn,
      ultimoUsoEn: d.ultimoUsoEn,
      expiraEn: d.expiraEn,
      actual:
        d.cliente === actor.cliente &&
        sesion?.dispositivoId === d.dispositivoId,
    }));
  }

  /** Solo los propios: uno ajeno (o ya revocado) responde 404 sin revelar que existe. */
  async revocarPropio(
    actor: UsuarioAutenticado,
    id: string,
    ctx: ContextoPeticion,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const r = await tx.dispositivoConfianza.updateMany({
        where: {
          id,
          clinicaId: actor.clinicaId,
          usuarioId: actor.id,
          revocadoEn: null,
        },
        data: { revocadoEn: new Date(), motivoRevocacion: 'USUARIO' },
      });
      if (r.count === 0) {
        throw errorApi(404, 'NO_ENCONTRADO', 'Dispositivo no encontrado');
      }
      await this.auditoria.registrar(
        {
          clinicaId: actor.clinicaId,
          usuarioId: actor.id,
          accion: 'DISPOSITIVO_CONFIANZA_REVOCADO',
          entidad: 'DispositivoConfianza',
          entidadId: id,
          cambio: { motivo: 'USUARIO' },
          ip: ctx.ip,
          cliente: actor.cliente,
          userAgent: ctx.userAgent,
        },
        tx,
      );
    });
  }
}
