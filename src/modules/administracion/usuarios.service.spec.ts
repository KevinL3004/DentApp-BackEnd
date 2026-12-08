import { argLlamada, contiene } from '../../../test/helpers/llamadas';
import { aUsuarioDto, UsuariosService } from './usuarios.service';

const actor = {
  id: 'doc-1',
  clinicaId: 'cli-1',
  rol: 'DOCTOR',
  sesionId: 'ses-1',
  cliente: 'MOVIL',
  debeCambiarPassword: false,
} as never;

function objetivo(extra: Record<string, unknown> = {}) {
  return {
    id: 'doc-2',
    clinicaId: 'cli-1',
    nombre: 'Otro',
    correo: 'otro@clinica.gt',
    rol: 'DOCTOR',
    colegiado: '123',
    borradoEn: null,
    bloqueadoHasta: null,
    mfaActivo: true,
    debeCambiarPassword: false,
    creadoEn: new Date(),
    version: 1,
    ...extra,
  };
}

function montar() {
  const prisma = {
    usuario: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      count: jest.fn(),
    },
    codigoRecuperacion: { updateMany: jest.fn() },
    $queryRaw: jest.fn().mockResolvedValue([]),
    $executeRaw: jest.fn().mockResolvedValue(0),
    $transaction: jest.fn(),
  };
  prisma.$transaction.mockImplementation((fn: (tx: unknown) => unknown) =>
    fn(prisma),
  );
  const sesiones = { revocarDeUsuario: jest.fn().mockResolvedValue(undefined) };
  const passwords = {
    hash: jest.fn().mockResolvedValue('hash'),
    vencimientoTemporal: jest.fn().mockReturnValue(new Date(0)),
  };
  const auditoria = { registrar: jest.fn().mockResolvedValue(undefined) };
  const servicio = new UsuariosService(
    prisma as never,
    sesiones as never,
    passwords as never,
    auditoria as never,
  );
  return { prisma, sesiones, auditoria, servicio };
}

describe('UsuariosService: último gestor (AU-22, S1)', () => {
  it('desactivar al único otro doctor → 409 ULTIMO_GESTOR sin escribir', async () => {
    const m = montar();
    m.prisma.usuario.findFirst.mockResolvedValue(objetivo());
    m.prisma.usuario.count.mockResolvedValue(0);
    await expect(
      m.servicio.desactivar(actor, 'doc-2', {}),
    ).rejects.toMatchObject({ status: 409 });
    expect(m.prisma.usuario.updateMany).not.toHaveBeenCalled();
    expect(m.sesiones.revocarDeUsuario).not.toHaveBeenCalled();
  });

  it('degradar de rol al único otro doctor → 409 ULTIMO_GESTOR (rama exigirOtroDoctor de editar)', async () => {
    const m = montar();
    m.prisma.usuario.findFirst.mockResolvedValue(objetivo());
    m.prisma.usuario.count.mockResolvedValue(0);
    await expect(
      m.servicio.editar(actor, 'doc-2', { rol: 'ASISTENTE', version: 1 }, {}),
    ).rejects.toMatchObject({ status: 409 });
    expect(m.prisma.usuario.updateMany).not.toHaveBeenCalled();
  });

  it('el bloqueo de la fila de la clínica precede al conteo', async () => {
    const m = montar();
    m.prisma.usuario.findFirst.mockResolvedValue(objetivo());
    m.prisma.usuario.count.mockResolvedValue(1);
    await m.servicio.desactivar(actor, 'doc-2', {});
    expect(m.prisma.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      m.prisma.usuario.count.mock.invocationCallOrder[0],
    );
  });
});

describe('UsuariosService: escrituras acotadas a la clínica (M1) y auditoría con cliente', () => {
  it('desactivar escribe con {id, clinicaId}, revoca con clinicaId y audita el cliente', async () => {
    const m = montar();
    m.prisma.usuario.findFirst.mockResolvedValue(objetivo());
    m.prisma.usuario.count.mockResolvedValue(1);
    await m.servicio.desactivar(actor, 'doc-2', { ip: '1.1.1.1' });
    expect(m.prisma.usuario.updateMany).toHaveBeenCalledWith(
      contiene({ where: { id: 'doc-2', clinicaId: 'cli-1' } }),
    );
    expect(m.sesiones.revocarDeUsuario).toHaveBeenCalledWith(
      'cli-1',
      'doc-2',
      'DESACTIVACION',
      undefined,
      expect.anything() as never,
    );
    expect(m.auditoria.registrar).toHaveBeenCalledWith(
      contiene({ accion: 'USUARIO_DESACTIVADO', cliente: 'MOVIL' }),
      expect.anything() as never,
    );
  });

  it('si la escritura no afecta a ninguna fila de la clínica responde 404', async () => {
    const m = montar();
    m.prisma.usuario.findFirst.mockResolvedValue(
      objetivo({ rol: 'ASISTENTE' }),
    );
    m.prisma.usuario.updateMany.mockResolvedValue({ count: 0 });
    await expect(
      m.servicio.desbloquear(actor, 'doc-2', {}),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('reiniciar el MFA acota también los códigos de recuperación a la clínica', async () => {
    const m = montar();
    m.prisma.usuario.findFirst.mockResolvedValue(
      objetivo({ rol: 'ASISTENTE' }),
    );
    await m.servicio.restablecerMfa(actor, 'doc-2', {});
    const arg = argLlamada<{ where: { clinicaId: string } }>(
      m.prisma.codigoRecuperacion.updateMany,
    );
    expect(arg.where.clinicaId).toBe('cli-1');
  });

  it('la contraseña temporal asignada lleva fecha de vencimiento', async () => {
    const m = montar();
    m.prisma.usuario.findFirst.mockResolvedValue(
      objetivo({ rol: 'ASISTENTE' }),
    );
    await m.servicio.asignarPasswordTemporal(actor, 'doc-2', {});
    const { data } = argLlamada<{ data: Record<string, unknown> }>(
      m.prisma.usuario.updateMany,
    );
    expect(data.passwordTemporalExpiraEn).toEqual(new Date(0));
    expect(data.debeCambiarPassword).toBe(true);
  });
});

describe('UsuariosService.actualizarMe (I2) y campos auditados (M9)', () => {
  it('escribe y audita en la misma transacción', async () => {
    const m = montar();
    m.prisma.usuario.findFirst.mockResolvedValue(objetivo({ id: 'doc-1' }));
    await m.servicio.actualizarMe(actor, { nombre: 'Nuevo', version: 1 }, {});
    expect(m.prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(m.auditoria.registrar).toHaveBeenCalledWith(
      contiene({ accion: 'USUARIO_EDITADO', cambio: { campos: ['nombre'] } }),
      m.prisma as never,
    );
  });

  it('versión desfasada → 409 y no se audita', async () => {
    const m = montar();
    m.prisma.usuario.updateMany.mockResolvedValue({ count: 0 });
    await expect(
      m.servicio.actualizarMe(actor, { nombre: 'X', version: 9 }, {}),
    ).rejects.toMatchObject({ status: 409 });
    expect(m.auditoria.registrar).not.toHaveBeenCalled();
  });

  it('no lista colegiado en los campos si se anuló por dejar de ser doctor', async () => {
    const m = montar();
    m.prisma.usuario.findFirst.mockResolvedValue(objetivo());
    m.prisma.usuario.count.mockResolvedValue(1);
    await m.servicio
      .editar(
        actor,
        'doc-2',
        { rol: 'ASISTENTE', colegiado: '999', version: 1 },
        {},
      )
      .catch(() => undefined);
    const llamadas = m.auditoria.registrar.mock.calls as unknown[][];
    const editado = llamadas
      .map((c) => c[0] as { accion: string; cambio?: { campos: string[] } })
      .find((e) => e.accion === 'USUARIO_EDITADO');
    expect(editado?.cambio?.campos).toEqual(['rol']);
  });
});

describe('UsuarioDto y contraseña temporal (contratos para la UI)', () => {
  const base = objetivo() as never;

  it('expone bloqueadoHasta solo mientras dura el bloqueo y el vencimiento solo si hay temporal pendiente', () => {
    const futuro = new Date(Date.now() + 600_000);
    const dto = aUsuarioDto({
      ...objetivo(),
      bloqueadoHasta: futuro,
      debeCambiarPassword: true,
      passwordTemporalExpiraEn: new Date(1000),
    } as never);
    expect(dto.bloqueado).toBe(true);
    expect(dto.bloqueadoHasta).toEqual(futuro);
    expect(dto.passwordTemporalExpiraEn).toEqual(new Date(1000));

    const limpio = aUsuarioDto({
      ...objetivo(),
      bloqueadoHasta: new Date(Date.now() - 1000),
      debeCambiarPassword: false,
      passwordTemporalExpiraEn: new Date(1000),
    } as never);
    expect(limpio.bloqueado).toBe(false);
    expect(limpio.bloqueadoHasta).toBeNull();
    expect(limpio.passwordTemporalExpiraEn).toBeNull();
    expect(aUsuarioDto(base)).toHaveProperty('passwordTemporalExpiraEn', null);
  });

  it('asignarPasswordTemporal devuelve el vencimiento que guardó', async () => {
    const m = montar();
    m.prisma.usuario.findFirst.mockResolvedValue(
      objetivo({ rol: 'ASISTENTE' }),
    );
    const r = await m.servicio.asignarPasswordTemporal(actor, 'doc-2', {});
    expect(r.passwordTemporal).toHaveLength(16);
    expect(r.passwordTemporalExpiraEn).toEqual(new Date(0));
  });

  it('crear devuelve passwordTemporalExpiraEn junto a passwordTemporal', async () => {
    const m = montar();
    m.prisma.usuario.findUnique.mockResolvedValue(null);
    const vence = new Date('2026-12-05T10:00:00.000Z');
    (m.prisma.usuario as unknown as Record<string, jest.Mock>).create = jest
      .fn()
      .mockResolvedValue(
        objetivo({
          rol: 'ASISTENTE',
          debeCambiarPassword: true,
          passwordTemporalExpiraEn: vence,
        }),
      );
    const r = await m.servicio.crear(
      actor,
      { nombre: 'N', correo: 'n@x.gt', rol: 'ASISTENTE' },
      {},
    );
    expect(r.passwordTemporalExpiraEn).toEqual(vence);
    expect(r.usuario.passwordTemporalExpiraEn).toEqual(vence);
  });
});
