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
  /** Lanzamiento: anticipo/reserva atendido (o cancelado por la clínica) cuyos pagos pasan a ser crédito. */
  aplicadoComoAbonoEn?: Date | null;
}
/** Cargo con identidad y antigüedad, para repartir el crédito (FIFO) y listar el estado de cuenta. */
export interface CargoCuenta extends CargoSaldo {
  id: string;
  creadoEn: Date;
}
export interface CargoFifo {
  id: string;
  creadoEn: Date;
  saldoCentavos: number;
}

/** Suma (centavos) de los pagos vigentes (no anulados). */
export const pagadoVigente = (pagos: PagoSaldo[]) =>
  pagos.reduce((s, p) => (p.anuladoEn ? s : s + decimalACentavos(p.monto)), 0);

/** Saldo del cargo en centavos: monto − pagos vigentes (negativo = pagado de más). */
export const saldoCargo = (monto: Dec, pagos: PagoSaldo[]) =>
  decimalACentavos(monto) - pagadoVigente(pagos);

const cuentaComoCargo = (estado: string) =>
  estado === 'PENDIENTE' || estado === 'PAGADO';

/** Cargo que suma a la deuda: PENDIENTE/PAGADO y no aplicado como abono. RETENIDO nunca. */
export const esVigente = (
  c: Pick<CargoSaldo, 'estado' | 'aplicadoComoAbonoEn'>,
) => cuentaComoCargo(c.estado) && !c.aplicadoComoAbonoEn;

/**
 * Crédito libre (centavos): abonos vigentes (pagos sin cargo) + pagos vigentes de cargos
 * aplicados como abono que siguen PENDIENTE/PAGADO.
 */
export const creditoLibre = (cargos: CargoSaldo[], abonos: PagoSaldo[]) =>
  pagadoVigente(abonos) +
  cargos
    .filter((c) => c.aplicadoComoAbonoEn && cuentaComoCargo(c.estado))
    .reduce((s, c) => s + pagadoVigente(c.pagos), 0);

/**
 * ÚNICA fórmula del saldo del paciente (centavos, con signo): positivo = debe; negativo = a favor.
 * saldo = Σ_{vigente(c)} (monto − pagos vigentes) − creditoLibre.
 */
/** Ojo: `inicio.service.ts` (finanzas.saldoPendienteTotal) replica esta fórmula con groupBy; si cambias una, cambia la otra (e2e de paridad en test/inicio.e2e-spec.ts). */
export const saldoPaciente = (cargos: CargoSaldo[], abonos: PagoSaldo[]) =>
  cargos
    .filter(esVigente)
    .reduce((s, c) => s + saldoCargo(c.monto, c.pagos), 0) -
  creditoLibre(cargos, abonos);

/** Suma informativa de los anticipos retenidos (anticipo perdido, solo para G). */
export const totalRetenido = (cargos: CargoSaldo[]) =>
  cargos
    .filter((c) => c.estado === 'RETENIDO')
    .reduce((s, c) => s + pagadoVigente(c.pagos), 0);

/** Reparte el crédito a cargos con saldo > 0, del más antiguo (creadoEn, luego id) al más nuevo. Devuelve cubiertoPorAbono en centavos por id de cargo (solo > 0). */
export function aplicarCreditosFifo(
  cargos: CargoFifo[],
  creditoLibreCentavos: number,
): Map<string, number> {
  const cubierto = new Map<string, number>();
  let resto = Math.max(0, creditoLibreCentavos);
  const ordenados = cargos
    .filter((c) => c.saldoCentavos > 0)
    .sort(
      (a, b) =>
        a.creadoEn.getTime() - b.creadoEn.getTime() ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
  for (const c of ordenados) {
    if (resto <= 0) break;
    const parte = Math.min(resto, c.saldoCentavos);
    cubierto.set(c.id, parte);
    resto -= parte;
  }
  return cubierto;
}

export interface ResumenCuenta {
  saldoCentavos: number;
  creditoLibreCentavos: number;
  cubiertoPorAbono: Map<string, number>;
}

/** Saldo, crédito libre y reparto FIFO del crédito. Función pura: la usan la ficha, el estado de cuenta y el plan. */
export function calcularCuenta(
  cargos: CargoCuenta[],
  abonos: PagoSaldo[],
): ResumenCuenta {
  const credito = creditoLibre(cargos, abonos);
  const fifo: CargoFifo[] = cargos.filter(esVigente).map((c) => ({
    id: c.id,
    creadoEn: c.creadoEn,
    saldoCentavos: saldoCargo(c.monto, c.pagos),
  }));
  return {
    saldoCentavos: saldoPaciente(cargos, abonos),
    creditoLibreCentavos: credito,
    cubiertoPorAbono: aplicarCreditosFifo(fifo, credito),
  };
}
