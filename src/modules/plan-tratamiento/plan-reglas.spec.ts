import { HttpException } from '@nestjs/common';
import {
  calcularTotales,
  calcularVencimiento,
  exigirTransicion,
  normalizarPiezas,
  planEditable,
  requiereGestor,
  resolverMontos,
  todasRealizadas,
} from './plan-reglas';

const codigo = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return ((e as HttpException).getResponse() as { codigo: string }).codigo;
  }
  return null;
};

describe('resolverMontos (RN-PT-01/03, CHECK montoCobrar = precio − descuento)', () => {
  it('sin datos copia el precio del catálogo y no hay descuento', () => {
    expect(resolverMontos({ precioCatalogo: 15000, dto: {} })).toEqual({
      precio: 15000,
      descuento: 0,
      montoCobrar: 15000,
    });
  });
  it('un descuento recalcula el monto a cobrar', () => {
    expect(
      resolverMontos({ precioCatalogo: 15000, dto: { descuento: '25.50' } }),
    ).toEqual({ precio: 15000, descuento: 2550, montoCobrar: 12450 });
  });
  it('editar el monto a cobrar recalcula el descuento', () => {
    expect(
      resolverMontos({ precioCatalogo: 15000, dto: { montoCobrar: '120.00' } }),
    ).toEqual({ precio: 15000, descuento: 3000, montoCobrar: 12000 });
  });
  it('precio propio sin descuento', () => {
    expect(
      resolverMontos({ precioCatalogo: 15000, dto: { precio: '200' } }),
    ).toEqual({ precio: 20000, descuento: 0, montoCobrar: 20000 });
  });
  it('descuento y monto a cobrar coherentes se aceptan; incoherentes → 422', () => {
    expect(
      resolverMontos({
        precioCatalogo: 15000,
        dto: { descuento: '30.00', montoCobrar: '120.00' },
      }).montoCobrar,
    ).toBe(12000);
    expect(
      codigo(() =>
        resolverMontos({
          precioCatalogo: 15000,
          dto: { descuento: '30.00', montoCobrar: '100.00' },
        }),
      ),
    ).toBe('MONTO_INCOHERENTE');
  });
  it('descuento mayor que el precio o monto mayor que el precio → 422', () => {
    expect(
      codigo(() =>
        resolverMontos({ precioCatalogo: 1000, dto: { descuento: '10.01' } }),
      ),
    ).toBe('MONTO_INVALIDO');
    expect(
      codigo(() =>
        resolverMontos({ precioCatalogo: 1000, dto: { montoCobrar: '10.01' } }),
      ),
    ).toBe('MONTO_INVALIDO');
  });
  it('formato no válido (float, negativo, 3 decimales) → 422 MONTO_INVALIDO', () => {
    for (const m of ['1e3', '-5.00', '10.123', 'abc', '']) {
      expect(
        codigo(() =>
          resolverMontos({ precioCatalogo: 1000, dto: { precio: m } }),
        ),
      ).toBe('MONTO_INVALIDO');
    }
  });
  it('al editar conserva el descuento actual si solo cambia el precio', () => {
    expect(
      resolverMontos({
        precioCatalogo: 10000,
        actual: { precio: 10000, descuento: 1000 },
        dto: { precio: '200.00' },
      }),
    ).toEqual({ precio: 20000, descuento: 1000, montoCobrar: 19000 });
  });
  it('la suma nunca pasa por float: 0.10 + 0.20 en centavos', () => {
    expect(
      resolverMontos({ precioCatalogo: 30, dto: { descuento: '0.10' } })
        .montoCobrar,
    ).toBe(20);
  });
});

describe('requiereGestor (RN-PT-02, PT-06)', () => {
  it('precio de catálogo sin descuento no requiere gestor', () => {
    expect(
      requiereGestor({
        precioCatalogo: 15000,
        resultado: { precio: 15000, descuento: 0 },
      }),
    ).toBe(false);
  });
  it('precio distinto o descuento sí', () => {
    expect(
      requiereGestor({
        precioCatalogo: 15000,
        resultado: { precio: 16000, descuento: 0 },
      }),
    ).toBe(true);
    expect(
      requiereGestor({
        precioCatalogo: 15000,
        resultado: { precio: 15000, descuento: 1 },
      }),
    ).toBe(true);
  });
  it('al editar, lo que no cambia no requiere gestor aunque difiera del catálogo actual', () => {
    expect(
      requiereGestor({
        precioCatalogo: 15000,
        actual: { precio: 20000, descuento: 500 },
        resultado: { precio: 20000, descuento: 500 },
      }),
    ).toBe(false);
  });
});

describe('piezas FDI', () => {
  it('acepta permanentes y temporales, ordena y quita repetidas', () => {
    expect(normalizarPiezas([18, 11, 11, 85])).toEqual([11, 18, 85]);
  });
  it('rechaza piezas inexistentes', () => {
    expect(codigo(() => normalizarPiezas([19]))).toBe('PIEZA_INVALIDA');
    expect(codigo(() => normalizarPiezas([56]))).toBe('PIEZA_INVALIDA');
  });
  it('sin piezas → vacío', () => {
    expect(normalizarPiezas(undefined)).toEqual([]);
  });
});

describe('transiciones del plan (PT-07..PT-11)', () => {
  it('aceptar y rechazar solo desde PROPUESTO', () => {
    expect(() => exigirTransicion('PROPUESTO', 'aceptar')).not.toThrow();
    expect(() => exigirTransicion('PROPUESTO', 'rechazar')).not.toThrow();
    for (const e of [
      'ACEPTADO',
      'RECHAZADO',
      'VENCIDO',
      'COMPLETADO',
    ] as const) {
      expect(codigo(() => exigirTransicion(e, 'aceptar'))).toBe(
        'TRANSICION_INVALIDA',
      );
      expect(codigo(() => exigirTransicion(e, 'rechazar'))).toBe(
        'TRANSICION_INVALIDA',
      );
    }
  });
  it('reactivar solo desde VENCIDO', () => {
    expect(() => exigirTransicion('VENCIDO', 'reactivar')).not.toThrow();
    expect(codigo(() => exigirTransicion('PROPUESTO', 'reactivar'))).toBe(
      'TRANSICION_INVALIDA',
    );
  });
  it('realizar y corregir solo con el plan ACEPTADO o COMPLETADO (corregir)', () => {
    expect(() => exigirTransicion('ACEPTADO', 'realizar')).not.toThrow();
    expect(codigo(() => exigirTransicion('PROPUESTO', 'realizar'))).toBe(
      'PLAN_NO_ACEPTADO',
    );
    expect(() => exigirTransicion('COMPLETADO', 'corregir')).not.toThrow();
    expect(() => exigirTransicion('ACEPTADO', 'corregir')).not.toThrow();
    expect(codigo(() => exigirTransicion('PROPUESTO', 'corregir'))).toBe(
      'PLAN_NO_ACEPTADO',
    );
  });
  it('solo PROPUESTO y ACEPTADO se editan', () => {
    expect(planEditable('PROPUESTO')).toBe(true);
    expect(planEditable('ACEPTADO')).toBe(true);
    for (const e of ['RECHAZADO', 'VENCIDO', 'COMPLETADO'] as const) {
      expect(planEditable(e)).toBe(false);
    }
  });
  it('COMPLETADO cuando todas las líneas activas están realizadas (PT-11)', () => {
    expect(
      todasRealizadas([{ estado: 'REALIZADA' }, { estado: 'QUITADA' }]),
    ).toBe(true);
    expect(
      todasRealizadas([{ estado: 'REALIZADA' }, { estado: 'PENDIENTE' }]),
    ).toBe(false);
    expect(todasRealizadas([{ estado: 'QUITADA' }])).toBe(false);
    expect(todasRealizadas([])).toBe(false);
  });
});

describe('calcularTotales (PT-04)', () => {
  const l = (
    estado: 'PENDIENTE' | 'REALIZADA' | 'QUITADA',
    precio: string,
    descuento: string,
    montoCobrar: string,
    id = Math.random().toString(),
  ) => ({ id, estado, precio, descuento, montoCobrar });
  const c = (
    id: string,
    monto: string,
    pagos: string[],
    estado = 'PENDIENTE',
  ) => ({
    id,
    estado,
    monto,
    pagos: pagos.map((m) => ({ monto: m, anuladoEn: null })),
  });

  it('suma líneas activas e ignora las quitadas', () => {
    const t = calcularTotales({
      lineas: [
        l('REALIZADA', '100.00', '10.00', '90.00', 'a'),
        l('PENDIENTE', '50.00', '0.00', '50.00', 'b'),
        l('QUITADA', '999.00', '0.00', '999.00', 'c'),
      ],
      cargos: [],
    });
    expect(t).toMatchObject({
      total: '150.00',
      descuento: '10.00',
      realizado: '90.00',
      pendientePorRealizar: '50.00',
    });
  });
  it('pagado = pagos directos vigentes de los cargos vigentes del plan', () => {
    const t = calcularTotales({
      lineas: [l('REALIZADA', '100.00', '0.00', '100.00')],
      cargos: [
        {
          id: 'k1',
          estado: 'PENDIENTE',
          monto: '100.00',
          pagos: [
            { monto: '30.00', anuladoEn: null },
            { monto: '50.00', anuladoEn: new Date() },
          ],
        },
        c('k2', '80.00', ['80.00'], 'ANULADO'),
      ],
    });
    expect(t.pagado).toBe('30.00');
    expect(t.saldo).toBe('70.00');
  });
  it('suma lo cubierto por abonos (cubiertoPorAbono) al pagado', () => {
    const t = calcularTotales({
      lineas: [l('REALIZADA', '100.00', '0.00', '100.00')],
      cargos: [c('k1', '100.00', ['20.00'])],
      cubiertoPorAbono: new Map([['k1', 5000]]),
    });
    expect(t.pagado).toBe('70.00');
    expect(t.saldo).toBe('30.00');
  });
  it('un cargo aplicado como abono no suma al saldo ni al pagado', () => {
    const t = calcularTotales({
      lineas: [l('REALIZADA', '100.00', '0.00', '100.00')],
      cargos: [
        {
          ...c('k1', '100.00', ['100.00'], 'PAGADO'),
          aplicadoComoAbonoEn: new Date(),
        },
      ],
    });
    expect(t).toMatchObject({ pagado: '0.00', saldo: '0.00' });
  });
  it('un cargo exonerado no suma al saldo ni al pagado', () => {
    const t = calcularTotales({
      lineas: [l('REALIZADA', '100.00', '0.00', '100.00')],
      cargos: [c('k1', '100.00', [], 'EXONERADO')],
    });
    expect(t.saldo).toBe('0.00');
    expect(t.pagado).toBe('0.00');
  });
  it('pagado de más da saldo negativo (a favor)', () => {
    const t = calcularTotales({
      lineas: [l('REALIZADA', '100.00', '0.00', '100.00')],
      cargos: [c('k1', '100.00', ['130.00'], 'PAGADO')],
    });
    expect(t.saldo).toBe('-30.00');
  });
});

describe('calcularVencimiento (PT-10, RN-PT-04)', () => {
  const creado = new Date('2026-01-31T10:00:00Z');
  it('sin cita atendida cuenta desde la creación del plan', () => {
    expect(calcularVencimiento({ creadoEn: creado }).toISOString()).toBe(
      '2026-07-31T10:00:00.000Z',
    );
  });
  it('usa la última cita atendida si es posterior', () => {
    expect(
      calcularVencimiento({
        creadoEn: creado,
        ultimaAtendida: new Date('2026-03-15T15:00:00Z'),
      }).toISOString(),
    ).toBe('2026-09-15T15:00:00.000Z');
  });
  it('una cita anterior a la creación no adelanta el vencimiento', () => {
    expect(
      calcularVencimiento({
        creadoEn: creado,
        ultimaAtendida: new Date('2025-01-01T00:00:00Z'),
      }).toISOString(),
    ).toBe('2026-07-31T10:00:00.000Z');
  });
  it('reactivar reinicia la cuenta (evita vencer de inmediato)', () => {
    expect(
      calcularVencimiento({
        creadoEn: creado,
        reactivadoEn: new Date('2027-02-10T08:00:00Z'),
      }).toISOString(),
    ).toBe('2027-08-10T08:00:00.000Z');
  });
  it('fin de mes: 31 de agosto + 6 meses = 28 de febrero', () => {
    expect(
      calcularVencimiento({
        creadoEn: new Date('2026-08-31T00:00:00Z'),
      }).toISOString(),
    ).toBe('2027-02-28T00:00:00.000Z');
  });
});
