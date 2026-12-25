import { Inject, Injectable, Logger } from '@nestjs/common';
import { bloquearClinica } from '../../common/bloquear-clinica';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { conReintento } from '../agenda/comando';
import { MARGEN_DURACION_MAX_MS } from '../agenda/rangos';
import { ErrorGoogle, GOOGLE_API, type GoogleApi } from './google-api';
import { idBloqueoGoogle, mapearEvento } from './mapear-evento';
import { GoogleTokens } from './tokens.service';
import {
  INMEDIATO,
  bloquearConexion,
  OPCIONES_TX,
  SinEfecto,
} from './transaccion';

const MAX_INTENTOS = 12;
/** Tope de eventos por importación: protege la BD de un calendario desmesurado. */
export const MAX_EVENTOS = 20_000;
/** Tope de páginas por calendario: corta una paginación sin fin aunque las páginas vengan vacías. */
export const MAX_PAGINAS_CALENDARIO = 100;
const RETRASO_BASE_S = 30;
const RETRASO_MAX_S = 3600;

interface EntradaCalendario {
  calendarioId: string;
  doctorId: string | null;
}

/** Importación única (GC-06): eventos de Google → bloqueos «Ocupado — Google», en segundo plano y reanudable. */
@Injectable()
export class GoogleImportacionService {
  private readonly log = new Logger('GoogleImportacion');

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditoria: AuditoriaService,
    private readonly tokens: GoogleTokens,
    @Inject(GOOGLE_API) private readonly api: GoogleApi,
  ) {}

  /**
   * Reclama (con lease de 2 min) la importación lista para avanzar con conexión activa, o una ya
   * TERMINADA cuya conexión sigue presente (cierre interrumpido: hay que borrar los tokens).
   */
  private async reclamar(): Promise<string | null> {
    const filas = await this.prisma.$queryRaw<{ id: string }[]>`
      UPDATE google_importaciones SET "bloqueadoHasta" = now() + interval '2 minutes'
      WHERE id = (
        SELECT i.id FROM google_importaciones i
        JOIN google_conexiones k ON k."clinicaId" = i."clinicaId"
        WHERE ((i.estado IN ('PENDIENTE', 'EN_CURSO') AND k.estado = 'ACTIVA' AND i."proximoIntento" <= now())
            OR i.estado = 'TERMINADA')
          AND (i."bloqueadoHasta" IS NULL OR i."bloqueadoHasta" < now())
        ORDER BY i."proximoIntento", i.id LIMIT 1
        FOR UPDATE OF i SKIP LOCKED)
      RETURNING id`;
    return filas[0]?.id ?? null;
  }

  /** Procesa una página. Devuelve true si había trabajo. */
  async paso(): Promise<boolean> {
    const id = await this.reclamar();
    if (!id) return false;
    const imp = await this.prisma.googleImportacion.findUniqueOrThrow({
      where: { id },
    });
    try {
      await this.pagina(imp);
    } catch (e) {
      await this.fallo(imp, e);
    }
    return true;
  }

  private async pagina(
    imp: Awaited<
      ReturnType<PrismaService['googleImportacion']['findUniqueOrThrow']>
    >,
  ) {
    const conexion = await this.prisma.googleConexion.findUnique({
      where: { clinicaId: imp.clinicaId },
    });
    if (!conexion) {
      await this.soltar(imp.id);
      return;
    }
    if (imp.estado === 'TERMINADA') return this.limpiar(imp, conexion);
    if (conexion.estado !== 'ACTIVA') {
      await this.soltar(imp.id);
      return;
    }
    const lista = imp.calendarios as unknown as EntradaCalendario[];
    const entrada = lista[imp.indice];
    // Sin más calendarios que leer (p. ej. configuración vacía): termina sin pedir nada a Google.
    const pagina = entrada
      ? await this.api.listarEventos(await this.tokens.accessToken(conexion), {
          calendarioId: entrada.calendarioId,
          desde: imp.ventanaDesde,
          hasta: imp.ventanaHasta,
          pageToken: imp.pageToken ?? undefined,
        })
      : { eventos: [], siguiente: undefined };
    const clinica = await this.prisma.clinica.findUniqueOrThrow({
      where: { id: imp.clinicaId },
      select: { zonaHoraria: true },
    });

    let omitidos = 0;
    const candidatos = new Map<string, { inicio: Date; fin: Date }>();
    for (const e of pagina.eventos) {
      // Un evento raro no debe tumbar la importación: cuenta como omitido.
      try {
        const m = mapearEvento(e, clinica.zonaHoraria);
        if ('omitido' in m) omitidos++;
        else
          candidatos.set(
            idBloqueoGoogle(
              imp.clinicaId,
              entrada.calendarioId,
              e.id,
              entrada.doctorId,
            ),
            m,
          );
      } catch {
        omitidos++;
      }
    }
    // Una página no puede pasar del tope de eventos: se recorta lo que sobre.
    const cupo = Math.max(
      0,
      MAX_EVENTOS - (imp.importados + imp.omitidos + imp.enConflicto),
    );
    if (candidatos.size > cupo) {
      for (const k of [...candidatos.keys()].slice(cupo)) candidatos.delete(k);
    }
    const topePaginas =
      !!pagina.siguiente && imp.paginas + 1 >= MAX_PAGINAS_CALENDARIO;
    const avanzaCalendario = !pagina.siguiente || topePaginas;
    const hayOtro = imp.indice + 1 < lista.length;
    const total = imp.importados + imp.omitidos + imp.enConflicto;
    const truncada = total + pagina.eventos.length > MAX_EVENTOS;
    const termina = truncada || !entrada || (avanzaCalendario && !hayOtro);
    // Antes de la transacción: la conexión se borra dentro de ella y el token ya no se podría leer.
    const token = termina ? this.descifrarONull(conexion) : null;

    const r = await conReintento(async () => {
      try {
        return await this.prisma.$transaction(async (tx) => {
          // Orden único de candados: conexión → clínica → importación.
          const idConexion = await bloquearConexion(tx, imp.clinicaId);
          if (idConexion !== conexion.id) throw new SinEfecto();
          // Los bloqueos se sincronizan con el móvil: se escribe bajo el candado de la clínica.
          await bloquearClinica(tx, imp.clinicaId);
          const ids = [...candidatos.keys()];
          const existentes = new Set(
            (
              await tx.bloqueo.findMany({
                where: { id: { in: ids }, clinicaId: imp.clinicaId },
                select: { id: true },
              })
            ).map((b) => b.id),
          );
          const nuevos = ids.filter((i) => !existentes.has(i));
          let conflictos = 0;
          let creados = 0;
          if (nuevos.length > 0) {
            const rangos = nuevos.map((i) => candidatos.get(i)!);
            let minInicio = Infinity;
            let maxFin = -Infinity;
            for (const g of rangos) {
              minInicio = Math.min(minInicio, g.inicio.getTime());
              maxFin = Math.max(maxFin, g.fin.getTime());
            }
            const citas = await tx.cita.findMany({
              where: {
                clinicaId: imp.clinicaId,
                borradoEn: null,
                estado: { in: ['SOLICITADA', 'AGENDADA', 'CONFIRMADA'] },
                inicio: {
                  lt: new Date(maxFin),
                  gt: new Date(minInicio - MARGEN_DURACION_MAX_MS),
                },
                fin: { gt: new Date(minInicio) },
              },
              select: { doctorId: true, inicio: true, fin: true },
            });
            const data = nuevos.map((bid) => {
              const g = candidatos.get(bid)!;
              const choca = citas.some(
                (c) =>
                  (entrada.doctorId === null ||
                    c.doctorId === entrada.doctorId) &&
                  c.inicio < g.fin &&
                  c.fin > g.inicio,
              );
              if (choca) conflictos++;
              return {
                id: bid,
                clinicaId: imp.clinicaId,
                doctorId: entrada.doctorId,
                inicio: g.inicio,
                fin: g.fin,
                tipo: 'GOOGLE' as const,
                motivoTexto: null,
                origen: 'GOOGLE' as const,
                conflicto: choca,
                creadoPorId: imp.iniciadaPorId,
              };
            });
            creados = (
              await tx.bloqueo.createMany({ data, skipDuplicates: true })
            ).count;
          }
          // Solo avanza si nadie cambió la importación desde que se leyó (p. ej. otra configuración).
          const act = await tx.googleImportacion.updateMany({
            where: { id: imp.id, version: imp.version },
            data: {
              importados: { increment: creados },
              enConflicto: { increment: conflictos },
              omitidos: { increment: omitidos },
              pageToken: avanzaCalendario ? null : (pagina.siguiente ?? null),
              indice:
                truncada || !avanzaCalendario ? imp.indice : imp.indice + 1,
              paginas: avanzaCalendario ? 0 : imp.paginas + 1,
              estado: termina ? 'TERMINADA' : 'EN_CURSO',
              terminadaEn: termina ? new Date() : null,
              errorCodigo:
                truncada || topePaginas || imp.errorCodigo === 'TRUNCADA'
                  ? 'TRUNCADA'
                  : null,
              intentos: 0,
              bloqueadoHasta: null,
              proximoIntento: INMEDIATO,
              version: { increment: 1 },
            },
          });
          if (act.count === 0) throw new SinEfecto();
          // El cierre es atómico con la última página: tokens fuera en la misma transacción.
          if (termina)
            await tx.googleConexion.deleteMany({ where: { id: conexion.id } });
          return {
            importados: imp.importados + creados,
            enConflicto: imp.enConflicto + conflictos,
            omitidos: imp.omitidos + omitidos,
          };
        }, OPCIONES_TX);
      } catch (e) {
        if (e instanceof SinEfecto) return null;
        throw e;
      }
    });
    if (r && termina) await this.cerrar(imp.id, conexion, token, r);
  }

  private descifrarONull(c: {
    id: string;
    clinicaId: string;
    refreshTokenCifrado: string;
    llaveVersion: number;
  }): string | null {
    try {
      return this.tokens.descifrar(c);
    } catch {
      return null;
    }
  }

  private async soltar(id: string) {
    await this.prisma.googleImportacion.update({
      where: { id },
      data: { bloqueadoHasta: null },
    });
  }

  /** Cierre interrumpido: importación TERMINADA con la conexión aún presente → borra los tokens y revoca. */
  private async limpiar(
    imp: { id: string; clinicaId: string },
    conexion: {
      id: string;
      clinicaId: string;
      refreshTokenCifrado: string;
      llaveVersion: number;
    },
  ) {
    const token = this.descifrarONull(conexion);
    const borrada = await this.prisma.$transaction(async (tx) => {
      if ((await bloquearConexion(tx, imp.clinicaId)) !== conexion.id)
        return false;
      await tx.googleConexion.deleteMany({ where: { id: conexion.id } });
      await tx.googleImportacion.update({
        where: { id: imp.id },
        data: { bloqueadoHasta: null },
      });
      return true;
    }, OPCIONES_TX);
    if (!borrada) return;
    const stats = await this.prisma.googleImportacion.findUniqueOrThrow({
      where: { id: imp.id },
      select: { importados: true, enConflicto: true, omitidos: true },
    });
    await this.cerrar(imp.id, conexion, token, stats);
  }

  /**
   * Después del commit que borró los tokens: se revoca el permiso en Google y se deja constancia.
   * Si algo falla aquí la importación ya está TERMINADA y los tokens ya no existen (falla seguro);
   * el usuario puede revocar el acceso desde su cuenta de Google (runbook).
   */
  private async cerrar(
    importacionId: string,
    conexion: { id: string; clinicaId: string },
    token: string | null,
    stats: { importados: number; enConflicto: number; omitidos: number },
  ) {
    this.tokens.olvidar(conexion.id);
    try {
      const revocadoEnGoogle = token ? await this.api.revocar(token) : false;
      await this.auditoria.registrar({
        clinicaId: conexion.clinicaId,
        usuarioId: null,
        accion: 'GOOGLE_IMPORTACION_TERMINADA',
        entidad: 'GoogleImportacion',
        entidadId: importacionId,
        cambio: stats,
      });
      await this.auditoria.registrar({
        clinicaId: conexion.clinicaId,
        usuarioId: null,
        accion: 'GOOGLE_DESCONECTADO',
        entidad: 'GoogleConexion',
        entidadId: conexion.id,
        cambio: { motivo: 'IMPORTACION_TERMINADA', revocadoEnGoogle },
      });
    } catch {
      this.log.warn(
        'Cierre de la importación: falló la revocación o la auditoría',
      );
    }
  }

  /** Fallo de una página: espera creciente (30 s … 1 h); tras 12 intentos queda FALLIDA (reintento manual). */
  private async fallo(
    imp: Awaited<
      ReturnType<PrismaService['googleImportacion']['findUniqueOrThrow']>
    >,
    e: unknown,
  ) {
    if (imp.estado === 'TERMINADA') {
      // Cierre interrumpido: no hay nada que reintentar, solo soltar el lease.
      this.log.warn('Limpieza de una importación terminada falló');
      await this.soltar(imp.id);
      return;
    }
    const g = e instanceof ErrorGoogle ? e : null;
    this.log.warn(
      `Importación: ${g ? g.tipo : ((e as Error)?.constructor?.name ?? 'error')}`,
    );
    if (g?.tipo === 'INVALID_GRANT') {
      // La conexión ya quedó REVOCADA: la importación espera a que se reconecte, sin gastar intentos.
      await this.prisma.googleImportacion.update({
        where: { id: imp.id },
        data: { bloqueadoHasta: null },
      });
      return;
    }
    // Un pageToken rechazado: se reinicia ese calendario desde la primera página (idempotente).
    const pageRechazado =
      imp.pageToken !== null &&
      (g?.tipo === 'PARAMETROS' || g?.tipo === 'NO_ENCONTRADO');
    const definitivo = g !== null && !g.reintentable && !pageRechazado;
    const intentos = imp.intentos + 1;
    if (definitivo || intentos >= MAX_INTENTOS) {
      await this.prisma.googleImportacion.update({
        where: { id: imp.id },
        data: {
          estado: 'FALLIDA',
          errorCodigo: (g?.tipo ?? 'DESCONOCIDO').slice(0, 40),
          intentos,
          bloqueadoHasta: null,
        },
      });
      return;
    }
    const espera = Math.min(
      g?.reintentarEnS ?? RETRASO_BASE_S * 2 ** imp.intentos,
      RETRASO_MAX_S,
    );
    await this.prisma.googleImportacion.update({
      where: { id: imp.id },
      data: {
        intentos,
        proximoIntento: new Date(
          Date.now() + espera * 1000 * (0.9 + Math.random() * 0.2),
        ),
        bloqueadoHasta: null,
        ...(pageRechazado ? { pageToken: null } : {}),
      },
    });
  }
}
