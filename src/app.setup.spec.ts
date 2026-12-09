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
    const { app } = appFalsa({ NODE_ENV: 'production', TRUST_PROXY: 0 });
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

  it.each([
    ['producción con proxy', { NODE_ENV: 'production', TRUST_PROXY: 1 }],
    ['desarrollo sin proxy', { NODE_ENV: 'development', TRUST_PROXY: 0 }],
  ])('no avisa en %s', (_, entorno) => {
    const { app } = appFalsa(entorno);
    configurarApp(app as never);
    expect(aviso).not.toHaveBeenCalled();
  });
});
