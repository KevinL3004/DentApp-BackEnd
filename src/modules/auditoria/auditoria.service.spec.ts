import { argLlamada } from '../../../test/helpers/llamadas';
import { AuditoriaService, limpiarCambio } from './auditoria.service';

describe('limpiarCambio (AU-31)', () => {
  it('elimina claves sensibles en cualquier nivel y sin importar mayúsculas', () => {
    const limpio = limpiarCambio({
      motivo: 'CORREO_DESCONOCIDO',
      password: 'x',
      passwordTemporal: 'x',
      nuevoPasswordHash: 'x',
      refreshToken: 'x',
      tokenHash: 'x',
      codigo: '123456',
      codigoRecuperacion: 'x',
      mfaSecretoCifrado: 'x',
      anidado: { Secreto: 'x', ok: 1, lista: [{ TOKEN: 'x', ok: 2 }] },
    });
    expect(limpio).toEqual({
      motivo: 'CORREO_DESCONOCIDO',
      anidado: { ok: 1, lista: [{ ok: 2 }] },
    });
  });

  it('conserva valores no sensibles y devuelve undefined sin cambio', () => {
    expect(limpiarCambio({ rol: { de: 'ASISTENTE', a: 'DOCTOR' } })).toEqual({
      rol: { de: 'ASISTENTE', a: 'DOCTOR' },
    });
    expect(limpiarCambio(undefined)).toBeUndefined();
  });
});

describe('AuditoriaService.registrar', () => {
  const create = jest.fn().mockResolvedValue({});
  const prisma = { auditoria: { create } } as never;
  const servicio = new AuditoriaService(prisma);
  beforeEach(() => create.mockClear());

  it('inserta el evento sin claves sensibles y trunca el user-agent a 200', async () => {
    await servicio.registrar({
      clinicaId: 'c',
      usuarioId: 'u',
      accion: 'LOGIN_EXITOSO',
      entidad: 'Usuario',
      cambio: { password: 'x', ok: true },
      ip: '1.2.3.4',
      cliente: 'WEB',
      userAgent: 'a'.repeat(500),
    });
    const { data } = argLlamada<{
      data: Record<string, unknown>;
    }>(create);
    expect(data.cambio).toEqual({ ok: true });
    expect(data.userAgent).toHaveLength(200);
    expect(data.accion).toBe('LOGIN_EXITOSO');
  });

  it('guarda cuentaPacienteId con clinicaId nulo (eventos de cuenta del portal)', async () => {
    await servicio.registrar({
      accion: 'PORTAL_LOGIN_EXITOSO',
      entidad: 'CuentaPaciente',
      cuentaPacienteId: 'cuenta-1',
    });
    const { data } = argLlamada<{ data: Record<string, unknown> }>(create);
    expect(data.cuentaPacienteId).toBe('cuenta-1');
    expect(data.clinicaId).toBeNull();
    expect(data.usuarioId).toBeNull();
  });

  it('usa el cliente transaccional si se le pasa', async () => {
    const tx = { auditoria: { create: jest.fn().mockResolvedValue({}) } };
    await servicio.registrar(
      { accion: 'LOGIN_EXITOSO', entidad: 'Usuario' },
      tx as never,
    );
    expect(tx.auditoria.create).toHaveBeenCalledTimes(1);
    expect(create).not.toHaveBeenCalled();
  });
});
