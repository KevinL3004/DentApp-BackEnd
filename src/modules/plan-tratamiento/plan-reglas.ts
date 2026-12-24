import {
  centavosATexto,
  decimalACentavos,
  montoACentavos,
} from '../../common/dinero';
import { errorApi } from '../../common/error-api';

/** Reglas puras del plan de tratamiento (dinero en centavos, nunca float). */

type EstadoPlan =
  'PROPUESTO' | 'ACEPTADO' | 'RECHAZADO' | 'VENCIDO' | 'COMPLETADO';
type EstadoLinea = 'PENDIENTE' | 'REALIZADA' | 'QUITADA';
type Dec = { toString(): string };

export interface Montos {
  precio: number;
  descuento: number;
  montoCobrar: number;
}

const montoInvalido = () => errorApi(422, 'MONTO_INVALIDO', 'Monto no válido');

/**
 * Precio, descuento y monto a cobrar de una línea (PT-03): `montoCobrar = precio − descuento`;
 * editar uno recalcula el otro. `actual` = valores vigentes al editar.
 */
export function resolverMontos(p: {
  precioCatalogo: number;
  actual?: { precio: number; descuento: number };
  dto: { precio?: string; descuento?: string; montoCobrar?: string };
}): Montos {
  const { dto, actual } = p;
  const precio =
    dto.precio !== undefined
      ? montoACentavos(dto.precio)
      : (actual?.precio ?? p.precioCatalogo);
  let descuento: number;
  if (dto.descuento !== undefined && dto.montoCobrar !== undefined) {
    descuento = montoACentavos(dto.descuento);
    const monto = montoACentavos(dto.montoCobrar);
    if (descuento > precio || monto > precio) throw montoInvalido();
    if (precio - descuento !== monto) {
      throw errorApi(
        422,
        'MONTO_INCOHERENTE',
        'El monto a cobrar no es precio menos descuento',
      );
    }
  } else if (dto.montoCobrar !== undefined) {
    const monto = montoACentavos(dto.montoCobrar);
    if (monto > precio) throw montoInvalido();
    descuento = precio - monto;
  } else if (dto.descuento !== undefined) {
    descuento = montoACentavos(dto.descuento);
  } else {
    descuento = actual?.descuento ?? 0;
  }
  if (descuento > precio) throw montoInvalido();
  return { precio, descuento, montoCobrar: precio - descuento };
}

/** RN-PT-02 / PT-06: precio distinto al del catálogo o descuento nuevo solo lo cambian DOCTOR y ENCARGADA. */
export function requiereGestor(p: {
  precioCatalogo: number;
  actual?: { precio: number; descuento: number };
  resultado: { precio: number; descuento: number };
}): boolean {
  const { actual, resultado: r } = p;
  if (actual && actual.precio === r.precio && actual.descuento === r.descuento)
    return false;
  return r.precio !== p.precioCatalogo || r.descuento > 0;
}

const PIEZAS_FDI = new Set([
  ...[1, 2, 3, 4].flatMap((c) =>
    [1, 2, 3, 4, 5, 6, 7, 8].map((n) => c * 10 + n),
  ),
  ...[5, 6, 7, 8].flatMap((c) => [1, 2, 3, 4, 5].map((n) => c * 10 + n)),
]);

/** Piezas FDI únicas y ordenadas; una inexistente → 422 (la BD también lo exige con un CHECK). */
export function normalizarPiezas(piezas: number[] | undefined): number[] {
  const unicas = [...new Set(piezas ?? [])];
  if (unicas.some((n) => !PIEZAS_FDI.has(n))) {
    throw errorApi(422, 'PIEZA_INVALIDA', 'Pieza dental no válida');
  }
  return unicas.sort((a, b) => a - b);
}

export type Accion =
  'aceptar' | 'rechazar' | 'reactivar' | 'realizar' | 'corregir';

/** Máquina de estados: PROPUESTO→ACEPTADO→COMPLETADO, PROPUESTO→RECHAZADO, VENCIDO→PROPUESTO (reactivar). */
export function exigirTransicion(estado: EstadoPlan, accion: Accion): void {
  switch (accion) {
    case 'aceptar':
    case 'rechazar':
      if (estado !== 'PROPUESTO') throw transicionInvalida();
      return;
    case 'reactivar':
      if (estado !== 'VENCIDO') throw transicionInvalida();
      return;
    case 'realizar':
      if (estado !== 'ACEPTADO') throw noAceptado();
      return;
    case 'corregir':
      if (estado !== 'ACEPTADO' && estado !== 'COMPLETADO') throw noAceptado();
  }
}
const transicionInvalida = () =>
  errorApi(409, 'TRANSICION_INVALIDA', 'Transición de estado no permitida');
const noAceptado = () =>
  errorApi(409, 'PLAN_NO_ACEPTADO', 'El plan no está aceptado');

/** PT-05: agregar, quitar o cambiar líneas solo mientras el plan está PROPUESTO o ACEPTADO. */
export const planEditable = (estado: EstadoPlan) =>
  estado === 'PROPUESTO' || estado === 'ACEPTADO';

/** PT-11: todas las líneas activas (no quitadas) realizadas y al menos una. */
export function todasRealizadas(lineas: { estado: EstadoLinea }[]): boolean {
  const activas = lineas.filter((l) => l.estado !== 'QUITADA');
  return activas.length > 0 && activas.every((l) => l.estado === 'REALIZADA');
}

export interface CargoTotales {
  id: string;
  estado: string;
  monto: Dec;
  pagos: { monto: Dec; anuladoEn: Date | null }[];
  /** Como `esVigente` de saldo.ts: un cargo aplicado como abono no suma al saldo. */
  aplicadoComoAbonoEn?: Date | null;
}

/**
 * Totales del plan (PT-04). `total` y `descuento` son brutos (Σ precio y Σ descuento); `realizado` y
 * `pendientePorRealizar` son netos (Σ montoCobrar). `pagado` = pagos directos vigentes + lo cubierto
 * por abonos (`cubiertoPorAbono`, centavos por cargo) de los cargos vigentes (PENDIENTE/PAGADO) del
 * plan; `saldo` = Σ monto de esos cargos − pagado (negativo = a favor).
 */
export function calcularTotales(p: {
  lineas: {
    estado: EstadoLinea;
    precio: Dec;
    descuento: Dec;
    montoCobrar: Dec;
  }[];
  cargos: CargoTotales[];
  cubiertoPorAbono?: Map<string, number>;
}) {
  let total = 0;
  let descuento = 0;
  let realizado = 0;
  let pendiente = 0;
  for (const l of p.lineas) {
    if (l.estado === 'QUITADA') continue;
    total += decimalACentavos(l.precio);
    descuento += decimalACentavos(l.descuento);
    const m = decimalACentavos(l.montoCobrar);
    if (l.estado === 'REALIZADA') realizado += m;
    else pendiente += m;
  }
  let pagado = 0;
  let cargado = 0;
  for (const c of p.cargos) {
    if (c.aplicadoComoAbonoEn) continue;
    if (c.estado !== 'PENDIENTE' && c.estado !== 'PAGADO') continue;
    cargado += decimalACentavos(c.monto);
    pagado += c.pagos.reduce(
      (s, x) => (x.anuladoEn ? s : s + decimalACentavos(x.monto)),
      0,
    );
    pagado += p.cubiertoPorAbono?.get(c.id) ?? 0;
  }
  return {
    total: centavosATexto(total),
    descuento: centavosATexto(descuento),
    realizado: centavosATexto(realizado),
    pendientePorRealizar: centavosATexto(pendiente),
    pagado: centavosATexto(pagado),
    saldo: centavosATexto(cargado - pagado),
  };
}

function masSeisMeses(d: Date): Date {
  const r = new Date(d.getTime());
  const dia = r.getUTCDate();
  r.setUTCDate(1);
  r.setUTCMonth(r.getUTCMonth() + 6);
  const ultimo = new Date(
    Date.UTC(r.getUTCFullYear(), r.getUTCMonth() + 1, 0),
  ).getUTCDate();
  r.setUTCDate(Math.min(dia, ultimo));
  return r;
}

/**
 * PT-10: `base = max(última cita ATENDIDA, creación del plan)`; vence 6 meses después. Si se reactivó,
 * la reactivación también cuenta como base (si no, el worker lo volvería a vencer de inmediato).
 */
export function calcularVencimiento(p: {
  creadoEn: Date;
  ultimaAtendida?: Date | null;
  reactivadoEn?: Date | null;
}): Date {
  const base = Math.max(
    p.creadoEn.getTime(),
    p.ultimaAtendida?.getTime() ?? 0,
    p.reactivadoEn?.getTime() ?? 0,
  );
  return masSeisMeses(new Date(base));
}
