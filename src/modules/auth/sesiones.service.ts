import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Prisma } from '../../generated/prisma/client';
import { Cliente } from '../../generated/prisma/enums';
import { errorApi, noAutorizado } from '../../common/error-api';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { AUDIENCIA_API, EMISOR, REFRESCO_ACTIVIDAD_MS } from './auth.constants';
import { UsuarioAutenticado } from './auth.tipos';
import { generarTokenOpaco, sha256Hex } from './cripto';
import { revocarDispositivosDeUsuario } from './dispositivos-confianza.service';

export type MotivoRevocacion =
  | 'LOGOUT'
  | 'LOGOUT_TODAS'
  | 'REUTILIZACION'
  | 'INACTIVIDAD'
  | 'PASSWORD'
  | 'ROL'
  | 'DESACTIVACION'
  | 'MFA_RESET'
  | 'NUEVO_LOGIN_DISPOSITIVO'
  | 'PASSWORD_TEMPORAL'
  | 'RESTABLECIMIENTO';

/**
 * Motivos que además revocan los dispositivos de confianza (el siguiente login vuelve a pedir MFA).
 * «Cerrar todas las sesiones» también los revoca; un logout normal o un cambio de rol, no.
 */
const REVOCAN_DISPOSITIVOS: ReadonlySet<MotivoRevocacion> = new Set([
  'LOGOUT_TODAS',
  'PASSWORD',
  'RESTABLECIMIENTO',
  'PASSWORD_TEMPORAL',
  'MFA_RESET',
  'DESACTIVACION',
]);

export interface ContextoPeticion {
  ip?: string | null;
  userAgent?: string | null;
}

const MS_MIN = 60_000;
const MS_HORA = 3_600_000;
const MS_DIA = 86_400_000;

@Injectable()
export class SesionesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly jwt: JwtService,
    private readonly auditoria: AuditoriaService,
  ) {}

  private num(clave: string): number {
    return this.config.getOrThrow<number>(clave);
  }

  /** Crea la sesión del dispositivo y su primer refresh token (P14: una por dispositivo). */
  async crear(
    datos: {
      usuarioId: string;
      clinicaId: string;
      cliente: Cliente;
      dispositivoId: string;
      ip?: string | null;
      userAgent?: string | null;
    },
    cliente: Pick<PrismaService, 'sesion' | 'refreshToken'> = this.prisma,
  ) {
    const ahora = new Date();
    await cliente.sesion.updateMany({
      where: {
        usuarioId: datos.usuarioId,
        dispositivoId: datos.dispositivoId,
        revocadaEn: null,
      },
      data: { revocadaEn: ahora, motivoRevocacion: 'NUEVO_LOGIN_DISPOSITIVO' },
    });
    const expiraEn =
      datos.cliente === 'WEB'
        ? new Date(ahora.getTime() + this.num('WEB_SESION_MAX_H') * MS_HORA)
        : new Date(ahora.getTime() + this.num('MOVIL_REFRESH_DIAS') * MS_DIA);
    const sesion = await cliente.sesion.create({
      data: {
        clinicaId: datos.clinicaId,
        usuarioId: datos.usuarioId,
        cliente: datos.cliente,
        dispositivoId: datos.dispositivoId,
        dispositivoNombre: datos.userAgent?.slice(0, 200) ?? null,
        ip: datos.ip ?? null,
        expiraEn,
      },
    });
    const refreshToken = generarTokenOpaco();
    await cliente.refreshToken.create({
      data: {
        clinicaId: datos.clinicaId,
        sesionId: sesion.id,
        tokenHash: sha256Hex(refreshToken),
      },
    });
    return { sesion, refreshToken };
  }

  /** JWT de acceso: solo apunta a la sesión; rol y clínica se leen de la BD en cada petición. */
  async emitirAccessToken(sesionId: string, usuarioId: string) {
    const ttl = this.num('JWT_ACCESS_TTL_S');
    const accessToken = await this.jwt.signAsync(
      { sub: usuarioId, sid: sesionId },
      {
        audience: AUDIENCIA_API,
        issuer: EMISOR,
        expiresIn: ttl,
        algorithm: 'HS256',
      },
    );
    return { accessToken, accessExpiraEn: new Date(Date.now() + ttl * 1000) };
  }

  /**
   * Rota el refresh token. La rotación se serializa por sesión (`FOR UPDATE` sobre la fila de
   * `sesiones`), así que cada petición ve el resultado de la anterior.
   *
   * - Token sin usar: rotación normal.
   * - Token ya usado dentro de la gracia (`REFRESH_GRACIA_S`), con sesión vigente y sin que
   *   ningún sucesor se haya usado: es un reenvío legítimo (respuesta perdida); se invalidan
   *   los sucesores sin usar y se emite un par nuevo.
   * - Token invalidado por una gracia que se presenta sin usar, o reuso fuera de la gracia o
   *   incumpliendo condiciones: reuso real, se revoca la sesión.
   * - Perder una carrera (dos peticiones simultáneas con el mismo token): 401
   *   `REFRESH_CONCURRENTE` sin revocar; el cliente reintenta con la cookie que dejó el ganador.
   * El error se lanza tras la transacción para que la revocación no se deshaga con el rollback.
   */
  async rotar(refreshToken: string, canal: Cliente, ctx: ContextoPeticion) {
    const ahora = new Date();
    const graciaMs = this.num('REFRESH_GRACIA_S') * 1000;
    const hash = sha256Hex(refreshToken);
    const resultado = await this.prisma.$transaction(async (tx) => {
      // Lectura previa (sin bloqueo) solo para saber qué sesión bloquear y detectar carreras.
      const previo = await tx.refreshToken.findUnique({
        where: { tokenHash: hash },
        select: { id: true, sesionId: true, usadoEn: true },
      });
      if (!previo) return { tipo: 'INVALIDA' } as const;
      const reemitidosPrevios = previo.usadoEn
        ? await this.contarReemitidos(
            tx,
            previo.sesionId,
            previo.id,
            previo.usadoEn,
          )
        : 0;

      await tx.$queryRaw`SELECT id FROM sesiones WHERE id = ${previo.sesionId}::uuid FOR UPDATE`;

      const registro = await tx.refreshToken.findUnique({
        where: { tokenHash: hash },
        include: { sesion: { include: { usuario: true } } },
      });
      if (!registro) return { tipo: 'INVALIDA' } as const;
      const { sesion } = registro;
      const usuario = sesion.usuario;

      // Cuenta desactivada (H-10): quien presenta un refresh emitido por el servidor lo sabe, para
      // que el móvil borre sus datos locales. No es reuso: no se revoca ni se audita como tal.
      if (usuario.borradoEn || sesion.motivoRevocacion === 'DESACTIVACION') {
        return { tipo: 'DESACTIVADA' } as const;
      }

      if (registro.borradoEn) {
        // Sucesor invalidado por una gracia que aparece sin usar: el cliente conserva un token
        // muerto; se trata como reuso real (se revoca) para no dejar una sesión zombi.
        return registro.usadoEn
          ? ({ tipo: 'INVALIDA' } as const)
          : ({ tipo: 'REUTILIZADO', sesion } as const);
      }
      const sesionValida =
        !sesion.revocadaEn &&
        !sesion.borradoEn &&
        sesion.expiraEn > ahora &&
        !usuario.borradoEn &&
        sesion.cliente === canal;

      if (registro.usadoEn) {
        const dentroDeGracia =
          graciaMs > 0 &&
          sesionValida &&
          ahora.getTime() - registro.usadoEn.getTime() <= graciaMs;
        if (!dentroDeGracia) return { tipo: 'REUTILIZADO', sesion } as const;
        // Si algún sucesor ya se usó, el cliente sí recibió la rotación: reuso real.
        const avanzo = await tx.refreshToken.count({
          where: {
            sesionId: sesion.id,
            id: { not: registro.id },
            usadoEn: { gte: registro.usadoEn },
          },
        });
        if (avanzo > 0) return { tipo: 'REUTILIZADO', sesion } as const;
        // Carrera: mientras esperaba el bloqueo, otra petición con este mismo token ganó
        // (lo usó por primera vez o lo reenvió con éxito). Esta pierde sin revocar.
        const reemitidos = await this.contarReemitidos(
          tx,
          sesion.id,
          registro.id,
          registro.usadoEn,
        );
        if (previo.usadoEn === null || reemitidos > reemitidosPrevios) {
          return { tipo: 'CONCURRENTE', sesion } as const;
        }
        // Invalida solo los sucesores emitidos en o después del uso de este token.
        const invalidados = await tx.refreshToken.updateMany({
          where: {
            sesionId: sesion.id,
            usadoEn: null,
            borradoEn: null,
            creadoEn: { gte: registro.usadoEn },
          },
          data: { borradoEn: ahora },
        });
        if (invalidados.count === 0) return { tipo: 'INVALIDA' } as const;
        const ipDistinta =
          ctx.ip != null && sesion.ip != null && ctx.ip !== sesion.ip;
        const userAgentDistinto =
          ctx.userAgent != null &&
          sesion.dispositivoNombre != null &&
          ctx.userAgent.slice(0, 200) !== sesion.dispositivoNombre;
        const nuevo = await this.emitirSucesor(tx, sesion, ahora, ctx);
        // La auditoría va DESPUÉS del commit (como los demás eventos de refresh): insertarla aquí
        // tomaría FOR KEY SHARE sobre `clinicas` (FK) con la sesión ya bloqueada, y
        // `exigirOtroDoctor` toma esos bloqueos en el orden inverso (clínica y luego sesiones).
        return {
          tipo: 'OK',
          sesion,
          refreshToken: nuevo,
          enGracia: { ipDistinta, userAgentDistinto },
        } as const;
      }

      if (!sesionValida) return { tipo: 'INVALIDA' } as const;
      if (
        sesion.cliente === 'WEB' &&
        ahora.getTime() - sesion.ultimaActividadEn.getTime() >
          this.num('WEB_INACTIVIDAD_MIN') * MS_MIN
      ) {
        return { tipo: 'INACTIVO', sesion } as const;
      }

      const consumido = await tx.refreshToken.updateMany({
        where: { id: registro.id, usadoEn: null },
        data: { usadoEn: ahora },
      });
      if (consumido.count !== 1) {
        // Defensivo (con el bloqueo no debería ocurrir): con gracia es una carrera.
        return graciaMs > 0
          ? ({ tipo: 'CONCURRENTE', sesion } as const)
          : ({ tipo: 'REUTILIZADO', sesion } as const);
      }
      const nuevo = await this.emitirSucesor(tx, sesion, ahora, ctx);
      return { tipo: 'OK', sesion, refreshToken: nuevo } as const;
    });

    if (resultado.tipo === 'OK') {
      if ('enGracia' in resultado) {
        await this.auditoria.registrar({
          clinicaId: resultado.sesion.clinicaId,
          usuarioId: resultado.sesion.usuarioId,
          accion: 'REFRESH_REUTILIZADO_EN_GRACIA',
          entidad: 'Sesion',
          entidadId: resultado.sesion.id,
          cambio: { sesionId: resultado.sesion.id, ...resultado.enGracia },
          ip: ctx.ip,
          cliente: resultado.sesion.cliente,
          userAgent: ctx.userAgent,
        });
      }
      return { sesion: resultado.sesion, refreshToken: resultado.refreshToken };
    }
    if (resultado.tipo === 'DESACTIVADA')
      throw noAutorizado('CUENTA_DESACTIVADA');
    if (resultado.tipo === 'REUTILIZADO') {
      await this.revocar(resultado.sesion.id, 'REUTILIZACION');
      await this.auditarRefresh(resultado.sesion, 'REFRESH_REUTILIZADO', ctx);
    } else if (resultado.tipo === 'INACTIVO') {
      await this.revocar(resultado.sesion.id, 'INACTIVIDAD');
    } else if (resultado.tipo === 'CONCURRENTE') {
      await this.auditarRefresh(resultado.sesion, 'REFRESH_CONCURRENTE', ctx);
      // No es sesión inválida: el cliente (y la web) conservan su cookie y reintentan.
      throw errorApi(
        401,
        'REFRESH_CONCURRENTE',
        'Petición simultánea; vuelve a intentarlo',
      );
    }
    throw noAutorizado();
  }

  /** Sucesores invalidados por una gracia, emitidos en o después del uso del token. */
  private contarReemitidos(
    tx: Prisma.TransactionClient,
    sesionId: string,
    tokenId: string,
    usadoEn: Date,
  ) {
    return tx.refreshToken.count({
      where: {
        sesionId,
        id: { not: tokenId },
        usadoEn: null,
        borradoEn: { not: null },
        creadoEn: { gte: usadoEn },
      },
    });
  }

  private auditarRefresh(
    sesion: {
      id: string;
      clinicaId: string;
      usuarioId: string;
      cliente: Cliente;
    },
    accion: 'REFRESH_REUTILIZADO' | 'REFRESH_CONCURRENTE',
    ctx: ContextoPeticion,
  ) {
    return this.auditoria.registrar({
      clinicaId: sesion.clinicaId,
      usuarioId: sesion.usuarioId,
      accion,
      entidad: 'Sesion',
      entidadId: sesion.id,
      cambio: { sesionId: sesion.id },
      ip: ctx.ip,
      cliente: sesion.cliente,
      userAgent: ctx.userAgent,
    });
  }

  /** Crea el refresh sucesor y registra la actividad (MOVIL desliza la expiración). */
  private async emitirSucesor(
    tx: Prisma.TransactionClient,
    sesion: {
      id: string;
      clinicaId: string;
      cliente: string;
      ip: string | null;
    },
    ahora: Date,
    ctx: ContextoPeticion,
  ): Promise<string> {
    const nuevo = generarTokenOpaco();
    await tx.refreshToken.create({
      data: {
        clinicaId: sesion.clinicaId,
        sesionId: sesion.id,
        tokenHash: sha256Hex(nuevo),
        creadoEn: ahora,
      },
    });
    const expiraEn =
      sesion.cliente === 'MOVIL'
        ? new Date(ahora.getTime() + this.num('MOVIL_REFRESH_DIAS') * MS_DIA)
        : undefined;
    await tx.sesion.update({
      where: { id: sesion.id },
      data: { ultimaActividadEn: ahora, ip: ctx.ip ?? sesion.ip, expiraEn },
    });
    return nuevo;
  }

  /** Validación por petición (guard): la sesión y el usuario se leen siempre de la BD. */
  async autenticar(
    sesionId: string,
    usuarioId: string,
  ): Promise<UsuarioAutenticado> {
    const ahora = new Date();
    const sesion = await this.prisma.sesion.findUnique({
      where: { id: sesionId },
      include: { usuario: true },
    });
    if (
      sesion &&
      sesion.usuarioId === usuarioId &&
      (sesion.usuario.borradoEn || sesion.motivoRevocacion === 'DESACTIVACION')
    ) {
      throw noAutorizado('CUENTA_DESACTIVADA');
    }
    if (
      !sesion ||
      sesion.usuarioId !== usuarioId ||
      sesion.revocadaEn ||
      sesion.borradoEn ||
      sesion.expiraEn <= ahora ||
      sesion.usuario.borradoEn
    ) {
      throw noAutorizado();
    }
    const inactivo = ahora.getTime() - sesion.ultimaActividadEn.getTime();
    if (
      sesion.cliente === 'WEB' &&
      inactivo > this.num('WEB_INACTIVIDAD_MIN') * MS_MIN
    ) {
      await this.revocar(sesion.id, 'INACTIVIDAD');
      throw noAutorizado();
    }
    if (inactivo > REFRESCO_ACTIVIDAD_MS) {
      await this.prisma.sesion.update({
        where: { id: sesion.id },
        data: { ultimaActividadEn: ahora },
      });
    }
    return {
      id: sesion.usuario.id,
      clinicaId: sesion.usuario.clinicaId,
      rol: sesion.usuario.rol,
      sesionId: sesion.id,
      cliente: sesion.cliente,
      debeCambiarPassword: sesion.usuario.debeCambiarPassword,
    };
  }

  async revocar(
    sesionId: string,
    motivo: MotivoRevocacion,
    cliente: Pick<PrismaService, 'sesion'> = this.prisma,
  ): Promise<void> {
    await cliente.sesion.updateMany({
      where: { id: sesionId, revocadaEn: null },
      data: { revocadaEn: new Date(), motivoRevocacion: motivo },
    });
  }

  /**
   * Efecto inmediato: el guard consulta la sesión, así que los JWT vigentes dejan de servir. Con los
   * motivos de `REVOCAN_DISPOSITIVOS` revoca también TODOS los dispositivos de confianza (también el
   * de la sesión exceptuada), en la misma transacción.
   */
  async revocarDeUsuario(
    clinicaId: string,
    usuarioId: string,
    motivo: MotivoRevocacion,
    exceptoSesionId?: string,
    cliente: Pick<
      PrismaService,
      'sesion' | 'dispositivoConfianza' | 'auditoria'
    > = this.prisma,
  ): Promise<void> {
    await cliente.sesion.updateMany({
      where: {
        clinicaId,
        usuarioId,
        revocadaEn: null,
        ...(exceptoSesionId ? { id: { not: exceptoSesionId } } : {}),
      },
      data: { revocadaEn: new Date(), motivoRevocacion: motivo },
    });
    if (REVOCAN_DISPOSITIVOS.has(motivo)) {
      await revocarDispositivosDeUsuario(
        cliente,
        this.auditoria,
        clinicaId,
        usuarioId,
        motivo,
      );
    }
  }

  async listar(clinicaId: string, usuarioId: string, sesionActualId: string) {
    const sesiones = await this.prisma.sesion.findMany({
      where: {
        clinicaId,
        usuarioId,
        revocadaEn: null,
        expiraEn: { gt: new Date() },
      },
      orderBy: { creadoEn: 'desc' },
    });
    return sesiones.map((s) => ({
      id: s.id,
      cliente: s.cliente,
      dispositivoNombre: s.dispositivoNombre,
      ip: s.ip,
      creadoEn: s.creadoEn,
      ultimaActividadEn: s.ultimaActividadEn,
      actual: s.id === sesionActualId,
    }));
  }

  /** Solo sesiones propias; una ajena responde 404 (no revela que existe). Se audita. */
  async cerrarPropia(
    actor: UsuarioAutenticado,
    sesionId: string,
    ctx: ContextoPeticion,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const r = await tx.sesion.updateMany({
        where: {
          id: sesionId,
          clinicaId: actor.clinicaId,
          usuarioId: actor.id,
          revocadaEn: null,
        },
        data: { revocadaEn: new Date(), motivoRevocacion: 'LOGOUT' },
      });
      if (r.count === 0) {
        throw errorApi(404, 'NO_ENCONTRADO', 'Sesión no encontrada');
      }
      await this.auditoria.registrar(
        {
          clinicaId: actor.clinicaId,
          usuarioId: actor.id,
          accion: 'SESION_CERRADA',
          entidad: 'Sesion',
          entidadId: sesionId,
          ip: ctx.ip,
          cliente: actor.cliente,
          userAgent: ctx.userAgent,
        },
        tx,
      );
    });
  }
}
