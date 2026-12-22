import { Logger } from '@nestjs/common';
import { argLlamada } from '../test/helpers/llamadas';
import { configurarApp } from './app.setup';

function appFalsa(entorno: Record<string, unknown>) {
  const usados: unknown[] = [];
  const app = {
    get: () => ({
      get: (clave: string, porDefecto?: unknown) =>
        entorno[clave] ?? porDefecto,
      getOrThrow: (clave: string) =>
        entorno[clave] ??
        {
          CORS_METHODS: 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
          CORS_HEADERS: 'Content-Type,Authorization,X-Dispositivo-Id',
        }[clave],
    }),
    set: jest.fn(),
    use: jest.fn((...args: unknown[]) => usados.push(args.at(-1))),
    enableCors: jest.fn(),
    useBodyParser: jest.fn(),
    useGlobalPipes: jest.fn(),
    setGlobalPrefix: jest.fn(),
  };
  return { app, usados };
}

describe('configurarApp', () => {
  let aviso: jest.SpyInstance;
  beforeEach(() => {
    aviso = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });
  afterEach(() => aviso.mockRestore());

  it('avisa (sin bloquear) si en producción TRUST_PROXY=0', () => {
    const { app } = appFalsa({
      NODE_ENV: 'production',
      TRUST_PROXY: 0,
      ORIGEN_SECRETO: 'x'.repeat(40),
    });
    expect(() => configurarApp(app as never)).not.toThrow();
    expect(aviso).toHaveBeenCalledTimes(1);
    expect(argLlamada<string>(aviso as unknown as jest.Mock)).toContain(
      'TRUST_PROXY',
    );
  });

  it('CORS declara orígenes, métodos y cabeceras explícitos (sin comodín) y expone Retry-After', () => {
    const { app } = appFalsa({
      NODE_ENV: 'development',
      CORS_ORIGINS: 'http://localhost:8080, https://web.dentapp.gt',
      CORS_METHODS: 'GET,PUT,DELETE',
      CORS_HEADERS: 'Content-Type, Authorization, X-Dispositivo-Id',
    });
    configurarApp(app as never);
    expect(app.enableCors).toHaveBeenCalledWith({
      origin: ['http://localhost:8080', 'https://web.dentapp.gt'],
      credentials: true,
      methods: ['GET', 'PUT', 'DELETE'],
      allowedHeaders: ['Content-Type', 'Authorization', 'X-Dispositivo-Id'],
      exposedHeaders: ['Retry-After'],
      maxAge: 600,
    });
  });

  it('limita el cuerpo a 64 KB, con 128 KB solo en el push de sincronización (H-06)', () => {
    const { app } = appFalsa({ NODE_ENV: 'development', TRUST_PROXY: 0 });
    configurarApp(app as never);
    expect(app.useBodyParser).toHaveBeenCalledWith('json', { limit: '64kb' });
    expect(app.use).toHaveBeenCalledWith(
      '/api/v1/sync/operaciones',
      expect.any(Function),
    );
  });

  it('envía cabeceras de producción: HSTS de 1 año, CSP sin recursos y sin referrer', () => {
    const { app, usados } = appFalsa({
      NODE_ENV: 'production',
      TRUST_PROXY: 1,
      ORIGEN_SECRETO: 'x'.repeat(40),
    });
    configurarApp(app as never);
    const cabeceras: Record<string, string> = {};
    const res = {
      setHeader: (k: string, v: string) => (cabeceras[k.toLowerCase()] = v),
      removeHeader: jest.fn(),
      getHeader: jest.fn(),
    };
    const req = {
      method: 'GET',
      path: '/api/v1/health',
      headers: { 'x-origen-verificado': 'x'.repeat(40) },
    };
    for (const mw of usados as Array<(...a: unknown[]) => void>) {
      if (typeof mw === 'function' && mw.length >= 3) {
        mw(req, res, () => undefined);
      }
    }
    expect(cabeceras['strict-transport-security']).toBe(
      'max-age=31536000; includeSubDomains',
    );
    expect(cabeceras['content-security-policy']).toContain(
      "default-src 'none'",
    );
    expect(cabeceras['content-security-policy']).toContain(
      "frame-ancestors 'none'",
    );
    expect(cabeceras['referrer-policy']).toBe('no-referrer');
  });

  it('en producción registra el filtro de origen verificado; en desarrollo no', () => {
    const prod = appFalsa({
      NODE_ENV: 'production',
      TRUST_PROXY: 1,
      ORIGEN_SECRETO: 'x'.repeat(40),
    });
    configurarApp(prod.app as never);
    const dev = appFalsa({ NODE_ENV: 'development', TRUST_PROXY: 0 });
    configurarApp(dev.app as never);
    expect(prod.usados.length).toBe(dev.usados.length + 1);
  });

  it.each([
    [
      'producción con proxy',
      {
        NODE_ENV: 'production',
        TRUST_PROXY: 1,
        ORIGEN_SECRETO: 'x'.repeat(40),
      },
    ],
    ['desarrollo sin proxy', { NODE_ENV: 'development', TRUST_PROXY: 0 }],
  ])('no avisa en %s', (_, entorno) => {
    const { app } = appFalsa(entorno);
    configurarApp(app as never);
    expect(aviso).not.toHaveBeenCalled();
  });
});
