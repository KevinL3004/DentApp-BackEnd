import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { errorApi } from '../../common/error-api';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { CorreoService } from '../correo/correo.service';
import { correoRestablecimiento } from '../correo/plantillas';
import { ROLES_PERSONAL } from './auth.constants';
import { generarTokenOpaco, sha256Hex } from './cripto';
import { FORMATO_TOKEN_CONFIANZA } from './dispositivos-confianza.service';
import { validarPassword } from './password-politica';
import { PasswordService } from './password.service';
import { ContextoPeticion, SesionesService } from './sesiones.service';

/** Vigencia del enlace de restablecimiento. */
export const MINUTOS_ENLACE = 30;
/** Solicitudes por usuario y hora (contadas en la BD, también las invalidadas). */
export const MAX_SOLICITUDES_HORA = 3;

const enlaceInvalido = () =>
  errorApi(
    400,
    'ENLACE_INVALIDO',
    'El enlace no es válido o ya expiró. Solicita uno nuevo.',
  );

type Resultado = 'ENVIADO' | 'NO_ENVIADO' | 'LIMITE' | 'NO_APLICA';

/**
 * «Olvidé mi contraseña» del personal (el portal tiene su propio flujo). Sin enumeración: la
 * solicitud se procesa en segundo plano y la respuesta no depende de si el correo existe.
 */
@Injectable()
export class RecuperacionPasswordService implements OnModuleDestroy {
  private readonly log = new Logger('RecuperacionPassword');
  private readonly pendientes = new Set<Promise<void>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly passwords: PasswordService,
    private readonly sesiones: SesionesService,
    private readonly auditoria: AuditoriaService,
    private readonly correo: CorreoService,
  ) {}

  /**
   * No espera nada: la consulta, el token y el envío por SMTP (segundos) van en segundo plano, así
   * el tiempo de respuesta es el mismo exista o no la cuenta. Los errores solo se registran.
   */
  solicitar(correo: string, ctx: ContextoPeticion): void {
    const trabajo = this.procesar(correo, ctx)
      .catch((e: unknown) => {
        this.log.error(
          `Fallo al procesar una solicitud: ${e instanceof Error ? e.name : 'Error'}`,
        );
      })
      .finally(() => this.pendientes.delete(trabajo));
    this.pendientes.add(trabajo);
  }

  /** Espera las solicitudes en curso (apagado ordenado y pruebas). */
  async esperarPendientes(): Promise<void> {
    await Promise.allSettled([...this.pendientes]);
  }

  onModuleDestroy() {
    return this.esperarPendientes();
  }

  private async procesar(correo: string, ctx: ContextoPeticion) {
    const usuario = await this.prisma.usuario.findUnique({
      where: { correo },
    });
    if (!usuario) return;

    let resultado: Resultado;
    let token: string | null = null;
    if (usuario.borradoEn || !ROLES_PERSONAL.includes(usuario.rol)) {
      resultado = 'NO_APLICA';
    } else {
      token = await this.prisma.$transaction(async (tx) => {
        // Serializa las solicitudes del mismo usuario para que el tope no se pase con concurrencia.
        await tx.$queryRaw`SELECT id FROM usuarios WHERE id = ${usuario.id}::uuid FOR NO KEY UPDATE`;
        const ahora = new Date();
        const recientes = await tx.restablecimientoPassword.count({
          where: {
            usuarioId: usuario.id,
            creadoEn: { gte: new Date(ahora.getTime() - 3_600_000) },
          },
        });
        if (recientes >= MAX_SOLICITUDES_HORA) return null;
        // Solo vale el último enlace.
        await tx.restablecimientoPassword.updateMany({
          where: { usuarioId: usuario.id, usadoEn: null, borradoEn: null },
          data: { borradoEn: ahora },
        });
        const nuevo = generarTokenOpaco();
        await tx.restablecimientoPassword.create({
          data: {
            clinicaId: usuario.clinicaId,
            usuarioId: usuario.id,
            tokenHash: sha256Hex(nuevo),
            expiraEn: new Date(ahora.getTime() + MINUTOS_ENLACE * 60_000),
          },
        });
        return nuevo;
      });
      if (!token) {
        resultado = 'LIMITE';
      } else {
        // Fragmento (#t=): el navegador no lo envía al servidor ni en el Referer.
        const enlace = `${this.config.getOrThrow<string>('URL_WEB')}/restablecer-password#t=${token}`;
        const plantilla = correoRestablecimiento(enlace, MINUTOS_ENLACE);
        const enviado = await this.correo.enviar({
          para: usuario.correo,
          ...plantilla,
        });
        resultado = enviado ? 'ENVIADO' : 'NO_ENVIADO';
      }
    }
    await this.auditoria.registrar({
      clinicaId: usuario.clinicaId,
      usuarioId: usuario.id,
      accion: 'PASSWORD_OLVIDO_SOLICITADO',
      entidad: 'Usuario',
      entidadId: usuario.id,
      cambio: { resultado },
      ip: ctx.ip,
      cliente: 'WEB',
      userAgent: ctx.userAgent,
    });
  }

  /**
   * Aplica la contraseña nueva con un token válido (no usado, no invalidado, no vencido). Cualquier
   * problema con el token o la cuenta da el mismo error. No toca el MFA.
   */
  async restablecer(
    token: string,
    nuevaPassword: string,
    ctx: ContextoPeticion,
  ): Promise<void> {
    if (!FORMATO_TOKEN_CONFIANZA.test(token)) throw enlaceInvalido();
    const registro = await this.prisma.restablecimientoPassword.findUnique({
      where: { tokenHash: sha256Hex(token) },
      include: { usuario: true },
    });
    const ahora = new Date();
    if (
      !registro ||
      registro.usadoEn ||
      registro.borradoEn ||
      registro.expiraEn <= ahora ||
      registro.usuario.borradoEn ||
      !ROLES_PERSONAL.includes(registro.usuario.rol)
    ) {
      throw enlaceInvalido();
    }
    const usuario = registro.usuario;
    const error = validarPassword(nuevaPassword, usuario);
    if (error) {
      throw errorApi(400, error, 'La contraseña nueva no cumple la política');
    }
    if (await this.passwords.verificar(usuario.passwordHash, nuevaPassword)) {
      throw errorApi(
        400,
        'PASSWORD_IGUAL',
        'La contraseña nueva debe ser distinta',
      );
    }
    const passwordHash = await this.passwords.hash(nuevaPassword);
    await this.prisma.$transaction(async (tx) => {
      const ahoraTx = new Date();
      // Consumo atómico: de dos usos simultáneos solo uno cambia la contraseña.
      const consumido = await tx.restablecimientoPassword.updateMany({
        where: {
          id: registro.id,
          usadoEn: null,
          borradoEn: null,
          expiraEn: { gt: ahoraTx },
        },
        data: { usadoEn: ahoraTx },
      });
      if (consumido.count !== 1) throw enlaceInvalido();
      const r = await tx.usuario.updateMany({
        where: {
          id: usuario.id,
          clinicaId: usuario.clinicaId,
          borradoEn: null,
        },
        data: {
          passwordHash,
          debeCambiarPassword: false,
          passwordTemporalExpiraEn: null,
          intentosFallidos: 0,
          bloqueadoHasta: null,
        },
      });
      if (r.count !== 1) throw enlaceInvalido();
      await tx.restablecimientoPassword.updateMany({
        where: { usuarioId: usuario.id, usadoEn: null, borradoEn: null },
        data: { borradoEn: ahoraTx },
      });
      // Todas las sesiones y todos los dispositivos de confianza (el motivo los incluye).
      await this.sesiones.revocarDeUsuario(
        usuario.clinicaId,
        usuario.id,
        'RESTABLECIMIENTO',
        undefined,
        tx,
      );
      await this.auditoria.registrar(
        {
          clinicaId: usuario.clinicaId,
          usuarioId: usuario.id,
          accion: 'PASSWORD_RESTABLECIDO',
          entidad: 'Usuario',
          entidadId: usuario.id,
          ip: ctx.ip,
          cliente: 'WEB',
          userAgent: ctx.userAgent,
        },
        tx,
      );
    });
  }
}
