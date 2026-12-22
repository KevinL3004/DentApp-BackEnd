import { esMayorDeEdad } from './contexto-portal.service';

describe('esMayorDeEdad', () => {
  const zona = 'America/Guatemala';
  const hoy = Date.UTC(2026, 11, 22, 18, 0, 0); // 22-dic-2026 12:00 GT
  it('cumple 18 hoy → mayor', () => {
    expect(esMayorDeEdad(new Date('2008-12-22'), zona, hoy)).toBe(true);
  });
  it('cumple 18 mañana → menor', () => {
    expect(esMayorDeEdad(new Date('2008-12-23'), zona, hoy)).toBe(false);
  });
  it('17 años → menor, 40 años → mayor', () => {
    expect(esMayorDeEdad(new Date('2009-06-01'), zona, hoy)).toBe(false);
    expect(esMayorDeEdad(new Date('1986-01-01'), zona, hoy)).toBe(true);
  });
  it('usa la zona de la clínica (madrugada UTC del día siguiente aún es hoy en GT)', () => {
    const t = Date.UTC(2026, 11, 23, 3, 0, 0); // 22-dic 21:00 GT
    expect(esMayorDeEdad(new Date('2008-12-23'), zona, t)).toBe(false);
  });
});
