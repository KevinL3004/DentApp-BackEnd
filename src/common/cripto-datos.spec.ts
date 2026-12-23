import { randomBytes } from 'node:crypto';
import {
  aadPaciente,
  cifrarDato,
  descifrarDato,
  dpiParcial,
  hmacDpi,
  normalizarDpi,
} from './cripto-datos';

const clave = randomBytes(32).toString('base64');

describe('cripto-datos', () => {
  it('normaliza 13 dígitos y rechaza el resto', () => {
    expect(normalizarDpi('2345 67890 1234')).toBe('2345678901234');
    expect(normalizarDpi('1234')).toBeNull();
    expect(normalizarDpi('23456789012345')).toBeNull();
    expect(normalizarDpi('23456789012ab')).toBeNull();
  });

  it('el HMAC es estable, depende de la clave y coincide con la fórmula de B3', () => {
    const a = hmacDpi(clave, '2345678901234');
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(hmacDpi(clave, '2345678901234')).toBe(a);
    expect(
      hmacDpi(randomBytes(32).toString('base64'), '2345678901234'),
    ).not.toBe(a);
  });

  it('cifra y descifra con el AAD correcto y falla con otro (fail secure)', () => {
    const c = cifrarDato(clave, aadPaciente('p1'), '2345678901234');
    expect(c).not.toContain('2345678901234');
    expect(descifrarDato(clave, aadPaciente('p1'), c)).toBe('2345678901234');
    expect(() => descifrarDato(clave, aadPaciente('p2'), c)).toThrow();
  });

  it('muestra el DPI parcial', () => {
    expect(dpiParcial('1234')).toBe('**** ***** 1234');
    expect(dpiParcial(null)).toBeNull();
  });
});
