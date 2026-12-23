import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { isUUID } from 'class-validator';
import { Prisma } from '../../generated/prisma/client';
import { Rol, TipoCatalogo } from '../../generated/prisma/enums';
import { aUtc, esFechaValida, fechaLocal, sumarDias } from '../../common/zona';
import { PrismaService } from '../../prisma/prisma.service';
import type { UsuarioAutenticado } from '../auth/auth.tipos';
import { errorAgenda } from '../agenda/errores';
import {
  bloqueoDto,
  catalogoDto,
  cargoDto,
  citaDto,
  clinicaDto,
  horarioDto,
  pacienteDto,
  pagoDto,
  sillonDto,
  usuarioDto,
} from '../agenda/mapeo';
import { exigirOperacion } from '../agenda/permisos';
import { DispositivosService, partesCursor } from './dispositivos.service';
import { firmarToken, verificarToken } from '../../common/token-firmado';

type Tx = Prisma.TransactionClient;
const LIM = 500;
/** Vigencia del token de página: una carga inicial normal dura segundos. */
const VIGENCIA_TOKEN_MS = 3_600_000;
const ROLES_PERSONAL: Rol[] = ['DOCTOR', 'ASISTENTE_ENCARGADA', 'ASISTENTE'];
/** Solo estos catálogos viajan al móvil; MOTIVO_RECHAZO_PLAN (plan de tratamiento) es solo en línea. */
const CATALOGOS_SYNC: TipoCatalogo[] = [
  'ORIGEN_PACIENTE',
  'MOTIVO_CANCELACION',
];
/** Lanzamiento: los cargos TRATAMIENTO y los abonos (pagos sin cargo, o de cargos TRATAMIENTO) son solo en línea. */
const CARGOS_SYNC = { tipo: { not: 'TRATAMIENTO' as const } };
const PAGOS_SYNC = {
  cargoId: { not: null },
  cargo: { is: { tipo: { not: 'TRATAMIENTO' as const } } },
};
const cursorInvalido = (detalle?: Record<string, unknown>) =>
  errorAgenda(
    409,
    'CURSOR_INVALIDO',
    'Cursor no válido; haz la carga inicial',
    detalle,
  );

export function parsearCursor(c: string): { epoca: string; valor: number } {
  const m = /^([0-9a-fA-F-]{36}):(\d{1,10})$/.exec(c);
  if (!m) throw cursorInvalido();
  return { epoca: m[1].toLowerCase(), valor: Number(m[2]) };
}

/** Ventana del teléfono: [hoy − 30 d, hoy + 180 d), días en la zona de la clínica (P16). */
export function ventanaDe(zona: string, hoy: string) {
  return {
    desde: new Date(aUtc(sumarDias(hoy, -30), 0, zona)),
    hasta: new Date(aUtc(sumarDias(hoy, 180), 0, zona)),
  };
}

@Injectable()
export class PullService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly dispositivos: DispositivosService,
    private readonly config: ConfigService,
  ) {}

  private conSnapshot<T>(fn: (tx: Tx) => Promise<T>) {
    return this.prisma.$transaction(fn, {
      isolationLevel: 'RepeatableRead',
      maxWait: 5000,
      timeout: 20000,
    });
  }

  /** Registra el contacto y el cursor entregado (M-1) y aplica el tope de dispositivos (B-4). */
  tocarDispositivo(
    actor: UsuarioAutenticado,
    dispositivoId: string | undefined,
    cursor?: string,
  ) {
    if (!dispositivoId) return Promise.resolve();
    return this.dispositivos.registrarContacto(actor, dispositivoId, cursor);
  }

  // ---------- carga inicial ----------

  async inicial(
    actor: UsuarioAutenticado,
    pagina: string | undefined,
    dispositivoId?: string,
  ) {
    exigirOperacion(actor.rol, 'CITA_CREAR');
    const token = pagina ? this.leerToken(pagina, actor, dispositivoId) : null;
    const r = await this.conSnapshot(async (tx) => {
      const clinica = await tx.clinica.findUniqueOrThrow({
        where: { id: actor.clinicaId },
      });
      const contador = await tx.syncContador.findUniqueOrThrow({
        where: { clinicaId: actor.clinicaId },
      });
      const zona = clinica.zonaHoraria;
      if (token) {
        // El cursor del token lo fijó este servidor en la primera página: debe ser de esta época y no
        // mayor que el contador actual (si no, se podría falsear lo que el teléfono "descargó", M-1).
        const t = partesCursor(token.c);
        if (
          !t ||
          t.epoca !== contador.epoca.toLowerCase() ||
          t.valor > contador.valor
        ) {
          throw errorAgenda(422, 'CURSOR_INVALIDO', 'Página no válida');
        }
      }
      const cursor = token?.c ?? `${contador.epoca}:${contador.valor}`;
      const hoy = token?.h ?? fechaLocal(Date.now(), zona);
      const v = ventanaDe(zona, hoy);
      const salida = {
        siguiente: null as string | null,
        cursor,
        rol: actor.rol,
        servidorAhora: new Date().toISOString(),
        clinica: null as ReturnType<typeof clinicaDto> | null,
        usuarios: [] as unknown[],
        horarios: [] as unknown[],
        bloqueos: [] as unknown[],
        sillones: [] as unknown[],
        catalogo: [] as unknown[],
        pacientes: [] as unknown[],
        citas: [] as unknown[],
        cargos: [] as unknown[],
        pagos: [] as unknown[],
      };
      const seccion = token?.s ?? 'citas';
      if (!token) {
        const [us, hs, bs, ss, cs] = await Promise.all([
          tx.usuario.findMany({
            where: { clinicaId: actor.clinicaId, rol: { in: ROLES_PERSONAL } },
          }),
          tx.horarioAtencion.findMany({
            where: { clinicaId: actor.clinicaId, borradoEn: null },
          }),
          tx.bloqueo.findMany({
            where: {
              clinicaId: actor.clinicaId,
              borradoEn: null,
              fin: { gte: v.desde },
            },
          }),
          tx.sillon.findMany({
            where: { clinicaId: actor.clinicaId, borradoEn: null },
          }),
          tx.catalogoEntrada.findMany({
            where: {
              clinicaId: actor.clinicaId,
              borradoEn: null,
              catalogo: { in: CATALOGOS_SYNC },
            },
          }),
        ]);
        salida.clinica = clinicaDto(clinica);
        salida.usuarios = us.map(usuarioDto);
        salida.horarios = hs.map(horarioDto);
        salida.bloqueos = bs.map(bloqueoDto);
        salida.sillones = ss.map(sillonDto);
        salida.catalogo = cs.map(catalogoDto);
      }
      const base = { clinicaId: actor.clinicaId, borradoEn: null };
      const enVentana = {
        inicio: { gte: v.desde, lt: v.hasta },
        borradoEn: null,
      };
      let llena = false;
      let ultimaClave: { i?: string; id: string } | null = null;
      if (seccion === 'citas') {
        const k = token?.k;
        const citas = await tx.cita.findMany({
          where: {
            clinicaId: actor.clinicaId,
            ...enVentana,
            ...(k?.i
              ? {
                  OR: [
                    { inicio: { gt: new Date(k.i) } },
                    { inicio: new Date(k.i), id: { gt: k.id } },
                  ],
                }
              : {}),
          },
          orderBy: [{ inicio: 'asc' }, { id: 'asc' }],
          take: LIM,
        });
        salida.citas = citas.map((c) => citaDto(c, actor.rol));
        llena = citas.length === LIM;
        const u = citas[citas.length - 1];
        ultimaClave = u ? { i: u.inicio.toISOString(), id: u.id } : null;
      } else if (seccion === 'pacientes') {
        const [pc, pp] = await Promise.all([
          tx.cita.findMany({
            where: { clinicaId: actor.clinicaId, ...enVentana },
            select: { pacienteId: true },
            distinct: ['pacienteId'],
          }),
          tx.cargo.findMany({
            where: { ...base, ...CARGOS_SYNC, estado: 'PENDIENTE' },
            select: { pacienteId: true },
            distinct: ['pacienteId'],
          }),
        ]);
        const ids = [...new Set([...pc, ...pp].map((x) => x.pacienteId))];
        const pacs = await tx.paciente.findMany({
          where: {
            ...base,
            id: { in: ids, ...(token?.k ? { gt: token.k.id } : {}) },
          },
          orderBy: { id: 'asc' },
          take: LIM,
        });
        salida.pacientes = pacs.map(pacienteDto);
        llena = pacs.length === LIM;
        ultimaClave = pacs.length ? { id: pacs[pacs.length - 1].id } : null;
      } else if (seccion === 'cargos') {
        const cargos = await tx.cargo.findMany({
          where: {
            ...base,
            ...CARGOS_SYNC,
            OR: [{ estado: 'PENDIENTE' }, { cita: { is: enVentana } }],
            ...(token?.k ? { id: { gt: token.k.id } } : {}),
          },
          orderBy: { id: 'asc' },
          take: LIM,
        });
        salida.cargos = cargos.map((c) => cargoDto(c, actor.rol));
        llena = cargos.length === LIM;
        ultimaClave = cargos.length
          ? { id: cargos[cargos.length - 1].id }
          : null;
      } else {
        const pagos = await tx.pago.findMany({
          where: {
            ...base,
            cargoId: { not: null },
            cargo: {
              is: {
                ...base,
                ...CARGOS_SYNC,
                OR: [{ estado: 'PENDIENTE' }, { cita: { is: enVentana } }],
              },
            },
            ...(token?.k ? { id: { gt: token.k.id } } : {}),
          },
          orderBy: { id: 'asc' },
          take: LIM,
        });
        salida.pagos = pagos.map((p) => pagoDto(p, actor.rol));
        llena = pagos.length === LIM;
        ultimaClave = pagos.length ? { id: pagos[pagos.length - 1].id } : null;
      }
      const orden = ['citas', 'pacientes', 'cargos', 'pagos'] as const;
      if (llena && ultimaClave)
        salida.siguiente = this.escribirToken(actor, dispositivoId, {
          c: cursor,
          h: hoy,
          s: seccion,
          k: ultimaClave,
        });
      else if (seccion !== 'pagos') {
        salida.siguiente = this.escribirToken(actor, dispositivoId, {
          c: cursor,
          h: hoy,
          s: orden[orden.indexOf(seccion) + 1],
          k: null,
        });
      }
      return salida;
    });
    // El cursor se da por entregado solo al terminar la carga (última página).
    await this.tocarDispositivo(
      actor,
      dispositivoId,
      r.siguiente === null ? r.cursor : undefined,
    );
    return r;
  }

  private escribirToken(
    actor: UsuarioAutenticado,
    dispositivoId: string | undefined,
    t: Omit<Token, 'u' | 'd' | 'x'>,
  ) {
    return firmarToken(this.config.getOrThrow<string>('SYNC_TOKEN_SECRET'), {
      ...t,
      u: actor.id,
      d: dispositivoId ?? null,
      x: Date.now() + VIGENCIA_TOKEN_MS,
    });
  }

  /**
   * Token firmado por este servidor, emitido a este usuario y a este dispositivo, y no caducado
   * (R-1); si no, 422.
   */
  private leerToken(
    p: string,
    actor: UsuarioAutenticado,
    dispositivoId: string | undefined,
  ): Token {
    const t = verificarToken(
      this.config.getOrThrow<string>('SYNC_TOKEN_SECRET'),
      p,
    ) as Token | null;
    const k = t?.k;
    const ok =
      t !== null &&
      typeof t === 'object' &&
      t.u === actor.id &&
      t.d === (dispositivoId ?? null) &&
      typeof t.x === 'number' &&
      Date.now() <= t.x &&
      typeof t.c === 'string' &&
      /^[0-9a-fA-F-]{36}:\d{1,10}$/.test(t.c) &&
      esFechaValida(t.h) &&
      ['citas', 'pacientes', 'cargos', 'pagos'].includes(t.s) &&
      (k === null ||
        (typeof k === 'object' &&
          isUUID(k.id) &&
          (k.i === undefined || !Number.isNaN(Date.parse(k.i)))));
    if (!ok) throw errorAgenda(422, 'CURSOR_INVALIDO', 'Página no válida');
    return t;
  }

  // ---------- incremental ----------

  async cambios(
    actor: UsuarioAutenticado,
    q: { desde: string; limite?: number; rolDatos?: string },
    dispositivoId?: string,
  ) {
    exigirOperacion(actor.rol, 'CITA_CREAR');
    const lim = Math.min(q.limite ?? LIM, LIM);
    const { epoca, valor } = parsearCursor(q.desde);
    if (q.rolDatos && q.rolDatos !== actor.rol)
      throw cursorInvalido({ motivo: 'ROL_CAMBIADO' });
    const r = await this.conSnapshot(async (tx) => {
      const contador = await tx.syncContador.findUniqueOrThrow({
        where: { clinicaId: actor.clinicaId },
      });
      if (epoca !== contador.epoca.toLowerCase() || valor > contador.valor)
        throw cursorInvalido();
      const clinica = await tx.clinica.findUniqueOrThrow({
        where: { id: actor.clinicaId },
      });
      const zona = clinica.zonaHoraria;
      const w = ventanaDe(zona, fechaLocal(Date.now(), zona));
      const cs = { clinicaId: actor.clinicaId, cambioSeq: { gt: valor } };
      const op = {
        where: cs,
        orderBy: { cambioSeq: 'asc' as const },
        take: lim,
      };
      const [
        usuarios,
        horarios,
        bloqueos,
        sillones,
        catalogo,
        pacientes,
        citas,
        cargos,
        pagos,
      ] = await Promise.all([
        tx.usuario.findMany({
          where: { ...cs, rol: { in: ROLES_PERSONAL } },
          orderBy: op.orderBy,
          take: lim,
        }),
        tx.horarioAtencion.findMany(op),
        tx.bloqueo.findMany(op),
        tx.sillon.findMany(op),
        tx.catalogoEntrada.findMany({
          ...op,
          where: { ...cs, catalogo: { in: CATALOGOS_SYNC } },
        }),
        tx.paciente.findMany(op),
        tx.cita.findMany(op),
        tx.cargo.findMany({ ...op, where: { ...cs, ...CARGOS_SYNC } }),
        tx.pago.findMany({ ...op, where: { ...cs, ...PAGOS_SYNC } }),
      ]);
      const tablas = {
        usuarios,
        horarios,
        bloqueos,
        sillones,
        catalogo,
        pacientes,
        citas,
        cargos,
        pagos,
      };
      // Si una tabla llegó llena puede tener más filas: no se avanza más allá de su última.
      let corte = Infinity;
      for (const filas of Object.values(tablas)) {
        if (filas.length === lim)
          corte = Math.min(corte, filas[filas.length - 1].cambioSeq);
      }
      const todas = Object.entries(tablas)
        .flatMap(([t, filas]) =>
          (filas as { cambioSeq: number }[]).map((f) => ({
            t,
            seq: f.cambioSeq,
          })),
        )
        .sort((a, b) => a.seq - b.seq);
      const dentro = todas.filter((x) => x.seq <= corte);
      const tomadas = dentro.slice(0, lim);
      const hayMas = tomadas.length < todas.length;
      const ultimo = tomadas.length ? tomadas[tomadas.length - 1].seq : valor;
      const tope = hayMas ? ultimo : Infinity;
      const sel = <T extends { cambioSeq: number }>(f: T[]) =>
        f.filter((x) => x.cambioSeq <= tope && x.cambioSeq <= corte);
      const cur = hayMas ? ultimo : contador.valor;

      const citasSel = sel(citas);
      const dentroDeVentana = (c: { inicio: Date }) =>
        c.inicio >= w.desde && c.inicio < w.hasta;
      const pacSel = sel(pacientes);
      const cargosSel = sel(cargos);
      const pagosSel = sel(pagos);
      const candidatos = new Set([
        ...pacSel.map((p) => p.id),
        ...cargosSel.map((c) => c.pacienteId),
        ...pagosSel.map((p) => p.pacienteId),
      ]);
      const [pc, pp] = candidatos.size
        ? await Promise.all([
            tx.cita.findMany({
              where: {
                clinicaId: actor.clinicaId,
                pacienteId: { in: [...candidatos] },
                borradoEn: null,
                inicio: { gte: w.desde, lt: w.hasta },
              },
              select: { pacienteId: true },
              distinct: ['pacienteId'],
            }),
            tx.cargo.findMany({
              where: {
                clinicaId: actor.clinicaId,
                pacienteId: { in: [...candidatos] },
                borradoEn: null,
                ...CARGOS_SYNC,
                estado: 'PENDIENTE',
              },
              select: { pacienteId: true },
              distinct: ['pacienteId'],
            }),
          ])
        : [[], []];
      const relevantes = new Set([...pc, ...pp].map((x) => x.pacienteId));
      // Dependencias: pacientes de las citas del lote que dentro de la ventana no vienen en él.
      const citasEnVentana = citasSel.filter(
        (c) => dentroDeVentana(c) && !c.borradoEn,
      );
      const faltan = [
        ...new Set(citasEnVentana.map((c) => c.pacienteId)),
      ].filter((id) => !pacSel.some((p) => p.id === id));
      const extra = faltan.length
        ? await tx.paciente.findMany({
            where: { id: { in: faltan }, clinicaId: actor.clinicaId },
          })
        : [];
      const pacientesSalida = [
        ...pacSel.filter((p) => relevantes.has(p.id)),
        ...extra,
      ];
      return {
        cursor: `${contador.epoca}:${cur}`,
        hayMas,
        rol: actor.rol,
        servidorAhora: new Date().toISOString(),
        clinica: clinicaDto(clinica),
        usuarios: sel(usuarios).map(usuarioDto),
        horarios: sel(horarios).map(horarioDto),
        bloqueos: sel(bloqueos).map(bloqueoDto),
        sillones: sel(sillones).map(sillonDto),
        catalogo: sel(catalogo).map(catalogoDto),
        pacientes: pacientesSalida.map(pacienteDto),
        citas: citasSel.map((c) =>
          dentroDeVentana(c)
            ? citaDto(c, actor.rol)
            : {
                id: c.id,
                version: c.version,
                cambioSeq: c.cambioSeq,
                fueraDeVentana: true,
              },
        ),
        cargos: cargosSel
          .filter((c) => relevantes.has(c.pacienteId))
          .map((c) => cargoDto(c, actor.rol)),
        pagos: pagosSel
          .filter((p) => relevantes.has(p.pacienteId))
          .map((p) => pagoDto(p, actor.rol)),
      };
    });
    await this.tocarDispositivo(actor, dispositivoId, r.cursor);
    return r;
  }
}

interface Token {
  /** Usuario y dispositivo a los que se emitió el token, y su caducidad (ms). */
  u: string;
  d: string | null;
  x: number;
  c: string;
  h: string;
  s: 'citas' | 'pacientes' | 'cargos' | 'pagos';
  k: { i?: string; id: string } | null;
}
