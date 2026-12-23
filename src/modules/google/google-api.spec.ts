import { createServer, IncomingMessage, Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConfigService } from '@nestjs/config';
import {
  clasificarRespuesta,
  ErrorGoogle,
  GoogleApiHttp,
  MAX_RESPUESTA_BYTES,
} from './google-api';

interface Visto {
  metodo: string;
  url: string;
  cuerpo: string;
  auth?: string;
}
let servidor: Server;
let base: string;
let visto: Visto[] = [];
let respuesta: (req: IncomingMessage) => {
  estado: number;
  cuerpo: unknown;
  cabeceras?: Record<string, string>;
} = () => ({ estado: 200, cuerpo: {} });

beforeAll(async () => {
  servidor = createServer((req, res) => {
    const partes: Buffer[] = [];
    req.on('data', (p: Buffer) => partes.push(p));
    req.on('end', () => {
      visto.push({
        metodo: req.method ?? '',
        url: req.url ?? '',
        cuerpo: Buffer.concat(partes).toString(),
        auth: req.headers.authorization,
      });
      const r = respuesta(req);
      res.writeHead(r.estado, {
        'Content-Type': 'application/json',
        ...(r.cabeceras ?? {}),
      });
      res.end(JSON.stringify(r.cuerpo));
    });
  });
  await new Promise<void>((ok) => servidor.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`;
});
afterAll(() => new Promise((ok) => servidor.close(ok)));
beforeEach(() => {
  visto = [];
});

const config = {
  getOrThrow: (k: string) =>
    ({
      GOOGLE_CLIENT_ID: 'id.apps.googleusercontent.com',
      GOOGLE_CLIENT_SECRET: 'secreto',
      GOOGLE_REDIRECT_URI: 'http://localhost:3001/cb',
    })[k],
} as unknown as ConfigService;
const api = () =>
  new GoogleApiHttp(config, {
    token: `${base}/token`,
    revoke: `${base}/revoke`,
    api: `${base}/cal`,
  });

describe('GoogleApiHttp contra un servidor local', () => {
  it('intercambia el código con form-urlencoded, PKCE y secreto del cliente', async () => {
    respuesta = () => ({
      estado: 200,
      cuerpo: {
        access_token: 'AT',
        refresh_token: 'RT',
        scope: 'a b',
        expires_in: 3599,
      },
    });
    const t = await api().intercambiarCodigo({
      code: 'CODIGO',
      verificador: 'VER',
    });
    expect(t).toEqual({
      accessToken: 'AT',
      refreshToken: 'RT',
      scope: 'a b',
      expiraEnS: 3599,
    });
    const p = new URLSearchParams(visto[0].cuerpo);
    expect(Object.fromEntries(p)).toMatchObject({
      code: 'CODIGO',
      code_verifier: 'VER',
      grant_type: 'authorization_code',
      client_secret: 'secreto',
      redirect_uri: 'http://localhost:3001/cb',
    });
  });

  it('invalid_grant al refrescar es un error definitivo y no filtra el cuerpo', async () => {
    respuesta = () => ({
      estado: 400,
      cuerpo: {
        error: 'invalid_grant',
        error_description: 'Token has been expired or revoked.',
      },
    });
    const e = (await api()
      .refrescar('RT')
      .catch((x: unknown) => x)) as ErrorGoogle;
    expect(e).toBeInstanceOf(ErrorGoogle);
    expect(e).toMatchObject({ tipo: 'INVALID_GRANT', estado: 400 });
    expect(e.message).not.toMatch(/expired|revoked/i);
    expect(e.reintentable).toBe(false);
  });

  it('lista calendarios pidiendo solo id, nombre y principal, con paginación', async () => {
    let n = 0;
    respuesta = () =>
      ++n === 1
        ? {
            estado: 200,
            cuerpo: {
              items: [{ id: 'a@x.gt', summary: 'Principal', primary: true }],
              nextPageToken: 'P2',
            },
          }
        : {
            estado: 200,
            cuerpo: { items: [{ id: 'b', summary: 'Dra. Pérez' }] },
          };
    const r = await api().listarCalendarios('AT');
    expect(r).toEqual([
      { id: 'a@x.gt', nombre: 'Principal', principal: true },
      { id: 'b', nombre: 'Dra. Pérez', principal: false },
    ]);
    expect(visto[0].auth).toBe('Bearer AT');
    expect(new URL(visto[0].url, base).searchParams.get('fields')).toBe(
      'nextPageToken,items(id,summary,primary)',
    );
    expect(new URL(visto[1].url, base).searchParams.get('pageToken')).toBe(
      'P2',
    );
  });

  it('lista eventos sin descargar títulos: fields acotado, eventos únicos y tipos permitidos', async () => {
    respuesta = () => ({
      estado: 200,
      cuerpo: {
        items: [
          {
            id: 'e1',
            status: 'confirmed',
            start: { dateTime: '2026-12-24T10:00:00-06:00' },
            end: { dateTime: '2026-12-24T11:00:00-06:00' },
            extendedProperties: { private: { dentappId: 'z' } },
            attendees: [
              { self: true, responseStatus: 'declined' },
              { responseStatus: 'accepted' },
            ],
          },
        ],
        nextPageToken: 'SIG',
      },
    });
    const r = await api().listarEventos('AT', {
      calendarioId: 'cal/con barra@x.gt',
      desde: new Date('2026-12-17T00:00:00Z'),
      hasta: new Date('2027-12-17T00:00:00Z'),
      pageToken: 'P',
    });
    expect(r.siguiente).toBe('SIG');
    expect(r.eventos[0]).toMatchObject({
      id: 'e1',
      dentappId: 'z',
      respuestaPropia: 'declined',
    });
    const u = new URL(visto[0].url, base);
    expect(u.pathname).toBe(
      `/cal/calendars/${encodeURIComponent('cal/con barra@x.gt')}/events`,
    );
    expect(u.searchParams.get('fields')).toBe(
      'nextPageToken,items(id,status,transparency,start,end,extendedProperties/private,attendees(self,responseStatus))',
    );
    expect(u.searchParams.get('fields')).not.toMatch(/summary|description/);
    expect(u.searchParams.get('singleEvents')).toBe('true');
    expect(u.searchParams.get('pageToken')).toBe('P');
    expect(u.searchParams.getAll('eventTypes')).toEqual([
      'default',
      'outOfOffice',
      'focusTime',
      'fromGmail',
    ]);
    expect(visto[0].metodo).toBe('GET');
  });

  it('revocar devuelve true/false y nunca lanza', async () => {
    respuesta = () => ({ estado: 200, cuerpo: {} });
    expect(await api().revocar('RT')).toBe(true);
    expect(new URLSearchParams(visto[0].cuerpo).get('token')).toBe('RT');
    respuesta = () => ({ estado: 400, cuerpo: { error: 'invalid_token' } });
    expect(await api().revocar('RT')).toBe(false);
    const caido = new GoogleApiHttp(config, {
      token: 'http://127.0.0.1:1/t',
      revoke: 'http://127.0.0.1:1/r',
      api: 'http://127.0.0.1:1/a',
    });
    expect(await caido.revocar('RT')).toBe(false);
  });

  it('sin respuesta del servidor es un error de red reintentable', async () => {
    const caido = new GoogleApiHttp(config, {
      token: 'http://127.0.0.1:1/t',
      revoke: 'http://127.0.0.1:1/r',
      api: 'http://127.0.0.1:1/a',
    });
    const e = (await caido
      .listarCalendarios('AT')
      .catch((x: unknown) => x)) as ErrorGoogle;
    expect(e).toMatchObject({ tipo: 'RED' });
    expect(e.reintentable).toBe(true);
  });
});

describe('clasificarRespuesta', () => {
  it.each([
    [429, {}, 'LIMITE', true],
    [
      403,
      { error: { errors: [{ reason: 'rateLimitExceeded' }] } },
      'LIMITE',
      true,
    ],
    [
      403,
      { error: { errors: [{ reason: 'forbidden' }] } },
      'NO_AUTORIZADO',
      false,
    ],
    [401, {}, 'NO_AUTORIZADO', false],
    [404, {}, 'NO_ENCONTRADO', false],
    [410, {}, 'NO_ENCONTRADO', false],
    [500, {}, 'SERVIDOR', true],
    [503, {}, 'SERVIDOR', true],
    [400, { error: 'invalid_grant' }, 'INVALID_GRANT', false],
    [400, { error: 'otra' }, 'PARAMETROS', false],
  ])('%i %j → %s (reintentable: %s)', (estado, cuerpo, tipo, reintentable) => {
    const e = clasificarRespuesta(estado, cuerpo);
    expect(e.tipo).toBe(tipo);
    expect(e.reintentable).toBe(reintentable);
  });
  it('respeta Retry-After numérico', () => {
    expect(clasificarRespuesta(429, {}, '12').reintentarEnS).toBe(12);
    expect(clasificarRespuesta(429, {}, 'abc').reintentarEnS).toBeUndefined();
  });

  it('rechaza una respuesta que supera el tope de tamaño (declarado o transmitido)', async () => {
    const grande = { items: [{ id: 'x'.repeat(MAX_RESPUESTA_BYTES + 10) }] };
    respuesta = () => ({ estado: 200, cuerpo: grande });
    await expect(api().listarCalendarios('AT')).rejects.toMatchObject({
      tipo: 'PARAMETROS',
    });
  });
});
