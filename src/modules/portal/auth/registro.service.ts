import { HttpException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { Prisma } from '../../../generated/prisma/client';
import { errorApi } from '../../../common/error-api';
import {
  hmacDominio,
  hmacDpi,
  interpretarIdentificador,
  normalizarCelular,
  normalizarCorreoAcceso,
  truncarIp,
} from '../../../common/identificadores';
import { LimiteUsuarioService } from '../../../common/limite-usuario.service';
import { PrismaService } from '../../../prisma/prisma.service';
import { AuditoriaService } from '../../auditoria/auditoria.service';
import { cifrarSecreto, sha256Hex } from '../../auth/cripto';
import { esMayorDeEdad } from '../contexto-portal.service';
import { ArgonLimitadoService } from './argon-limitado.service';
import { validarPasswordPortal } from './password-portal';
import { MS_DIA, MS_HORA } from './portal.constants';
import {
  RegistroPortalDto,
  SolicitarBorradoDto,
  SolicitudAccesoDto,
} from './registro.dto';

export interface ContextoRegistro {
  ip?: string | null;
  userAgent?: string | null;
}

const RESPUESTA_REVISION = { estado: 'EN_REVISION' } as const;
export type RespuestaRevision = typeof RESPUESTA_REVISION;

/** Fecha de calendario `YYYY-MM-DD` válida, no futura y desde 1900; si no, null. */
export function parsearFecha(texto: string): Date | null {
  const f = new Date(`${texto}T00:00:00.000Z`);
  if (Number.isNaN(f.getTime()) || f.toISOString().slice(0, 10) !== texto) {
    return null;
  }
  return f.getUTCFullYear() >= 1900 && f.getTime() <= Date.now() ? f : null;
}

const validacion = (mensaje: string) => errorApi(400, 'VALIDACION', mensaje);

@Injectable()
export class RegistroService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly argon: ArgonLimitadoService,
    private readonly auditoria: AuditoriaService,
    private readonly limite: LimiteUsuarioService,
  ) {}

  private clinicaPorSlug(slug: string) {
    return this.prisma.clinica.findFirst({
      where: { portalSlug: slug, portalActivo: true, borradoEn: null },
      select: { id: true, nombre: true, logoUrl: true, zonaHoraria: true },
    });
  }

  /** Nombre (y logo) de la clínica para el formulario. 404 uniforme si no existe o está inactiva. */
  async clinicaPublica(slug: string) {
    const c = /^[a-z0-9-]{1,40}$/.test(slug)
      ? await this.clinicaPorSlug(slug)
      : null;
    if (!c) throw errorApi(404, 'NO_ENCONTRADO', 'No encontrado');
    return { nombre: c.nombre, ...(c.logoUrl ? { logoUrl: c.logoUrl } : {}) };
  }

  /**
   * Registro: SIEMPRE el mismo 202. Dentro de cuota siempre se calcula Argon2 (mismo coste con o
   * sin coincidencia, slug inexistente…); fuera de cuota no. Solo la validación de forma propia da 422
   * (§2.1, §2.7 M3). Ninguna cuenta se activa sola: todo pasa por el personal (RN-PP-01).
   */
  async registrar(
    dto: RegistroPortalDto,
    ctx: ContextoRegistro,
  ): Promise<RespuestaRevision> {
    const celular = dto.celular ? normalizarCelular(dto.celular) : null;
    const correo = dto.correo ? normalizarCorreoAcceso(dto.correo) : null;
    if ((dto.celular && !celular) || (dto.correo && !correo)) {
      throw validacion('Celular o correo no válido');
    }
    if (!celular && !correo) {
      throw validacion('Indica un celular o un correo');
    }
    const nacimiento = parsearFecha(dto.fechaNacimiento);
    if (!nacimiento) throw validacion('Fecha de nacimiento no válida');

    if (
      dto.terminosVersion !==
        this.config.getOrThrow<string>('PORTAL_TERMINOS_VERSION') ||
      dto.privacidadVersion !==
        this.config.getOrThrow<string>('PORTAL_PRIVACIDAD_VERSION')
    ) {
      throw errorApi(
        422,
        'TERMINOS_DESACTUALIZADOS',
        'Los términos o el aviso de privacidad cambiaron; vuelve a aceptarlos',
      );
    }
    const clinica = await this.clinicaPorSlug(dto.clinicaSlug);
    // La mayoría de edad se evalúa en la zona de la clínica; sin clínica, en la de Guatemala.
    const zona = clinica?.zonaHoraria ?? 'America/Guatemala';
    if (esMayorDeEdad(nacimiento, zona) === false) {
      throw errorApi(
        422,
        'MENOR_DE_EDAD',
        'Si eres menor de edad, la solicitud debe hacerla tu madre, padre o tutor',
      );
    }
    const errorPassword = validarPasswordPortal(dto.password, {
      nombres: dto.nombres,
      apellidos: dto.apellidos,
      celular,
      correo,
    });
    if (errorPassword) {
      throw errorApi(
        422,
        'PASSWORD_DEBIL',
        'La contraseña no cumple la política (mínimo 12 caracteres, no común)',
      );
    }

    // La cuota va ANTES de Argon2 (auditoría final): fuera de cuota no se ocupa el semáforo que el
    // registro comparte con el login del portal. Ese 202 es más rápido, pero solo revela el estado de
    // la cuota de quien pregunta (su IP y su par identificador+IP), no si una cuenta o clínica existe.
    if (!this.dentroDeCuota(celular ?? correo!, ctx.ip)) {
      await this.auditarRechazo(ctx);
      return RESPUESTA_REVISION;
    }

    // Dentro de cuota, Argon2 SIEMPRE (también si luego no se crea nada): igual coste y tiempo con
    // clínica inexistente, identificador en uso o duplicado.
    const passwordHash = await this.argon.hash(dto.password);

    if (!clinica) {
      await this.auditarRechazo(ctx);
      return RESPUESTA_REVISION;
    }

    try {
      await this.crearSolicitud({
        dto,
        celular,
        correo,
        nacimiento,
        passwordHash,
        clinicaId: clinica.id,
        ctx,
      });
    } catch (e) {
      // Carrera o duplicado (solicitud pendiente, identificador): misma respuesta, sin crear nada.
      if (
        !(e instanceof Prisma.PrismaClientKnownRequestError) ||
        e.code !== 'P2002'
      ) {
        throw e;
      }
    }
    return RESPUESTA_REVISION;
  }

  private auditarRechazo(ctx: ContextoRegistro) {
    return this.auditoria.registrar({
      accion: 'PORTAL_REGISTRO_RECHAZADO',
      entidad: 'SolicitudPortal',
      cambio: { resultado: 'RECHAZADO' },
      ip: truncarIp(ctx.ip),
    });
  }

  /** 5/h por IP y 3/día por (celular|correo, IP): la cuota es por par, nadie agota la de un tercero. */
  private dentroDeCuota(identificador: string, ip?: string | null): boolean {
    const ipClave = ip ?? 'desconocida';
    try {
      this.limite.consumir(
        'portal-registro-ip',
        sha256Hex(ipClave),
        1,
        5,
        MS_HORA,
      );
      this.limite.consumir(
        'portal-registro-par',
        sha256Hex(`${identificador}|${ipClave}`),
        1,
        3,
        MS_DIA,
      );
      return true;
    } catch (e) {
      if (e instanceof HttpException && e.getStatus() === 429) return false;
      throw e;
    }
  }

  private async crearSolicitud(a: {
    dto: RegistroPortalDto;
    celular: string | null;
    correo: string | null;
    nacimiento: Date;
    passwordHash: string;
    clinicaId: string;
    ctx: ContextoRegistro;
  }) {
    const { dto, celular, correo } = a;
    const enUso = await this.prisma.cuentaPaciente.findFirst({
      where: {
        OR: [
          ...(celular ? [{ celularNormalizado: celular }] : []),
          ...(correo ? [{ correoNormalizado: correo }] : []),
        ],
      },
      select: { id: true },
    });
    const solicitudId = randomUUID();
    const dpiDatos = dto.dpi
      ? this.datosDpi(dto.dpi, `solicitud:${solicitudId}`)
      : {};
    const ahora = new Date();
    const cuentaId = await this.prisma.$transaction(async (tx) => {
      let cuentaPacienteId: string | null = null;
      if (!enUso) {
        const cuenta = await tx.cuentaPaciente.create({
          data: {
            nombres: dto.nombres,
            apellidos: dto.apellidos,
            fechaNacimiento: a.nacimiento,
            celularNormalizado: celular,
            correoNormalizado: correo,
            passwordHash: a.passwordHash,
            terminosVersion: dto.terminosVersion,
            terminosAceptadosEn: ahora,
            privacidadVersion: dto.privacidadVersion,
            privacidadAceptadaEn: ahora,
          },
        });
        cuentaPacienteId = cuenta.id;
      }
      await tx.solicitudPortal.create({
        data: {
          id: solicitudId,
          clinicaId: a.clinicaId,
          cuentaPacienteId,
          tipo: 'TITULAR',
          nombres: dto.nombres,
          apellidos: dto.apellidos,
          fechaNacimiento: a.nacimiento,
          celular,
          correo,
          identificadorEnUso: !!enUso,
          ...dpiDatos,
        },
      });
      await this.auditoria.registrar(
        {
          clinicaId: a.clinicaId,
          cuentaPacienteId,
          accion: 'PORTAL_REGISTRO_RECIBIDO',
          entidad: 'SolicitudPortal',
          entidadId: solicitudId,
          ip: truncarIp(a.ctx.ip),
          userAgent: a.ctx.userAgent,
        },
        tx,
      );
      return cuentaPacienteId;
    });
    return cuentaId;
  }

  private datosDpi(dpi: string, aad: string) {
    return {
      dpiHmac: hmacDpi(this.config.getOrThrow<string>('DPI_HMAC_KEY'), dpi),
      dpiCifrado: cifrarSecreto(
        this.config.getOrThrow<string>('DATOS_PERSONALES_KEY'),
        aad,
        dpi,
      ),
    };
  }

  // ---------- Solicitud autenticada (otra clínica o un menor) ----------

  async solicitarAcceso(
    cuentaId: string,
    dto: SolicitudAccesoDto,
    ctx: ContextoRegistro,
  ): Promise<RespuestaRevision> {
    this.limite.consumir('portal-solicitudes', cuentaId, 1, 5, MS_DIA);
    const cuenta = await this.prisma.cuentaPaciente.findFirst({
      where: { id: cuentaId },
    });
    if (!cuenta) throw errorApi(401, 'SESION_INVALIDA', 'Sesión no válida');

    let declarado: {
      nombres: string;
      apellidos: string;
      fechaNacimiento: Date;
      dpi?: string;
    };
    if (dto.tipo === 'TUTOR') {
      if (!dto.menor) throw validacion('Indica los datos del menor');
      const f = parsearFecha(dto.menor.fechaNacimiento);
      if (!f) throw validacion('Fecha de nacimiento no válida');
      declarado = { ...dto.menor, fechaNacimiento: f };
      if (esMayorDeEdad(f, 'America/Guatemala')) {
        throw validacion('La persona indicada no es menor de edad');
      }
    } else {
      if (dto.menor)
        throw validacion('Una solicitud propia no lleva datos de menor');
      declarado = {
        nombres: cuenta.nombres,
        apellidos: cuenta.apellidos,
        fechaNacimiento: cuenta.fechaNacimiento,
        dpi: dto.dpi,
      };
    }

    // Neutral: clínica inexistente, inactiva o duplicado → mismo 202 sin crear nada.
    const clinica = await this.clinicaPorSlug(dto.clinicaSlug);
    if (!clinica) return RESPUESTA_REVISION;
    const solicitudId = randomUUID();
    try {
      await this.prisma.$transaction(async (tx) => {
        const duplicada = await tx.solicitudPortal.findFirst({
          where: {
            clinicaId: clinica.id,
            cuentaPacienteId: cuentaId,
            tipo: dto.tipo,
            estado: 'PENDIENTE',
            ...(dto.tipo === 'TUTOR'
              ? {
                  nombres: declarado.nombres,
                  apellidos: declarado.apellidos,
                  fechaNacimiento: declarado.fechaNacimiento,
                }
              : {}),
          },
          select: { id: true },
        });
        if (duplicada) return;
        if (dto.tipo === 'TITULAR') {
          const yaEnlazado = await tx.enlacePortal.findFirst({
            where: {
              cuentaPacienteId: cuentaId,
              clinicaId: clinica.id,
              relacion: 'TITULAR',
              revocadoEn: null,
            },
            select: { id: true },
          });
          if (yaEnlazado) return;
        }
        await tx.solicitudPortal.create({
          data: {
            id: solicitudId,
            clinicaId: clinica.id,
            cuentaPacienteId: cuentaId,
            tipo: dto.tipo,
            nombres: declarado.nombres,
            apellidos: declarado.apellidos,
            fechaNacimiento: declarado.fechaNacimiento,
            celular: dto.tipo === 'TITULAR' ? cuenta.celularNormalizado : null,
            correo: dto.tipo === 'TITULAR' ? cuenta.correoNormalizado : null,
            ...(declarado.dpi
              ? this.datosDpi(declarado.dpi, `solicitud:${solicitudId}`)
              : {}),
          },
        });
        await this.auditoria.registrar(
          {
            clinicaId: clinica.id,
            cuentaPacienteId: cuentaId,
            accion: 'PORTAL_SOLICITUD_CREADA',
            entidad: 'SolicitudPortal',
            entidadId: solicitudId,
            cambio: { tipo: dto.tipo },
            ip: truncarIp(ctx.ip),
          },
          tx,
        );
      });
    } catch (e) {
      if (
        !(e instanceof Prisma.PrismaClientKnownRequestError) ||
        e.code !== 'P2002'
      ) {
        throw e;
      }
    }
    return RESPUESTA_REVISION;
  }

  // ---------- Solicitud de borrado sin sesión (Play Store) ----------

  /** Siempre 202. Crea la solicitud solo si la clínica y el identificador son válidos y no hay otra pendiente. */
  async solicitarBorrado(
    dto: SolicitarBorradoDto,
    ctx: ContextoRegistro,
  ): Promise<RespuestaRevision> {
    const ident = interpretarIdentificador(dto.identificador);
    try {
      this.limite.consumir(
        'portal-borrado-ip',
        sha256Hex(ctx.ip ?? 'desconocida'),
        1,
        5,
        MS_HORA,
      );
    } catch (e) {
      if (e instanceof HttpException && e.getStatus() === 429) {
        return RESPUESTA_REVISION;
      }
      throw e;
    }
    const clinica = ident ? await this.clinicaPorSlug(dto.clinicaSlug) : null;
    if (!ident || !clinica) return RESPUESTA_REVISION;
    const identificadorHmac = this.hmacIdentificador(ident.valor);
    try {
      await this.prisma.$transaction(async (tx) => {
        const s = await tx.solicitudBorradoPortal.create({
          data: { clinicaId: clinica.id, identificadorHmac },
        });
        await this.auditoria.registrar(
          {
            clinicaId: clinica.id,
            accion: 'PORTAL_BORRADO_SOLICITADO',
            entidad: 'SolicitudBorradoPortal',
            entidadId: s.id,
            ip: truncarIp(ctx.ip),
          },
          tx,
        );
      });
    } catch (e) {
      if (
        !(e instanceof Prisma.PrismaClientKnownRequestError) ||
        e.code !== 'P2002'
      ) {
        throw e;
      }
    }
    return RESPUESTA_REVISION;
  }

  /** HMAC del celular/correo normalizado (dominio `borrado`): nunca el identificador en claro. */
  hmacIdentificador(valorNormalizado: string): string {
    return hmacDominio(
      this.config.getOrThrow<string>('DPI_HMAC_KEY'),
      'borrado',
      valorNormalizado,
    );
  }
}
