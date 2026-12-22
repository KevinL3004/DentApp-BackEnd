import { calcularEdad, esMenorDeEdad } from './edad';

describe('edad', () => {
  it('cuenta años cumplidos', () => {
    expect(calcularEdad('2000-06-15', '2026-06-14')).toBe(25);
    expect(calcularEdad('2000-06-15', '2026-06-15')).toBe(26);
    expect(calcularEdad('2024-02-29', '2025-02-28')).toBe(0);
  });
  it('menor: 17 años y 364 días sí; el día del cumpleaños 18 no', () => {
    expect(esMenorDeEdad('2008-06-16', '2026-06-15')).toBe(true);
    expect(esMenorDeEdad('2008-06-15', '2026-06-15')).toBe(false);
  });
  it('sin fecha de nacimiento se trata como adulto', () => {
    expect(esMenorDeEdad(null, '2026-06-15')).toBe(false);
  });
});
