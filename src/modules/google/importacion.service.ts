import { Inject, Injectable, Logger } from '@nestjs/common';
import { bloquearClinica } from '../../common/bloquear-clinica';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { conReintento } from '../agenda/comando';
import { MARGEN_DURACION_MAX_MS } from '../agenda/rangos';
import { ErrorGoogle, GOOGLE_API, type GoogleApi } from './google-api';
import { idBloqueoGoogle, mapearEvento } from './mapear-evento';
import { GoogleTokens } from './tokens.service';

const MAX_INTENTOS = 12;
/** Tope de eventos por importación: protege la BD de un calendario desmesurado. */
const MAX_EVENTOS = 20_000;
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

  /** Reclama (con lease de 2 min) la importación lista para avanzar y con conexión activa. */
  private async reclamar(): Promise<string | null> {
    const filas = await this.prisma.$queryRaw<{ id: string }[]>`
      UPDATE google_importaciones SET "bloqueadoHasta" = now() + interval '2 minutes'
      WHERE id = (
        SELECT i.id FROM google_importaciones i
        JOIN google_conexiones k ON k."clinicaId" = i."clinicaId" AND k.estado = 'ACTIVA'
        WHERE i.estado IN ('PENDIENTE', 'EN_CURSO') AND i."proximoIntento" <= now()
          AND (i."bloqueadoHasta" IS NULL OR i."bloqueadoHasta" < now())
        ORDER BY i."proximoIntento" LIMIT 1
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
    if (!conexion || conexion.estado !== 'ACTIVA') {
      await this.prisma.googleImportacion.update({
        where: { id: imp.id },
        data: { bloqueadoHasta: null },
      });
      return;
    }
    const lista = imp.calendarios as unknown as EntradaCalendario[];
    const entrada = lista[imp.indice];
    if (!entrada) return this.terminar(imp.id, conexion, false);

    const access = await this.tokens.accessToken(conexion);
    const pagina = await this.api.listarEventos(access, {
      calendarioId: entrada.calendarioId,
      desde: imp.ventanaDesde,
      hasta: imp.ventanaHasta,
      pageToken: imp.pageToken ?? undefined,
    });
    const clinica = await this.prisma.clinica.findUniqueOrThrow({
      where: { id: imp.clinicaId },
      select: { zonaHoraria: true },
    });

    let omitidos = 0;
    const candidatos = new Map<string, { inicio: Date; fin: Date }>();
    for (const e of pagina.eventos) {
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
    }
    const ultima = !pagina.siguiente;
    const avanzaCalendario = ultima;
    const hayOtro = imp.indice + 1 < lista.length;
    const total = imp.importados + imp.omitidos + imp.enConflicto;
    const truncada = total + pagina.eventos.length > MAX_EVENTOS;
    const termina = truncada || (avanzaCalendario && !hayOtro);

    const { creados, enConflicto } = await conReintento(() =>
      this.prisma.$transaction(
        async (tx) => {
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
          if (nuevos.length > 0) {
            const rangos = nuevos.map((i) => candidatos.get(i)!);
            const minInicio = new Date(
              Math.min(...rangos.map((r) => r.inicio.getTime())),
            );
            const maxFin = new Date(
              Math.max(...rangos.map((r) => r.fin.getTime())),
            );
            const citas = await tx.cita.findMany({
              where: {
                clinicaId: imp.clinicaId,
                borradoEn: null,
                estado: { in: ['AGENDADA', 'CONFIRMADA'] },
                inicio: {
                  lt: maxFin,
                  gt: new Date(minInicio.getTime() - MARGEN_DURACION_MAX_MS),
                },
                fin: { gt: minInicio },
              },
              select: { doctorId: true, inicio: true, fin: true },
            });
            const data = nuevos.map((bid) => {
              const r = candidatos.get(bid)!;
              const choca = citas.some(
                (c) =>
                  (entrada.doctorId === null ||
                    c.doctorId === entrada.doctorId) &&
                  c.inicio < r.fin &&
                  c.fin > r.inicio,
              );
              if (choca) conflictos++;
              return {
                id: bid,
                clinicaId: imp.clinicaId,
                doctorId: entrada.doctorId,
                inicio: r.inicio,
                fin: r.fin,
                tipo: 'GOOGLE' as const,
                motivoTexto: null,
                origen: 'GOOGLE' as const,
                conflicto: choca,
                creadoPorId: imp.iniciadaPorId,
              };
            });
            await tx.bloqueo.createMany({ data, skipDuplicates: true });
          }
          await tx.googleImportacion.update({
            where: { id: imp.id },
            data: {
              importados: { increment: nuevos.length },
              enConflicto: { increment: conflictos },
              omitidos: { increment: omitidos },
              pageToken:
                truncada || avanzaCalendario
                  ? null
                  : (pagina.siguiente ?? null),
              indice:
                truncada || !avanzaCalendario ? imp.indice : imp.indice + 1,
              estado: termina ? 'TERMINADA' : 'EN_CURSO',
              terminadaEn: termina ? new Date() : null,
              errorCodigo: truncada ? 'TRUNCADA' : null,
              intentos: 0,
              bloqueadoHasta: null,
              proximoIntento: new Date(),
              version: { increment: 1 },
            },
          });
          return { creados: nuevos.length, enConflicto: conflictos };
        },
        { maxWait: 5000, timeout: 20000 },
      ),
    );
    if (termina)
      await this.terminar(imp.id, conexion, truncada, { creados, enConflicto });
  }

  /**
   * Terminó con éxito: se revoca el permiso en Google y se borran los tokens (no guardamos acceso
   * permanente). Si la revocación falla, los tokens se borran igual (falla seguro) y queda anotado.
   */
  private async terminar(
    importacionId: string,
    conexion: {
      id: string;
      clinicaId: string;
      refreshTokenCifrado: string;
      llaveVersion: number;
    },
    _truncada: boolean,
    _ultima?: { creados: number; enConflicto: number },
  ) {
    void _truncada;
    void _ultima;
    let token: string | null = null;
    try {
      token = this.tokens.descifrar(conexion);
    } catch {
      token = null;
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.googleImportacion.update({
        where: { id: importacionId },
        data: {
          estado: 'TERMINADA',
          terminadaEn: new Date(),
          bloqueadoHasta: null,
        },
      });
      await tx.googleConexion.deleteMany({ where: { id: conexion.id } });
    });
    this.tokens.olvidar(conexion.id);
    const revocadoEnGoogle = token ? await this.api.revocar(token) : false;
    const imp = await this.prisma.googleImportacion.findUniqueOrThrow({
      where: { id: importacionId },
    });
    await this.auditoria.registrar({
      clinicaId: conexion.clinicaId,
      usuarioId: null,
      accion: 'GOOGLE_IMPORTACION_TERMINADA',
      entidad: 'GoogleImportacion',
      entidadId: importacionId,
      cambio: {
        importados: imp.importados,
        enConflicto: imp.enConflicto,
        omitidos: imp.omitidos,
      },
    });
    await this.auditoria.registrar({
      clinicaId: conexion.clinicaId,
      usuarioId: null,
      accion: 'GOOGLE_DESCONECTADO',
      entidad: 'GoogleConexion',
      entidadId: conexion.id,
      cambio: { motivo: 'IMPORTACION_TERMINADA', revocadoEnGoogle },
    });
  }

  /** Fallo de una página: espera creciente (30 s … 1 h); tras 12 intentos queda FALLIDA (reintento manual). */
  private async fallo(
    imp: Awaited<
      ReturnType<PrismaService['googleImportacion']['findUniqueOrThrow']>
    >,
    e: unknown,
  ) {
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
