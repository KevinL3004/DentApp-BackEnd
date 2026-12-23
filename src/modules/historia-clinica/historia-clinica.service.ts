import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { Rol } from '../../generated/prisma/enums';
import { codigoPg } from '../../common/bloquear-clinica';
import { PrismaService } from '../../prisma/prisma.service';
import {
  accionNoPermitida,
  errorAgenda,
  noEncontrado,
  versionDesactualizada,
} from '../agenda/errores';
import { exigirPaciente } from '../agenda/referencias';
import type { MetaAuditoria } from '../archivos/archivos.service';
import { AuditoriaService } from '../auditoria/auditoria.service';
import type { UsuarioAutenticado } from '../auth/auth.tipos';
import type { GuardarHistoriaDto } from './historia-clinica.dto';
import {
  Alerta,
  CLAVES_MANUALES,
  FORMULARIO_ACTUAL,
  materializarAlertas,
  validarHistoriaV1,
} from './historia-v1';

const exigirDoctor = (rol: Rol) => {
  if (rol !== Rol.DOCTOR) throw accionNoPermitida();
};

@Injectable()
export class HistoriaClinicaService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditoria: AuditoriaService,
  ) {}

  private async nombres(clinicaId: string, ids: string[]) {
    const us = await this.prisma.usuario.findMany({
      where: { clinicaId, id: { in: [...new Set(ids)] } },
      select: { id: true, nombre: true },
    });
    return new Map(us.map((u) => [u.id, { id: u.id, nombre: u.nombre }]));
  }

  private async exigirPacienteDe(clinicaId: string, id: string) {
    const p = await this.prisma.paciente.findFirst({
      where: { id, clinicaId, borradoEn: null },
      select: { id: true },
    });
    if (!p) throw noEncontrado();
  }

  /** Lectura (todo el personal). Auditada siempre, exista o no la historia (PE-16). */
  async leer(
    actor: UsuarioAutenticado,
    pacienteId: string,
    meta: MetaAuditoria,
  ) {
    await this.exigirPacienteDe(actor.clinicaId, pacienteId);
    const h = await this.prisma.historiaClinica.findFirst({
      where: { pacienteId, clinicaId: actor.clinicaId, borradoEn: null },
    });
    await this.auditoria.registrar({
      clinicaId: actor.clinicaId,
      usuarioId: actor.id,
      accion: 'HISTORIA_LEIDA',
      entidad: 'Paciente',
      entidadId: pacienteId,
      ...meta,
    });
    if (!h) return null;
    const autor = (
      await this.nombres(actor.clinicaId, [h.actualizadoPorId])
    ).get(h.actualizadoPorId);
    return {
      formularioVersion: h.formularioVersion,
      datos: h.datos,
      alertas: h.alertas,
      version: h.version,
      actualizadoEn: h.actualizadoEn.toISOString(),
      actualizadoPor: autor ?? { id: h.actualizadoPorId, nombre: null },
    };
  }

  /** Crea o reemplaza la historia (solo DOCTOR). Cada guardado inserta el estado anterior (PE-09). */
  async guardar(
    actor: UsuarioAutenticado,
    pacienteId: string,
    dto: GuardarHistoriaDto,
    meta: MetaAuditoria,
  ) {
    exigirDoctor(actor.rol);
    if (dto.formularioVersion !== FORMULARIO_ACTUAL) {
      throw errorAgenda(
        422,
        'FORMULARIO_INVALIDO',
        'Versión de formulario no válida',
      );
    }
    const errores = validarHistoriaV1(dto.datos);
    if (errores.length > 0) {
      throw errorAgenda(
        422,
        'FORMULARIO_INVALIDO',
        'El formulario no es válido',
        {
          errores: errores.slice(0, 20),
        },
      );
    }
    const claves = [
      ...(dto.alertasManuales?.agregar ?? []).map((a) => a.clave),
      ...(dto.alertasManuales?.quitar ?? []),
    ];
    if (claves.some((c) => !CLAVES_MANUALES.has(c))) {
      throw errorAgenda(422, 'ALERTA_INVALIDA', 'Clave de alerta no válida');
    }
    const clinicaId = actor.clinicaId;
    try {
      return await this.prisma.$transaction(async (tx) => {
        await exigirPaciente(tx, clinicaId, pacienteId);
        const actual = await tx.historiaClinica.findFirst({
          where: { pacienteId, clinicaId },
        });
        const alertas = materializarAlertas(
          dto.datos,
          actual?.alertas,
          dto.alertasManuales,
        );
        let version: number;
        if (!actual) {
          if (dto.versionEsperada !== 0) {
            throw versionDesactualizada({ version: 0 });
          }
          await tx.historiaClinica.create({
            data: {
              clinicaId,
              pacienteId,
              formularioVersion: dto.formularioVersion,
              datos: dto.datos as Prisma.InputJsonValue,
              alertas: alertas as unknown as Prisma.InputJsonValue,
              actualizadoPorId: actor.id,
            },
          });
          version = 1;
        } else {
          if (actual.version !== dto.versionEsperada) {
            throw versionDesactualizada({ version: actual.version });
          }
          await tx.historiaVersion.create({
            data: {
              clinicaId,
              historiaId: actual.id,
              version: actual.version,
              formularioVersion: actual.formularioVersion,
              datos: actual.datos as Prisma.InputJsonValue,
              alertas: actual.alertas as Prisma.InputJsonValue,
              autorId: actual.actualizadoPorId,
            },
          });
          const r = await tx.historiaClinica.updateMany({
            where: { id: actual.id, clinicaId, version: actual.version },
            data: {
              formularioVersion: dto.formularioVersion,
              datos: dto.datos as Prisma.InputJsonValue,
              alertas: alertas as unknown as Prisma.InputJsonValue,
              actualizadoPorId: actor.id,
              version: { increment: 1 },
            },
          });
          if (r.count !== 1)
            throw versionDesactualizada({ version: actual.version });
          version = actual.version + 1;
        }
        await this.auditoria.registrar(
          {
            clinicaId,
            usuarioId: actor.id,
            accion: 'HISTORIA_GUARDADA',
            entidad: 'Paciente',
            entidadId: pacienteId,
            cambio: {
              version,
              formularioVersion: dto.formularioVersion,
              alertas: alertas.map((a: Alerta) => a.clave),
            },
            ...meta,
          },
          tx,
        );
        return { version, alertas };
      });
    } catch (e) {
      // Dos primeros guardados a la vez: el índice único (pacienteId, clinicaId) decide.
      if (codigoPg(e) === '23505') {
        // La transacción abortó: se relee (fuera de ella) la versión real para que el cliente se ponga al día.
        const real = await this.prisma.historiaClinica.findFirst({
          where: { pacienteId, clinicaId },
          select: { version: true },
        });
        throw versionDesactualizada({ version: real?.version ?? 0 });
      }
      throw e;
    }
  }

  /** Historial de versiones (solo DOCTOR): metadatos, sin contenido. */
  async versiones(actor: UsuarioAutenticado, pacienteId: string) {
    exigirDoctor(actor.rol);
    await this.exigirPacienteDe(actor.clinicaId, pacienteId);
    const h = await this.prisma.historiaClinica.findFirst({
      where: { pacienteId, clinicaId: actor.clinicaId },
      include: { versiones: { orderBy: { version: 'desc' } } },
    });
    if (!h) return [];
    const nombres = await this.nombres(
      actor.clinicaId,
      h.versiones.map((v) => v.autorId),
    );
    return h.versiones.map((v) => ({
      version: v.version,
      autor: nombres.get(v.autorId) ?? { id: v.autorId, nombre: null },
      creadoEn: v.creadoEn.toISOString(),
    }));
  }

  async version(
    actor: UsuarioAutenticado,
    pacienteId: string,
    numero: number,
    meta: MetaAuditoria,
  ) {
    exigirDoctor(actor.rol);
    await this.exigirPacienteDe(actor.clinicaId, pacienteId);
    const v = await this.prisma.historiaVersion.findFirst({
      where: {
        clinicaId: actor.clinicaId,
        version: numero,
        historia: { pacienteId, clinicaId: actor.clinicaId },
      },
    });
    if (!v) throw noEncontrado();
    await this.auditoria.registrar({
      clinicaId: actor.clinicaId,
      usuarioId: actor.id,
      accion: 'HISTORIA_VERSION_LEIDA',
      entidad: 'Paciente',
      entidadId: pacienteId,
      cambio: { version: numero },
      ...meta,
    });
    return {
      version: v.version,
      formularioVersion: v.formularioVersion,
      datos: v.datos,
      alertas: v.alertas,
      creadoEn: v.creadoEn.toISOString(),
    };
  }

  /**
   * Para el portal (B4 la llama con el `contextoPortal` de B3 y audita con `cuentaPacienteId`):
   * solo las alertas marcadas `visiblePaciente`, por clave. Ningún otro dato de la historia sale.
   */
  async alertasVisiblesParaPortal(
    clinicaId: string,
    pacienteId: string,
  ): Promise<string[]> {
    const h = await this.prisma.historiaClinica.findFirst({
      where: { pacienteId, clinicaId, borradoEn: null },
      select: { alertas: true },
    });
    const alertas = Array.isArray(h?.alertas)
      ? (h.alertas as unknown as Alerta[])
      : [];
    return alertas
      .filter((a) => a.visiblePaciente === true)
      .map((a) => a.clave);
  }
}
