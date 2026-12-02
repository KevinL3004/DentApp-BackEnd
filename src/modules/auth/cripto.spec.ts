import { randomBytes } from 'node:crypto';
import {
  cifrarSecreto,
  descifrarSecreto,
  generarCodigosRecuperacion,
  generarPasswordTemporal,
  generarTokenOpaco,
  normalizarCodigoRecuperacion,
  sha256Hex,
} from './cripto';

const clave = randomBytes(32).toString('base64');
const usuarioId = '11111111-1111-4111-8111-111111111111';

describe('cripto: secreto TOTP', () => {
  it('cifra y descifra (ida y vuelta) con formato v1.iv.tag.ct', () => {
    const token = cifrarSecreto(clave, usuarioId, 'JBSWY3DPEHPK3PXP');
    expect(token.split('.')).toHaveLength(4);
    expect(token.startsWith('v1.')).toBe(true);
    expect(token).not.toContain('JBSWY3DPEHPK3PXP');
    expect(descifrarSecreto(clave, usuarioId, token)).toBe('JBSWY3DPEHPK3PXP');
  });

  it('usa un IV distinto en cada cifrado', () => {
    expect(cifrarSecreto(clave, usuarioId, 'x')).not.toBe(
      cifrarSecreto(clave, usuarioId, 'x'),
    );
  });

  it('falla con otra AAD (otro usuario)', () => {
    const token = cifrarSecreto(clave, usuarioId, 'secreto');
    expect(() =>
      descifrarSecreto(clave, '22222222-2222-4222-8222-222222222222', token),
    ).toThrow();
  });

  it('falla con otra clave', () => {
    const token = cifrarSecreto(clave, usuarioId, 'secreto');
    const otra = randomBytes(32).toString('base64');
    expect(() => descifrarSecreto(otra, usuarioId, token)).toThrow();
  });

  it('falla con el tag o el texto alterado', () => {
    const [v, iv, tag, ct] = cifrarSecreto(clave, usuarioId, 'secreto').split(
      '.',
    );
    const alterado = (b64: string) =>
      (b64[0] === 'A' ? 'B' : 'A') + b64.slice(1);
    expect(() =>
      descifrarSecreto(clave, usuarioId, [v, iv, alterado(tag), ct].join('.')),
    ).toThrow();
    expect(() =>
      descifrarSecreto(clave, usuarioId, [v, iv, tag, alterado(ct)].join('.')),
    ).toThrow();
  });

  it('rechaza formatos y versiones desconocidos', () => {
    expect(() => descifrarSecreto(clave, usuarioId, 'basura')).toThrow();
    const token = cifrarSecreto(clave, usuarioId, 'secreto');
    expect(() =>
      descifrarSecreto(clave, usuarioId, token.replace('v1.', 'v9.')),
    ).toThrow();
  });

  it('rechaza una clave que no mide 32 bytes', () => {
    const corta = randomBytes(16).toString('base64');
    expect(() => cifrarSecreto(corta, usuarioId, 'x')).toThrow();
  });
});

describe('cripto: tokens y códigos', () => {
  it('sha256Hex devuelve 64 caracteres hex deterministas', () => {
    expect(sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });

  it('el token opaco tiene 32 bytes en base64url y no se repite', () => {
    const a = generarTokenOpaco();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(generarTokenOpaco()).not.toBe(a);
  });

  it('genera 10 códigos XXXX-XXXX-XXXX-XXXX distintos con su hash normalizado', () => {
    const { visibles, hashes } = generarCodigosRecuperacion();
    expect(visibles).toHaveLength(10);
    expect(new Set(visibles).size).toBe(10);
    visibles.forEach((c, i) => {
      expect(c).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){3}$/);
      expect(hashes[i]).toBe(sha256Hex(normalizarCodigoRecuperacion(c)));
    });
  });

  it('normaliza el código: sin guiones ni espacios y en mayúsculas', () => {
    expect(normalizarCodigoRecuperacion(' abcd-efgh-jkmn-pqrs ')).toBe(
      'ABCDEFGHJKMNPQRS',
    );
  });

  it('la contraseña temporal tiene 16 caracteres sin ambiguos y no se repite', () => {
    const p = generarPasswordTemporal();
    expect(p).toHaveLength(16);
    expect(p).not.toMatch(/[0O1lIo]/);
    expect(generarPasswordTemporal()).not.toBe(p);
  });
});
