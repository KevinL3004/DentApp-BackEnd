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

type Resultado =
  | 'ENVIADO'
  | 'NO_ENVIADO'
  | 'VIGENTE'
  | 'LIMITE'
  | 'LIMITE_GLOBAL'
  | 'NO_APLICA';

/** Candado asesor (de transacción) que serializa todas las solicitudes: los topes no se pasan. */
const CANDADO_SOLICITUDES = 'dentapp:restablecimiento-password';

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
    if (usuario.borradoEn || !ROLES_PERSONAL.includes(usuario.rol)) {
      resultado = 'NO_APLICA';
    } else {
      const r = await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${CANDADO_SOLICITUDES}))`;
        const ahora = new Date();
        const haceUnaHora = new Date(ahora.getTime() - 3_600_000);
        // Con un enlace vigente no se anula ni se envía otro: un tercero que conozca el correo no
        // puede invalidar el enlace que la víctima acaba de recibir. Sigue valiendo el vigente.
        const vigente = await tx.restablecimientoPassword.findFirst({
          where: {
            usuarioId: usuario.id,
            usadoEn: null,
            borradoEn: null,
            expiraEn: { gt: ahora },
          },
          select: { id: true },
        });
        if (vigente) return { resultado: 'VIGENTE' as const };
        const recientes = await tx.restablecimientoPassword.count({
          where: { usuarioId: usuario.id, creadoEn: { gte: haceUnaHora } },
        });
        if (recientes >= MAX_SOLICITUDES_HORA) {
          return { resultado: 'LIMITE' as const };
        }
        // Tope global (protege la cuota del proveedor de correo ante un abuso con muchos correos).
        const globales = await tx.restablecimientoPassword.count({
          where: { creadoEn: { gte: haceUnaHora } },
        });
        if (
          globales >=
          this.config.getOrThrow<number>('RESTABLECIMIENTO_MAX_POR_HORA')
        ) {
          return { resultado: 'LIMITE_GLOBAL' as const };
        }
        const nuevo = generarTokenOpaco();
        await tx.restablecimientoPassword.create({
          data: {
            clinicaId: usuario.clinicaId,
            usuarioId: usuario.id,
            tokenHash: sha256Hex(nuevo),
            expiraEn: new Date(ahora.getTime() + MINUTOS_ENLACE * 60_000),
          },
        });
        return { resultado: 'CREADO' as const, token: nuevo };
      });
      if (r.resultado === 'LIMITE_GLOBAL') {
        // Alerta operativa sin datos personales.
        this.log.warn(
          'Tope global de enlaces de restablecimiento alcanzado (RESTABLECIMIENTO_MAX_POR_HORA)',
        );
      }
      if (r.resultado !== 'CREADO') {
        resultado = r.resultado;
      } else {
        const token = r.token;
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
      // El cliente que pide el enlace no se conoce (web o app): no se inventa.
      cliente: null,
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
