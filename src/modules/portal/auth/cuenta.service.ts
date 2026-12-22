import { Injectable } from '@nestjs/common';
import { errorApi } from '../../../common/error-api';
import {
  normalizarCelular,
  normalizarCorreoAcceso,
  truncarIp,
} from '../../../common/identificadores';
import { PrismaService } from '../../../prisma/prisma.service';
import { AuditoriaService } from '../../auditoria/auditoria.service';
import { CuentaAutenticada } from '../../auth/auth.tipos';
import { esMayorDeEdad } from '../contexto-portal.service';
import { PortalAuthService } from './portal-auth.service';
import { PortalComunService } from './portal-comun.service';
import { CAMBIOS_IDENTIFICADOR_POR_DIA } from './portal.constants';
import { partesLocales } from '../../../common/zona';

const ZONA = 'America/Guatemala';

@Injectable()
export class CuentaService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditoria: AuditoriaService,
    private readonly auth: PortalAuthService,
    private readonly comun: PortalComunService,
  ) {}

  /** `CuentaDto`: lista blanca; solo lo suyo (nunca motivos internos ni datos de otras cuentas). */
  async obtener(cuentaId: string) {
    const cuenta = await this.prisma.cuentaPaciente.findFirst({
      where: { id: cuentaId, borradoEn: null },
    });
    if (!cuenta) throw errorApi(401, 'SESION_INVALIDA', 'Sesión no válida');
    const enlaces = await this.prisma.enlacePortal.findMany({
      where: {
        cuentaPacienteId: cuentaId,
        borradoEn: null,
        OR: [
          { revocadoEn: null },
          { revocadoMotivo: 'SUSPENDIDO_RESTABLECIMIENTO' },
        ],
      },
      orderBy: { aprobadoEn: 'asc' },
      include: {
        paciente: { select: { nombres: true, fechaNacimiento: true } },
      },
    });
    const clinicas = await this.prisma.clinica.findMany({
      where: { id: { in: [...new Set(enlaces.map((e) => e.clinicaId))] } },
      select: {
        id: true,
        nombre: true,
        telefono: true,
        portalTelefono: true,
        zonaHoraria: true,
      },
    });
    const porId = new Map(clinicas.map((c) => [c.id, c]));
    const solicitudes = await this.prisma.solicitudPortal.findMany({
      where: {
        cuentaPacienteId: cuentaId,
        estado: { in: ['PENDIENTE', 'DENEGADA', 'VENCIDA'] },
      },
      orderBy: { creadoEn: 'desc' },
      take: 20,
      include: { clinica: { select: { nombre: true } } },
    });
    return {
      nombres: cuenta.nombres,
      apellidos: cuenta.apellidos,
      celular: cuenta.celularNormalizado,
      correo: cuenta.correoNormalizado,
      enlaces: enlaces.flatMap((e) => {
        const c = porId.get(e.clinicaId);
        if (!c) return [];
        // El ex-tutor deja de ver al paciente en todo al llegar a la mayoría de edad (B1).
        if (
          e.relacion === 'TUTOR' &&
          (!e.paciente.fechaNacimiento ||
            esMayorDeEdad(e.paciente.fechaNacimiento, c.zonaHoraria))
        ) {
          return [];
        }
        return [
          {
            enlaceId: e.id,
            clinica: {
              nombre: c.nombre,
              telefono: c.portalTelefono ?? c.telefono,
            },
            relacion: e.relacion,
            paciente: { nombres: e.paciente.nombres },
            suspendido: e.revocadoEn !== null,
          },
        ];
      }),
      solicitudes: solicitudes.map((s) => ({
        clinicaNombre: s.clinica.nombre,
        estado: s.estado,
      })),
    };
  }

  /** Cambia celular y/o correo de acceso: pide la contraseña, 3 cambios/día (M3), avisa al personal (M8). */
  async actualizar(
    actual: CuentaAutenticada,
    dto: { passwordActual: string; celular?: string; correo?: string },
    ctx: { ip?: string | null; userAgent?: string | null },
  ) {
    if (dto.celular === undefined && dto.correo === undefined) {
      throw errorApi(400, 'VALIDACION', 'Indica un celular o un correo');
    }
    const celular =
      dto.celular !== undefined ? normalizarCelular(dto.celular) : undefined;
    const correo =
      dto.correo !== undefined ? normalizarCorreoAcceso(dto.correo) : undefined;
    if (celular === null || correo === null) {
      throw errorApi(400, 'VALIDACION', 'Celular o correo no válido');
    }
    const contexto = { ...ctx, cliente: actual.cliente };
    await this.auth.exigirPasswordActual(
      actual.id,
      dto.passwordActual,
      contexto,
    );

    // El intento cuenta aunque luego choque con otra cuenta (limita el oráculo de unicidad).
    await this.consumirCambioDiario(actual.id);
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.cuentaPaciente.update({
          where: { id: actual.id },
          data: {
            ...(celular !== undefined ? { celularNormalizado: celular } : {}),
            ...(correo !== undefined ? { correoNormalizado: correo } : {}),
            version: { increment: 1 },
          },
        });
        const cambio = {
          celular: celular !== undefined,
          correo: correo !== undefined,
        };
        await this.auditoria.registrar(
          {
            cuentaPacienteId: actual.id,
            accion: 'PORTAL_CUENTA_EDITADA',
            entidad: 'CuentaPaciente',
            entidadId: actual.id,
            cambio,
            ip: truncarIp(ctx.ip),
            cliente: actual.cliente,
          },
          tx,
        );
        await this.comun.auditarEnClinicas(
          tx,
          actual.id,
          'PORTAL_CUENTA_EDITADA',
          cambio,
          {
            ip: ctx.ip,
            cliente: actual.cliente,
          },
        );
      });
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002') {
        throw errorApi(
          409,
          'IDENTIFICADOR_NO_DISPONIBLE',
          'Ese celular o correo no está disponible',
        );
      }
      throw e;
    }
    return this.obtener(actual.id);
  }

  private async consumirCambioDiario(cuentaId: string) {
    const l = partesLocales(Date.now(), ZONA);
    const hoy = new Date(Date.UTC(l.y, l.m - 1, l.d));
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM cuentas_paciente WHERE id = ${cuentaId}::uuid FOR UPDATE`;
      const c = await tx.cuentaPaciente.findUniqueOrThrow({
        where: { id: cuentaId },
        select: {
          cambiosIdentificadorHoy: true,
          cambiosIdentificadorFecha: true,
        },
      });
      const mismoDia = c.cambiosIdentificadorFecha?.getTime() === hoy.getTime();
      const usados = mismoDia ? c.cambiosIdentificadorHoy : 0;
      if (usados >= CAMBIOS_IDENTIFICADOR_POR_DIA) {
        throw errorApi(
          429,
          'DEMASIADOS_INTENTOS',
          'Alcanzaste el máximo de cambios de hoy; inténtalo mañana',
        );
      }
      await tx.cuentaPaciente.update({
        where: { id: cuentaId },
        data: {
          cambiosIdentificadorHoy: usados + 1,
          cambiosIdentificadorFecha: hoy,
        },
      });
    });
  }

  /**
   * Elimina DE VERDAD la cuenta, enlaces, sesiones, notificaciones y solicitudes (Play Store). La
   * clínica conserva el expediente; la bitácora conserva solo el id de la cuenta (RN-PP-09).
   */
  async eliminar(
    actual: CuentaAutenticada,
    password: string,
    ctx: { ip?: string | null },
  ) {
    await this.auth.exigirPasswordActual(actual.id, password, {
      ...ctx,
      cliente: actual.cliente,
    });
    await this.prisma.$transaction(async (tx) => {
      await this.auditoria.registrar(
        {
          cuentaPacienteId: actual.id,
          accion: 'PORTAL_CUENTA_ELIMINADA',
          entidad: 'CuentaPaciente',
          entidadId: actual.id,
          ip: truncarIp(ctx.ip),
          cliente: actual.cliente,
        },
        tx,
      );
      await this.comun.auditarEnClinicas(
        tx,
        actual.id,
        'PORTAL_CUENTA_ELIMINADA',
        {},
        {
          ip: ctx.ip,
          cliente: actual.cliente,
        },
      );
      await tx.cuentaPaciente.delete({ where: { id: actual.id } });
    });
  }
}
