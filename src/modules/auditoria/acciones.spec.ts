import { ACCIONES_AUDITORIA } from './acciones';

describe('ACCIONES_AUDITORIA', () => {
  it('no tiene duplicados y está ordenada', () => {
    expect(new Set(ACCIONES_AUDITORIA).size).toBe(ACCIONES_AUDITORIA.length);
    expect([...ACCIONES_AUDITORIA]).toEqual([...ACCIONES_AUDITORIA].sort());
  });
});

import { limpiarCambio } from './auditoria.service';
describe('claves de auditoría de agenda', () => {
  it('limpiarCambio no elimina las claves que usa la agenda (H-11)', () => {
    const cambio = {
      resultadoClave: 'SOLAPE_DOCTOR',
      catalogoClave: 'ENFERMEDAD',
      camposCambiados: ['telefono'],
      opId: 'x',
      sinRed: true,
      canceladaPor: 'PACIENTE',
      anticipacionHoras: 3,
      inicioAnterior: 'a',
      inicioNuevo: 'b',
      anterior: { monto: '1.00' },
      nuevo: { monto: '2.00' },
      estadoAnterior: 'A',
      estadoNuevo: 'B',
      via: 'EDICION',
      conflictoAnterior: 'SOLAPE_DOCTOR',
      sobrecupo: true,
      fueraDeHorario: true,
      sinCobro: true,
      cuentaComoCancelacion: false,
      total: 1,
      porClave: { X: 1 },
      motivo: 'LLAVE_PERDIDA',
      operacionesPerdidas: 2,
      medio: 'LLAMADA',
    };
    expect(Object.keys(limpiarCambio(cambio)!)).toEqual(Object.keys(cambio));
  });
});
