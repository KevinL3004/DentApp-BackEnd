import { ACCIONES_AUDITORIA } from './acciones';

describe('ACCIONES_AUDITORIA', () => {
  it('no tiene duplicados y está ordenada', () => {
    expect(new Set(ACCIONES_AUDITORIA).size).toBe(ACCIONES_AUDITORIA.length);
    expect([...ACCIONES_AUDITORIA]).toEqual([...ACCIONES_AUDITORIA].sort());
  });
});
