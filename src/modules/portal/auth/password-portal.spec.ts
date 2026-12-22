import { validarPasswordPortal } from './password-portal';
import { PASSWORDS_COMUNES_PORTAL } from './passwords-comunes';

const persona = {
  nombres: 'Mariana',
  apellidos: 'Pérez',
  celular: '+50255551234',
  correo: 'mariana.perez@correo.gt',
};

describe('validarPasswordPortal', () => {
  it('la lista local tiene 10 000 entradas únicas', () => {
    expect(PASSWORDS_COMUNES_PORTAL).toHaveLength(10000);
    expect(new Set(PASSWORDS_COMUNES_PORTAL).size).toBe(10000);
  });
  it('acepta una frase larga', () => {
    expect(
      validarPasswordPortal('caballo-azul-reloj-nube', persona),
    ).toBeNull();
  });
  it('rechaza cortas', () => {
    expect(validarPasswordPortal('corta1', persona)).toBe('PASSWORD_DEBIL');
  });
  it('rechaza comunes de la lista local (con y sin símbolos)', () => {
    const comun = PASSWORDS_COMUNES_PORTAL.find((p) => p.length >= 12)!;
    expect(validarPasswordPortal(comun, persona)).toBe('PASSWORD_DEBIL');
    expect(validarPasswordPortal(comun.toUpperCase(), persona)).toBe(
      'PASSWORD_DEBIL',
    );
  });
  it('rechaza las que contienen el celular, el nombre o el correo', () => {
    expect(validarPasswordPortal('xx55551234yyzzqq', persona)).toBe(
      'PASSWORD_DEBIL',
    );
    expect(validarPasswordPortal('mariana-es-genial-ok', persona)).toBe(
      'PASSWORD_DEBIL',
    );
    expect(validarPasswordPortal('mariana.perez-secreta', persona)).toBe(
      'PASSWORD_DEBIL',
    );
  });
});
