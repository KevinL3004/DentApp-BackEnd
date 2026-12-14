import { limiteRefreshPorMin } from './auth.constants';

describe('limiteRefreshPorMin', () => {
  const original = process.env.REFRESH_LIMITE_POR_MIN;
  afterEach(() => {
    if (original === undefined) delete process.env.REFRESH_LIMITE_POR_MIN;
    else process.env.REFRESH_LIMITE_POR_MIN = original;
  });

  it('por defecto 30; lee el entorno; ignora valores no válidos', () => {
    delete process.env.REFRESH_LIMITE_POR_MIN;
    expect(limiteRefreshPorMin()).toBe(30);
    process.env.REFRESH_LIMITE_POR_MIN = '45';
    expect(limiteRefreshPorMin()).toBe(45);
    for (const malo of ['0', '-3', 'abc', '', '1.5', '100000']) {
      process.env.REFRESH_LIMITE_POR_MIN = malo;
      expect(limiteRefreshPorMin()).toBe(30);
    }
  });
});
