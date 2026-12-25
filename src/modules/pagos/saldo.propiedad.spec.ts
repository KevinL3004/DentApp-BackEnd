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
        id: `c${String((i * 7 + 3) % 11).padStart(3, '0')}-${9 - i}`,
        tipo,
        estado,
        monto: q(),
        creadoEn: new Date(BASE + entero(3) * 86_400_000),
        aplicadoComoAbonoEn: aplicable && rnd() < 0.5 ? new Date(BASE) : null,
        pagos: pagos(),
      };
    },
  );
  return { cargos, abonos: pagos() };
}

/** Oráculo ingenuo: no usa saldo.ts; todo en números sencillos. */
function oraculo(cargos: CargoMovimiento[], abonos: PagoMovimiento[]) {
  const c = (m: { toString(): string }) =>
    Math.round(parseFloat(m.toString()) * 100);
  const vivos = (ps: PagoMovimiento[]) =>
    ps.filter((p) => p.anuladoEn === null).map((p) => c(p.monto));
  let deuda = 0;
  let credito = 0;
  const saldos: { id: string; creadoEn: number; saldo: number }[] = [];
  for (const g of cargos) {
    const pagado = vivos(g.pagos).reduce((a, b) => a + b, 0);
    const abierto = g.estado === 'PENDIENTE' || g.estado === 'PAGADO';
    if (abierto && g.aplicadoComoAbonoEn) credito += pagado;
    else if (abierto) {
      deuda += c(g.monto) - pagado;
      saldos.push({
        id: g.id,
        creadoEn: g.creadoEn.getTime(),
        saldo: c(g.monto) - pagado,
      });
    }
  }
  credito += vivos(abonos).reduce((a, b) => a + b, 0);
  return { saldo: deuda - credito, credito, saldos };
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
      // oráculo independiente
      const o = oraculo(cargos, abonos);
      expect(r.saldoCentavos).toBe(o.saldo);
      expect(r.creditoLibreCentavos).toBe(o.credito);
      const positivos = o.saldos.filter((x) => x.saldo > 0);
      const sumaCubierto = [...r.cubiertoPorAbono.values()].reduce(
        (a, b) => a + b,
        0,
      );
      expect(sumaCubierto).toBe(
        Math.min(
          o.credito,
          positivos.reduce((a, x) => a + x.saldo, 0),
        ),
      );
      // FIFO: antigüedad (creadoEn, id); ningún cargo recibe crédito si uno anterior no quedó cubierto del todo
      positivos.sort(
        (a, b) => a.creadoEn - b.creadoEn || (a.id < b.id ? -1 : 1),
      );
      let hayHueco = false;
      for (const x of positivos) {
        const got = r.cubiertoPorAbono.get(x.id) ?? 0;
        if (hayHueco) expect(got).toBe(0);
        expect(got).toBeLessThanOrEqual(x.saldo);
        if (got < x.saldo) hayHueco = true;
      }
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

describe('cuenta sin movimientos', () => {
  it('saldo 0, sin crédito ni movimientos', () => {
    const r = calcularCuenta([], []);
    expect(r).toEqual({
      saldoCentavos: 0,
      creditoLibreCentavos: 0,
      cubiertoPorAbono: new Map(),
    });
    expect(armarMovimientos([], [], r.cubiertoPorAbono, true)).toEqual([]);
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

  it('con datosPago las filas de pago y abono llevan pagoId, pagoVersion y tieneComprobante (los cargos no); sin la opción, ninguna', () => {
    const cargos: CargoMovimiento[] = [
      {
        id: 'c1',
        tipo: 'TRATAMIENTO',
        estado: 'PENDIENTE',
        monto: '100.00',
        creadoEn: d(1),
        pagos: [
          {
            id: 'p1',
            monto: '10.00',
            anuladoEn: null,
            pagadoEn: d(2),
            version: 3,
            comprobanteArchivoId: 'arch-1',
          },
        ],
      },
    ];
    const abonos: PagoMovimiento[] = [
      {
        id: 'a1',
        monto: '5.00',
        anuladoEn: d(4),
        pagadoEn: d(3),
        version: 2,
        comprobanteArchivoId: null,
      },
    ];
    const r = calcularCuenta(cargos, abonos);
    const [cargo, pago, abono] = armarMovimientos(
      cargos,
      abonos,
      r.cubiertoPorAbono,
      false,
      { datosPago: true },
    );
    expect(cargo).not.toHaveProperty('pagoId');
    expect(cargo).not.toHaveProperty('tieneComprobante');
    expect(pago).toMatchObject({
      pagoId: 'p1',
      pagoVersion: 3,
      tieneComprobante: true,
      comprobanteArchivoId: 'arch-1',
    });
    expect(abono).toMatchObject({
      pagoId: 'a1',
      pagoVersion: 2,
      tieneComprobante: false,
      estado: 'ANULADO',
    });
    expect(abono).not.toHaveProperty('comprobanteArchivoId');

    // Por defecto (portal del paciente) ninguna fila lleva datos del pago ni del comprobante.
    for (const m of armarMovimientos(
      cargos,
      abonos,
      r.cubiertoPorAbono,
      false,
    )) {
      for (const k of [
        'pagoId',
        'pagoVersion',
        'tieneComprobante',
        'comprobanteArchivoId',
      ]) {
        expect(m).not.toHaveProperty(k);
      }
    }
  });
});
