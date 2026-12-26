import { HttpException, Injectable, Logger } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { isUUID, validate } from 'class-validator';
import { LimiteUsuarioService } from '../../common/limite-usuario.service';
import { esUuidV4 } from '../../common/uuid';
import { PrismaService } from '../../prisma/prisma.service';
import type { UsuarioAutenticado } from '../auth/auth.tipos';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { BloqueosService } from '../agenda/bloqueos/bloqueos.service';
import {
  CrearBloqueoDto,
  EditarBloqueoDto,
  EliminarBloqueoDto,
  RevalidarBloqueoDto,
} from '../agenda/bloqueos/bloqueos.dto';
import {
  AtenderCitaDto,
  AvisoCitaDto,
  CancelarCitaDto,
  ConfirmarCitaDto,
  CorregirEstadoDto,
  CrearCitaDto,
  EditarCitaDto,
  NoAsistioCitaDto,
  ReprogramarCitaDto,
  RevalidarCitaDto,
} from '../agenda/citas/citas.dto';
import { CitasService } from '../agenda/citas/citas.service';
import {
  ComandosService,
  MetaComando,
  ResultadoComando,
} from '../agenda/comando';
import { datosDe } from '../agenda/meta';
import { exigirPermiso, TipoOperacionSync } from '../agenda/permisos';
import {
  CrearPacienteDto,
  EditarPacienteDto,
} from '../pacientes/pacientes.dto';
import { PacientesService } from '../pacientes/pacientes.service';
import { CargosService } from '../pagos/cargos.service';
import {
  AjustarMontoDto,
  AnularPagoDto,
  ExonerarCargoDto,
  RegistrarPagoDto,
} from '../pagos/pagos.dto';
import { LoteOperacionesDto, OperacionDto } from './sincronizacion.dto';
import { DispositivosService, partesCursor } from './dispositivos.service';
import { parsearCursor } from './pull.service';

const PRESUPUESTO_MS = 10_000;
const RESERVADAS = ['opId', 'id', 'versionEsperada'];

interface Despacho {
  dto: new () => object;
  /** Cuerpo plano del DTO a partir del sobre de la operación. */
  armar: (
    op: OperacionDto,
    datos: Record<string, unknown>,
  ) => Record<string, unknown>;
  ejecutar: (
    actor: UsuarioAutenticado,
    op: OperacionDto,
    dto: never,
    meta: MetaComando,
    extra: Record<string, unknown>,
  ) => Promise<ResultadoComando>;
}

const crea = (op: OperacionDto, d: Record<string, unknown>) => ({
  ...d,
  opId: op.opId,
  id: op.entidadId,
});
const edita = (op: OperacionDto, d: Record<string, unknown>) => ({
  ...d,
  opId: op.opId,
  versionEsperada: op.versionEsperada,
});

export interface ResultadoOp {
  opId: string;
  resultado:
    | 'APLICADA'
    | 'CONFLICTO_VERSION'
    | 'CONFLICTO_HORARIO'
    | 'RECHAZADA'
    | 'NO_PROCESADA';
  repetida?: boolean;
  codigo?: string;
  detalle?: unknown;
  avisos?: string[];
  entidades?: ResultadoComando['entidades'];
}

@Injectable()
export class PushService {
  private readonly log = new Logger('Push');
  private readonly tabla: Record<TipoOperacionSync, Despacho>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly comandos: ComandosService,
    private readonly pacientes: PacientesService,
    private readonly citas: CitasService,
    private readonly cargos: CargosService,
    private readonly bloqueos: BloqueosService,
    private readonly auditoria: AuditoriaService,
    private readonly limite: LimiteUsuarioService,
    private readonly dispositivos: DispositivosService,
  ) {
    this.tabla = {
      PACIENTE_CREAR: {
        dto: CrearPacienteDto,
        armar: crea,
        ejecutar: (a, _o, d, m) => this.pacientes.crear(a, d, m),
      },
      PACIENTE_EDITAR: {
        dto: EditarPacienteDto,
        armar: edita,
        ejecutar: (a, o, d, m) => this.pacientes.editar(a, o.entidadId, d, m),
      },
      CITA_CREAR: {
        dto: CrearCitaDto,
        armar: crea,
        ejecutar: (a, _o, d, m) => this.citas.crear(a, d, m),
      },
      CITA_EDITAR: {
        dto: EditarCitaDto,
        armar: edita,
        ejecutar: (a, o, d, m) => this.citas.editar(a, o.entidadId, d, m),
      },
      CITA_REPROGRAMAR: {
        dto: ReprogramarCitaDto,
        armar: edita,
        ejecutar: (a, o, d, m) => this.citas.reprogramar(a, o.entidadId, d, m),
      },
      CITA_CONFIRMAR: {
        dto: ConfirmarCitaDto,
        armar: edita,
        ejecutar: (a, o, d, m) => this.citas.confirmar(a, o.entidadId, d, m),
      },
      CITA_ATENDER: {
        dto: AtenderCitaDto,
        armar: edita,
        ejecutar: (a, o, d, m) => this.citas.atender(a, o.entidadId, d, m),
      },
      CITA_NO_ASISTIO: {
        dto: NoAsistioCitaDto,
        armar: edita,
        ejecutar: (a, o, d, m) => this.citas.noAsistio(a, o.entidadId, d, m),
      },
      CITA_CANCELAR: {
        dto: CancelarCitaDto,
        armar: edita,
        ejecutar: (a, o, d, m) => this.citas.cancelar(a, o.entidadId, d, m),
      },
      CITA_CORREGIR_ESTADO: {
        dto: CorregirEstadoDto,
        armar: edita,
        ejecutar: (a, o, d, m) =>
          this.citas.corregirEstado(a, o.entidadId, d, m),
      },
      CITA_AVISO: {
        dto: AvisoCitaDto,
        armar: edita,
        ejecutar: (a, o, d, m) => this.citas.avisar(a, o.entidadId, d, m),
      },
      CITA_REVALIDAR: {
        dto: RevalidarCitaDto,
        armar: edita,
        ejecutar: (a, o, d, m) => this.citas.revalidar(a, o.entidadId, d, m),
      },
      CARGO_AJUSTAR: {
        dto: AjustarMontoDto,
        armar: edita,
        ejecutar: (a, o, d, m) =>
          this.cargos.ajustarMonto(a, o.entidadId, d, m),
      },
      CARGO_EXONERAR: {
        dto: ExonerarCargoDto,
        armar: edita,
        ejecutar: (a, o, d, m) => this.cargos.exonerar(a, o.entidadId, d, m),
      },
      PAGO_REGISTRAR: {
        dto: RegistrarPagoDto,
        armar: (op, d) => {
          const { cargoId: _c, ...resto } = d;
          void _c;
          return crea(op, resto);
        },
        ejecutar: (a, _o, d, m, extra) =>
          this.cargos.registrarPago(a, extra.cargoId as string, d, m),
      },
      PAGO_ANULAR: {
        dto: AnularPagoDto,
        armar: edita,
        ejecutar: (a, o, d, m) => this.cargos.anularPago(a, o.entidadId, d, m),
      },
      BLOQUEO_CREAR: {
        dto: CrearBloqueoDto,
        armar: crea,
        ejecutar: (a, _o, d, m) => this.bloqueos.crear(a, d, m),
      },
      BLOQUEO_EDITAR: {
        dto: EditarBloqueoDto,
        armar: edita,
        ejecutar: (a, o, d, m) => this.bloqueos.editar(a, o.entidadId, d, m),
      },
      BLOQUEO_ELIMINAR: {
        dto: EliminarBloqueoDto,
        armar: edita,
        ejecutar: (a, o, d, m) => this.bloqueos.eliminar(a, o.entidadId, d, m),
      },
      BLOQUEO_REVALIDAR: {
        dto: RevalidarBloqueoDto,
        armar: edita,
        ejecutar: (a, o, d, m) => this.bloqueos.revalidar(a, o.entidadId, d, m),
      },
    };
  }

  async procesar(
    actor: UsuarioAutenticado,
    lote: LoteOperacionesDto,
    ctx: { ip?: string | null; userAgent?: string | null },
  ) {
    const ops = lote.operaciones;
    if (ops.length === 0 || ops.length > 50) {
      throw new HttpException(
        {
          statusCode: 422,
          codigo: 'LOTE_INVALIDO',
          mensaje: 'El lote debe tener de 1 a 50 operaciones',
        },
        422,
      );
    }
    this.limite.consumir('sync-lotes', actor.id, 1, 30, 60_000);
    this.limite.consumir('sync-ops', actor.id, ops.length, 600, 3_600_000);

    // El cupo se decide (de forma atómica) antes de aplicar nada: un 422 nunca llega tras aplicar.
    await this.dispositivos.asegurarDispositivo(
      actor,
      lote.dispositivoId.toLowerCase(),
    );
    const disp = await this.dispositivos.leer(
      actor,
      lote.dispositivoId.toLowerCase(),
    );
    const pull = partesCursor(disp?.ultimoCursorPull);
    const contador = await this.prisma.syncContador.findUniqueOrThrow({
      where: { clinicaId: actor.clinicaId },
    });
    const inicio = Date.now();
    const resultados: ResultadoOp[] = [];
    const porClave: Record<string, number> = {};
    let detenido = false;
    let reintentarEn: number | undefined;

    for (const op of ops) {
      if (detenido || Date.now() - inicio > PRESUPUESTO_MS) {
        detenido = true;
        reintentarEn ??= 2;
        resultados.push({
          opId: op.opId,
          resultado: 'NO_PROCESADA',
          codigo: 'REINTENTAR',
        });
        continue;
      }
      const r = await this.una(actor, lote, op, contador.epoca, ctx, pull);
      if (r.codigo === 'REINTENTAR') {
        detenido = true;
        reintentarEn = 2;
        resultados.push({
          opId: op.opId,
          resultado: 'NO_PROCESADA',
          codigo: 'REINTENTAR',
        });
        continue;
      }
      if (r.resultado === 'RECHAZADA' && r.codigo)
        porClave[r.codigo] = (porClave[r.codigo] ?? 0) + 1;
      if (r.resultado === 'CONFLICTO_VERSION') {
        await this.auditoria.registrar({
          clinicaId: actor.clinicaId,
          usuarioId: actor.id,
          accion: 'SYNC_CONFLICTO_VERSION',
          entidad: op.tipo,
          entidadId: op.entidadId,
          cambio: { opId: op.opId },
          ip: ctx.ip,
          cliente: actor.cliente,
          userAgent: ctx.userAgent,
        });
      }
      resultados.push(r);
    }
    const total = Object.values(porClave).reduce((a, b) => a + b, 0);
    if (total > 0) {
      await this.auditoria.registrar({
        clinicaId: actor.clinicaId,
        usuarioId: actor.id,
        accion: 'SYNC_LOTE_RECHAZOS',
        entidad: 'Sync',
        cambio: { total, porClave },
        ip: ctx.ip,
        cliente: actor.cliente,
        userAgent: ctx.userAgent,
      });
    }
    // Mejor esfuerzo: el lote ya se aplicó; si el candado del cupo tarda, el próximo pull actualiza el contacto.
    await this.dispositivos
      .registrarContacto(actor, lote.dispositivoId.toLowerCase())
      .catch(() => undefined);
    return {
      resultados,
      servidorAhora: new Date().toISOString(),
      reintentarEn,
    };
  }

  private async una(
    actor: UsuarioAutenticado,
    lote: LoteOperacionesDto,
    op: OperacionDto,
    epoca: string,
    ctx: { ip?: string | null; userAgent?: string | null },
    pull: { epoca: string; valor: number } | null,
  ): Promise<ResultadoOp> {
    const rechazo = (codigo: string, detalle?: unknown): ResultadoOp => ({
      opId: op.opId,
      resultado: 'RECHAZADA',
      codigo,
      ...(detalle ? { detalle } : {}),
    });
    if (!esUuidV4(op.entidadId)) return rechazo('ID_INVALIDO');
    const cursorBase = op.cursorBase ?? lote.cursorBase;
    try {
      if (parsearCursor(cursorBase).epoca !== epoca.toLowerCase())
        return rechazo('CURSOR_INVALIDO');
    } catch {
      return rechazo('CURSOR_INVALIDO');
    }
    const meta: MetaComando = {
      dispositivoId: lote.dispositivoId.toLowerCase(),
      sinRed: op.sinRed === true,
      realizadaEnTexto: op.realizadaEn ?? null,
      cursorBase,
      cliente: actor.cliente,
      ip: ctx.ip,
      userAgent: ctx.userAgent,
      esSync: true,
      // M-1: solo lo que el servidor entregó en un pull cuenta como conocido; el `cursorBase` declarado
      // vale solo si es de esta época y no excede lo descargado (si no, se ignora `sinRed`).
      fronteraCursor: this.frontera(cursorBase, pull),
    };
    const tipo = op.tipo as TipoOperacionSync;
    const d = this.tabla[tipo];
    const datos = op.datos;
    if (!d) return rechazo('TIPO_NO_SOPORTADO');
    try {
      exigirPermiso(actor.rol, tipo, datos);
    } catch (e) {
      return this.desdeError(e, op);
    }
    if (RESERVADAS.some((k) => k in datos)) return rechazo('VALIDACION');
    const extra: Record<string, unknown> = {};
    if (tipo === 'PAGO_REGISTRAR') {
      // El cargo generado por un comando lleva un UUID v5: se acepta cualquier UUID bien formado.
      if (typeof datos.cargoId !== 'string' || !isUUID(datos.cargoId))
        return rechazo('VALIDACION');
      extra.cargoId = datos.cargoId;
    }
    const dto = plainToInstance(d.dto, d.armar(op, datos));
    const errores = await validate(dto, {
      whitelist: true,
      forbidNonWhitelisted: true,
    });
    if (errores.length > 0) return rechazo('VALIDACION');
    try {
      const r = await d.ejecutar(actor, op, dto as never, meta, extra);
      return {
        opId: op.opId,
        resultado: r.resultado,
        repetida: r.repetida,
        avisos: r.avisos,
        entidades: r.entidades,
      };
    } catch (e) {
      const res = this.desdeError(e, op);
      if (
        res.codigo &&
        res.codigo !== 'OP_ID_EN_USO' &&
        res.codigo !== 'REINTENTAR' &&
        res.codigo !== 'ERROR_INTERNO' &&
        !(res.codigo === 'ID_INVALIDO' && tipo.endsWith('_CREAR'))
      ) {
        const status = e instanceof HttpException ? e.getStatus() : 422;
        await this.comandos
          .registrarRechazo({
            actor,
            meta,
            tipo,
            opId: op.opId,
            entidadId: op.entidadId,
            versionEsperada: op.versionEsperada,
            datos: { ...datosDe(dto), ...extra },
            resultado:
              res.resultado === 'CONFLICTO_VERSION'
                ? 'CONFLICTO_VERSION'
                : 'RECHAZADA',
            statusCode: status,
            codigo: res.codigo,
          })
          .catch(() => undefined);
      }
      return res;
    }
  }

  private frontera(
    cursorBase: string,
    pull: { epoca: string; valor: number } | null,
  ): number | null {
    const declarado = partesCursor(cursorBase);
    if (!pull || !declarado) return null;
    if (declarado.epoca !== pull.epoca || declarado.valor > pull.valor)
      return null;
    return pull.valor;
  }

  private desdeError(e: unknown, op: OperacionDto): ResultadoOp {
    if (e instanceof HttpException) {
      const r = e.getResponse() as { codigo?: string; detalle?: unknown };
      const codigo = r.codigo ?? 'ERROR';
      if (codigo === 'VERSION_DESACTUALIZADA') {
        return {
          opId: op.opId,
          resultado: 'CONFLICTO_VERSION',
          codigo,
          detalle: r.detalle,
        };
      }
      return {
        opId: op.opId,
        resultado: 'RECHAZADA',
        codigo,
        ...(r.detalle ? { detalle: r.detalle } : {}),
      };
    }
    this.log.error(
      `Error no controlado en ${op.tipo}: ${(e as Error)?.name ?? 'desconocido'}`,
    );
    return { opId: op.opId, resultado: 'RECHAZADA', codigo: 'ERROR_INTERNO' };
  }
}
