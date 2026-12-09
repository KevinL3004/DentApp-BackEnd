import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  calcularDia,
  Horario,
  motivosFueraDeHorario,
  sugerir,
} from './espacios';
import { aUtc, diaIso, fechaLocal } from '../../../common/zona';

const raiz = join(__dirname, '../../../../docs/agenda/espacios-casos.json');
interface Casos {
  horarios: Record<string, Horario>;
  dia: any[];
  fueraDeHorario: any[];
  sugerencias: any[];
}
const casos = JSON.parse(readFileSync(raiz, 'utf8')) as Casos;
const ms = (s: string) => Date.parse(s);
const iso = (n: number) => new Date(n).toISOString().replace('.000Z', 'Z');
const h = (v: unknown) =>
  typeof v === 'string' ? casos.horarios[v] : (v as Horario | undefined);
const horariosDoc = (m: Record<string, string>) =>
  Object.fromEntries(Object.entries(m).map(([k, v]) => [k, h(v)]));
const bl = (b: any[]) =>
  b.map((x) => ({ ...x, inicio: ms(x.inicio), fin: ms(x.fin) }));

describe('espacios libres: casos compartidos', () => {
  it.each(casos.dia.map((c) => [c.nombre, c]))('%s', (_n, c) => {
    const e = c.entrada;
    const r = calcularDia({
      fecha: e.fecha,
      zona: e.zona,
      ahora: ms(e.ahora),
      duracionMin: e.duracionMin,
      doctores: e.doctores,
      horarioClinica: h(e.horarioClinica),
      horariosDoctor: horariosDoc(e.horariosDoctor),
      bloqueos: bl(e.bloqueos),
      citas: bl(e.citas),
    });
    const x = c.esperado;
    expect({
      cerrado: r.cerrado,
      citasActivas: r.citasActivas,
      hayLibres: r.hayLibres,
      bloqueos: r.bloqueos,
    }).toEqual(x.dia);
    for (const [d, esp] of Object.entries<any>(x.porDoctor)) {
      expect(
        r.porDoctor[d].huecos.map((q) => [iso(q.ini), iso(q.fin)]),
      ).toEqual(esp.huecos);
      expect(r.porDoctor[d].tramos.map(iso)).toEqual(esp.tramos);
    }
    expect(
      r.todos.map((t) => ({ inicio: iso(t.inicio), doctorIds: t.doctorIds })),
    ).toEqual(x.todos);
  });

  it.each(casos.fueraDeHorario.map((c) => [c.nombre, c]))(
    'fuera de horario: %s',
    (_n, c) => {
      const e = c.entrada;
      const r = motivosFueraDeHorario({
        zona: e.zona,
        horarioClinica: h(e.horarioClinica),
        horariosDoctor: horariosDoc(e.horariosDoctor),
        bloqueos: bl(e.bloqueos),
        cita: {
          doctorId: e.cita.doctorId,
          inicio: ms(e.cita.inicio),
          fin: ms(e.cita.fin),
        },
      });
      expect(r.motivos).toEqual(c.esperado);
    },
  );

  it.each(casos.sugerencias.map((c) => [c.nombre, c]))(
    'sugerencias: %s',
    (_n, c) => {
      const e = c.entrada;
      const r = sugerir({
        doctorId: e.doctorId,
        desde: ms(e.desde),
        duracionMin: e.duracionMin,
        n: e.n,
        zona: e.zona,
        ahora: ms(e.ahora),
        horarioClinica: h(e.horarioClinica),
        horariosDoctor: horariosDoc(e.horariosDoctor),
        bloqueos: bl(e.bloqueos),
        citas: bl(e.citas),
      });
      expect(r.map((q) => [iso(q.ini), iso(q.fin)])).toEqual(c.esperado);
    },
  );
});

describe('zona', () => {
  it('convierte hora de pared a UTC en Guatemala y con horario de verano', () => {
    expect(iso(aUtc('2026-12-10', 540, 'America/Guatemala'))).toBe(
      '2026-12-10T15:00:00Z',
    );
    expect(iso(aUtc('2026-03-08', 480, 'America/New_York'))).toBe(
      '2026-03-08T12:00:00Z',
    );
    expect(iso(aUtc('2026-11-01', 480, 'America/New_York'))).toBe(
      '2026-11-01T13:00:00Z',
    );
  });
  it('fecha local y día ISO', () => {
    expect(fechaLocal(ms('2026-12-10T05:59:00Z'), 'America/Guatemala')).toBe(
      '2026-12-09',
    );
    expect(diaIso('2026-12-10')).toBe(4);
    expect(diaIso('2026-12-13')).toBe(7);
  });
});
