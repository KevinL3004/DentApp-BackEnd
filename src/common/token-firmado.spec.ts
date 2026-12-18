import { randomBytes } from 'node:crypto';
import { firmarToken, verificarToken } from './token-firmado';

const secreto = randomBytes(32).toString('base64');
const carga = { c: 'x', h: '2026-12-01', s: 'citas', k: null, u: 'usuario-1' };

describe('token de página firmado (R-1)', () => {
  it('ida y vuelta con el mismo secreto', () => {
    expect(verificarToken(secreto, firmarToken(secreto, carga))).toEqual(carga);
  });

  it('un token alterado (carga o firma) no se acepta', () => {
    const [c, f] = firmarToken(secreto, carga).split('.');
    const otraCarga = Buffer.from(
      JSON.stringify({ ...carga, u: 'otro' }),
    ).toString('base64url');
    expect(verificarToken(secreto, `${otraCarga}.${f}`)).toBeNull();
    expect(verificarToken(secreto, `${c}.${f.slice(0, -2)}AA`)).toBeNull();
    expect(verificarToken(secreto, `${c}.`)).toBeNull();
    expect(verificarToken(secreto, c)).toBeNull();
    expect(verificarToken(secreto, 'basura')).toBeNull();
  });

  it('firmado con otro secreto no se acepta', () => {
    const otro = randomBytes(32).toString('base64');
    expect(verificarToken(secreto, firmarToken(otro, carga))).toBeNull();
  });
});
