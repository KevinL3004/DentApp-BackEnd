import { Logger } from '@nestjs/common';
import { argLlamada } from '../test/helpers/llamadas';
import { configurarApp } from './app.setup';

function appFalsa(entorno: Record<string, unknown>) {
  const usados: unknown[] = [];
  const app = {
    get: () => ({
      get: (clave: string, porDefecto?: unknown) =>
        entorno[clave] ?? porDefecto,
    }),
    set: jest.fn(),
    use: (mw: unknown) => usados.push(mw),
    enableCors: jest.fn(),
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

  it.each([
    ['producción con proxy', { NODE_ENV: 'production', TRUST_PROXY: 1 }],
    ['desarrollo sin proxy', { NODE_ENV: 'development', TRUST_PROXY: 0 }],
  ])('no avisa en %s', (_, entorno) => {
    const { app } = appFalsa(entorno);
    configurarApp(app as never);
    expect(aviso).not.toHaveBeenCalled();
  });
});
