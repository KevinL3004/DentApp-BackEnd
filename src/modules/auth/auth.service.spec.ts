import { HttpException } from '@nestjs/common';
import { argLlamada, cualquierNumero } from '../../testing/llamadas';
import { randomBytes } from 'node:crypto';
import { Secret, TOTP } from 'otpauth';
import { AuthService } from './auth.service';
import { cifrarSecreto } from './cripto';

const CLAVE = randomBytes(32).toString('base64');
const CONFIG: Record<string, unknown> = {
  LOGIN_MAX_INTENTOS: 5,
  LOGIN_BLOQUEO_MIN: 15,
  MFA_TOKEN_TTL_S: 300,
  MFA_ENCRYPTION_KEY: CLAVE,
  TOTP_ISSUER: 'DentApp',
};
const ctx = { ip: '1.2.3.4', userAgent: 'ua', cliente: 'WEB' as const };

function usuarioBase(extra: Record<string, unknown> = {}) {
  return {
    id: 'usu-1',
    clinicaId: 'cli-1',
    nombre: 'Dra. Ana',
    correo: 'ana@clinica.gt',
    passwordHash: 'hash',
    rol: 'DOCTOR',
    borradoEn: null,
    bloqueadoHasta: null,
    intentosFallidos: 0,
    mfaActivo: true,
    mfaSecretoCifrado: null as string | null,
    mfaUltimoPaso: null,
    debeCambiarPassword: false,
    ...extra,
  };
}

function montar() {
  const prisma = {
    usuario: {
      findUnique: jest.fn(),
      update: jest.fn().mockResolvedValue({ intentosFallidos: 1 }),
      updateMany: jest.fn(),
    },
    codigoRecuperacion: { updateMany: jest.fn() },
  };
  const jwt = {
    signAsync: jest.fn().mockResolvedValue('mfa-token'),
    verifyAsync: jest.fn(),
  };
  const passwords = { verificar: jest.fn(), hash: jest.fn() };
  const sesiones = {
    crear: jest.fn().mockResolvedValue({
      sesion: { id: 's', cliente: 'WEB', expiraEn: new Date() },
      refreshToken: 'rt',
    }),
    emitirAccessToken: jest
      .fn()
      .mockResolvedValue({ accessToken: 'a', accessExpiraEn: new Date() }),
  };
  const auditoria = { registrar: jest.fn().mockResolvedValue(undefined) };
  const config = { getOrThrow: (k: string) => CONFIG[k] };
  const servicio = new AuthService(
    prisma as never,
    config as never,
    jwt as never,
    passwords as never,
    sesiones as never,
    auditoria as never,
  );
  return { prisma, jwt, passwords, sesiones, auditoria, servicio };
}

const dto = {
  correo: 'ana@clinica.gt',
  password: 'secreta-123456',
  dispositivoId: 'dev',
};

describe('AuthService.login (AU-02, AU-03, AU-04, AU-15)', () => {
  it('correo inexistente: verifica igualmente (tiempo), 401 y audita sin guardar el correo', async () => {
    const { prisma, passwords, auditoria, servicio } = montar();
    prisma.usuario.findUnique.mockResolvedValue(null);
    passwords.verificar.mockResolvedValue(false);
    await expect(servicio.login(dto, ctx)).rejects.toMatchObject({
      status: 401,
    });
    expect(passwords.verificar).toHaveBeenCalledWith(undefined, dto.password);
    const evento = argLlamada<Record<string, unknown>>(auditoria.registrar);
    expect(evento).toMatchObject({
      clinicaId: null,
      usuarioId: null,
      accion: 'LOGIN_FALLIDO',
      cambio: { motivo: 'CORREO_DESCONOCIDO' },
    });
    expect(JSON.stringify(evento)).not.toContain('ana@clinica.gt');
  });

  it('contraseña mala y correo inexistente devuelven el mismo error', async () => {
    const a = montar();
    a.prisma.usuario.findUnique.mockResolvedValue(null);
    a.passwords.verificar.mockResolvedValue(false);
    const b = montar();
    b.prisma.usuario.findUnique.mockResolvedValue(usuarioBase());
    b.passwords.verificar.mockResolvedValue(false);
    const e1 = (await a.servicio
      .login(dto, ctx)
      .catch((e: unknown) => e)) as HttpException;
    const e2 = (await b.servicio
      .login(dto, ctx)
      .catch((e: unknown) => e)) as HttpException;
    expect(e1.getStatus()).toBe(e2.getStatus());
    expect(e1.getResponse()).toEqual(e2.getResponse());
  });

  it.each([
    ['desactivado', { borradoEn: new Date() }, 'USUARIO_DESACTIVADO'],
    ['PACIENTE', { rol: 'PACIENTE' }, 'ROL_NO_PERMITIDO'],
    ['ADMIN_TECNICO', { rol: 'ADMIN_TECNICO' }, 'ROL_NO_PERMITIDO'],
  ])(
    '%s → 401 genérico auditado aunque la contraseña sea correcta',
    async (_, extra, motivo) => {
      const { prisma, passwords, auditoria, servicio } = montar();
      prisma.usuario.findUnique.mockResolvedValue(usuarioBase(extra));
      passwords.verificar.mockResolvedValue(true);
      await expect(servicio.login(dto, ctx)).rejects.toMatchObject({
        status: 401,
      });
      expect(auditoria.registrar).toHaveBeenCalledWith(
        expect.objectContaining({
          accion: 'LOGIN_FALLIDO',
          cambio: { motivo },
        }),
      );
    },
  );

  it('cuenta bloqueada rechaza aunque la contraseña sea correcta y no suma intentos', async () => {
    const { prisma, passwords, servicio } = montar();
    prisma.usuario.findUnique.mockResolvedValue(
      usuarioBase({ bloqueadoHasta: new Date(Date.now() + 60_000) }),
    );
    passwords.verificar.mockResolvedValue(true);
    await expect(servicio.login(dto, ctx)).rejects.toMatchObject({
      status: 401,
    });
    expect(prisma.usuario.update).not.toHaveBeenCalled();
  });

  it('el quinto fallo bloquea 15 min y audita CUENTA_BLOQUEADA', async () => {
    const { prisma, passwords, auditoria, servicio } = montar();
    prisma.usuario.findUnique.mockResolvedValue(usuarioBase());
    passwords.verificar.mockResolvedValue(false);
    prisma.usuario.update
      .mockResolvedValueOnce({ intentosFallidos: 5 })
      .mockResolvedValue({});
    await expect(servicio.login(dto, ctx)).rejects.toMatchObject({
      status: 401,
    });
    const bloqueo = argLlamada<{
      data: { intentosFallidos: number; bloqueadoHasta: Date };
    }>(prisma.usuario.update, 1).data;
    expect(bloqueo.intentosFallidos).toBe(0);
    expect(bloqueo.bloqueadoHasta.getTime()).toBeGreaterThan(
      Date.now() + 14 * 60_000,
    );
    expect(auditoria.registrar).toHaveBeenCalledWith(
      expect.objectContaining({ accion: 'CUENTA_BLOQUEADA' }),
    );
  });

  it('el cuarto fallo no bloquea', async () => {
    const { prisma, passwords, auditoria, servicio } = montar();
    prisma.usuario.findUnique.mockResolvedValue(usuarioBase());
    passwords.verificar.mockResolvedValue(false);
    prisma.usuario.update.mockResolvedValue({ intentosFallidos: 4 });
    await expect(servicio.login(dto, ctx)).rejects.toMatchObject({
      status: 401,
    });
    expect(prisma.usuario.update).toHaveBeenCalledTimes(1);
    expect(auditoria.registrar).not.toHaveBeenCalledWith(
      expect.objectContaining({ accion: 'CUENTA_BLOQUEADA' }),
    );
  });

  it('credenciales válidas emiten mfaToken sin reiniciar el contador', async () => {
    const { prisma, passwords, servicio } = montar();
    prisma.usuario.findUnique.mockResolvedValue(
      usuarioBase({ mfaActivo: false }),
    );
    passwords.verificar.mockResolvedValue(true);
    await expect(servicio.login(dto, ctx)).resolves.toEqual({
      mfaToken: 'mfa-token',
      siguientePaso: 'CONFIGURAR',
    });
    expect(prisma.usuario.update).not.toHaveBeenCalled();
  });
});

describe('AuthService.verificarMfa (AU-08, AU-09)', () => {
  const secreto = new Secret({ size: 20 });
  const usuario = usuarioBase({
    mfaSecretoCifrado: cifrarSecreto(CLAVE, 'usu-1', secreto.base32),
  });
  const codigoActual = () =>
    new TOTP({
      secret: secreto,
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
    }).generate();

  function listo() {
    const m = montar();
    m.jwt.verifyAsync.mockResolvedValue({
      sub: 'usu-1',
      etapa: 'VERIFICAR',
      cliente: 'WEB',
      dispositivoId: 'dev',
    });
    m.prisma.usuario.findUnique.mockResolvedValue(usuario);
    m.prisma.usuario.update.mockResolvedValue({ intentosFallidos: 1 });
    return m;
  }

  it('un código TOTP válido crea la sesión y reinicia el contador', async () => {
    const { prisma, sesiones, servicio } = listo();
    prisma.usuario.updateMany.mockResolvedValue({ count: 1 });
    const r = await servicio.verificarMfa(
      { mfaToken: 't', codigo: codigoActual() },
      ctx,
    );
    expect(r.accessToken).toBe('a');
    expect(sesiones.crear).toHaveBeenCalled();
    expect(prisma.usuario.update).toHaveBeenCalledWith({
      where: { id: 'usu-1' },
      data: { intentosFallidos: 0, bloqueadoHasta: null },
    });
  });

  it('el mismo código no se reutiliza (mfaUltimoPaso)', async () => {
    const { prisma, servicio } = listo();
    prisma.usuario.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    const codigo = codigoActual();
    await servicio.verificarMfa({ mfaToken: 't', codigo }, ctx);
    await expect(
      servicio.verificarMfa({ mfaToken: 't', codigo }, ctx),
    ).rejects.toMatchObject({ status: 401 });
    const filtro = argLlamada<{ where: { OR: unknown } }>(
      prisma.usuario.updateMany,
    ).where;
    expect(filtro.OR).toEqual([
      { mfaUltimoPaso: null },
      { mfaUltimoPaso: { lt: cualquierNumero() } },
    ]);
  });

  it('un código incorrecto cuenta para el bloqueo', async () => {
    const { prisma, servicio } = listo();
    const malo = codigoActual() === '000000' ? '111111' : '000000';
    await expect(
      servicio.verificarMfa({ mfaToken: 't', codigo: malo }, ctx),
    ).rejects.toMatchObject({ status: 401 });
    expect(prisma.usuario.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { intentosFallidos: { increment: 1 } },
      }),
    );
  });

  it('un código de recuperación vale una sola vez y se audita', async () => {
    const { prisma, auditoria, servicio } = listo();
    prisma.codigoRecuperacion.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    const dtoRec = { mfaToken: 't', codigoRecuperacion: 'abcd-efgh-jkmn-pqrs' };
    await servicio.verificarMfa(dtoRec, ctx);
    expect(auditoria.registrar).toHaveBeenCalledWith(
      expect.objectContaining({ accion: 'MFA_CODIGO_RECUPERACION_USADO' }),
    );
    await expect(servicio.verificarMfa(dtoRec, ctx)).rejects.toMatchObject({
      status: 401,
    });
  });

  it('exige exactamente un tipo de código', async () => {
    const { servicio } = listo();
    await expect(
      servicio.verificarMfa({ mfaToken: 't' }, ctx),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      servicio.verificarMfa(
        { mfaToken: 't', codigo: '123456', codigoRecuperacion: 'x' },
        ctx,
      ),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('si el secreto no se puede descifrar rechaza (fail secure)', async () => {
    const m = listo();
    m.prisma.usuario.findUnique.mockResolvedValue(
      usuarioBase({ mfaSecretoCifrado: 'v1.basura.basura.basura' }),
    );
    await expect(
      m.servicio.verificarMfa({ mfaToken: 't', codigo: '123456' }, ctx),
    ).rejects.toMatchObject({ status: 401 });
    expect(m.sesiones.crear).not.toHaveBeenCalled();
  });

  it('un mfaToken de etapa CONFIGURAR no sirve para verificar', async () => {
    const m = listo();
    m.jwt.verifyAsync.mockResolvedValue({
      sub: 'usu-1',
      etapa: 'CONFIGURAR',
      cliente: 'WEB',
      dispositivoId: 'dev',
    });
    await expect(
      m.servicio.verificarMfa({ mfaToken: 't', codigo: '123456' }, ctx),
    ).rejects.toMatchObject({ status: 401 });
  });
});
