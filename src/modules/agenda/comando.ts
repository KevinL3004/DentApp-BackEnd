import { HttpException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '../../generated/prisma/client';
import { Rol } from '../../generated/prisma/enums';
import {
  bloquearClinica,
  codigoPg,
  nombreRestriccion,
} from '../../common/bloquear-clinica';
import { hashOperacion } from '../../common/hash-canonico';
import { PrismaService } from '../../prisma/prisma.service';
import type { UsuarioAutenticado } from '../auth/auth.tipos';
import { errorAgenda } from './errores';
import { bloqueoDto, cargoDto, citaDto, pacienteDto, pagoDto } from './mapeo';
import { exigirPermiso, TipoOperacion } from './permisos';

export interface MetaComando {
  dispositivoId: string;
  sinRed: boolean;
  realizadaEnTexto: string | null;
  cursorBase: string | null;
  cliente: 'WEB' | 'MOVIL';
  ip?: string | null;
  userAgent?: string | null;
  esSync: boolean;
  opId?: string;
  /**
   * Último cursor que el servidor SABE que descargó este dispositivo (M-1), si el `cursorBase`
   * declarado es creíble (misma época y no mayor); si no, null. Solo esa frontera, nunca lo que
   * diga el cliente, decide si un choque es un conflicto legítimo sin red. No entra en el hash.
   */
  fronteraCursor?: number | null;
}

export const DISPOSITIVO_NULO = '00000000-0000-0000-0000-000000000000';

export interface Ids {
  pacientes: string[];
  citas: string[];
  cargos: string[];
  pagos: string[];
  bloqueos: string[];
}
export type ResultadoApl = 'APLICADA' | 'CONFLICTO_HORARIO';
export interface SalidaComando {
  resultado: ResultadoApl;
  avisos: string[];
  ids: Partial<Ids>;
}
export interface ResultadoComando {
  resultado: ResultadoApl;
  repetida: boolean;
  avisos: string[];
  entidades: {
    pacientes: ReturnType<typeof pacienteDto>[];
    citas: ReturnType<typeof citaDto>[];
    cargos: ReturnType<typeof cargoDto>[];
    pagos: ReturnType<typeof pagoDto>[];
    bloqueos: ReturnType<typeof bloqueoDto>[];
  };
}

/** 503 con `Retry-After: 2` (lo añade ReintentarFilter). */
export class ReintentarException extends HttpException {
  constructor() {
    super(
      {
        statusCode: 503,
        codigo: 'REINTENTAR',
        mensaje: 'Servicio ocupado; reintenta',
      },
      503,
    );
  }
}

const CODIGOS_REINTENTO = ['40P01', '55P03', '57014'];

/** Traduce violaciones de restricciones de la BD al error de negocio correspondiente. */
export function traducirErrorBd(e: unknown): unknown {
  if (e instanceof HttpException) return e;
  const texto = nombreRestriccion(e);
  if (texto.includes('citas_sin_solape_sillon')) {
    return errorAgenda(409, 'SOLAPE_SILLON', 'El sillón ya está ocupado');
  }
  if (texto.includes('citas_sin_solape_doctor')) {
    return errorAgenda(409, 'SOLAPE_DOCTOR', 'El doctor ya tiene una cita');
  }
  if (texto.includes('pago_referencia_unica')) {
    return errorAgenda(409, 'REFERENCIA_DUPLICADA', 'Referencia ya registrada');
  }
  if (
    texto.includes('sillones_nombre_unico') ||
    texto.includes('catalogo_nombre_unico')
  ) {
    return errorAgenda(409, 'NOMBRE_DUPLICADO', 'Nombre ya existente');
  }
  if (codigoPg(e) === '23505' || (e as { code?: string })?.code === 'P2002') {
    if (texto.includes('_pkey') || texto.includes('"id"')) {
      return errorAgenda(422, 'ID_INVALIDO', 'Id no válido');
    }
  }
  return e;
}

export async function conReintento<T>(fn: () => Promise<T>): Promise<T> {
  for (let intento = 0; ; intento++) {
    try {
      return await fn();
    } catch (e) {
      const c = codigoPg(e);
      if (c && CODIGOS_REINTENTO.includes(c)) {
        if (intento === 0) continue;
        throw new ReintentarException();
      }
      throw traducirErrorBd(e);
    }
  }
}

@Injectable()
export class ComandosService {
  constructor(
    readonly prisma: PrismaService,
    readonly config: ConfigService,
  ) {}

  /**
   * Ejecuta un comando de negocio: rol → candado de clínica → idempotencia por opId → `aplicar`
   * → registro de la operación → entidades afectadas. Todo en una transacción.
   */
  async ejecutar(
    p: {
      actor: UsuarioAutenticado;
      meta: MetaComando;
      tipo: TipoOperacion;
      opId: string;
      entidadId: string;
      versionEsperada?: number | null;
      datos: Record<string, unknown>;
    },
    aplicar: (tx: Prisma.TransactionClient) => Promise<SalidaComando>,
  ): Promise<ResultadoComando> {
    const { actor, meta } = p;
    exigirPermiso(actor.rol, p.tipo, p.datos);
    const hash = hashOperacion({
      tipo: p.tipo,
      entidadId: p.entidadId,
      versionEsperada: p.versionEsperada,
      realizadaEn: meta.realizadaEnTexto,
      sinRed: meta.sinRed,
      cursorBase: meta.cursorBase,
      datos: p.datos,
    });
    return conReintento(() =>
      this.prisma.$transaction(
        async (tx) => {
          await bloquearClinica(tx, actor.clinicaId);
          const clave = {
            clinicaId_usuarioId_dispositivoId_opId: {
              clinicaId: actor.clinicaId,
              usuarioId: actor.id,
              dispositivoId: meta.dispositivoId,
              opId: p.opId,
            },
          };
          const previa = await tx.syncOperacion.findUnique({ where: clave });
          let salida: SalidaComando;
          let repetida = false;
          if (previa) {
            if (previa.hash !== hash) {
              throw errorAgenda(
                409,
                'OP_ID_EN_USO',
                'El opId ya se usó con otro contenido',
              );
            }
            const r = previa.respuesta as unknown as
              | (SalidaComando & { rechazo?: undefined })
              | {
                  rechazo: {
                    statusCode: number;
                    codigo: string;
                  };
                };
            if ('rechazo' in r && r.rechazo) {
              throw errorAgenda(
                r.rechazo.statusCode,
                r.rechazo.codigo,
                'Operación rechazada',
              );
            }
            salida = r;
            repetida = true;
          } else {
            salida = await aplicar(tx);
            await tx.syncOperacion.create({
              data: {
                clinicaId: actor.clinicaId,
                usuarioId: actor.id,
                dispositivoId: meta.dispositivoId,
                opId: p.opId,
                hash,
                tipo: p.tipo,
                entidadId: p.entidadId,
                resultado: salida.resultado,
                respuesta: salida as unknown as Prisma.InputJsonValue,
              },
            });
          }
          return {
            resultado: salida.resultado,
            repetida,
            avisos: salida.avisos,
            entidades: await this.cargarEntidades(
              tx,
              actor.clinicaId,
              actor.rol,
              salida.ids,
            ),
          };
        },
        { maxWait: 5000, timeout: 20000 },
      ),
    );
  }

  /** Guarda un rechazo del push para que la repetición con el mismo contenido responda igual. */
  async registrarRechazo(p: {
    actor: UsuarioAutenticado;
    meta: MetaComando;
    tipo: string;
    opId: string;
    entidadId: string;
    versionEsperada?: number | null;
    datos: Record<string, unknown>;
    resultado: 'RECHAZADA' | 'CONFLICTO_VERSION';
    statusCode: number;
    codigo: string;
  }): Promise<void> {
    const hash = hashOperacion({
      tipo: p.tipo,
      entidadId: p.entidadId,
      versionEsperada: p.versionEsperada,
      realizadaEn: p.meta.realizadaEnTexto,
      sinRed: p.meta.sinRed,
      cursorBase: p.meta.cursorBase,
      datos: p.datos,
    });
    // B-1: solo estado y código; nunca `detalle` (puede traer nombres, teléfonos o la entidad actual).
    await this.prisma.syncOperacion.createMany({
      data: [
        {
          clinicaId: p.actor.clinicaId,
          usuarioId: p.actor.id,
          dispositivoId: p.meta.dispositivoId,
          opId: p.opId,
          hash,
          tipo: p.tipo.slice(0, 40),
          entidadId: p.entidadId,
          resultado: p.resultado,
          respuesta: {
            rechazo: { statusCode: p.statusCode, codigo: p.codigo },
          },
        },
      ],
      skipDuplicates: true,
    });
  }

  async cargarEntidades(
    tx: Prisma.TransactionClient,
    clinicaId: string,
    rol: Rol,
    ids: Partial<Ids>,
  ): Promise<ResultadoComando['entidades']> {
    const f = (l?: string[]) => ({ id: { in: l ?? [] }, clinicaId });
    const [pacientes, citas, cargos, pagos, bloqueos] = await Promise.all([
      ids.pacientes?.length
        ? tx.paciente.findMany({ where: f(ids.pacientes) })
        : [],
      ids.citas?.length ? tx.cita.findMany({ where: f(ids.citas) }) : [],
      ids.cargos?.length ? tx.cargo.findMany({ where: f(ids.cargos) }) : [],
      ids.pagos?.length ? tx.pago.findMany({ where: f(ids.pagos) }) : [],
      ids.bloqueos?.length
        ? tx.bloqueo.findMany({ where: f(ids.bloqueos) })
        : [],
    ]);
    return {
      pacientes: pacientes.map(pacienteDto),
      citas: citas.map((c) => citaDto(c, rol)),
      cargos: cargos.map((c) => cargoDto(c, rol)),
      pagos: pagos.map((p) => pagoDto(p, rol)),
      bloqueos: bloqueos.map(bloqueoDto),
    };
  }
}
