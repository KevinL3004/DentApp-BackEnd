import { argLlamada, contiene } from '../../test/helpers/llamadas';
import { desbloquearUsuario } from './desbloquear-usuario.core';

const usuario = { id: 'usu-1', clinicaId: 'cli-1', correo: 'doc@clinica.gt' };
const VENCE = new Date('2026-12-05T12:00:00.000Z');

function montar(existe = true) {
  const prisma = {
    usuario: {
      findUnique: jest.fn().mockResolvedValue(existe ? usuario : null),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    $transaction: jest.fn(),
  };
  prisma.$transaction.mockImplementation((fn: (tx: unknown) => unknown) =>
    fn(prisma),
  );
  const passwords = {
    hash: jest.fn().mockResolvedValue('hash-nuevo'),
    vencimientoTemporal: jest.fn().mockReturnValue(VENCE),
  };
  const sesiones = { revocarDeUsuario: jest.fn().mockResolvedValue(undefined) };
  const auditoria = { registrar: jest.fn().mockResolvedValue(undefined) };
  const deps = {
    prisma: prisma as never,
    passwords: passwords as never,
    sesiones: sesiones as never,
    auditoria: auditoria as never,
  };
  return { prisma, passwords, sesiones, auditoria, deps };
}

describe('desbloquearUsuario (CLI de emergencia)', () => {
  it('solo desbloquea: no toca la contraseña ni las sesiones', async () => {
    const m = montar();
    const r = await desbloquearUsuario(m.deps, {
      correo: usuario.correo,
      reasignarPassword: false,
    });
    expect(r.passwordTemporal).toBeUndefined();
    const { data } = argLlamada<{ data: Record<string, unknown> }>(
      m.prisma.usuario.updateMany,
    );
    expect(data).toEqual({ intentosFallidos: 0, bloqueadoHasta: null });
    expect(m.sesiones.revocarDeUsuario).not.toHaveBeenCalled();
    expect(m.auditoria.registrar).toHaveBeenCalledTimes(1);
    expect(m.auditoria.registrar).toHaveBeenCalledWith(
      contiene({
        accion: 'USUARIO_DESBLOQUEADO',
        cambio: { origen: 'CLI' },
        usuarioId: null,
        clinicaId: 'cli-1',
      }),
      expect.anything() as never,
    );
  });

  it('--reasignar-password: contraseña nueva, cambio obligatorio, vencimiento, sesiones revocadas y auditoría sin la contraseña', async () => {
    const m = montar();
    const r = await desbloquearUsuario(m.deps, {
      correo: usuario.correo,
      reasignarPassword: true,
    });
    expect(r.passwordTemporal).toHaveLength(16);
    expect(r.venceEn).toEqual(VENCE);
    expect(m.passwords.hash).toHaveBeenCalledWith(r.passwordTemporal);
    const arg = argLlamada<{
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    }>(m.prisma.usuario.updateMany);
    expect(arg.where).toEqual({ id: 'usu-1', clinicaId: 'cli-1' });
    expect(arg.data).toEqual({
      intentosFallidos: 0,
      bloqueadoHasta: null,
      passwordHash: 'hash-nuevo',
      debeCambiarPassword: true,
      passwordTemporalExpiraEn: VENCE,
    });
    expect(m.sesiones.revocarDeUsuario).toHaveBeenCalledWith(
      'cli-1',
      'usu-1',
      'PASSWORD_TEMPORAL',
      undefined,
      expect.anything() as never,
    );
    const eventos = (m.auditoria.registrar.mock.calls as unknown[][]).map(
      (c) => c[0] as { accion: string; cambio: unknown },
    );
    expect(eventos.map((e) => e.accion)).toEqual([
      'USUARIO_DESBLOQUEADO',
      'PASSWORD_TEMPORAL_ASIGNADA',
    ]);
    expect(eventos[1].cambio).toEqual({ origen: 'CLI' });
    expect(JSON.stringify(eventos)).not.toContain(r.passwordTemporal);
  });

  it('un correo inexistente falla sin escribir', async () => {
    const m = montar(false);
    await expect(
      desbloquearUsuario(m.deps, {
        correo: 'no@x.gt',
        reasignarPassword: true,
      }),
    ).rejects.toThrow('No existe');
    expect(m.prisma.usuario.updateMany).not.toHaveBeenCalled();
  });

  it('si la escritura no afecta a su clínica aborta', async () => {
    const m = montar();
    m.prisma.usuario.updateMany.mockResolvedValue({ count: 0 });
    await expect(
      desbloquearUsuario(m.deps, {
        correo: usuario.correo,
        reasignarPassword: true,
      }),
    ).rejects.toThrow();
    expect(m.auditoria.registrar).not.toHaveBeenCalled();
  });
});
