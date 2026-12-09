import { centavosATexto } from '../../common/dinero';
import { saldoCargo, saldoPaciente, totalRetenido } from './saldo';

const pago = (m: string, anulado = false) => ({
  monto: m,
  anuladoEn: anulado ? new Date() : null,
});
const cargo = (
  estado: string,
  monto: string,
  pagos = [] as ReturnType<typeof pago>[],
) => ({ estado, monto, pagos });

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
    expect(
      centavosATexto(
        saldoPaciente([cargo('PAGADO', '100.00', [pago('150.00')])]),
      ),
    ).toBe('-50.00');
  });
  it('anulado, exonerado y retenido no cuentan en el saldo', () => {
    const s = saldoPaciente([
      cargo('PENDIENTE', '100.00'),
      cargo('ANULADO', '200.00'),
      cargo('EXONERADO', '100.00'),
      cargo('RETENIDO', '200.00', [pago('200.00')]),
    ]);
    expect(centavosATexto(s)).toBe('100.00');
  });
  it('al día = 0.00 y retenido suma lo pagado', () => {
    expect(
      centavosATexto(
        saldoPaciente([cargo('PAGADO', '200.00', [pago('200.00')])]),
      ),
    ).toBe('0.00');
    expect(totalRetenido([cargo('RETENIDO', '200.00', [pago('120.00')])])).toBe(
      12000,
    );
  });
});
