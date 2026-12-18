import { idBloqueoGoogle, mapearEvento, NS_GOOGLE } from './mapear-evento';

const Z = 'America/Guatemala';
const iso = (d: Date) => d.toISOString();

describe('mapearEvento (GC-06)', () => {
  it.each([
    ['cancelado', { id: 'a', status: 'cancelled' }, 'CANCELADO'],
    [
      '«Disponible»',
      {
        id: 'a',
        transparency: 'transparent',
        start: { dateTime: '2026-12-24T10:00:00-06:00' },
        end: { dateTime: '2026-12-24T11:00:00-06:00' },
      },
      'DISPONIBLE',
    ],
    [
      'creado por DentApp',
      {
        id: 'a',
        dentappId: 'x',
        start: { dateTime: '2026-12-24T10:00:00-06:00' },
        end: { dateTime: '2026-12-24T11:00:00-06:00' },
      },
      'PROPIO',
    ],
    [
      'rechazado por la persona',
      {
        id: 'a',
        respuestaPropia: 'declined',
        start: { dateTime: '2026-12-24T10:00:00-06:00' },
        end: { dateTime: '2026-12-24T11:00:00-06:00' },
      },
      'RECHAZADO',
    ],
    ['sin fechas', { id: 'a' }, 'SIN_FECHAS'],
    [
      'duración cero',
      {
        id: 'a',
        start: { dateTime: '2026-12-24T10:00:00-06:00' },
        end: { dateTime: '2026-12-24T10:00:00-06:00' },
      },
      'DURACION',
    ],
  ])('omite %s', (_n, e, motivo) => {
    expect(mapearEvento(e, Z)).toEqual({ omitido: motivo });
  });

  it('con hora: instantes UTC, inicio hacia abajo y fin hacia arriba al minuto', () => {
    const r = mapearEvento(
      {
        id: 'a',
        start: { dateTime: '2026-12-24T10:00:30-06:00' },
        end: { dateTime: '2026-12-24T10:30:01-06:00' },
      },
      Z,
    );
    expect(r).not.toHaveProperty('omitido');
    const { inicio, fin } = r as { inicio: Date; fin: Date };
    expect(iso(inicio)).toBe('2026-12-24T16:00:00.000Z');
    expect(iso(fin)).toBe('2026-12-24T16:31:00.000Z');
  });

  it('de todo el día: [00:00, 00:00) en la zona de la clínica (fin exclusivo de Google)', () => {
    const r = mapearEvento(
      { id: 'a', start: { date: '2026-12-24' }, end: { date: '2026-12-26' } },
      Z,
    ) as { inicio: Date; fin: Date };
    expect(iso(r.inicio)).toBe('2026-12-24T06:00:00.000Z');
    expect(iso(r.fin)).toBe('2026-12-26T06:00:00.000Z');
  });

  it('de todo el día con una zona con horario de verano usa el desfase de ese día', () => {
    const r = mapearEvento(
      { id: 'a', start: { date: '2026-03-08' }, end: { date: '2026-03-09' } },
      'America/New_York',
    ) as { inicio: Date; fin: Date };
    expect(iso(r.inicio)).toBe('2026-03-08T05:00:00.000Z'); // EST
    expect(iso(r.fin)).toBe('2026-03-09T04:00:00.000Z'); // EDT
  });
});

describe('idBloqueoGoogle', () => {
  it('es determinista y distingue clínica, calendario, evento y doctor', () => {
    const base = idBloqueoGoogle('c1', 'cal', 'ev', 'd1');
    expect(idBloqueoGoogle('c1', 'cal', 'ev', 'd1')).toBe(base);
    expect(idBloqueoGoogle('c2', 'cal', 'ev', 'd1')).not.toBe(base);
    expect(idBloqueoGoogle('c1', 'cal2', 'ev', 'd1')).not.toBe(base);
    expect(idBloqueoGoogle('c1', 'cal', 'ev2', 'd1')).not.toBe(base);
    expect(idBloqueoGoogle('c1', 'cal', 'ev', null)).not.toBe(base);
    expect(base).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(NS_GOOGLE).toMatch(/^[0-9a-f-]{36}$/);
  });
});
