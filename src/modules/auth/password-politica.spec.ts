import { validarPassword } from './password-politica';

const ctx = { correo: 'maria.lopez@clinica.gt', nombre: 'María López' };

describe('validarPassword', () => {
  it('acepta una frase larga no común', () => {
    expect(validarPassword('caballo-azul-reloj-nube', ctx)).toBeNull();
  });

  it('rechaza menos de 12 caracteres (PASSWORD_DEBIL)', () => {
    expect(validarPassword('Corta1!', ctx)).toBe('PASSWORD_DEBIL');
    expect(validarPassword('a'.repeat(11), ctx)).toBe('PASSWORD_DEBIL');
  });

  it('acepta exactamente 12 y 128, rechaza 129', () => {
    expect(validarPassword('xq7-zk4-wm9v', ctx)).toBeNull();
    expect(validarPassword('xq7zk'.repeat(25) + 'abc', ctx)).toBeNull(); // 128
    expect(validarPassword('x'.repeat(129), ctx)).toBe('PASSWORD_DEBIL');
  });

  it('no exige reglas de composición', () => {
    expect(validarPassword('solominusculasxyzw', ctx)).toBeNull();
  });

  it('rechaza contraseñas comunes sin importar mayúsculas (PASSWORD_COMUN)', () => {
    expect(validarPassword('qwerty123456', ctx)).toBe('PASSWORD_COMUN');
    expect(validarPassword('LeaveMeAlone', ctx)).toBe('PASSWORD_COMUN');
  });

  it('rechaza si contiene la parte local del correo (PASSWORD_DEBIL)', () => {
    expect(validarPassword('xxMaria.Lopezxx99', ctx)).toBe('PASSWORD_DEBIL');
  });

  it('rechaza si contiene el nombre, ignorando acentos', () => {
    expect(validarPassword('mi-clave-LOPEZ-2026', ctx)).toBe('PASSWORD_DEBIL');
    expect(validarPassword('maria-es-mi-clave', ctx)).toBe('PASSWORD_DEBIL');
  });

  it('ignora fragmentos del nombre de menos de 4 letras', () => {
    expect(
      validarPassword('caballo-azul-reloj-nube', {
        correo: 'dr@x.gt',
        nombre: 'Dr. Ana Ruiz',
      }),
    ).toBeNull();
  });
});
