import { commitDesplegado, HealthController } from './health.controller';

describe('HealthController', () => {
  it('commitDesplegado acepta solo un SHA hexadecimal', () => {
    expect(commitDesplegado('A1b2c3d')).toBe('a1b2c3d');
    expect(commitDesplegado('x'.repeat(40))).toBeNull();
    expect(commitDesplegado('main; rm -rf /')).toBeNull();
    expect(commitDesplegado(undefined)).toBeNull();
  });

  it('responde ok con el commit y consulta la base', async () => {
    const sha = 'a'.repeat(40);
    const prisma = {
      $queryRaw: jest.fn().mockResolvedValue([{ '?column?': 1 }]),
    };
    const config = { get: jest.fn().mockReturnValue(sha) };
    const c = new HealthController(prisma as never, config as never);
    await expect(c.check()).resolves.toEqual({ status: 'ok', commit: sha });
    expect(prisma.$queryRaw).toHaveBeenCalled();
  });
});
