import { centavosATexto } from '../../common/dinero';
import {
  aplicarCreditosFifo,
  calcularCuenta,
  creditoLibre,
  saldoCargo,
  saldoPaciente,
  totalRetenido,
} from './saldo';

const pago = (m: string, anulado = false) => ({
  monto: m,
  anuladoEn: anulado ? new Date() : null,
});
const cargo = (
  estado: string,
  monto: string,
  pagos = [] as ReturnType<typeof pago>[],
  aplicadoComoAbonoEn: Date | null = null,
) => ({ estado, monto, pagos, aplicadoComoAbonoEn });
const saldo = (
  c: ReturnType<typeof cargo>[],
  a = [] as ReturnType<typeof pago>[],
) => centavosATexto(saldoPaciente(c, a));

describe('saldo', () => {
  it('un cargo pendiente sin pagos debe todo', () => {
    expect(saldoCargo('200.00', [])).toBe(20000);
  });
  it('los pagos anulados no cuentan', () => {
    expect(saldoCargo('200.00', [pago('50.00'), pago('100.00', true)])).toBe(
      15000,
    );
  });
  it('pagado de más da saldo a favor (negativo)', () => {
    expect(saldo([cargo('PAGADO', '100.00', [pago('150.00')])])).toBe('-50.00');
  });
  it('anulado, exonerado y retenido no cuentan en el saldo', () => {
    const s = saldo([
      cargo('PENDIENTE', '100.00'),
      cargo('ANULADO', '200.00'),
      cargo('EXONERADO', '100.00'),
      cargo('RETENIDO', '200.00', [pago('200.00')]),
    ]);
    expect(s).toBe('100.00');
  });
  it('al día = 0.00 y retenido suma lo pagado', () => {
    expect(saldo([cargo('PAGADO', '200.00', [pago('200.00')])])).toBe('0.00');
    expect(totalRetenido([cargo('RETENIDO', '200.00', [pago('120.00')])])).toBe(
      12000,
    );
  });

  describe('crédito (abonos y anticipos aplicados)', () => {
    it('un abono vigente reduce el saldo; uno anulado no', () => {
      const c = [cargo('PENDIENTE', '500.00')];
      expect(saldo(c, [pago('200.00')])).toBe('300.00');
      expect(saldo(c, [pago('200.00', true)])).toBe('500.00');
    });
    it('abono sin cargos deja saldo a favor', () => {
      expect(saldo([], [pago('150.00')])).toBe('-150.00');
    });
    it('el anticipo aplicado deja de ser cargo y sus pagos son crédito', () => {
      const aplicado = cargo('PAGADO', '200.00', [pago('200.00')], new Date());
      expect(saldo([aplicado, cargo('PENDIENTE', '500.00')])).toBe('300.00');
      expect(creditoLibre([aplicado], [])).toBe(20000);
    });
    it('un anticipo aplicado con pago anulado no aporta crédito', () => {
      const aplicado = cargo(
        'PAGADO',
        '200.00',
        [pago('200.00', true)],
        new Date(),
      );
      expect(creditoLibre([aplicado], [])).toBe(0);
    });
    it('RETENIDO nunca es abono, aunque tenga aplicadoComoAbonoEn', () => {
      const r = cargo('RETENIDO', '200.00', [pago('200.00')], new Date());
      expect(saldo([r])).toBe('0.00');
      expect(creditoLibre([r], [])).toBe(0);
    });
    it('un cargo anulado aplicado no aporta crédito', () => {
      const r = cargo('ANULADO', '200.00', [pago('200.00')], new Date());
      expect(creditoLibre([r], [])).toBe(0);
    });
  });
});

describe('aplicarCreditosFifo', () => {
  const f = (id: string, dia: number, saldoCentavos: number) => ({
    id,
    creadoEn: new Date(Date.UTC(2026, 0, dia)),
    saldoCentavos,
  });
  it('cubre del más antiguo al más nuevo', () => {
    const r = aplicarCreditosFifo([f('b', 2, 5000), f('a', 1, 3000)], 6000);
    expect(r.get('a')).toBe(3000);
    expect(r.get('b')).toBe(3000);
  });
  it('desempata por id y deja sin cubrir al resto', () => {
    const r = aplicarCreditosFifo([f('z', 1, 1000), f('m', 1, 1000)], 1500);
    expect(r.get('m')).toBe(1000);
    expect(r.get('z')).toBe(500);
  });
  it('ignora cargos sin saldo y crédito 0 o negativo', () => {
    expect(aplicarCreditosFifo([f('a', 1, 0), f('b', 2, -50)], 900).size).toBe(
      0,
    );
    expect(aplicarCreditosFifo([f('a', 1, 100)], 0).size).toBe(0);
    expect(aplicarCreditosFifo([f('a', 1, 100)], -5).size).toBe(0);
  });
  it('no reparte más que el crédito ni más que cada saldo', () => {
    const r = aplicarCreditosFifo([f('a', 1, 100)], 999);
    expect(r.get('a')).toBe(100);
  });
  it('no muta la entrada', () => {
    const entrada = [f('b', 2, 10), f('a', 1, 10)];
    aplicarCreditosFifo(entrada, 5);
    expect(entrada[0].id).toBe('b');
  });
});

describe('calcularCuenta', () => {
  it('reparte el crédito entre los cargos vigentes por antigüedad', () => {
    const c1 = {
      ...cargo('PENDIENTE', '300.00'),
      id: 'a',
      creadoEn: new Date('2026-01-01'),
    };
    const c2 = {
      ...cargo('PENDIENTE', '300.00'),
      id: 'b',
      creadoEn: new Date('2026-02-01'),
    };
    const r = calcularCuenta([c2, c1], [pago('400.00')]);
    expect(r.saldoCentavos).toBe(20000);
    expect(r.creditoLibreCentavos).toBe(40000);
    expect(r.cubiertoPorAbono.get('a')).toBe(30000);
    expect(r.cubiertoPorAbono.get('b')).toBe(10000);
  });
});
