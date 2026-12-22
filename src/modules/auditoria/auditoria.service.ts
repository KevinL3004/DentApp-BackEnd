import { Injectable } from '@nestjs/common';
import { PrismaClient } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import type { AccionAuditoria } from './acciones';

/** Fragmentos de clave que nunca se guardan en la bitácora (AU-31). */
const CLAVES_PROHIBIDAS = ['password', 'hash', 'token', 'codigo', 'secreto'];

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

/** Elimina, a cualquier profundidad, las claves sensibles de `cambio`. */
export function limpiarCambio(
  valor: Record<string, unknown> | undefined,
): Record<string, Json> | undefined {
  if (valor === undefined) return undefined;
  return limpiar(valor) as Record<string, Json>;
}

function limpiar(valor: unknown): Json {
  if (Array.isArray(valor)) return valor.map(limpiar);
  if (valor !== null && typeof valor === 'object') {
    const salida: Record<string, Json> = {};
    for (const [clave, v] of Object.entries(valor)) {
      const minuscula = clave.toLowerCase();
      if (CLAVES_PROHIBIDAS.some((p) => minuscula.includes(p))) continue;
      salida[clave] = limpiar(v);
    }
    return salida;
  }
  return valor as Json;
}

export interface EventoAuditoria {
  /** Solo es null en eventos sin clínica (login con correo inexistente). */
  clinicaId?: string | null;
  usuarioId?: string | null;
  /** Actor paciente del portal (sin FK: la bitácora sobrevive al borrado de la cuenta). */
  cuentaPacienteId?: string | null;
  accion: AccionAuditoria;
  entidad: string;
  entidadId?: string | null;
  cambio?: Record<string, unknown>;
  ip?: string | null;
  cliente?: 'WEB' | 'MOVIL' | null;
  userAgent?: string | null;
}

/** Cliente de Prisma o transacción: lo único que se necesita es `auditoria.create`. */
type ClienteAuditoria = Pick<PrismaClient, 'auditoria'>;

@Injectable()
export class AuditoriaService {
  constructor(private readonly prisma: PrismaService) {}

  /** Única operación de escritura: la bitácora es solo de inserción. */
  async registrar(
    evento: EventoAuditoria,
    cliente: ClienteAuditoria = this.prisma,
  ): Promise<void> {
    await cliente.auditoria.create({
      data: {
        clinicaId: evento.clinicaId ?? null,
        usuarioId: evento.usuarioId ?? null,
        cuentaPacienteId: evento.cuentaPacienteId ?? null,
        accion: evento.accion,
        entidad: evento.entidad,
        entidadId: evento.entidadId ?? null,
        cambio: limpiarCambio(evento.cambio),
        ip: evento.ip ?? null,
        cliente: evento.cliente ?? null,
        userAgent: evento.userAgent?.slice(0, 200) ?? null,
      },
    });
  }
}
