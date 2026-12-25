import { centavosATexto, decimalACentavos } from '../../common/dinero';
import { CargoCuenta, esVigente, PagoSaldo } from './saldo';

export interface PagoMovimiento extends PagoSaldo {
  id: string;
  pagadoEn: Date;
  version?: number;
  comprobanteArchivoId?: string | null;
  anuladoMotivo?: string | null;
}
export interface CargoMovimiento extends Omit<CargoCuenta, 'pagos'> {
  tipo: string;
  pagos: PagoMovimiento[];
  ajusteMotivo?: string | null;
  exoneradoMotivo?: string | null;
  anuladoMotivo?: string | null;
}
export interface Movimiento {
  fecha: string;
  tipo: 'CARGO' | 'PAGO' | 'ABONO';
  cargoTipo?: string;
  estado: string;
  monto: string;
  cubiertoPorAbono?: string;
  saldoAcumulado: string;
  motivos?: Record<string, string>;
  /** Solo en filas PAGO/ABONO: para adjuntar comprobante (`POST /pagos/:id/comprobante`) y anular (`POST /pagos/:id/anular`). */
  pagoId?: string;
  pagoVersion?: number;
  tieneComprobante?: boolean;
  /** Id del comprobante vigente (para `GET /archivos/:id/url`); nunca la clave del objeto. Solo si `tieneComprobante`. */
  comprobanteArchivoId?: string;
}

/** Campos de una fila de pago o abono que la UI necesita para actuar sobre el pago. */
const datosPago = (p: PagoMovimiento) => ({
  pagoId: p.id,
  ...(p.version !== undefined ? { pagoVersion: p.version } : {}),
  tieneComprobante: !!p.comprobanteArchivoId,
  ...(p.comprobanteArchivoId
    ? { comprobanteArchivoId: p.comprobanteArchivoId }
    : {}),
});

interface Fila {
  fecha: Date;
  rango: number;
  id: string;
  delta: number;
  mov: Omit<Movimiento, 'saldoAcumulado'>;
}

const motivos = (m: Record<string, string | null | undefined>) => {
  const r: Record<string, string> = {};
  for (const [k, v] of Object.entries(m)) if (v) r[k] = v;
  return Object.keys(r).length ? r : undefined;
};

/**
 * Lista cronológica de cargos, pagos y abonos con saldo acumulado (positivo = debe). Cada fila lleva
 * su aporte al saldo con las mismas reglas que `saldo.ts`: el último `saldoAcumulado` es el saldo.
 * Los cargos ANULADO/EXONERADO/RETENIDO y los pagos anulados se muestran pero no suman.
 * `opciones.datosPago` (solo el personal, `CuentaService.estadoCuenta`) añade a las filas de pago
 * `pagoId`, `pagoVersion`, `tieneComprobante` y `comprobanteArchivoId`; por defecto NO van (portal).
 */
export function armarMovimientos(
  cargos: CargoMovimiento[],
  abonos: PagoMovimiento[],
  cubiertoPorAbono: Map<string, number>,
  verMotivos: boolean,
  opciones: { datosPago?: boolean } = {},
): Movimiento[] {
  const extraPago = (p: PagoMovimiento) =>
    opciones.datosPago ? datosPago(p) : {};
  const filas: Fila[] = [];
  for (const c of cargos) {
    const vigente = esVigente(c);
    const aplicado =
      !!c.aplicadoComoAbonoEn &&
      (c.estado === 'PENDIENTE' || c.estado === 'PAGADO');
    const cubierto = cubiertoPorAbono.get(c.id);
    const m = verMotivos
      ? motivos({
          ajuste: c.ajusteMotivo,
          exoneracion: c.exoneradoMotivo,
          anulacion: c.anuladoMotivo,
        })
      : undefined;
    filas.push({
      fecha: c.creadoEn,
      rango: 0,
      id: c.id,
      delta: vigente ? decimalACentavos(c.monto) : 0,
      mov: {
        fecha: c.creadoEn.toISOString(),
        tipo: 'CARGO',
        cargoTipo: c.tipo,
        estado: aplicado ? 'APLICADO_COMO_ABONO' : c.estado,
        monto: centavosATexto(decimalACentavos(c.monto)),
        ...(cubierto ? { cubiertoPorAbono: centavosATexto(cubierto) } : {}),
        ...(m ? { motivos: m } : {}),
      },
    });
    for (const p of c.pagos) {
      const anulado = !!p.anuladoEn;
      const monto = decimalACentavos(p.monto);
      const cuenta = !anulado && (vigente || aplicado);
      const mp = verMotivos
        ? motivos({ anulacion: p.anuladoMotivo })
        : undefined;
      filas.push({
        fecha: p.pagadoEn,
        rango: 1,
        id: p.id,
        delta: cuenta ? -monto : 0,
        mov: {
          fecha: p.pagadoEn.toISOString(),
          tipo: aplicado ? 'ABONO' : 'PAGO',
          cargoTipo: c.tipo,
          estado: anulado
            ? 'ANULADO'
            : vigente || aplicado
              ? 'VIGENTE'
              : c.estado,
          monto: centavosATexto(monto),
          ...(mp ? { motivos: mp } : {}),
          ...extraPago(p),
        },
      });
    }
  }
  for (const p of abonos) {
    const anulado = !!p.anuladoEn;
    const monto = decimalACentavos(p.monto);
    const mp = verMotivos ? motivos({ anulacion: p.anuladoMotivo }) : undefined;
    filas.push({
      fecha: p.pagadoEn,
      rango: 1,
      id: p.id,
      delta: anulado ? 0 : -monto,
      mov: {
        fecha: p.pagadoEn.toISOString(),
        tipo: 'ABONO',
        estado: anulado ? 'ANULADO' : 'VIGENTE',
        monto: centavosATexto(monto),
        ...(mp ? { motivos: mp } : {}),
        ...extraPago(p),
      },
    });
  }
  filas.sort(
    (a, b) =>
      a.fecha.getTime() - b.fecha.getTime() ||
      a.rango - b.rango ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  let acumulado = 0;
  return filas.map((f) => {
    acumulado += f.delta;
    return { ...f.mov, saldoAcumulado: centavosATexto(acumulado) };
  });
}
