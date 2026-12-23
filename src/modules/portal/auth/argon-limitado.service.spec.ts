import { ArgonLimitadoService } from './argon-limitado.service';

const crear = (max: number) =>
  new ArgonLimitadoService({} as never, { getOrThrow: () => max } as never);

describe('ArgonLimitadoService (semáforo)', () => {
  it('respeta el máximo de concurrentes y libera en orden', async () => {
    const s = crear(2);
    let activos = 0;
    let pico = 0;
    const tarea = () =>
      s.conHueco(async () => {
        activos++;
        pico = Math.max(pico, activos);
        await new Promise((r) => setTimeout(r, 20));
        activos--;
      });
    await Promise.all([tarea(), tarea(), tarea(), tarea()]);
    expect(pico).toBe(2);
  });

  it('sin hueco en 2 s responde 429 DEMASIADOS_INTENTOS (la 4.ª simultánea)', async () => {
    jest.useFakeTimers();
    try {
      const s = crear(3);
      const bloqueo = new Promise<void>(() => undefined);
      void s.conHueco(() => bloqueo);
      void s.conHueco(() => bloqueo);
      void s.conHueco(() => bloqueo);
      const cuarta = s.conHueco(() => Promise.resolve(1));
      const resultado = cuarta.catch((e: { status?: number }) => e.status);
      await jest.advanceTimersByTimeAsync(2100);
      await expect(resultado).resolves.toBe(429);
    } finally {
      jest.useRealTimers();
    }
  });

  it('libera el hueco aunque la tarea falle', async () => {
    const s = crear(1);
    await expect(
      s.conHueco(() => Promise.reject(new Error('x'))),
    ).rejects.toThrow('x');
    await expect(s.conHueco(() => Promise.resolve(5))).resolves.toBe(5);
  });
});
