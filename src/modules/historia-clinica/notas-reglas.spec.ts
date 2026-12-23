import { Rol } from '../../generated/prisma/enums';
import {
  codificarCursor,
  decodificarCursor,
  editableHasta,
  normalizarPiezas,
  textoEditable,
  visibilidadesLegibles,
} from './notas-reglas';

describe('reglas de notas', () => {
  it('valida piezas FDI, ordena y deduplica', () => {
    expect(normalizarPiezas([18, 11, 11, 55])).toEqual([11, 18, 55]);
    expect(normalizarPiezas([19])).toBeNull();
    expect(normalizarPiezas([56])).toBeNull();
    expect(normalizarPiezas(undefined)).toEqual([]);
  });

  it('el texto es editable 24 h y ni un instante más', () => {
    const creada = new Date('2026-12-01T10:00:00Z');
    const hasta = editableHasta(creada);
    expect(hasta.toISOString()).toBe('2026-12-02T10:00:00.000Z');
    expect(textoEditable(new Date('2026-12-02T10:00:00Z'), hasta)).toBe(true);
    expect(textoEditable(new Date('2026-12-02T10:00:01Z'), hasta)).toBe(false);
  });

  it('solo el DOCTOR lee SOLO_DOCTORES', () => {
    expect(visibilidadesLegibles(Rol.DOCTOR)).toContain('SOLO_DOCTORES');
    expect(visibilidadesLegibles(Rol.ASISTENTE)).toEqual([
      'EQUIPO',
      'COMPARTIDA',
    ]);
    expect(visibilidadesLegibles(Rol.ASISTENTE_ENCARGADA)).not.toContain(
      'SOLO_DOCTORES',
    );
  });

  it('el cursor es de ida y vuelta y rechaza basura', () => {
    const c = {
      f: '2026-12-01',
      c: '2026-12-01T10:00:00.000Z',
      i: '3f2b8f0e-5a7e-4c1b-9d1a-1b2c3d4e5f60',
    };
    expect(decodificarCursor(codificarCursor(c))).toEqual(c);
    expect(decodificarCursor('xx')).toBeNull();
    expect(
      decodificarCursor(Buffer.from('{"f":1}').toString('base64url')),
    ).toBeNull();
  });
});
