import {
  horaLocal,
  puedeVerFinanzas,
  rangosInicio,
  saldoPendienteTotal,
} from './inicio-reglas';

const GT = 'America/Guatemala'; // UTC−6, sin horario de verano
const NY = 'America/New_York'; // con horario de verano

const iso = (ms: number) => new Date(ms).toISOString();

describe('rangosInicio (días y mes en la zona de la clínica)', () => {
  it('Guatemala: a las 23:30 locales del 31 de diciembre sigue siendo el 31 (UTC ya es 1 de enero)', () => {
    const ahora = Date.parse('2027-01-01T05:30:00Z'); // 2026-12-31 23:30 en Guatemala
    const r = rangosInicio(ahora, GT);
    expect(r.fecha).toBe('2026-12-31');
    expect(iso(r.hoy.desde)).toBe('2026-12-31T06:00:00.000Z');
    expect(iso(r.hoy.hasta)).toBe('2027-01-01T06:00:00.000Z');
    expect(iso(r.mes.desde)).toBe('2026-12-01T06:00:00.000Z');
    expect(iso(r.mes.hasta)).toBe('2027-01-01T06:00:00.000Z');
  });

  it('Guatemala: a las 00:10 locales del 1 de enero el mes ya es enero', () => {
    const ahora = Date.parse('2027-01-01T06:10:00Z');
    const r = rangosInicio(ahora, GT);
    expect(r.fecha).toBe('2027-01-01');
    expect(iso(r.mes.desde)).toBe('2027-01-01T06:00:00.000Z');
    expect(iso(r.mes.hasta)).toBe('2027-02-01T06:00:00.000Z');
  });

  it('semana: 7 días consecutivos desde hoy, contiguos y sin huecos', () => {
    const ahora = Date.parse('2026-12-28T18:00:00Z'); // lunes 28 en Guatemala
    const r = rangosInicio(ahora, GT);
    expect(r.semana.map((d) => d.fecha)).toEqual([
      '2026-12-28',
      '2026-12-29',
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
      '2027-01-02',
      '2027-01-03',
    ]);
    expect(r.semana[0].desde).toBe(r.hoy.desde);
    expect(r.semana[0].hasta).toBe(r.hoy.hasta);
    for (let i = 1; i < 7; i++) {
      expect(r.semana[i].desde).toBe(r.semana[i - 1].hasta);
    }
    expect(iso(r.semana[6].hasta)).toBe('2027-01-04T06:00:00.000Z');
  });

  it('zona con horario de verano: el día del cambio dura 23 h y el resto 24 h', () => {
    // 2027-03-14: Nueva York pasa de UTC−5 a UTC−4 a las 02:00.
    const ahora = Date.parse('2027-03-13T17:00:00Z'); // sábado 13, 12:00 locales
    const r = rangosInicio(ahora, NY);
    const horas = r.semana.map((d) => (d.hasta - d.desde) / 3_600_000);
    expect(r.semana[1].fecha).toBe('2027-03-14');
    expect(horas).toEqual([24, 23, 24, 24, 24, 24, 24]);
    expect(iso(r.semana[1].desde)).toBe('2027-03-14T05:00:00.000Z');
    expect(iso(r.semana[1].hasta)).toBe('2027-03-15T04:00:00.000Z');
  });
});

describe('horaLocal', () => {
  it('formatea HH:mm en la zona de la clínica', () => {
    expect(horaLocal(Date.parse('2026-12-30T14:05:00Z'), GT)).toBe('08:05');
    expect(horaLocal(Date.parse('2026-12-31T05:45:00Z'), GT)).toBe('23:45');
    expect(horaLocal(Date.parse('2026-12-30T06:00:00Z'), GT)).toBe('00:00');
  });
});

describe('puedeVerFinanzas (matriz de Auth C: Reportes BI solo DOCTOR y ENCARGADA)', () => {
  it('DOCTOR y ASISTENTE_ENCARGADA sí; ASISTENTE, ADMIN_TECNICO y PACIENTE no', () => {
    expect(puedeVerFinanzas('DOCTOR')).toBe(true);
    expect(puedeVerFinanzas('ASISTENTE_ENCARGADA')).toBe(true);
    expect(puedeVerFinanzas('ASISTENTE')).toBe(false);
    expect(puedeVerFinanzas('ADMIN_TECNICO')).toBe(false);
    expect(puedeVerFinanzas('PACIENTE')).toBe(false);
  });
});

describe('saldoPendienteTotal (Σ de saldos deudores por paciente; un saldo a favor no compensa otra deuda)', () => {
  it('vacío → 0', () => {
    expect(saldoPendienteTotal([], [])).toBe(0);
  });

  it('suma solo los pacientes que deben; el crédito de uno no resta la deuda de otro', () => {
    const cargos = [
      { pacienteId: 'a', centavos: 30_000 },
      { pacienteId: 'b', centavos: 10_000 },
      { pacienteId: 'c', centavos: 5_000 },
    ];
    const pagos = [
      { pacienteId: 'a', centavos: 10_000 }, // debe 200
      { pacienteId: 'b', centavos: 25_000 }, // a favor 150: no cuenta
      { pacienteId: 'd', centavos: 7_000 }, // solo abono: a favor
    ];
    expect(saldoPendienteTotal(cargos, pagos)).toBe(20_000 + 5_000);
  });

  it('empate (cargos = pagos) → 0', () => {
    expect(
      saldoPendienteTotal(
        [{ pacienteId: 'a', centavos: 100 }],
        [{ pacienteId: 'a', centavos: 100 }],
      ),
    ).toBe(0);
  });
});
