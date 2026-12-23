import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cliente } from '../../../generated/prisma/enums';
import { errorApi } from '../../../common/error-api';
import {
  hmacDominio,
  interpretarIdentificador,
  truncarIp,
} from '../../../common/identificadores';
import { LimiteUsuarioService } from '../../../common/limite-usuario.service';
import { PrismaService } from '../../../prisma/prisma.service';
import { AuditoriaService } from '../../auditoria/auditoria.service';
import { CuentaAutenticada } from '../../auth/auth.tipos';
import { sha256Hex } from '../../auth/cripto';
import { ArgonLimitadoService } from './argon-limitado.service';
import { validarPasswordPortal } from './password-portal';
import { PortalComunService } from './portal-comun.service';
import {
  BLOQUEO_BASE_MIN,
  FALLOS_PARA_BLOQUEO,
  MS_DIA,
  MS_MIN,
} from './portal.constants';
import {
  ContextoPeticionPortal,
  SesionesPortalService,
} from './sesiones-portal.service';

export interface ContextoClientePortal extends ContextoPeticionPortal {
  cliente: Cliente;
}

export interface ResultadoSesionPortal {
  accessToken: string;
  accessExpiraEn: Date;
  debeCambiarPassword: boolean;
  refreshToken: string;
  cliente: Cliente;
  sesionExpiraEn: Date;
}

/** Siempre el mismo 401, exista o no la cuenta, esté o no bloqueada (anti-enumeración, M4). */
export const credencialesInvalidasPortal = () =>
  errorApi(401, 'CREDENCIALES_INVALIDAS', 'Credenciales inválidas');

/** Duración del bloqueo según cuántos lleva la cuenta en 24 h: 15 min, 15 min, 1 h, 24 h… (M4). */
export function duracionBloqueo(bloqueosEn24h: number): {
  minutos: number;
  nivel: number;
} {
  if (bloqueosEn24h >= 4) return { minutos: 24 * 60, nivel: 2 };
  if (bloqueosEn24h === 3) return { minutos: 60, nivel: 1 };
  return { minutos: BLOQUEO_BASE_MIN, nivel: 0 };
}

@Injectable()
export class PortalAuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly argon: ArgonLimitadoService,
    private readonly sesiones: SesionesPortalService,
    private readonly auditoria: AuditoriaService,
    private readonly comun: PortalComunService,
    private readonly limite: LimiteUsuarioService,
  ) {}

  private hmacIp(ip: string | null | undefined): string {
    return hmacDominio(
      this.config.getOrThrow<string>('DPI_HMAC_KEY'),
      'ip',
      ip ?? 'desconocida',
    );
  }

  // ---------- Login ----------

  async login(
    dto: { identificador: string; password: string; dispositivoId: string },
    ctx: ContextoClientePortal,
  ): Promise<ResultadoSesionPortal> {
    const ident = interpretarIdentificador(dto.identificador);
    // Límite por identificador (10 / 15 min): la clave es un hash, nunca el identificador en claro.
    this.limite.consumir(
      'portal-login-id',
      sha256Hex(ident?.valor ?? dto.identificador.toLowerCase()),
      1,
      10,
      15 * MS_MIN,
    );
    const cuenta = ident
      ? await this.prisma.cuentaPaciente.findFirst({
          where: {
            ...(ident.tipo === 'CORREO'
              ? { correoNormalizado: ident.valor }
              : { celularNormalizado: ident.valor }),
          },
        })
      : null;
    // Siempre se ejecuta Argon2 (hash de relleno si no hay cuenta) para igualar tiempos.
    const passwordOk = await this.argon.verificar(
      cuenta?.passwordHash,
      dto.password,
    );
    const ahora = new Date();
    const ipHash = this.hmacIp(ctx.ip);
    const bloqueoIp = cuenta
      ? await this.prisma.bloqueoIpPortal.findUnique({
          where: {
            cuentaPacienteId_ipHash: { cuentaPacienteId: cuenta.id, ipHash },
          },
        })
      : null;

    const bloqueada =
      !!cuenta &&
      ((cuenta.bloqueadoHasta && cuenta.bloqueadoHasta > ahora) ||
        (bloqueoIp?.bloqueadoHasta && bloqueoIp.bloqueadoHasta > ahora));
    const temporalVencida =
      !!cuenta?.debeCambiarPassword &&
      !!cuenta.passwordTemporalExpiraEn &&
      cuenta.passwordTemporalExpiraEn <= ahora;

    if (!cuenta || bloqueada || !passwordOk || temporalVencida) {
      // Sin identificadores: solo resultado, IP truncada y la cuenta si se conoce (B1).
      await this.auditoria.registrar({
        cuentaPacienteId: cuenta?.id ?? null,
        accion: 'PORTAL_LOGIN_FALLIDO',
        entidad: 'CuentaPaciente',
        entidadId: cuenta?.id ?? null,
        cambio: { resultado: 'FALLIDO' },
        ip: truncarIp(ctx.ip),
        cliente: ctx.cliente,
      });
      // Bloqueada o con temporal vencida: no suma al contador (no prolonga el bloqueo).
      if (cuenta && !bloqueada && !temporalVencida) {
        await this.registrarFallo(cuenta.id, ipHash, ctx);
      }
      throw credencialesInvalidasPortal();
    }

    const { sesion, refreshToken } = await this.prisma.$transaction(
      async (tx) => {
        await tx.cuentaPaciente.update({
          where: { id: cuenta.id },
          data: { intentosFallidos: 0 },
        });
        await tx.bloqueoIpPortal.updateMany({
          where: { cuentaPacienteId: cuenta.id, ipHash },
          data: { fallos: 0, bloqueadoHasta: null },
        });
        const creada = await this.sesiones.crear(
          {
            cuentaId: cuenta.id,
            cliente: ctx.cliente,
            dispositivoId: dto.dispositivoId,
            ip: ctx.ip,
            userAgent: ctx.userAgent,
          },
          tx,
        );
        // MP-5: aviso de inicio de sesión visible en todos los dispositivos de la cuenta.
        await this.comun.notificar(tx, {
          cuentaId: cuenta.id,
          tipo: 'NUEVO_INICIO_SESION',
          claveDedupe: `NUEVO_INICIO_SESION:${creada.sesion.id}`,
          sesionPortalId: creada.sesion.id,
        });
        await this.auditoria.registrar(
          {
            cuentaPacienteId: cuenta.id,
            accion: 'PORTAL_LOGIN_EXITOSO',
            entidad: 'SesionPortal',
            entidadId: creada.sesion.id,
            ip: truncarIp(ctx.ip),
            cliente: ctx.cliente,
            userAgent: ctx.userAgent,
          },
          tx,
        );
        return creada;
      },
    );
    return this.resultado(sesion, refreshToken, cuenta.debeCambiarPassword);
  }

  private async resultado(
    sesion: {
      id: string;
      cuentaPacienteId: string;
      cliente: Cliente;
      expiraEn: Date;
    },
    refreshToken: string,
    debeCambiarPassword: boolean,
  ): Promise<ResultadoSesionPortal> {
    const acceso = await this.sesiones.emitirAccessToken(
      sesion.id,
      sesion.cuentaPacienteId,
    );
    return {
      ...acceso,
      debeCambiarPassword,
      refreshToken,
      cliente: sesion.cliente,
      sesionExpiraEn: sesion.expiraEn,
    };
  }

  /**
   * Cuenta un fallo por cuenta y por (cuenta, IP). Al 5.º fallo bloquea 15 min; desde el 3.er
   * bloqueo en 24 h: 1 h y luego 24 h (M4). Todo en una transacción con la cuenta bloqueada (FOR UPDATE).
   */
  async registrarFallo(
    cuentaId: string,
    ipHash: string,
    ctx: ContextoPeticionPortal & { cliente?: Cliente },
  ): Promise<void> {
    const ahora = new Date();
    const bloqueo = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM cuentas_paciente WHERE id = ${cuentaId}::uuid FOR UPDATE`;
      const cuenta = await tx.cuentaPaciente.findUnique({
        where: { id: cuentaId },
      });
      if (!cuenta) return null;

      // Por (cuenta, IP): ventana de LOGIN_BLOQUEO_MIN.
      const ventanaMs =
        this.config.getOrThrow<number>('LOGIN_BLOQUEO_MIN') * MS_MIN;
      const ipFila = await tx.bloqueoIpPortal.findUnique({
        where: {
          cuentaPacienteId_ipHash: { cuentaPacienteId: cuentaId, ipHash },
        },
      });
      const vigente =
        ipFila &&
        ahora.getTime() - ipFila.ventanaInicioEn.getTime() < ventanaMs;
      const fallosIp = (vigente ? ipFila.fallos : 0) + 1;
      const bloquearIp = fallosIp >= FALLOS_PARA_BLOQUEO;
      await tx.bloqueoIpPortal.upsert({
        where: {
          cuentaPacienteId_ipHash: { cuentaPacienteId: cuentaId, ipHash },
        },
        create: {
          cuentaPacienteId: cuentaId,
          ipHash,
          fallos: bloquearIp ? 0 : fallosIp,
          ventanaInicioEn: ahora,
          bloqueadoHasta: bloquearIp
            ? new Date(ahora.getTime() + BLOQUEO_BASE_MIN * MS_MIN)
            : null,
        },
        update: {
          fallos: bloquearIp ? 0 : fallosIp,
          ventanaInicioEn: vigente ? undefined : ahora,
          bloqueadoHasta: bloquearIp
            ? new Date(ahora.getTime() + BLOQUEO_BASE_MIN * MS_MIN)
            : undefined,
        },
      });

      // Por cuenta.
      const fallos = cuenta.intentosFallidos + 1;
      if (fallos < FALLOS_PARA_BLOQUEO) {
        await tx.cuentaPaciente.update({
          where: { id: cuentaId },
          data: { intentosFallidos: fallos },
        });
        return null;
      }
      const ventanaVigente =
        cuenta.bloqueosVentanaInicioEn &&
        ahora.getTime() - cuenta.bloqueosVentanaInicioEn.getTime() < MS_DIA;
      const bloqueos = (ventanaVigente ? cuenta.bloqueosEn24h : 0) + 1;
      const { minutos, nivel } = duracionBloqueo(bloqueos);
      await tx.cuentaPaciente.update({
        where: { id: cuentaId },
        data: {
          intentosFallidos: 0,
          bloqueadoHasta: new Date(ahora.getTime() + minutos * MS_MIN),
          bloqueosEn24h: bloqueos,
          bloqueoNivel: nivel,
          bloqueosVentanaInicioEn: ventanaVigente ? undefined : ahora,
        },
      });
      return { bloqueos, nivel };
    });
    if (bloqueo) {
      await this.auditoria.registrar({
        cuentaPacienteId: cuentaId,
        accion: 'PORTAL_CUENTA_BLOQUEADA',
        entidad: 'CuentaPaciente',
        entidadId: cuentaId,
        cambio: { nivel: bloqueo.nivel, bloqueosEn24h: bloqueo.bloqueos },
        ip: truncarIp(ctx.ip),
        cliente: ctx.cliente ?? null,
      });
    }
  }

  // ---------- Refresh y logout ----------

  async refrescar(
    refreshToken: string,
    canal: Cliente,
    ctx: ContextoPeticionPortal,
  ): Promise<ResultadoSesionPortal> {
    const { sesion, refreshToken: nuevo } = await this.sesiones.rotar(
      refreshToken,
      canal,
      ctx,
    );
    const cuenta = await this.prisma.cuentaPaciente.findUnique({
      where: { id: sesion.cuentaPacienteId },
      select: { debeCambiarPassword: true },
    });
    if (!cuenta) throw errorApi(401, 'SESION_INVALIDA', 'Sesión no válida');
    // `expiraEn` pudo deslizarse en la rotación (MOVIL): se relee.
    const actual = await this.prisma.sesionPortal.findUniqueOrThrow({
      where: { id: sesion.id },
    });
    return this.resultado(actual, nuevo, cuenta.debeCambiarPassword);
  }

  async logout(
    cuenta: CuentaAutenticada,
    todas: boolean,
    ctx: ContextoPeticionPortal,
  ): Promise<void> {
    if (todas) await this.sesiones.revocarDeCuenta(cuenta.id, 'LOGOUT_TODAS');
    else await this.sesiones.revocar(cuenta.sesionId, 'LOGOUT');
    await this.auditoria.registrar({
      cuentaPacienteId: cuenta.id,
      accion: todas ? 'PORTAL_LOGOUT_TODAS' : 'PORTAL_LOGOUT',
      entidad: 'SesionPortal',
      entidadId: cuenta.sesionId,
      ip: truncarIp(ctx.ip),
      cliente: cuenta.cliente,
    });
  }

  // ---------- Contraseña ----------

  /**
   * Comprueba la contraseña actual (cambio de contraseña, celular/correo, borrado de cuenta). Un
   * fallo cuenta para el bloqueo igual que en el login: un access token robado no permite adivinarla.
   */
  async exigirPasswordActual(
    cuentaId: string,
    password: string,
    ctx: ContextoClientePortal,
  ) {
    const cuenta = await this.prisma.cuentaPaciente.findFirst({
      where: { id: cuentaId },
    });
    if (!cuenta) throw errorApi(401, 'SESION_INVALIDA', 'Sesión no válida');
    // Bloqueada (cuenta o cuenta+IP): mismo 401 que una clave mala y SIN ejecutar Argon2, para que
    // un access token robado no pueda seguir adivinando ni consumir CPU.
    const ahora = new Date();
    const ipHash = this.hmacIp(ctx.ip);
    const bloqueoIp = await this.prisma.bloqueoIpPortal.findUnique({
      where: {
        cuentaPacienteId_ipHash: { cuentaPacienteId: cuenta.id, ipHash },
      },
    });
    if (
      (cuenta.bloqueadoHasta && cuenta.bloqueadoHasta > ahora) ||
      (bloqueoIp?.bloqueadoHasta && bloqueoIp.bloqueadoHasta > ahora)
    ) {
      throw errorApi(
        401,
        'PASSWORD_ACTUAL_INCORRECTA',
        'Contraseña actual incorrecta',
      );
    }
    const ok = await this.argon.verificar(cuenta.passwordHash, password);
    if (!ok) {
      await this.auditoria.registrar({
        cuentaPacienteId: cuenta.id,
        accion: 'PORTAL_PASSWORD_CAMBIO_FALLIDO',
        entidad: 'CuentaPaciente',
        entidadId: cuenta.id,
        cambio: { motivo: 'PASSWORD_ACTUAL_INCORRECTA' },
        ip: truncarIp(ctx.ip),
        cliente: ctx.cliente,
      });
      await this.registrarFallo(cuenta.id, ipHash, ctx);
      throw errorApi(
        401,
        'PASSWORD_ACTUAL_INCORRECTA',
        'Contraseña actual incorrecta',
      );
    }
    return cuenta;
  }

  async cambiarPassword(
    actual: CuentaAutenticada,
    dto: { passwordActual: string; passwordNueva: string },
    ctx: ContextoPeticionPortal,
  ): Promise<void> {
    const contexto = { ...ctx, cliente: actual.cliente };
    const cuenta = await this.exigirPasswordActual(
      actual.id,
      dto.passwordActual,
      contexto,
    );
    const error = validarPasswordPortal(dto.passwordNueva, {
      nombres: cuenta.nombres,
      apellidos: cuenta.apellidos,
      celular: cuenta.celularNormalizado,
      correo: cuenta.correoNormalizado,
    });
    if (error) {
      throw errorApi(422, error, 'La contraseña nueva no cumple la política');
    }
    if (dto.passwordNueva === dto.passwordActual) {
      throw errorApi(
        422,
        'PASSWORD_IGUAL',
        'La contraseña nueva debe ser distinta',
      );
    }
    const nuevoHash = await this.argon.hash(dto.passwordNueva);
    const eraTemporal = cuenta.debeCambiarPassword;
    await this.prisma.$transaction(async (tx) => {
      await tx.cuentaPaciente.update({
        where: { id: cuenta.id },
        data: {
          passwordHash: nuevoHash,
          debeCambiarPassword: false,
          passwordTemporalExpiraEn: null,
          intentosFallidos: 0,
          version: { increment: 1 },
        },
      });
      await this.sesiones.revocarDeCuenta(
        cuenta.id,
        'PASSWORD',
        actual.sesionId,
        tx,
      );
      await this.comun.notificar(tx, {
        cuentaId: cuenta.id,
        tipo: 'PASSWORD_CAMBIADA',
        claveDedupe: `PASSWORD_CAMBIADA:${cuenta.id}:${Date.now()}`,
      });
      await this.auditoria.registrar(
        {
          cuentaPacienteId: cuenta.id,
          accion: 'PORTAL_PASSWORD_CAMBIADO',
          entidad: 'CuentaPaciente',
          entidadId: cuenta.id,
          cambio: { eraTemporal },
          ip: truncarIp(ctx.ip),
          cliente: actual.cliente,
        },
        tx,
      );
      // M8 / A2: el personal de las clínicas enlazadas (incluidas las suspendidas) lo ve en /avisos.
      await this.comun.auditarEnClinicas(
        tx,
        cuenta.id,
        'PORTAL_PASSWORD_CAMBIADO',
        { eraTemporal },
        { ip: ctx.ip, cliente: actual.cliente },
      );
    });
  }
}
