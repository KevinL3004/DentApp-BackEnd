import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Prisma } from '../../../generated/prisma/client';
import { Cliente } from '../../../generated/prisma/enums';
import { errorApi, noAutorizado } from '../../../common/error-api';
import { truncarIp } from '../../../common/identificadores';
import { PrismaService } from '../../../prisma/prisma.service';
import { AuditoriaService } from '../../auditoria/auditoria.service';
import { REFRESCO_ACTIVIDAD_MS } from '../../auth/auth.constants';
import { CuentaAutenticada } from '../../auth/auth.tipos';
import { generarTokenOpaco, sha256Hex } from '../../auth/cripto';
import {
  AUDIENCIA_PORTAL,
  EMISOR_PORTAL,
  MS_DIA,
  MS_HORA,
  MS_MIN,
} from './portal.constants';

export type MotivoRevocacionPortal =
  | 'LOGOUT'
  | 'LOGOUT_TODAS'
  | 'REUTILIZACION'
  | 'INACTIVIDAD'
  | 'PASSWORD'
  | 'PASSWORD_TEMPORAL'
  | 'NUEVO_LOGIN_DISPOSITIVO'
  | 'CUENTA_ELIMINADA';

export interface ContextoPeticionPortal {
  ip?: string | null;
  userAgent?: string | null;
}

type ClienteSesiones = Pick<
  PrismaService,
  'sesionPortal' | 'refreshTokenPortal'
>;

/**
 * Sesiones del portal (tablas propias, JWT con otra audiencia y otro secreto). Mismo algoritmo de
 * rotación, gracia y reuso que `SesionesService` del personal, más inactividad en el servidor y tope
 * absoluto (§2.2, §2.7 M5). Nunca se mezcla con las sesiones del personal (aislamiento por construcción).
 */
@Injectable()
export class SesionesPortalService {
  private readonly secreto: Buffer;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly jwt: JwtService,
    private readonly auditoria: AuditoriaService,
  ) {
    this.secreto = Buffer.from(
      this.config.getOrThrow<string>('JWT_PORTAL_SECRET'),
      'base64',
    );
  }

  private num(clave: string): number {
    return this.config.getOrThrow<number>(clave);
  }

  /** Inactividad máxima comprobada en el servidor: web y móvil (Kevin, 2026-12-26: móvil también 30 min). */
  private inactividadMaxMs(cliente: Cliente): number {
    return (
      this.num(
        cliente === 'MOVIL'
          ? 'PORTAL_MOVIL_INACTIVIDAD_MIN'
          : 'PORTAL_WEB_INACTIVIDAD_MIN',
      ) * MS_MIN
    );
  }

  /** Una sesión por dispositivo: la anterior del mismo dispositivo se revoca. */
  async crear(
    datos: {
      cuentaId: string;
      cliente: Cliente;
      dispositivoId: string;
      ip?: string | null;
      userAgent?: string | null;
    },
    tx: ClienteSesiones = this.prisma,
  ) {
    const ahora = new Date();
    await tx.sesionPortal.updateMany({
      where: {
        cuentaPacienteId: datos.cuentaId,
        dispositivoId: datos.dispositivoId,
        revocadaEn: null,
      },
      data: { revocadaEn: ahora, motivoRevocacion: 'NUEVO_LOGIN_DISPOSITIVO' },
    });
    const abs =
      datos.cliente === 'WEB'
        ? new Date(
            ahora.getTime() + this.num('PORTAL_WEB_SESION_MAX_H') * MS_HORA,
          )
        : new Date(
            ahora.getTime() + this.num('PORTAL_MOVIL_TOPE_DIAS') * MS_DIA,
          );
    const expiraEn =
      datos.cliente === 'WEB' ? abs : this.deslizante(ahora, abs);
    const sesion = await tx.sesionPortal.create({
      data: {
        cuentaPacienteId: datos.cuentaId,
        cliente: datos.cliente,
        dispositivoId: datos.dispositivoId,
        dispositivoNombre: datos.userAgent?.slice(0, 200) ?? null,
        ip: truncarIp(datos.ip),
        expiraEn,
        expiraAbsolutoEn: abs,
      },
    });
    const refreshToken = generarTokenOpaco();
    await tx.refreshTokenPortal.create({
      data: { sesionId: sesion.id, tokenHash: sha256Hex(refreshToken) },
    });
    return { sesion, refreshToken };
  }

  private deslizante(ahora: Date, tope: Date): Date {
    const d = new Date(
      ahora.getTime() + this.num('PORTAL_MOVIL_REFRESH_DIAS') * MS_DIA,
    );
    return d < tope ? d : tope;
  }

  async emitirAccessToken(sesionId: string, cuentaId: string) {
    const ttl = this.num('JWT_ACCESS_TTL_S');
    const accessToken = await this.jwt.signAsync(
      { sub: cuentaId, sid: sesionId },
      {
        secret: this.secreto,
        audience: AUDIENCIA_PORTAL,
        issuer: EMISOR_PORTAL,
        expiresIn: ttl,
        algorithm: 'HS256',
      },
    );
    return { accessToken, accessExpiraEn: new Date(Date.now() + ttl * 1000) };
  }

  /** Verifica firma (JWT_PORTAL_SECRET), algoritmo, audiencia y emisor EXACTOS del portal. */
  verificarAccessToken<T extends object>(token: string): Promise<T> {
    return this.jwt.verifyAsync<T>(token, {
      secret: this.secreto,
      algorithms: ['HS256'],
      audience: AUDIENCIA_PORTAL,
      issuer: EMISOR_PORTAL,
    });
  }

  /** Rotación del refresh (ver `SesionesService.rotar`; misma máquina de estados). */
  async rotar(
    refreshToken: string,
    canal: Cliente,
    ctx: ContextoPeticionPortal,
  ) {
    const ahora = new Date();
    const graciaMs = this.num('REFRESH_GRACIA_S') * 1000;
    const hash = sha256Hex(refreshToken);
    const resultado = await this.prisma.$transaction(async (tx) => {
      const previo = await tx.refreshTokenPortal.findUnique({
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

      await tx.$queryRaw`SELECT id FROM sesiones_portal WHERE id = ${previo.sesionId}::uuid FOR UPDATE`;

      const registro = await tx.refreshTokenPortal.findUnique({
        where: { tokenHash: hash },
        include: { sesion: true },
      });
      if (!registro) return { tipo: 'INVALIDA' } as const;
      const { sesion } = registro;

      if (registro.borradoEn) {
        return registro.usadoEn
          ? ({ tipo: 'INVALIDA' } as const)
          : ({ tipo: 'REUTILIZADO', sesion } as const);
      }
      const sesionValida =
        !sesion.revocadaEn &&
        !sesion.borradoEn &&
        sesion.expiraEn > ahora &&
        sesion.expiraAbsolutoEn > ahora &&
        sesion.cliente === canal;

      if (registro.usadoEn) {
        const dentroDeGracia =
          graciaMs > 0 &&
          sesionValida &&
          ahora.getTime() - registro.usadoEn.getTime() <= graciaMs;
        if (!dentroDeGracia) return { tipo: 'REUTILIZADO', sesion } as const;
        const avanzo = await tx.refreshTokenPortal.count({
          where: {
            sesionId: sesion.id,
            id: { not: registro.id },
            usadoEn: { gte: registro.usadoEn },
          },
        });
        if (avanzo > 0) return { tipo: 'REUTILIZADO', sesion } as const;
        const reemitidos = await this.contarReemitidos(
          tx,
          sesion.id,
          registro.id,
          registro.usadoEn,
        );
        if (previo.usadoEn === null || reemitidos > reemitidosPrevios) {
          return { tipo: 'CONCURRENTE', sesion } as const;
        }
        const invalidados = await tx.refreshTokenPortal.updateMany({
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
          ctx.ip != null &&
          sesion.ip != null &&
          truncarIp(ctx.ip) !== sesion.ip;
        const userAgentDistinto =
          ctx.userAgent != null &&
          sesion.dispositivoNombre != null &&
          ctx.userAgent.slice(0, 200) !== sesion.dispositivoNombre;
        const nuevo = await this.emitirSucesor(tx, sesion, ahora, ctx);
        return {
          tipo: 'OK',
          sesion,
          refreshToken: nuevo,
          enGracia: { ipDistinta, userAgentDistinto },
        } as const;
      }

      if (!sesionValida) return { tipo: 'INVALIDA' } as const;
      if (
        ahora.getTime() - sesion.ultimaActividadEn.getTime() >
        this.inactividadMaxMs(sesion.cliente)
      ) {
        return { tipo: 'INACTIVO', sesion } as const;
      }

      const consumido = await tx.refreshTokenPortal.updateMany({
        where: { id: registro.id, usadoEn: null },
        data: { usadoEn: ahora },
      });
      if (consumido.count !== 1) {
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
          cuentaPacienteId: resultado.sesion.cuentaPacienteId,
          accion: 'PORTAL_REFRESH_REUTILIZADO_EN_GRACIA',
          entidad: 'SesionPortal',
          entidadId: resultado.sesion.id,
          cambio: resultado.enGracia,
          ip: truncarIp(ctx.ip),
          cliente: resultado.sesion.cliente,
        });
      }
      return { sesion: resultado.sesion, refreshToken: resultado.refreshToken };
    }
    if (resultado.tipo === 'REUTILIZADO') {
      await this.revocar(resultado.sesion.id, 'REUTILIZACION');
      await this.auditarRefresh(
        resultado.sesion,
        'PORTAL_REFRESH_REUTILIZADO',
        ctx,
      );
    } else if (resultado.tipo === 'INACTIVO') {
      await this.revocar(resultado.sesion.id, 'INACTIVIDAD');
    } else if (resultado.tipo === 'CONCURRENTE') {
      await this.auditarRefresh(
        resultado.sesion,
        'PORTAL_REFRESH_CONCURRENTE',
        ctx,
      );
      throw errorApi(
        401,
        'REFRESH_CONCURRENTE',
        'Petición simultánea; vuelve a intentarlo',
      );
    }
    throw noAutorizado();
  }

  private contarReemitidos(
    tx: Prisma.TransactionClient,
    sesionId: string,
    tokenId: string,
    usadoEn: Date,
  ) {
    return tx.refreshTokenPortal.count({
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
    sesion: { id: string; cuentaPacienteId: string; cliente: Cliente },
    accion: 'PORTAL_REFRESH_REUTILIZADO' | 'PORTAL_REFRESH_CONCURRENTE',
    ctx: ContextoPeticionPortal,
  ) {
    return this.auditoria.registrar({
      cuentaPacienteId: sesion.cuentaPacienteId,
      accion,
      entidad: 'SesionPortal',
      entidadId: sesion.id,
      ip: truncarIp(ctx.ip),
      cliente: sesion.cliente,
    });
  }

  private async emitirSucesor(
    tx: Prisma.TransactionClient,
    sesion: {
      id: string;
      cliente: string;
      ip: string | null;
      expiraAbsolutoEn: Date;
    },
    ahora: Date,
    ctx: ContextoPeticionPortal,
  ): Promise<string> {
    const nuevo = generarTokenOpaco();
    await tx.refreshTokenPortal.create({
      data: {
        sesionId: sesion.id,
        tokenHash: sha256Hex(nuevo),
        creadoEn: ahora,
      },
    });
    await tx.sesionPortal.update({
      where: { id: sesion.id },
      data: {
        ultimaActividadEn: ahora,
        ip: truncarIp(ctx.ip) ?? sesion.ip,
        expiraEn:
          sesion.cliente === 'MOVIL'
            ? this.deslizante(ahora, sesion.expiraAbsolutoEn)
            : undefined,
      },
    });
    return nuevo;
  }

  /** Validación por petición (guard): la sesión y la cuenta se leen siempre de la BD. */
  async autenticar(
    sesionId: string,
    cuentaId: string,
  ): Promise<CuentaAutenticada> {
    const ahora = new Date();
    const sesion = await this.prisma.sesionPortal.findUnique({
      where: { id: sesionId },
      include: {
        cuenta: {
          select: { id: true, debeCambiarPassword: true },
        },
      },
    });
    if (
      !sesion ||
      sesion.cuentaPacienteId !== cuentaId ||
      sesion.revocadaEn ||
      sesion.borradoEn ||
      sesion.expiraEn <= ahora ||
      sesion.expiraAbsolutoEn <= ahora
    ) {
      throw noAutorizado();
    }
    const inactivo = ahora.getTime() - sesion.ultimaActividadEn.getTime();
    if (inactivo > this.inactividadMaxMs(sesion.cliente)) {
      await this.revocar(sesion.id, 'INACTIVIDAD');
      throw noAutorizado();
    }
    if (inactivo > REFRESCO_ACTIVIDAD_MS) {
      await this.prisma.sesionPortal.update({
        where: { id: sesion.id },
        data: { ultimaActividadEn: ahora },
      });
    }
    return {
      id: sesion.cuenta.id,
      sesionId: sesion.id,
      cliente: sesion.cliente,
      debeCambiarPassword: sesion.cuenta.debeCambiarPassword,
    };
  }

  async revocar(
    sesionId: string,
    motivo: MotivoRevocacionPortal,
    tx: Pick<PrismaService, 'sesionPortal'> = this.prisma,
  ): Promise<void> {
    await tx.sesionPortal.updateMany({
      where: { id: sesionId, revocadaEn: null },
      data: { revocadaEn: new Date(), motivoRevocacion: motivo },
    });
  }

  /** Efecto inmediato: el guard consulta la sesión, así que los JWT vigentes dejan de servir. */
  async revocarDeCuenta(
    cuentaId: string,
    motivo: MotivoRevocacionPortal,
    exceptoSesionId?: string,
    tx: Pick<PrismaService, 'sesionPortal'> = this.prisma,
  ): Promise<void> {
    await tx.sesionPortal.updateMany({
      where: {
        cuentaPacienteId: cuentaId,
        revocadaEn: null,
        ...(exceptoSesionId ? { id: { not: exceptoSesionId } } : {}),
      },
      data: { revocadaEn: new Date(), motivoRevocacion: motivo },
    });
  }

  async listar(cuentaId: string, sesionActualId: string) {
    const ahora = new Date();
    const sesiones = await this.prisma.sesionPortal.findMany({
      where: {
        cuentaPacienteId: cuentaId,
        revocadaEn: null,
        expiraEn: { gt: ahora },
        expiraAbsolutoEn: { gt: ahora },
      },
      orderBy: { creadoEn: 'desc' },
    });
    return sesiones.map((s) => ({
      id: s.id,
      cliente: s.cliente,
      dispositivoNombre: s.dispositivoNombre,
      creadoEn: s.creadoEn,
      ultimaActividadEn: s.ultimaActividadEn,
      actual: s.id === sesionActualId,
    }));
  }

  /** Solo sesiones propias; una ajena responde 404. Se audita. */
  async cerrarPropia(
    cuenta: CuentaAutenticada,
    sesionId: string,
    ctx: ContextoPeticionPortal,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const r = await tx.sesionPortal.updateMany({
        where: { id: sesionId, cuentaPacienteId: cuenta.id, revocadaEn: null },
        data: { revocadaEn: new Date(), motivoRevocacion: 'LOGOUT' },
      });
      if (r.count === 0) {
        throw errorApi(404, 'NO_ENCONTRADO', 'Sesión no encontrada');
      }
      await this.auditoria.registrar(
        {
          cuentaPacienteId: cuenta.id,
          accion: 'PORTAL_SESION_CERRADA',
          entidad: 'SesionPortal',
          entidadId: sesionId,
          ip: truncarIp(ctx.ip),
          cliente: cuenta.cliente,
        },
        tx,
      );
    });
  }
}
