/** Utilidades de zona horaria con `Intl` (Node con ICU completo), sin dependencias. */

const formateadores = new Map<string, Intl.DateTimeFormat>();
function fmt(zona: string): Intl.DateTimeFormat {
  let f = formateadores.get(zona);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: zona,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    formateadores.set(zona, f);
  }
  return f;
}

/** Fecha y hora de pared de un instante en la zona. */
export function partesLocales(ms: number, zona: string) {
  const p: Record<string, number> = {};
  for (const x of fmt(zona).formatToParts(new Date(ms))) {
    if (x.type !== 'literal') p[x.type] = Number(x.value);
  }
  return {
    y: p.year,
    m: p.month,
    d: p.day,
    h: p.hour,
    mi: p.minute,
    s: p.second,
  };
}

/** Desfase (ms) de la zona respecto a UTC en ese instante. */
function desfase(ms: number, zona: string): number {
  const l = partesLocales(ms, zona);
  return (
    Date.UTC(l.y, l.m - 1, l.d, l.h, l.mi, l.s) - Math.floor(ms / 1000) * 1000
  );
}

/** "YYYY-MM-DD" + minutos de pared desde la medianoche local → ms UTC. */
export function aUtc(fecha: string, minutos: number, zona: string): number {
  const [y, m, d] = fecha.split('-').map(Number);
  const pared = Date.UTC(y, m - 1, d, 0, minutos, 0);
  let ms = pared - desfase(pared, zona);
  const d2 = desfase(ms, zona);
  if (pared - d2 !== ms) ms = pared - d2;
  return ms;
}

export const inicioDelDiaUtc = (fecha: string, zona: string) =>
  aUtc(fecha, 0, zona);

/** Fecha local "YYYY-MM-DD" de un instante. */
export function fechaLocal(ms: number, zona: string): string {
  const l = partesLocales(ms, zona);
  return `${l.y}-${String(l.m).padStart(2, '0')}-${String(l.d).padStart(2, '0')}`;
}

export function sumarDias(fecha: string, dias: number): string {
  const [y, m, d] = fecha.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + dias));
  return t.toISOString().slice(0, 10);
}

/** Día ISO 1 (lunes) … 7 (domingo) de una fecha "YYYY-MM-DD". */
export function diaIso(fecha: string): number {
  const [y, m, d] = fecha.split('-').map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return dow === 0 ? 7 : dow;
}

export const esFechaValida = (f: unknown): f is string =>
  typeof f === 'string' &&
  /^\d{4}-\d{2}-\d{2}$/.test(f) &&
  !Number.isNaN(Date.parse(`${f}T00:00:00Z`)) &&
  new Date(`${f}T00:00:00Z`).toISOString().startsWith(f);
