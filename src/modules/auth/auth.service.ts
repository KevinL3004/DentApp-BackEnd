import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Secret, TOTP } from 'otpauth';
import { toDataURL } from 'qrcode';
import { Cliente } from '../../generated/prisma/enums';
import { Prisma, Usuario } from '../../generated/prisma/client';
import { errorApi } from '../../common/error-api';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { AUDIENCIA_MFA, EMISOR, ROLES_PERSONAL } from './auth.constants';
import { UsuarioAutenticado } from './auth.tipos';
import {
  cifrarSecreto,
  descifrarSecreto,
  generarCodigosRecuperacion,
  normalizarCodigoRecuperacion,
  sha256Hex,
} from './cripto';
import { DispositivosConfianzaService } from './dispositivos-confianza.service';
import { validarPassword } from './password-politica';
import { PasswordService } from './password.service';
import { ContextoPeticion, SesionesService } from './sesiones.service';

type Etapa = 'VERIFICAR' | 'CONFIGURAR';

export interface ContextoCliente extends ContextoPeticion {
  cliente: Cliente;
}

export interface ResultadoSesion {
  accessToken: string;
  accessExpiraEn: Date;
  usuario: {
    id: string;
    nombre: string;
    correo: string;
    rol: string;
    clinicaId: string;
    debeCambiarPassword: boolean;
  };
  refreshToken: string;
  cliente: Cliente;
  sesionExpiraEn: Date;
  /** Token de dispositivo de confianza recién emitido (WEB: cookie; MOVIL: cuerpo). */
  dispositivoConfianza?: { token: string; expiraEn: Date };
}

/** Login: o hay que pasar por el MFA, o un dispositivo de confianza lo saltó y ya hay sesión. */
export type ResultadoLogin =
  | { mfaToken: string; siguientePaso: Etapa }
  | { siguientePaso: 'COMPLETADO'; resultado: ResultadoSesion };

interface PayloadMfa {
  sub?: unknown;
  etapa?: unknown;
  cliente?: unknown;
  dispositivoId?: unknown;
}

const PASO_TOTP_S = 30;
const credencialesInvalidas = () =>
  errorApi(401, 'CREDENCIALES_INVALIDAS', 'Credenciales inválidas');
/** mfaToken vencido o inválido: el cliente debe volver al login (≠ CODIGO_INVALIDO, que es un TOTP erróneo). */
const mfaTokenInvalido = () =>
  errorApi(
    401,
    'MFA_TOKEN_INVALIDO',
    'La verificación expiró; inicia sesión de nuevo',
  );
const codigoInvalido = () =>
  errorApi(401, 'CODIGO_INVALIDO', 'Código inválido');

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly jwt: JwtService,
    private readonly passwords: PasswordService,
    private readonly sesiones: SesionesService,
    private readonly auditoria: AuditoriaService,
    private readonly dispositivos: DispositivosConfianzaService,
  ) {}

  // ---------- Login, paso 1 ----------

  async login(
    dto: {
      correo: string;
      password: string;
      dispositivoId: string;
      dispositivoConfianza?: string;
    },
    ctx: ContextoCliente,
  ): Promise<ResultadoLogin> {
    const usuario = await this.prisma.usuario.findUnique({
      where: { correo: dto.correo },
    });
    // Siempre se ejecuta la verificación (con hash de relleno si no existe) para igualar tiempos.
    const passwordOk = await this.passwords.verificar(
      usuario?.passwordHash,
      dto.password,
    );

    let motivo: string | null = null;
    if (!usuario) motivo = 'CORREO_DESCONOCIDO';
    else if (usuario.borradoEn) motivo = 'USUARIO_DESACTIVADO';
    else if (!ROLES_PERSONAL.includes(usuario.rol)) motivo = 'ROL_NO_PERMITIDO';
    else if (this.estaBloqueado(usuario)) motivo = 'CUENTA_BLOQUEADA';
    else if (!passwordOk) motivo = 'PASSWORD_INCORRECTA';
    else if (this.temporalVencida(usuario))
      motivo = 'PASSWORD_TEMPORAL_VENCIDA';

    if (motivo) {
      await this.auditoria.registrar({
        clinicaId: usuario?.clinicaId ?? null,
        usuarioId: usuario?.id ?? null,
        accion: 'LOGIN_FALLIDO',
        entidad: 'Usuario',
        entidadId: usuario?.id ?? null,
        cambio: { motivo },
        ip: ctx.ip,
        cliente: ctx.cliente,
        userAgent: ctx.userAgent,
      });
      // Bloqueada o con contraseña temporal vencida: no suma al contador de bloqueo.
      if (
        usuario &&
        motivo !== 'CUENTA_BLOQUEADA' &&
        motivo !== 'PASSWORD_TEMPORAL_VENCIDA'
      ) {
        await this.registrarFallo(usuario, ctx);
      }
      throw credencialesInvalidas();
    }

    // Todavía no se reinicia el contador: se reinicia al completar el MFA.
    const u = usuario!;
    const etapa: Etapa =
      u.mfaActivo && u.mfaSecretoCifrado ? 'VERIFICAR' : 'CONFIGURAR';
    // Dispositivo de confianza: solo salta la VERIFICACIÓN del MFA ya configurado y nunca con una
    // contraseña temporal pendiente. Si el token no vale, se sigue el flujo normal sin decir por qué.
    if (
      etapa === 'VERIFICAR' &&
      !u.debeCambiarPassword &&
      dto.dispositivoConfianza &&
      (await this.dispositivos.usar(
        dto.dispositivoConfianza,
        {
          usuarioId: u.id,
          cliente: ctx.cliente,
          dispositivoId: dto.dispositivoId,
        },
        ctx,
      ))
    ) {
      const resultado = await this.completarLogin(
        u,
        ctx.cliente,
        dto.dispositivoId,
        ctx,
        false,
      );
      return { siguientePaso: 'COMPLETADO', resultado };
    }
    const mfaToken = await this.jwt.signAsync(
      {
        sub: u.id,
        etapa,
        cliente: ctx.cliente,
        dispositivoId: dto.dispositivoId,
      },
      {
        audience: AUDIENCIA_MFA,
        issuer: EMISOR,
        expiresIn: this.config.getOrThrow<number>('MFA_TOKEN_TTL_S'),
        algorithm: 'HS256',
      },
    );
    return { mfaToken, siguientePaso: etapa };
  }

  // ---------- MFA ----------

  async configurarMfa(mfaToken: string) {
    const { usuario } = await this.leerMfaToken(mfaToken, 'CONFIGURAR');
    if (usuario.mfaActivo) throw credencialesInvalidas();
    const secreto = new Secret({ size: 20 });
    await this.prisma.usuario.update({
      where: { id: usuario.id, clinicaId: usuario.clinicaId },
      data: {
        mfaSecretoCifrado: cifrarSecreto(
          this.config.getOrThrow<string>('MFA_ENCRYPTION_KEY'),
          usuario.id,
          secreto.base32,
        ),
        mfaUltimoPaso: null,
      },
    });
    const otpauthUrl = this.totp(secreto, usuario.correo).toString();
    return {
      otpauthUrl,
      qrDataUrl: await toDataURL(otpauthUrl),
      secretoBase32: secreto.base32,
    };
  }

  async activarMfa(
    mfaToken: string,
    codigo: string,
    ctx: ContextoPeticion,
    recordarDispositivo = true,
  ) {
    const { usuario, cliente, dispositivoId } = await this.leerMfaToken(
      mfaToken,
      'CONFIGURAR',
    );
    const contexto = { ...ctx, cliente };
    // Si el MFA ya está activo, esta etapa no aplica (no se puede sobrescribir el secreto).
    if (usuario.mfaActivo || !usuario.mfaSecretoCifrado) {
      throw credencialesInvalidas();
    }
    if (!(await this.consumirTotp(usuario, codigo))) {
      await this.fallarSegundoFactor(usuario, contexto, 'MFA_INVALIDO');
      throw codigoInvalido();
    }
    const { visibles, hashes } = generarCodigosRecuperacion();
    const { sesion, refreshToken, confianza } = await this.prisma.$transaction(
      async (tx) => {
        const ahora = new Date();
        await tx.usuario.update({
          where: { id: usuario.id, clinicaId: usuario.clinicaId },
          data: { mfaActivo: true, intentosFallidos: 0, bloqueadoHasta: null },
        });
        await tx.codigoRecuperacion.updateMany({
          where: { usuarioId: usuario.id, borradoEn: null },
          data: { borradoEn: ahora },
        });
        await tx.codigoRecuperacion.createMany({
          data: hashes.map((codigoHash) => ({
            clinicaId: usuario.clinicaId,
            usuarioId: usuario.id,
            codigoHash,
          })),
        });
        await this.auditoria.registrar(
          {
            clinicaId: usuario.clinicaId,
            usuarioId: usuario.id,
            accion: 'MFA_CONFIGURADO',
            entidad: 'Usuario',
            entidadId: usuario.id,
            ip: ctx.ip,
            cliente,
            userAgent: ctx.userAgent,
          },
          tx,
        );
        const creada = await this.sesiones.crear(
          {
            usuarioId: usuario.id,
            clinicaId: usuario.clinicaId,
            cliente,
            dispositivoId,
            ip: ctx.ip,
            userAgent: ctx.userAgent,
          },
          tx,
        );
        await this.registrarLoginExitoso(usuario, contexto, tx);
        return {
          ...creada,
          confianza: await this.emitirConfianza(
            usuario,
            cliente,
            dispositivoId,
            ctx,
            recordarDispositivo,
            tx,
          ),
        };
      },
    );
    const resultado = await this.armarResultado(
      usuario,
      sesion,
      refreshToken,
      confianza,
    );
    return { resultado, codigosRecuperacion: visibles };
  }

  async verificarMfa(
    dto: {
      mfaToken: string;
      codigo?: string;
      codigoRecuperacion?: string;
      recordarDispositivo?: boolean;
    },
    ctx: ContextoPeticion,
  ): Promise<ResultadoSesion> {
    if (Boolean(dto.codigo) === Boolean(dto.codigoRecuperacion)) {
      throw errorApi(400, 'SOLICITUD_INVALIDA', 'Indica exactamente un código');
    }
    const { usuario, cliente, dispositivoId } = await this.leerMfaToken(
      dto.mfaToken,
      'VERIFICAR',
    );
    const contexto = { ...ctx, cliente };

    let valido = false;
    let motivoFallo = 'MFA_INVALIDO';
    if (dto.codigo) {
      valido = await this.consumirTotp(usuario, dto.codigo);
    } else if (dto.codigoRecuperacion) {
      motivoFallo = 'CODIGO_RECUPERACION_INVALIDO';
      valido = await this.consumirCodigoRecuperacion(
        usuario,
        dto.codigoRecuperacion,
      );
      if (valido) {
        await this.auditoria.registrar({
          clinicaId: usuario.clinicaId,
          usuarioId: usuario.id,
          accion: 'MFA_CODIGO_RECUPERACION_USADO',
          entidad: 'Usuario',
          entidadId: usuario.id,
          ip: ctx.ip,
          cliente,
          userAgent: ctx.userAgent,
        });
      }
    }
    if (!valido) {
      await this.fallarSegundoFactor(usuario, contexto, motivoFallo);
      throw codigoInvalido();
    }
    return this.completarLogin(
      usuario,
      cliente,
      dispositivoId,
      ctx,
      dto.recordarDispositivo !== false,
    );
  }

  /**
   * Segundo factor superado (TOTP, código de recuperación o dispositivo de confianza): reinicia el
   * contador, crea la sesión y, si se pide, emite el token de dispositivo de confianza.
   */
  private async completarLogin(
    usuario: Usuario,
    cliente: Cliente,
    dispositivoId: string,
    ctx: ContextoPeticion,
    recordarDispositivo: boolean,
  ): Promise<ResultadoSesion> {
    const contexto = { ...ctx, cliente };
    const { sesion, refreshToken, confianza } = await this.prisma.$transaction(
      async (tx) => {
        await tx.usuario.update({
          where: { id: usuario.id, clinicaId: usuario.clinicaId },
          data: { intentosFallidos: 0, bloqueadoHasta: null },
        });
        const creada = await this.sesiones.crear(
          {
            usuarioId: usuario.id,
            clinicaId: usuario.clinicaId,
            cliente,
            dispositivoId,
            ip: ctx.ip,
            userAgent: ctx.userAgent,
          },
          tx,
        );
        await this.registrarLoginExitoso(usuario, contexto, tx);
        return {
          ...creada,
          confianza: await this.emitirConfianza(
            usuario,
            cliente,
            dispositivoId,
            ctx,
            recordarDispositivo,
            tx,
          ),
        };
      },
    );
    return this.armarResultado(usuario, sesion, refreshToken, confianza);
  }

  /**
   * Token de dispositivo de confianza tras un MFA correcto. No se emite si el usuario no lo pidió
   * (equipo compartido) ni con una contraseña temporal pendiente: cambiarla revoca todos los
   * dispositivos, así que el token nacería muerto.
   */
  private emitirConfianza(
    usuario: Usuario,
    cliente: Cliente,
    dispositivoId: string,
    ctx: ContextoPeticion,
    recordarDispositivo: boolean,
    tx: Prisma.TransactionClient,
  ) {
    if (!recordarDispositivo || usuario.debeCambiarPassword) {
      return Promise.resolve(undefined);
    }
    return this.dispositivos.crear(
      {
        usuarioId: usuario.id,
        clinicaId: usuario.clinicaId,
        cliente,
        dispositivoId,
        ip: ctx.ip,
        userAgent: ctx.userAgent,
      },
      tx,
    );
  }

  // ---------- Refresh y logout ----------

  async refrescar(
    refreshToken: string,
    canal: Cliente,
    ctx: ContextoPeticion,
  ): Promise<ResultadoSesion> {
    const { sesion, refreshToken: nuevo } = await this.sesiones.rotar(
      refreshToken,
      canal,
      ctx,
    );
    return this.armarResultado(sesion.usuario, sesion, nuevo);
  }

  async logout(
    actual: UsuarioAutenticado,
    todas: boolean,
    ctx: ContextoPeticion,
  ) {
    await this.prisma.$transaction(async (tx) => {
      if (todas) {
        await this.sesiones.revocarDeUsuario(
          actual.clinicaId,
          actual.id,
          'LOGOUT_TODAS',
          undefined,
          tx,
        );
      } else {
        await this.sesiones.revocar(actual.sesionId, 'LOGOUT', tx);
      }
      await this.auditoria.registrar(
        {
          clinicaId: actual.clinicaId,
          usuarioId: actual.id,
          accion: todas ? 'LOGOUT_TODAS' : 'LOGOUT',
          entidad: 'Sesion',
          entidadId: actual.sesionId,
          ip: ctx.ip,
          cliente: actual.cliente,
          userAgent: ctx.userAgent,
        },
        tx,
      );
    });
  }

  // ---------- Contraseña propia (AU-26, AU-27) ----------

  async cambiarPassword(
    actual: UsuarioAutenticado,
    dto: { actual: string; nueva: string },
    ctx: ContextoPeticion,
  ) {
    const usuario = await this.prisma.usuario.findFirst({
      where: { id: actual.id, clinicaId: actual.clinicaId, borradoEn: null },
    });
    if (!usuario) throw credencialesInvalidas();
    const contexto = { ...ctx, cliente: actual.cliente };

    if (!(await this.passwords.verificar(usuario.passwordHash, dto.actual))) {
      await this.auditoria.registrar({
        clinicaId: usuario.clinicaId,
        usuarioId: usuario.id,
        accion: 'PASSWORD_CAMBIO_FALLIDO',
        entidad: 'Usuario',
        entidadId: usuario.id,
        cambio: { motivo: 'PASSWORD_ACTUAL_INCORRECTA' },
        ip: ctx.ip,
        cliente: contexto.cliente,
        userAgent: ctx.userAgent,
      });
      await this.registrarFallo(usuario, contexto);
      throw errorApi(
        401,
        'PASSWORD_ACTUAL_INCORRECTA',
        'Contraseña actual incorrecta',
      );
    }
    const error = validarPassword(dto.nueva, usuario);
    if (error) {
      throw errorApi(400, error, 'La contraseña nueva no cumple la política');
    }
    if (await this.passwords.verificar(usuario.passwordHash, dto.nueva)) {
      throw errorApi(
        400,
        'PASSWORD_IGUAL',
        'La contraseña nueva debe ser distinta',
      );
    }
    const nuevoHash = await this.passwords.hash(dto.nueva);
    await this.prisma.$transaction(async (tx) => {
      const r = await tx.usuario.updateMany({
        where: { id: usuario.id, clinicaId: usuario.clinicaId },
        data: {
          passwordHash: nuevoHash,
          debeCambiarPassword: false,
          passwordTemporalExpiraEn: null,
          intentosFallidos: 0,
        },
      });
      if (r.count !== 1) throw credencialesInvalidas();
      await this.sesiones.revocarDeUsuario(
        usuario.clinicaId,
        usuario.id,
        'PASSWORD',
        actual.sesionId,
        tx,
      );
      await this.auditoria.registrar(
        {
          clinicaId: usuario.clinicaId,
          usuarioId: usuario.id,
          accion: 'PASSWORD_CAMBIADO',
          entidad: 'Usuario',
          entidadId: usuario.id,
          ip: ctx.ip,
          cliente: contexto.cliente,
          userAgent: ctx.userAgent,
        },
        tx,
      );
    });
  }

  // ---------- Internos ----------

  private temporalVencida(
    u: Pick<Usuario, 'debeCambiarPassword' | 'passwordTemporalExpiraEn'>,
  ): boolean {
    return (
      u.debeCambiarPassword &&
      u.passwordTemporalExpiraEn !== null &&
      u.passwordTemporalExpiraEn <= new Date()
    );
  }

  /** Falla del segundo factor: se audita (AU-30) y suma al contador de bloqueo. */
  private async fallarSegundoFactor(
    usuario: Usuario,
    ctx: ContextoPeticion & { cliente: Cliente },
    motivo: string,
  ) {
    await this.auditoria.registrar({
      clinicaId: usuario.clinicaId,
      usuarioId: usuario.id,
      accion: 'LOGIN_FALLIDO',
      entidad: 'Usuario',
      entidadId: usuario.id,
      cambio: { motivo },
      ip: ctx.ip,
      cliente: ctx.cliente,
      userAgent: ctx.userAgent,
    });
    await this.registrarFallo(usuario, ctx);
  }

  private estaBloqueado(u: Pick<Usuario, 'bloqueadoHasta'>): boolean {
    return u.bloqueadoHasta !== null && u.bloqueadoHasta > new Date();
  }

  private totp(secreto: Secret, correo: string): TOTP {
    return new TOTP({
      issuer: this.config.getOrThrow<string>('TOTP_ISSUER'),
      label: correo,
      algorithm: 'SHA1',
      digits: 6,
      period: PASO_TOTP_S,
      secret: secreto,
    });
  }

  /** Valida el mfaToken y relee al usuario: debe seguir activo, sin bloqueo y ser personal. */
  private async leerMfaToken(token: string, etapa: Etapa) {
    let payload: PayloadMfa;
    try {
      payload = await this.jwt.verifyAsync<PayloadMfa>(token, {
        algorithms: ['HS256'],
        audience: AUDIENCIA_MFA,
        issuer: EMISOR,
      });
    } catch {
      throw mfaTokenInvalido();
    }
    if (
      typeof payload.sub !== 'string' ||
      payload.etapa !== etapa ||
      (payload.cliente !== 'WEB' && payload.cliente !== 'MOVIL') ||
      typeof payload.dispositivoId !== 'string'
    ) {
      throw mfaTokenInvalido();
    }
    const usuario = await this.prisma.usuario.findUnique({
      where: { id: payload.sub },
    });
    if (
      !usuario ||
      usuario.borradoEn ||
      !ROLES_PERSONAL.includes(usuario.rol) ||
      this.estaBloqueado(usuario)
    ) {
      throw credencialesInvalidas();
    }
    return {
      usuario,
      cliente:
        payload.cliente === 'WEB' ? ('WEB' as const) : ('MOVIL' as const),
      dispositivoId: payload.dispositivoId,
    };
  }

  /**
   * Valida el TOTP (ventana ±1) y lo consume: un mismo paso no se acepta dos veces (AU-09).
   * Un fallo al descifrar rechaza el acceso (fail secure).
   */
  private async consumirTotp(
    usuario: Usuario,
    codigo: string,
  ): Promise<boolean> {
    if (!usuario.mfaSecretoCifrado) return false;
    let secreto: Secret;
    try {
      secreto = Secret.fromBase32(
        descifrarSecreto(
          this.config.getOrThrow<string>('MFA_ENCRYPTION_KEY'),
          usuario.id,
          usuario.mfaSecretoCifrado,
        ),
      );
    } catch {
      return false;
    }
    const delta = this.totp(secreto, usuario.correo).validate({
      token: codigo,
      window: 1,
    });
    if (delta === null) return false;
    const paso = Math.floor(Date.now() / 1000 / PASO_TOTP_S) + delta;
    const r = await this.prisma.usuario.updateMany({
      where: {
        id: usuario.id,
        clinicaId: usuario.clinicaId,
        OR: [{ mfaUltimoPaso: null }, { mfaUltimoPaso: { lt: paso } }],
      },
      data: { mfaUltimoPaso: paso },
    });
    return r.count === 1;
  }

  /** Consumo atómico: dos peticiones con el mismo código no pueden ganar ambas. */
  private async consumirCodigoRecuperacion(
    usuario: Usuario,
    codigo: string,
  ): Promise<boolean> {
    const r = await this.prisma.codigoRecuperacion.updateMany({
      where: {
        usuarioId: usuario.id,
        codigoHash: sha256Hex(normalizarCodigoRecuperacion(codigo)),
        usadoEn: null,
        borradoEn: null,
      },
      data: { usadoEn: new Date() },
    });
    return r.count === 1;
  }

  /** Contador compartido (contraseña y MFA): al llegar al máximo bloquea (AU-15). */
  private async registrarFallo(
    usuario: Usuario,
    ctx: ContextoPeticion & { cliente?: Cliente | null },
  ) {
    const max = this.config.getOrThrow<number>('LOGIN_MAX_INTENTOS');
    const actualizado = await this.prisma.usuario.update({
      where: { id: usuario.id, clinicaId: usuario.clinicaId },
      data: { intentosFallidos: { increment: 1 } },
      select: { intentosFallidos: true },
    });
    if (actualizado.intentosFallidos < max) return;
    const minutos = this.config.getOrThrow<number>('LOGIN_BLOQUEO_MIN');
    await this.prisma.usuario.update({
      where: { id: usuario.id, clinicaId: usuario.clinicaId },
      data: {
        intentosFallidos: 0,
        bloqueadoHasta: new Date(Date.now() + minutos * 60_000),
      },
    });
    await this.auditoria.registrar({
      clinicaId: usuario.clinicaId,
      usuarioId: usuario.id,
      accion: 'CUENTA_BLOQUEADA',
      entidad: 'Usuario',
      entidadId: usuario.id,
      cambio: { minutos },
      ip: ctx.ip,
      cliente: ctx.cliente,
      userAgent: ctx.userAgent,
    });
  }

  private registrarLoginExitoso(
    usuario: Usuario,
    ctx: ContextoCliente,
    tx?: Prisma.TransactionClient,
  ) {
    return this.auditoria.registrar(
      {
        clinicaId: usuario.clinicaId,
        usuarioId: usuario.id,
        accion: 'LOGIN_EXITOSO',
        entidad: 'Usuario',
        entidadId: usuario.id,
        ip: ctx.ip,
        cliente: ctx.cliente,
        userAgent: ctx.userAgent,
      },
      tx,
    );
  }

  private async armarResultado(
    usuario: Pick<
      Usuario,
      'id' | 'nombre' | 'correo' | 'rol' | 'clinicaId' | 'debeCambiarPassword'
    >,
    sesion: { id: string; cliente: string; expiraEn: Date },
    refreshToken: string,
    dispositivoConfianza?: { token: string; expiraEn: Date },
  ): Promise<ResultadoSesion> {
    const acceso = await this.sesiones.emitirAccessToken(sesion.id, usuario.id);
    return {
      ...(dispositivoConfianza ? { dispositivoConfianza } : {}),
      ...acceso,
      usuario: {
        id: usuario.id,
        nombre: usuario.nombre,
        correo: usuario.correo,
        rol: usuario.rol,
        clinicaId: usuario.clinicaId,
        debeCambiarPassword: usuario.debeCambiarPassword,
      },
      refreshToken,
      cliente: sesion.cliente as Cliente,
      sesionExpiraEn: sesion.expiraEn,
    };
  }
}
