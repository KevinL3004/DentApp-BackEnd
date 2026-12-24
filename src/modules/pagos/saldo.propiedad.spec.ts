import { centavosATexto } from '../../common/dinero';
import {
  armarMovimientos,
  CargoMovimiento,
  PagoMovimiento,
} from './estado-cuenta';
import { calcularCuenta, creditoLibre, saldoPaciente } from './saldo';

/** PRNG determinista (mulberry32): la prueba de propiedad es reproducible. */
function prng(semilla: number) {
  let a = semilla >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ESTADOS = ['PENDIENTE', 'PAGADO', 'ANULADO', 'EXONERADO', 'RETENIDO'];
const TIPOS = ['ANTICIPO', 'RESERVA', 'TRATAMIENTO', 'CANCELACION', 'CONSULTA'];
const BASE = Date.UTC(2026, 0, 1);

function generar(rnd: () => number) {
  const entero = (n: number) => Math.floor(rnd() * n);
  const q = () => centavosATexto((1 + entero(200_000)) * 1); // 0.01 .. 2000.00
  let n = 0;
  const pagos = (): PagoMovimiento[] =>
    Array.from({ length: entero(4) }, () => ({
      id: `p${String(++n).padStart(5, '0')}`,
      monto: q(),
      anuladoEn: rnd() < 0.25 ? new Date(BASE) : null,
      pagadoEn: new Date(
        BASE + entero(90) * 86_400_000 + entero(86_400) * 1000,
      ),
      anuladoMotivo: null,
    }));
  const cargos: CargoMovimiento[] = Array.from(
    { length: entero(9) },
    (_, i) => {
      const tipo = TIPOS[entero(TIPOS.length)];
      const estado = ESTADOS[entero(ESTADOS.length)];
      const aplicable = tipo === 'ANTICIPO' || tipo === 'RESERVA';
      return {
        id: `c${String(i).padStart(3, '0')}`,
        tipo,
        estado,
        monto: q(),
        creadoEn: new Date(BASE + entero(90) * 86_400_000),
        aplicadoComoAbonoEn: aplicable && rnd() < 0.5 ? new Date(BASE) : null,
        pagos: pagos(),
      };
    },
  );
  return { cargos, abonos: pagos() };
}

describe('PT-16: la ficha y el estado de cuenta dan el mismo saldo (propiedad)', () => {
  it('2000 combinaciones aleatorias con semilla fija', () => {
    const rnd = prng(20261223);
    for (let i = 0; i < 2000; i++) {
      const { cargos, abonos } = generar(rnd);
      const r = calcularCuenta(cargos, abonos);
      const fichaSaldo = centavosATexto(saldoPaciente(cargos, abonos));
      const movs = armarMovimientos(cargos, abonos, r.cubiertoPorAbono, true);
      const ultimo = movs.length
        ? movs[movs.length - 1].saldoAcumulado
        : '0.00';
      // ficha.saldo (saldoPaciente) == estadoCuenta.saldo (calcularCuenta y último acumulado)
      expect(centavosATexto(r.saldoCentavos)).toBe(fichaSaldo);
      expect(ultimo).toBe(fichaSaldo);
      // Σ cubiertoPorAbono ≤ creditoLibre, cada parte > 0 y nunca más que el saldo de su cargo
      const suma = [...r.cubiertoPorAbono.values()].reduce((s, v) => s + v, 0);
      expect(suma).toBeLessThanOrEqual(creditoLibre(cargos, abonos));
      expect(r.creditoLibreCentavos).toBe(creditoLibre(cargos, abonos));
      for (const v of r.cubiertoPorAbono.values()) expect(v).toBeGreaterThan(0);
      // RETENIDO nunca aporta crédito
      const sinRetenido = cargos.filter((c) => c.estado !== 'RETENIDO');
      expect(creditoLibre(cargos, abonos)).toBe(
        creditoLibre(sinRetenido, abonos),
      );
    }
  });
});

describe('armarMovimientos', () => {
  const d = (dia: number) => new Date(Date.UTC(2026, 0, dia));
  it('ordena cronológicamente, acumula y oculta motivos a quien no es G', () => {
    const cargos: CargoMovimiento[] = [
      {
        id: 'c1',
        tipo: 'TRATAMIENTO',
        estado: 'PENDIENTE',
        monto: '500.00',
        creadoEn: d(1),
        pagos: [{ id: 'p1', monto: '100.00', anuladoEn: null, pagadoEn: d(2) }],
      },
      {
        id: 'c0',
        tipo: 'ANTICIPO',
        estado: 'PAGADO',
        monto: '200.00',
        creadoEn: d(0 + 1),
        aplicadoComoAbonoEn: d(3),
        pagos: [{ id: 'p0', monto: '200.00', anuladoEn: null, pagadoEn: d(1) }],
      },
      {
        id: 'c2',
        tipo: 'CANCELACION',
        estado: 'EXONERADO',
        monto: '50.00',
        creadoEn: d(4),
        exoneradoMotivo: 'cortesía',
        pagos: [],
      },
    ];
    const abonos: PagoMovimiento[] = [
      { id: 'a1', monto: '50.00', anuladoEn: null, pagadoEn: d(5) },
    ];
    const r = calcularCuenta(cargos, abonos);
    const g = armarMovimientos(cargos, abonos, r.cubiertoPorAbono, true);
    const a = armarMovimientos(cargos, abonos, r.cubiertoPorAbono, false);
    expect(g.map((m) => [m.tipo, m.estado, m.saldoAcumulado])).toEqual([
      ['CARGO', 'APLICADO_COMO_ABONO', '0.00'],
      ['CARGO', 'PENDIENTE', '500.00'],
      ['ABONO', 'VIGENTE', '300.00'],
      ['PAGO', 'VIGENTE', '200.00'],
      ['CARGO', 'EXONERADO', '200.00'],
      ['ABONO', 'VIGENTE', '150.00'],
    ]);
    expect(g[1].cubiertoPorAbono).toBe('250.00');
    expect(g[4].motivos).toEqual({ exoneracion: 'cortesía' });
    expect(a.some((m) => m.motivos)).toBe(false);
  });
});
