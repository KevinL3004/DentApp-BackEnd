import { decimalACentavos } from '../../common/dinero';

type Dec = { toString(): string };
export interface PagoSaldo {
  monto: Dec;
  anuladoEn: Date | null;
}
export interface CargoSaldo {
  estado: string;
  monto: Dec;
  pagos: PagoSaldo[];
}

/** Suma (centavos) de los pagos vigentes (no anulados). */
export const pagadoVigente = (pagos: PagoSaldo[]) =>
  pagos.reduce((s, p) => (p.anuladoEn ? s : s + decimalACentavos(p.monto)), 0);

/** Saldo del cargo en centavos: monto − pagos vigentes (negativo = pagado de más). */
export const saldoCargo = (monto: Dec, pagos: PagoSaldo[]) =>
  decimalACentavos(monto) - pagadoVigente(pagos);

/**
 * Saldo del paciente (centavos, con signo): positivo = debe; negativo = saldo a favor.
 * Solo cuentan los cargos PENDIENTE y PAGADO; ANULADO, EXONERADO y RETENIDO no.
 */
export const saldoPaciente = (cargos: CargoSaldo[]) =>
  cargos
    .filter((c) => c.estado === 'PENDIENTE' || c.estado === 'PAGADO')
    .reduce((s, c) => s + saldoCargo(c.monto, c.pagos), 0);

/** Suma informativa de los anticipos retenidos (anticipo perdido, solo para G). */
export const totalRetenido = (cargos: CargoSaldo[]) =>
  cargos
    .filter((c) => c.estado === 'RETENIDO')
    .reduce((s, c) => s + pagadoVigente(c.pagos), 0);
