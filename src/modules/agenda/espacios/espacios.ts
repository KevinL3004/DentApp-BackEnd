import { aUtc, diaIso, fechaLocal, sumarDias } from '../../../common/zona';

/** Espacios libres: función pura, misma especificación que el móvil (docs/api/agenda.md §8). */

export interface DiaHorario {
  dia: number;
  abierto: boolean;
  apertura?: number;
  cierre?: number;
  pausaInicio?: number;
  pausaFin?: number;
}
export interface Horario {
  dias: DiaHorario[];
}
export interface Rango {
  ini: number;
  fin: number;
}
export interface BloqueoEspacio {
  doctorId: string | null;
  inicio: number;
  fin: number;
  tipo: string;
}
export interface CitaEspacio {
  doctorId: string;
  inicio: number;
  fin: number;
  estado: string;
}

const MIN = 60_000;
export const TRAMO_MIN = 30;
const REDONDEO_HOY_MS = 15 * MIN;
// SOLICITADA (cita apartada desde el portal) ocupa horario desde el lanzamiento.
const ESTADOS_ACTIVOS = ['SOLICITADA', 'AGENDADA', 'CONFIRMADA'];
export const esActiva = (estado: string) => ESTADOS_ACTIVOS.includes(estado);

const solapa = (a: Rango, b: Rango) => a.ini < b.fin && a.fin > b.ini;

/** Resta `quitar` de `base` (rangos [ini, fin)). */
export function restar(base: Rango[], quitar: Rango[]): Rango[] {
  let res = base;
  for (const q of quitar) {
    const sig: Rango[] = [];
    for (const r of res) {
      if (!solapa(r, q)) {
        sig.push(r);
        continue;
      }
      if (r.ini < q.ini) sig.push({ ini: r.ini, fin: q.ini });
      if (r.fin > q.fin) sig.push({ ini: q.fin, fin: r.fin });
    }
    res = sig;
  }
  return res;
}

interface InfoDia {
  abierto: boolean;
  jornada: Rango | null;
  pausa: Rango | null;
}

function infoDia(
  horario: Horario | undefined,
  fecha: string,
  zona: string,
): InfoDia {
  const h = horario?.dias.find((d) => d.dia === diaIso(fecha));
  if (!h || !h.abierto || h.apertura === undefined || h.cierre === undefined) {
    return { abierto: false, jornada: null, pausa: null };
  }
  const jornada = {
    ini: aUtc(fecha, h.apertura, zona),
    fin: aUtc(fecha, h.cierre, zona),
  };
  const pausa =
    h.pausaInicio !== undefined && h.pausaFin !== undefined
      ? {
          ini: aUtc(fecha, h.pausaInicio, zona),
          fin: aUtc(fecha, h.pausaFin, zona),
        }
      : null;
  return { abierto: true, jornada, pausa };
}

export interface EntradaDia {
  fecha: string;
  zona: string;
  ahora: number;
  duracionMin?: number | null;
  doctores: string[];
  horarioClinica?: Horario;
  horariosDoctor: Record<string, Horario | undefined>;
  bloqueos: BloqueoEspacio[];
  citas: CitaEspacio[];
}

export interface EspaciosDoctor {
  huecos: Rango[];
  tramos: number[];
}
export interface ResultadoDia {
  cerrado: boolean;
  citasActivas: number;
  hayLibres: boolean;
  bloqueos: string[];
  porDoctor: Record<string, EspaciosDoctor>;
  todos: { inicio: number; doctorIds: string[] }[];
}

export const longitudTramo = (duracionMin?: number | null) =>
  Math.max(TRAMO_MIN, duracionMin ?? 0) * MIN;

export function calcularDia(e: EntradaDia): ResultadoDia {
  const inicioDia = aUtc(e.fecha, 0, e.zona);
  const finDia = aUtc(sumarDias(e.fecha, 1), 0, e.zona);
  const dia: Rango = { ini: inicioDia, fin: finDia };
  const hoy = fechaLocal(e.ahora, e.zona);
  const L = longitudTramo(e.duracionMin);
  const porDoctor: Record<string, EspaciosDoctor> = {};
  const mapaTodos = new Map<number, string[]>();
  let todosCerrados = true;
  const tiposBloqueo: string[] = [];
  let citasActivas = 0;

  for (const b of e.bloqueos) {
    if (
      (b.doctorId === null || e.doctores.includes(b.doctorId)) &&
      solapa({ ini: b.inicio, fin: b.fin }, dia)
    ) {
      tiposBloqueo.push(b.tipo);
    }
  }

  for (const d of e.doctores) {
    const info = infoDia(
      e.horariosDoctor[d] ?? e.horarioClinica,
      e.fecha,
      e.zona,
    );
    if (info.abierto) todosCerrados = false;
    const citasDoc = e.citas.filter(
      (c) => c.doctorId === d && esActiva(c.estado),
    );
    citasActivas += citasDoc.filter(
      (c) => c.inicio >= inicioDia && c.inicio < finDia,
    ).length;

    let intervalos: Rango[] = [];
    if (info.jornada) {
      intervalos = info.pausa
        ? restar([info.jornada], [info.pausa])
        : [info.jornada];
    }
    intervalos = restar(
      intervalos,
      e.bloqueos
        .filter((b) => b.doctorId === null || b.doctorId === d)
        .map((b) => ({ ini: b.inicio, fin: b.fin })),
    );
    intervalos = restar(
      intervalos,
      citasDoc.map((c) => ({ ini: c.inicio, fin: c.fin })),
    );
    if (e.fecha < hoy) {
      intervalos = [];
    } else if (e.fecha === hoy) {
      const desde = Math.ceil(e.ahora / REDONDEO_HOY_MS) * REDONDEO_HOY_MS;
      intervalos = intervalos
        .map((r) => ({ ini: Math.max(r.ini, desde), fin: r.fin }))
        .filter((r) => r.fin > r.ini);
    }
    const huecos = intervalos.filter((r) => r.fin - r.ini >= L);
    const tramos: number[] = [];
    for (const h of huecos) {
      for (let t = h.ini; t + L <= h.fin; t += TRAMO_MIN * MIN) tramos.push(t);
    }
    porDoctor[d] = { huecos, tramos };
    for (const t of tramos) {
      const lista = mapaTodos.get(t) ?? [];
      lista.push(d);
      mapaTodos.set(t, lista);
    }
  }
  const todos = [...mapaTodos.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([inicio, doctorIds]) => ({ inicio, doctorIds }));
  return {
    cerrado: e.doctores.length > 0 && todosCerrados,
    citasActivas,
    hayLibres: todos.length > 0,
    bloqueos: tiposBloqueo,
    porDoctor,
    todos,
  };
}

export type MotivoFueraDeHorario = 'CERRADO' | 'PAUSA' | 'BLOQUEO';

export function motivosFueraDeHorario(p: {
  zona: string;
  horarioClinica?: Horario;
  horariosDoctor: Record<string, Horario | undefined>;
  bloqueos: BloqueoEspacio[];
  cita: { doctorId: string; inicio: number; fin: number };
}): { motivos: MotivoFueraDeHorario[]; bloqueosEnChoque: BloqueoEspacio[] } {
  const { cita } = p;
  const fecha = fechaLocal(cita.inicio, p.zona);
  const info = infoDia(
    p.horariosDoctor[cita.doctorId] ?? p.horarioClinica,
    fecha,
    p.zona,
  );
  const motivos: MotivoFueraDeHorario[] = [];
  const rango = { ini: cita.inicio, fin: cita.fin };
  if (
    !info.jornada ||
    cita.inicio < info.jornada.ini ||
    cita.fin > info.jornada.fin
  ) {
    motivos.push('CERRADO');
  }
  if (info.pausa && solapa(rango, info.pausa)) motivos.push('PAUSA');
  const bloqueosEnChoque = p.bloqueos.filter(
    (b) =>
      (b.doctorId === null || b.doctorId === cita.doctorId) &&
      solapa(rango, { ini: b.inicio, fin: b.fin }),
  );
  if (bloqueosEnChoque.length > 0) motivos.push('BLOQUEO');
  return { motivos, bloqueosEnChoque };
}

export function sugerir(p: {
  doctorId: string;
  desde: number;
  duracionMin?: number | null;
  n: number;
  zona: string;
  ahora: number;
  horarioClinica?: Horario;
  horariosDoctor: Record<string, Horario | undefined>;
  bloqueos: BloqueoEspacio[];
  citas: CitaEspacio[];
}): Rango[] {
  const L = longitudTramo(p.duracionMin ?? TRAMO_MIN);
  const primera = fechaLocal(p.desde, p.zona);
  const candidatos: number[] = [];
  for (let i = 0; i <= 14; i++) {
    const r = calcularDia({
      fecha: sumarDias(primera, i),
      zona: p.zona,
      ahora: p.ahora,
      duracionMin: p.duracionMin ?? TRAMO_MIN,
      doctores: [p.doctorId],
      horarioClinica: p.horarioClinica,
      horariosDoctor: p.horariosDoctor,
      bloqueos: p.bloqueos,
      citas: p.citas,
    });
    candidatos.push(...r.porDoctor[p.doctorId].tramos);
  }
  candidatos.sort(
    (a, b) => Math.abs(a - p.desde) - Math.abs(b - p.desde) || a - b,
  );
  return candidatos
    .slice(0, p.n)
    .sort((a, b) => a - b)
    .map((t) => ({ ini: t, fin: t + L }));
}
