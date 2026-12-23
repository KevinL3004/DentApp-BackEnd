import { randomBytes } from 'node:crypto';
import {
  crearEstado,
  desafioDe,
  leerEstado,
  SCOPES_GOOGLE,
  secretoEstado,
  urlAutorizacion,
  verificadorDe,
} from './oauth';

const llave = randomBytes(32).toString('base64');
const secreto = secretoEstado(llave);
const quien = { u: 'u1', s: 's1', c: 'c1' };

describe('OAuth de Google: state firmado, cookie de nonce y PKCE', () => {
  it('el state vale solo con la cookie del mismo nonce', () => {
    const e = crearEstado(secreto, quien);
    expect(leerEstado(secreto, e.state, e.nonce)).toMatchObject(quien);
    expect(leerEstado(secreto, e.state, undefined)).toBeNull();
    expect(leerEstado(secreto, e.state, 'otro-nonce')).toBeNull();
    expect(leerEstado(secreto, e.state, e.nonce.slice(0, -1))).toBeNull();
  });

  it('un state alterado, de otro secreto o caducado (10 min) no se acepta', () => {
    const e = crearEstado(secreto, quien, 1_000_000);
    const [c, f] = e.state.split('.');
    const otraCarga = Buffer.from(
      JSON.stringify({
        ...JSON.parse(Buffer.from(c, 'base64url').toString()),
        u: 'otro',
      }),
    ).toString('base64url');
    expect(
      leerEstado(secreto, `${otraCarga}.${f}`, e.nonce, 1_000_001),
    ).toBeNull();
    expect(
      leerEstado(
        secretoEstado(randomBytes(32).toString('base64')),
        e.state,
        e.nonce,
        1_000_001,
      ),
    ).toBeNull();
    expect(
      leerEstado(secreto, e.state, e.nonce, 1_000_000 + 10 * 60_000 + 1),
    ).toBeNull();
    expect(
      leerEstado(secreto, e.state, e.nonce, 1_000_000 + 9 * 60_000),
    ).not.toBeNull();
    expect(leerEstado(secreto, 'basura', e.nonce)).toBeNull();
  });

  it('PKCE S256: el desafío es SHA-256 del verificador, derivado del nonce y de 43 caracteres', () => {
    const e = crearEstado(secreto, quien);
    const v = verificadorDe(secreto, e.nonce);
    expect(v).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(desafioDe(v)).toBe(e.desafio);
    expect(
      verificadorDe(secretoEstado(randomBytes(32).toString('base64')), e.nonce),
    ).not.toBe(v);
  });

  it('la URL de autorización pide solo lectura, offline, consentimiento y PKCE', () => {
    const u = new URL(
      urlAutorizacion({
        clientId: 'id.apps.googleusercontent.com',
        redirectUri: 'http://localhost:3001/cb',
        state: 's',
        desafio: 'd',
        loginHint: 'a@b.gt',
      }),
    );
    expect(u.origin + u.pathname).toBe(
      'https://accounts.google.com/o/oauth2/v2/auth',
    );
    expect(u.searchParams.get('scope')).toBe(SCOPES_GOOGLE.join(' '));
    expect(u.searchParams.get('scope')).not.toMatch(
      /calendar\.events(\.owned)?(\s|$)/,
    );
    expect(SCOPES_GOOGLE.every((s) => s.endsWith('.readonly'))).toBe(true);
    expect(Object.fromEntries(u.searchParams)).toMatchObject({
      response_type: 'code',
      access_type: 'offline',
      prompt: 'consent',
      include_granted_scopes: 'false',
      code_challenge: 'd',
      code_challenge_method: 'S256',
      login_hint: 'a@b.gt',
    });
  });
});
