import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomInt, randomUUID } from 'node:crypto';
import { Prisma } from '../../../generated/prisma/client';
import { errorApi } from '../../../common/error-api';
import {
  celularParcial,
  hmacDpi,
  normalizarCelular,
  normalizarCorreoAcceso,
  truncarIp,
} from '../../../common/identificadores';
import { normalizar } from '../../../common/texto';
import { PrismaService } from '../../../prisma/prisma.service';
import type { AccionAuditoria } from '../../auditoria/acciones';
import { AuditoriaService } from '../../auditoria/auditoria.service';
import { UsuarioAutenticado } from '../../auth/auth.tipos';
import { descifrarSecreto } from '../../auth/cripto';
import { aadPaciente, cifrarDato } from '../../../common/cripto-datos';
import { ArgonLimitadoService } from '../auth/argon-limitado.service';
import { PortalComunService } from '../auth/portal-comun.service';
import {
  ACCIONES_SENSIBLES_POR_HORA,
  LONGITUD_PASSWORD_TEMPORAL,
  MS_HORA,
} from '../auth/portal.constants';
import { RegistroService } from '../auth/registro.service';
import { SesionesPortalService } from '../auth/sesiones-portal.service';
import { esMayorDeEdad } from '../contexto-portal.service';
import {
  AprobarSolicitudDto,
  DenegarSolicitudDto,
  EjecutarBorradoDto,
  PasswordTemporalDto,
  ReactivarEnlaceDto,
  RevocarEnlaceDto,
} from './admin-portal.dto';

type Tx = Prisma.TransactionClient;
export interface CtxAdmin {
  ip?: string | null;
  userAgent?: string | null;
}

/** Sin caracteres ambiguos (0/O, 1/l/I). */
const ALFABETO = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';

/** CSPRNG sin sesgo (`randomInt`), 14 caracteres (§2.7 A1). */
export function generarPasswordTemporalPortal(): string {
  return Array.from(
    { length: LONGITUD_PASSWORD_TEMPORAL },
    () => ALFABETO[randomInt(ALFABETO.length)],
  ).join('');
}

const ACCIONES_LIMITADAS: AccionAuditoria[] = [
  'PORTAL_SOLICITUD_APROBADA',
  'PORTAL_PASSWORD_TEMPORAL_ASIGNADA',
  'PORTAL_ENLACE_REACTIVADO',
];

const noEncontrado = (m = 'No encontrado') => errorApi(404, 'NO_ENCONTRADO', m);
const versionDesactualizada = () =>
  errorApi(409, 'VERSION_DESACTUALIZADA', 'La versión cambió; recarga');
const fechaIso = (d: Date | null | undefined) =>
  d ? d.toISOString().slice(0, 10) : null;

class LimiteExcedido extends Error {}

interface SolicitudBase {
  id: string;
  tipo: 'TITULAR' | 'TUTOR';
  nombres: string;
  apellidos: string;
  fechaNacimiento: Date;
  celular: string | null;
  correo: string | null;
  dpiHmac: string | null;
  dpiCifrado: string | null;
}

@Injectable()
export class AdminPortalService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly argon: ArgonLimitadoService,
    private readonly auditoria: AuditoriaService,
    private readonly comun: PortalComunService,
    private readonly sesiones: SesionesPortalService,
    private readonly registro: RegistroService,
  ) {}

  private claveDpi = () => this.config.getOrThrow<string>('DPI_HMAC_KEY');
  private claveDatos = () =>
    this.config.getOrThrow<string>('DATOS_PERSONALES_KEY');

  private dpiFinalDe(cifrado: string | null, aad: string): string | null {
    if (!cifrado) return null;
    try {
      return descifrarSecreto(this.claveDatos(), aad, cifrado).slice(-4);
    } catch {
      return null;
    }
  }

  // ---------- Límite de 5 acciones sensibles por hora y actor ----------

  /**
   * Ejecuta `fn` en una transacción serializada por actor (candado asesor) y con el conteo de
   * acciones de la última hora leído de la bitácora. La 6.ª → 429 y queda `PORTAL_ACTIVIDAD_LIMITADA`
   * (el DOCTOR lo ve en `/avisos` como «Actividad inusual»).
   */
  private async conLimite<T>(
    actor: UsuarioAutenticado,
    ctx: CtxAdmin,
    fn: (tx: Tx) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${actor.id}, 0))`;
        const n = await tx.auditoria.count({
          where: {
            clinicaId: actor.clinicaId,
            usuarioId: actor.id,
            accion: { in: ACCIONES_LIMITADAS },
            creadoEn: { gt: new Date(Date.now() - MS_HORA) },
          },
        });
        if (n >= ACCIONES_SENSIBLES_POR_HORA) throw new LimiteExcedido();
        return fn(tx);
      });
    } catch (e) {
      if (!(e instanceof LimiteExcedido)) throw e;
      await this.auditoria.registrar({
        clinicaId: actor.clinicaId,
        usuarioId: actor.id,
        accion: 'PORTAL_ACTIVIDAD_LIMITADA',
        entidad: 'Usuario',
        entidadId: actor.id,
        cambio: { acciones: ACCIONES_SENSIBLES_POR_HORA },
        ip: truncarIp(ctx.ip),
        cliente: actor.cliente,
        userAgent: ctx.userAgent,
      });
      throw errorApi(
        429,
        'DEMASIADOS_INTENTOS',
        'Demasiadas acciones de acceso en la última hora',
      );
    }
  }

  // ---------- Bandeja ----------

  async listarSolicitudes(
    clinicaId: string,
    estado: 'PENDIENTE' | 'APROBADA' | 'DENEGADA' | 'VENCIDA' = 'PENDIENTE',
  ) {
    const solicitudes = await this.prisma.solicitudPortal.findMany({
      where: { clinicaId, estado, borradoEn: null },
      orderBy: { creadoEn: 'asc' },
      take: 100,
      include: {
        cuenta: {
          select: { nombres: true, apellidos: true, celularNormalizado: true },
        },
      },
    });
    const zona = await this.zonaDe(clinicaId);
    const salida = [];
    for (const s of solicitudes) {
      salida.push({
        id: s.id,
        version: s.version,
        tipo: s.tipo,
        estado: s.estado,
        declarado: {
          nombres: s.nombres,
          apellidos: s.apellidos,
          fechaNacimiento: fechaIso(s.fechaNacimiento),
          dpiFinal: this.dpiFinalDe(s.dpiCifrado, `solicitud:${s.id}`),
          celularParcial: celularParcial(s.celular),
        },
        ...(s.tipo === 'TUTOR' && s.cuenta
          ? {
              solicitante: {
                nombres: s.cuenta.nombres,
                apellidos: s.cuenta.apellidos,
                celularParcial: celularParcial(s.cuenta.celularNormalizado),
              },
            }
          : {}),
        identificadorEnUso: await this.identificadorEnUso(s),
        creadoEn: s.creadoEn,
        sugerencias:
          s.estado === 'PENDIENTE' ? await this.sugerencias(s, zona) : [],
      });
    }
    return salida;
  }

  /**
   * Se resuelve AL LEER (no hay unicidad por celular): la solicitud no tiene cuenta propia o su
   * celular/correo ya pertenece a otra cuenta distinta de la solicitante.
   */
  private async identificadorEnUso(s: {
    cuentaPacienteId: string | null;
    celular: string | null;
    correo: string | null;
    identificadorEnUso: boolean;
  }): Promise<boolean> {
    if (s.identificadorEnUso || !s.cuentaPacienteId) return true;
    const claves = [
      ...(s.celular ? [{ celularNormalizado: s.celular }] : []),
      ...(s.correo ? [{ correoNormalizado: s.correo }] : []),
    ];
    if (claves.length === 0) return false;
    const otra = await this.prisma.cuentaPaciente.findFirst({
      where: { id: { not: s.cuentaPacienteId }, OR: claves },
      select: { id: true },
    });
    return !!otra;
  }

  private async zonaDe(clinicaId: string): Promise<string> {
    const c = await this.prisma.clinica.findUnique({
      where: { id: clinicaId },
      select: { zonaHoraria: true },
    });
    return c?.zonaHoraria ?? 'America/Guatemala';
  }

  /** Solo sugerencias para el personal de esta clínica; nunca se exponen al solicitante. */
  private async sugerencias(
    s: {
      clinicaId: string;
      tipo: 'TITULAR' | 'TUTOR';
      celular: string | null;
      dpiHmac: string | null;
      fechaNacimiento: Date;
    },
    zona: string,
  ) {
    if (!s.dpiHmac && !s.celular) return [];
    const candidatos = await this.prisma.paciente.findMany({
      where: {
        clinicaId: s.clinicaId,
        borradoEn: null,
        OR: [
          ...(s.dpiHmac ? [{ dpiHmac: s.dpiHmac }] : []),
          ...(s.celular ? [{ telefono: s.celular }] : []),
        ],
      },
      take: 10,
    });
    const salida: Array<{ orden: number; item: Record<string, unknown> }> = [];
    for (const p of candidatos) {
      const porDpi = !!s.dpiHmac && p.dpiHmac === s.dpiHmac;
      const porCelular = !!s.celular && p.telefono === s.celular;
      const adulto = p.fechaNacimiento
        ? esMayorDeEdad(p.fechaNacimiento, zona)
        : null;
      // Por teléfono (a menudo familiar) solo se sugiere del tipo correcto: adultos para TITULAR,
      // menores para TUTOR. Por DPI se sugiere siempre.
      if (!porDpi && porCelular) {
        if (s.tipo === 'TITULAR' && adulto === false) continue;
        if (s.tipo === 'TUTOR' && adulto !== false) continue;
      }
      salida.push({
        orden: porDpi ? 0 : 1,
        item: {
          pacienteId: p.id,
          ficha: {
            nombres: p.nombres,
            apellidos: p.apellidos,
            fechaNacimiento: fechaIso(p.fechaNacimiento),
            dpiFinal: p.dpiFinal,
            telefonoParcial: celularParcial(p.telefono),
          },
          coincidePor:
            porDpi && porCelular ? 'AMBOS' : porDpi ? 'DPI' : 'CELULAR',
          coincideFechaNacimiento:
            fechaIso(p.fechaNacimiento) === fechaIso(s.fechaNacimiento),
        },
      });
    }
    return salida.sort((a, b) => a.orden - b.orden).map((x) => x.item);
  }

  // ---------- Aprobar / denegar ----------

  async aprobar(
    actor: UsuarioAutenticado,
    solicitudId: string,
    dto: AprobarSolicitudDto,
    ctx: CtxAdmin,
  ) {
    if (!!dto.pacienteId === !!dto.crearPaciente) {
      throw errorApi(
        400,
        'VALIDACION',
        'Indica pacienteId o crearPaciente (solo uno)',
      );
    }
    try {
      return await this.conLimite(actor, ctx, (tx) =>
        this.aprobarEnTx(tx, actor, solicitudId, dto, ctx),
      );
    } catch (e) {
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === 'P2002'
      ) {
        if (JSON.stringify(e.meta ?? {}).includes('dpi')) {
          throw errorApi(
            409,
            'DPI_DUPLICADO',
            'Ya existe un paciente con ese DPI',
          );
        }
        throw errorApi(
          409,
          'PACIENTE_YA_ENLAZADO',
          'El paciente o la cuenta ya están enlazados',
        );
      }
      throw e;
    }
  }

  private async aprobarEnTx(
    tx: Tx,
    actor: UsuarioAutenticado,
    solicitudId: string,
    dto: AprobarSolicitudDto,
    ctx: CtxAdmin,
  ) {
    await tx.$queryRaw`SELECT id FROM solicitudes_portal WHERE id = ${solicitudId}::uuid FOR UPDATE`;
    const s = await tx.solicitudPortal.findFirst({
      where: { id: solicitudId, clinicaId: actor.clinicaId, borradoEn: null },
    });
    if (!s) throw noEncontrado();
    if (s.estado !== 'PENDIENTE') {
      throw errorApi(409, 'SOLICITUD_RESUELTA', 'La solicitud ya fue resuelta');
    }
    if (s.version !== dto.versionEsperada) throw versionDesactualizada();
    const cuenta = s.cuentaPacienteId
      ? await tx.cuentaPaciente.findFirst({
          where: { id: s.cuentaPacienteId },
        })
      : null;
    if (!cuenta) {
      throw errorApi(
        422,
        'CUENTA_NO_DISPONIBLE',
        'El celular o correo ya tiene cuenta: resuélvelo por llamada o deniega',
      );
    }
    const zona = await this.zonaDe(actor.clinicaId);

    let pacienteId: string;
    if (dto.pacienteId) {
      const p = await tx.paciente.findFirst({
        where: {
          id: dto.pacienteId,
          clinicaId: actor.clinicaId,
          borradoEn: null,
        },
      });
      if (!p) throw noEncontrado('Paciente no encontrado');
      pacienteId = p.id;
      await this.verificarIdentidad(tx, s, p, cuenta, dto, zona);
    } else {
      pacienteId = await this.crearPaciente(
        tx,
        actor,
        s,
        cuenta,
        dto.crearPaciente!,
        zona,
      );
    }

    // Conflictos de enlace (los índices únicos son la red de seguridad final).
    if (s.tipo === 'TITULAR') {
      const conflicto = await tx.enlacePortal.findFirst({
        where: {
          revocadoEn: null,
          OR: [
            { pacienteId, relacion: 'TITULAR' },
            {
              cuentaPacienteId: cuenta.id,
              clinicaId: actor.clinicaId,
              relacion: 'TITULAR',
            },
          ],
        },
        select: { id: true },
      });
      if (conflicto) {
        throw errorApi(
          409,
          'PACIENTE_YA_ENLAZADO',
          'El paciente ya tiene un titular',
        );
      }
    } else {
      const repetido = await tx.enlacePortal.findFirst({
        where: { cuentaPacienteId: cuenta.id, pacienteId, revocadoEn: null },
        select: { id: true },
      });
      if (repetido) {
        throw errorApi(
          409,
          'PACIENTE_YA_ENLAZADO',
          'El menor ya está enlazado a esta cuenta',
        );
      }
    }

    const ahora = new Date();
    const enlace = await tx.enlacePortal.create({
      data: {
        clinicaId: actor.clinicaId,
        cuentaPacienteId: cuenta.id,
        pacienteId,
        relacion: s.tipo,
        solicitudId: s.id,
        aprobadoPorId: actor.id,
        metodoVerificacion: dto.metodoVerificacion,
        aprobadoEn: ahora,
      },
    });
    await tx.solicitudPortal.update({
      where: { id: s.id },
      data: {
        estado: 'APROBADA',
        resueltaPorId: actor.id,
        resueltaEn: ahora,
        metodoVerificacion: dto.metodoVerificacion,
        pacienteId,
        version: { increment: 1 },
      },
    });
    await this.comun.notificar(tx, {
      cuentaId: cuenta.id,
      tipo: 'SOLICITUD_APROBADA',
      claveDedupe: `SOLICITUD_APROBADA:${s.id}`,
      clinicaId: actor.clinicaId,
      enlaceId: enlace.id,
    });
    await this.auditoria.registrar(
      {
        clinicaId: actor.clinicaId,
        usuarioId: actor.id,
        cuentaPacienteId: cuenta.id,
        accion: 'PORTAL_SOLICITUD_APROBADA',
        entidad: 'SolicitudPortal',
        entidadId: s.id,
        cambio: {
          metodoVerificacion: dto.metodoVerificacion,
          relacion: s.tipo,
          pacienteCreado: !!dto.crearPaciente,
          enlaceId: enlace.id,
        },
        ip: truncarIp(ctx.ip),
        cliente: actor.cliente,
        userAgent: ctx.userAgent,
      },
      tx,
    );
    return { enlaceId: enlace.id, pacienteId };
  }

  /**
   * Enlazar a un paciente EXISTENTE exige coincidencia de DPI y fecha de nacimiento (§2.7 A1); el
   * celular solo nunca basta. Para un menor (TUTOR) el DPI es opcional (los niños suelen no tenerlo):
   * se exige la fecha, que sea menor y que el solicitante figure como tutor en la ficha.
   */
  private async verificarIdentidad(
    tx: Tx,
    s: SolicitudBase,
    p: {
      id: string;
      clinicaId: string;
      fechaNacimiento: Date | null;
      dpiHmac: string | null;
    },
    cuenta: { celularNormalizado: string | null },
    dto: AprobarSolicitudDto,
    zona: string,
  ) {
    const noCoincide = () =>
      errorApi(
        422,
        'IDENTIDAD_NO_COINCIDE',
        'La identidad no coincide con la ficha',
      );
    if (fechaIso(p.fechaNacimiento) !== fechaIso(s.fechaNacimiento)) {
      throw noCoincide();
    }
    const menor =
      !!p.fechaNacimiento && !esMayorDeEdad(p.fechaNacimiento, zona);
    if (s.tipo === 'TITULAR' && menor) throw noCoincide();
    if (s.tipo === 'TUTOR' && !menor) throw noCoincide();

    if (s.tipo === 'TITULAR' || s.dpiHmac) {
      if (!s.dpiHmac) throw noCoincide();
      if (p.dpiHmac) {
        if (p.dpiHmac !== s.dpiHmac) throw noCoincide();
      } else {
        // La ficha no tiene DPI: solo en persona y el personal lo registra en la misma acción.
        if (dto.metodoVerificacion !== 'PRESENCIAL_DPI' || !dto.dpiFicha) {
          throw noCoincide();
        }
        if (hmacDpi(this.claveDpi(), dto.dpiFicha) !== s.dpiHmac) {
          throw noCoincide();
        }
        await tx.paciente.update({
          where: { id: p.id },
          data: {
            dpiHmac: s.dpiHmac,
            dpiCifrado: cifrarDato(
              this.claveDatos(),
              aadPaciente(p.id),
              dto.dpiFicha,
            ),
            dpiFinal: dto.dpiFicha.slice(-4),
            version: { increment: 1 },
          },
        });
      }
    }
    if (s.tipo === 'TUTOR') {
      const tutor = cuenta.celularNormalizado
        ? await tx.tutorPaciente.findFirst({
            where: {
              pacienteId: p.id,
              clinicaId: p.clinicaId,
              celular: cuenta.celularNormalizado,
              borradoEn: null,
            },
            select: { id: true },
          })
        : null;
      if (!tutor) {
        throw errorApi(
          422,
          'TUTOR_NO_REGISTRADO',
          'El solicitante no figura como tutor del menor en la ficha',
        );
      }
    }
  }

  private async crearPaciente(
    tx: Tx,
    actor: UsuarioAutenticado,
    s: SolicitudBase,
    cuenta: {
      nombres: string;
      apellidos: string;
      celularNormalizado: string | null;
    },
    crear: {
      id?: string;
      origenId: string;
      telefono?: string;
      parentesco?: string;
    },
    zona: string,
  ): Promise<string> {
    const origen = await tx.catalogoEntrada.findFirst({
      where: {
        id: crear.origenId,
        clinicaId: actor.clinicaId,
        catalogo: 'ORIGEN_PACIENTE',
        activo: true,
        borradoEn: null,
      },
      select: { id: true },
    });
    if (!origen) throw errorApi(422, 'ORIGEN_INVALIDO', 'Origen no válido');
    const esMenor = !esMayorDeEdad(s.fechaNacimiento, zona);
    if (s.tipo === 'TITULAR' && esMenor) {
      throw errorApi(422, 'MENOR_DE_EDAD', 'El titular debe ser mayor de edad');
    }
    if (s.tipo === 'TUTOR' && !esMenor) {
      throw errorApi(
        422,
        'IDENTIDAD_NO_COINCIDE',
        'La persona indicada no es menor',
      );
    }
    const telefono =
      crear.telefono ??
      s.celular ??
      (s.tipo === 'TUTOR' ? cuenta.celularNormalizado : null);
    if (!telefono || !normalizarCelular(telefono)) {
      throw errorApi(
        422,
        'TELEFONO_INVALIDO',
        'Indica un teléfono para la ficha nueva',
      );
    }
    if (s.dpiHmac) {
      const dup = await tx.paciente.findFirst({
        where: {
          clinicaId: actor.clinicaId,
          dpiHmac: s.dpiHmac,
          borradoEn: null,
        },
        select: { id: true },
      });
      if (dup) {
        throw errorApi(
          409,
          'DPI_DUPLICADO',
          'Ya existe un paciente con ese DPI: enlázalo',
        );
      }
    }
    if (
      s.tipo === 'TUTOR' &&
      (!crear.parentesco || !cuenta.celularNormalizado)
    ) {
      throw errorApi(
        422,
        'TUTOR_NO_REGISTRADO',
        'Indica el parentesco del tutor y que tenga celular',
      );
    }
    const id = crear.id ?? randomUUID();
    let dpiDatos = {};
    if (s.dpiHmac && s.dpiCifrado) {
      const dpi = descifrarSecreto(
        this.claveDatos(),
        `solicitud:${s.id}`,
        s.dpiCifrado,
      );
      dpiDatos = {
        dpiHmac: s.dpiHmac,
        dpiCifrado: cifrarDato(this.claveDatos(), aadPaciente(id), dpi),
        dpiFinal: dpi.slice(-4),
      };
    }
    await tx.paciente.create({
      data: {
        id,
        clinicaId: actor.clinicaId,
        nombres: s.nombres,
        apellidos: s.apellidos,
        telefono,
        busqueda: `${normalizar(`${s.nombres} ${s.apellidos}`)} ${telefono.slice(4)}`,
        fechaNacimiento: s.fechaNacimiento,
        origenId: origen.id,
        creadoPorId: actor.id,
        correo: s.tipo === 'TITULAR' ? s.correo : null,
        ...dpiDatos,
      },
    });
    if (s.tipo === 'TUTOR') {
      await tx.tutorPaciente.create({
        data: {
          clinicaId: actor.clinicaId,
          pacienteId: id,
          nombre: `${cuenta.nombres} ${cuenta.apellidos}`.slice(0, 120),
          parentesco: crear.parentesco as
            'MADRE' | 'PADRE' | 'TUTOR_LEGAL' | 'OTRO',
          celular: cuenta.celularNormalizado!,
        },
      });
    }
    return id;
  }

  async denegar(
    actor: UsuarioAutenticado,
    solicitudId: string,
    dto: DenegarSolicitudDto,
    ctx: CtxAdmin,
  ) {
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM solicitudes_portal WHERE id = ${solicitudId}::uuid FOR UPDATE`;
      const s = await tx.solicitudPortal.findFirst({
        where: { id: solicitudId, clinicaId: actor.clinicaId, borradoEn: null },
      });
      if (!s) throw noEncontrado();
      if (s.estado !== 'PENDIENTE') {
        throw errorApi(
          409,
          'SOLICITUD_RESUELTA',
          'La solicitud ya fue resuelta',
        );
      }
      if (s.version !== dto.versionEsperada) throw versionDesactualizada();
      await tx.solicitudPortal.update({
        where: { id: s.id },
        data: {
          estado: 'DENEGADA',
          resueltaPorId: actor.id,
          resueltaEn: new Date(),
          denegacionMotivo: dto.motivo,
          version: { increment: 1 },
        },
      });
      if (s.cuentaPacienteId) {
        await this.comun.notificar(tx, {
          cuentaId: s.cuentaPacienteId,
          tipo: 'SOLICITUD_DENEGADA',
          claveDedupe: `SOLICITUD_DENEGADA:${s.id}`,
          clinicaId: actor.clinicaId,
        });
      }
      // El motivo es interno: nunca a la bitácora ni al paciente.
      await this.auditoria.registrar(
        {
          clinicaId: actor.clinicaId,
          usuarioId: actor.id,
          cuentaPacienteId: s.cuentaPacienteId,
          accion: 'PORTAL_SOLICITUD_DENEGADA',
          entidad: 'SolicitudPortal',
          entidadId: s.id,
          ip: truncarIp(ctx.ip),
          cliente: actor.cliente,
          userAgent: ctx.userAgent,
        },
        tx,
      );
    });
  }

  // ---------- Enlaces ----------

  async accesosDePaciente(clinicaId: string, pacienteId: string) {
    const p = await this.prisma.paciente.findFirst({
      where: { id: pacienteId, clinicaId, borradoEn: null },
      select: { id: true },
    });
    if (!p) throw noEncontrado();
    const enlaces = await this.prisma.enlacePortal.findMany({
      where: {
        clinicaId,
        pacienteId,
        borradoEn: null,
        OR: [
          { revocadoEn: null },
          { revocadoMotivo: 'SUSPENDIDO_RESTABLECIMIENTO' },
        ],
      },
      orderBy: { aprobadoEn: 'asc' },
      include: {
        cuenta: {
          select: { id: true, nombres: true, celularNormalizado: true },
        },
      },
    });
    // Lista blanca: de la cuenta solo el id (para POST /cuentas/:cuentaId/password-temporal), nombres y celular parcial.
    return enlaces.map((e) => ({
      enlaceId: e.id,
      relacion: e.relacion,
      cuenta: {
        id: e.cuenta.id,
        nombres: e.cuenta.nombres,
        celularParcial: celularParcial(e.cuenta.celularNormalizado),
      },
      aprobadoEn: e.aprobadoEn,
      suspendido: e.revocadoEn !== null,
    }));
  }

  async revocar(
    actor: UsuarioAutenticado,
    enlaceId: string,
    dto: RevocarEnlaceDto,
    ctx: CtxAdmin,
  ) {
    await this.prisma.$transaction(async (tx) => {
      const e = await tx.enlacePortal.findFirst({
        where: {
          id: enlaceId,
          clinicaId: actor.clinicaId,
          revocadoEn: null,
          borradoEn: null,
        },
      });
      if (!e) throw noEncontrado();
      if (dto.motivo === 'TUTOR_REVOCADO' && e.relacion !== 'TUTOR') {
        throw errorApi(
          422,
          'VALIDACION',
          'TUTOR_REVOCADO solo aplica a enlaces de tutor',
        );
      }
      await tx.enlacePortal.update({
        where: { id: e.id },
        data: {
          revocadoEn: new Date(),
          revocadoMotivo: dto.motivo,
          revocadoPorId: actor.id,
          version: { increment: 1 },
        },
      });
      await this.auditoria.registrar(
        {
          clinicaId: actor.clinicaId,
          usuarioId: actor.id,
          cuentaPacienteId: e.cuentaPacienteId,
          accion: 'PORTAL_ENLACE_REVOCADO',
          entidad: 'EnlacePortal',
          entidadId: e.id,
          cambio: { motivo: dto.motivo },
          ip: truncarIp(ctx.ip),
          cliente: actor.cliente,
          userAgent: ctx.userAgent,
        },
        tx,
      );
    });
  }

  async reactivar(
    actor: UsuarioAutenticado,
    enlaceId: string,
    dto: ReactivarEnlaceDto,
    ctx: CtxAdmin,
  ) {
    try {
      await this.conLimite(actor, ctx, async (tx) => {
        const e = await tx.enlacePortal.findFirst({
          where: { id: enlaceId, clinicaId: actor.clinicaId, borradoEn: null },
          include: { cuenta: { select: { debeCambiarPassword: true } } },
        });
        if (!e) throw noEncontrado();
        if (e.cuenta.debeCambiarPassword) {
          throw errorApi(
            409,
            'CAMBIO_PASSWORD_PENDIENTE',
            'La cuenta aún debe cambiar su contraseña temporal',
          );
        }
        if (
          e.revocadoMotivo !== 'SUSPENDIDO_RESTABLECIMIENTO' ||
          !e.revocadoEn
        ) {
          throw errorApi(
            409,
            'ENLACE_NO_REACTIVABLE',
            'El enlace no está suspendido',
          );
        }
        await tx.enlacePortal.update({
          where: { id: e.id },
          data: {
            revocadoEn: null,
            revocadoMotivo: null,
            revocadoPorId: null,
            metodoVerificacion: dto.metodoVerificacion,
            version: { increment: 1 },
          },
        });
        await this.auditoria.registrar(
          {
            clinicaId: actor.clinicaId,
            usuarioId: actor.id,
            cuentaPacienteId: e.cuentaPacienteId,
            accion: 'PORTAL_ENLACE_REACTIVADO',
            entidad: 'EnlacePortal',
            entidadId: e.id,
            cambio: { metodoVerificacion: dto.metodoVerificacion },
            ip: truncarIp(ctx.ip),
            cliente: actor.cliente,
            userAgent: ctx.userAgent,
          },
          tx,
        );
      });
    } catch (e) {
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === 'P2002'
      ) {
        throw errorApi(
          409,
          'PACIENTE_YA_ENLAZADO',
          'Ya existe otro enlace vigente',
        );
      }
      throw e;
    }
  }

  // ---------- Contraseña temporal ----------

  async passwordTemporal(
    actor: UsuarioAutenticado,
    cuentaId: string,
    dto: PasswordTemporalDto,
    ctx: CtxAdmin,
  ) {
    const celular =
      dto.celular !== undefined ? normalizarCelular(dto.celular) : undefined;
    const correo =
      dto.correo !== undefined ? normalizarCorreoAcceso(dto.correo) : undefined;
    if (celular === null || correo === null) {
      throw errorApi(400, 'VALIDACION', 'Celular o correo no válido');
    }
    // Solo si la cuenta tiene un enlace vigente en la clínica del actor (si no, 404 uniforme).
    const vigente = await this.prisma.enlacePortal.findFirst({
      where: {
        cuentaPacienteId: cuentaId,
        clinicaId: actor.clinicaId,
        revocadoEn: null,
        borradoEn: null,
      },
      select: { id: true },
    });
    if (!vigente) throw noEncontrado();

    const passwordTemporal = generarPasswordTemporalPortal();
    const passwordHash = await this.argon.hash(passwordTemporal);
    const expiraEn = new Date(
      Date.now() +
        this.config.getOrThrow<number>('PASSWORD_TEMPORAL_HORAS') * MS_HORA,
    );
    try {
      await this.conLimite(actor, ctx, async (tx) => {
        await tx.$queryRaw`SELECT id FROM cuentas_paciente WHERE id = ${cuentaId}::uuid FOR UPDATE`;
        const cuenta = await tx.cuentaPaciente.findFirst({
          where: { id: cuentaId },
        });
        if (!cuenta) throw noEncontrado();
        const identificadorCambiado =
          (celular !== undefined && celular !== cuenta.celularNormalizado) ||
          (correo !== undefined && correo !== cuenta.correoNormalizado);
        await tx.cuentaPaciente.update({
          where: { id: cuenta.id },
          data: {
            passwordHash,
            debeCambiarPassword: true,
            passwordTemporalExpiraEn: expiraEn,
            intentosFallidos: 0,
            bloqueadoHasta: null,
            ...(celular !== undefined ? { celularNormalizado: celular } : {}),
            ...(correo !== undefined ? { correoNormalizado: correo } : {}),
            version: { increment: 1 },
          },
        });
        await tx.bloqueoIpPortal.deleteMany({
          where: { cuentaPacienteId: cuenta.id },
        });
        await this.sesiones.revocarDeCuenta(
          cuenta.id,
          'PASSWORD_TEMPORAL',
          undefined,
          tx,
        );
        // Regla anti-fuga: las demás clínicas no pueden verse con una contraseña que esta conoce.
        const suspendidos = await tx.enlacePortal.updateMany({
          where: {
            cuentaPacienteId: cuenta.id,
            clinicaId: { not: actor.clinicaId },
            revocadoEn: null,
            borradoEn: null,
          },
          data: {
            revocadoEn: new Date(),
            revocadoMotivo: 'SUSPENDIDO_RESTABLECIMIENTO',
            revocadoPorId: actor.id,
          },
        });
        await this.comun.notificar(tx, {
          cuentaId: cuenta.id,
          tipo: 'PASSWORD_TEMPORAL_ASIGNADA',
          claveDedupe: `PASSWORD_TEMPORAL_ASIGNADA:${cuenta.id}:${randomUUID()}`,
        });
        await this.auditoria.registrar(
          {
            clinicaId: actor.clinicaId,
            usuarioId: actor.id,
            cuentaPacienteId: cuenta.id,
            accion: 'PORTAL_PASSWORD_TEMPORAL_ASIGNADA',
            entidad: 'CuentaPaciente',
            entidadId: cuenta.id,
            cambio: {
              metodoVerificacion: dto.metodoVerificacion,
              identificadorCambiado,
              enlacesSuspendidos: suspendidos.count,
            },
            ip: truncarIp(ctx.ip),
            cliente: actor.cliente,
            userAgent: ctx.userAgent,
          },
          tx,
        );
        if (identificadorCambiado) {
          await this.comun.auditarEnClinicas(
            tx,
            cuenta.id,
            'PORTAL_CUENTA_EDITADA',
            { celular: celular !== undefined, correo: correo !== undefined },
            { ip: ctx.ip, cliente: actor.cliente },
          );
        }
      });
    } catch (e) {
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === 'P2002'
      ) {
        throw errorApi(
          409,
          'IDENTIFICADOR_NO_DISPONIBLE',
          'Ese celular o correo no está disponible',
        );
      }
      throw e;
    }
    return { passwordTemporal, expiraEn };
  }

  // ---------- Solicitudes de borrado (web pública) ----------

  async listarBorrados(clinicaId: string) {
    const pendientes = await this.prisma.solicitudBorradoPortal.findMany({
      where: { clinicaId, estado: 'PENDIENTE', borradoEn: null },
      orderBy: { creadoEn: 'asc' },
      take: 100,
    });
    if (pendientes.length === 0) return [];
    // El HMAC no se invierte: se buscan, entre las cuentas enlazadas a esta clínica, las que coinciden.
    const cuentas = await this.prisma.cuentaPaciente.findMany({
      where: { enlaces: { some: { clinicaId, borradoEn: null } } },
      select: {
        id: true,
        nombres: true,
        apellidos: true,
        celularNormalizado: true,
        correoNormalizado: true,
      },
    });
    const hashes = new Map<string, Array<(typeof cuentas)[number]>>();
    for (const c of cuentas) {
      for (const v of [c.celularNormalizado, c.correoNormalizado]) {
        if (!v) continue;
        const h = this.registro.hmacIdentificador(v);
        hashes.set(h, [...(hashes.get(h) ?? []), c]);
      }
    }
    return pendientes.map((s) => ({
      id: s.id,
      creadoEn: s.creadoEn,
      cuentasCoincidentes: (hashes.get(s.identificadorHmac) ?? []).map((c) => ({
        cuentaId: c.id,
        nombres: c.nombres,
        apellidos: c.apellidos,
        celularParcial: celularParcial(c.celularNormalizado),
      })),
    }));
  }

  async ejecutarBorrado(
    actor: UsuarioAutenticado,
    solicitudId: string,
    dto: EjecutarBorradoDto,
    ctx: CtxAdmin,
  ) {
    await this.prisma.$transaction(async (tx) => {
      const s = await tx.solicitudBorradoPortal.findFirst({
        where: {
          id: solicitudId,
          clinicaId: actor.clinicaId,
          estado: 'PENDIENTE',
          borradoEn: null,
        },
      });
      if (!s) throw noEncontrado();
      const cuenta = await tx.cuentaPaciente.findFirst({
        where: {
          id: dto.cuentaId,
          enlaces: { some: { clinicaId: actor.clinicaId, borradoEn: null } },
        },
      });
      // La cuenta debe ser de esta clínica Y su identificador debe ser el de la solicitud.
      const coincide = [
        cuenta?.celularNormalizado,
        cuenta?.correoNormalizado,
      ].some(
        (v) =>
          !!v && this.registro.hmacIdentificador(v) === s.identificadorHmac,
      );
      if (!cuenta || !coincide) throw noEncontrado();
      await this.comun.auditarEnClinicas(
        tx,
        cuenta.id,
        'PORTAL_CUENTA_ELIMINADA',
        {},
        { ip: ctx.ip, cliente: actor.cliente },
      );
      await this.auditoria.registrar(
        {
          clinicaId: actor.clinicaId,
          usuarioId: actor.id,
          cuentaPacienteId: cuenta.id,
          accion: 'PORTAL_BORRADO_EJECUTADO',
          entidad: 'SolicitudBorradoPortal',
          entidadId: s.id,
          cambio: { metodoVerificacion: dto.metodoVerificacion },
          ip: truncarIp(ctx.ip),
          cliente: actor.cliente,
          userAgent: ctx.userAgent,
        },
        tx,
      );
      await tx.cuentaPaciente.delete({ where: { id: cuenta.id } });
      await tx.solicitudBorradoPortal.update({
        where: { id: s.id },
        data: {
          estado: 'ATENDIDA',
          atendidaPorId: actor.id,
          atendidaEn: new Date(),
          version: { increment: 1 },
        },
      });
    });
  }

  async descartarBorrado(
    actor: UsuarioAutenticado,
    solicitudId: string,
    ctx: CtxAdmin,
  ) {
    await this.prisma.$transaction(async (tx) => {
      const r = await tx.solicitudBorradoPortal.updateMany({
        where: {
          id: solicitudId,
          clinicaId: actor.clinicaId,
          estado: 'PENDIENTE',
          borradoEn: null,
        },
        data: {
          estado: 'DESCARTADA',
          atendidaPorId: actor.id,
          atendidaEn: new Date(),
        },
      });
      if (r.count === 0) throw noEncontrado();
      await this.auditoria.registrar(
        {
          clinicaId: actor.clinicaId,
          usuarioId: actor.id,
          accion: 'PORTAL_BORRADO_DESCARTADO',
          entidad: 'SolicitudBorradoPortal',
          entidadId: solicitudId,
          ip: truncarIp(ctx.ip),
          cliente: actor.cliente,
          userAgent: ctx.userAgent,
        },
        tx,
      );
    });
  }
}
