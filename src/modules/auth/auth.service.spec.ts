import { HttpException } from '@nestjs/common';
import {
  argLlamada,
  cualquierNumero,
  contiene,
} from '../../../test/helpers/llamadas';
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
    passwordTemporalExpiraEn: null as Date | null,
    ...extra,
  };
}

function montar() {
  const prisma = {
    usuario: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      update: jest.fn().mockResolvedValue({ intentosFallidos: 1 }),
      updateMany: jest.fn(),
    },
    codigoRecuperacion: { updateMany: jest.fn() },
    sesion: { findUnique: jest.fn() },
    $transaction: jest.fn(),
  };
  prisma.$transaction.mockImplementation((fn: (tx: unknown) => unknown) =>
    fn(prisma),
  );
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
  const dispositivos = {
    usar: jest.fn().mockResolvedValue(false),
    crear: jest.fn().mockResolvedValue({
      token: 'tok-confianza',
      expiraEn: new Date('2027-03-30T12:00:00.000Z'),
    }),
  };
  const config = { getOrThrow: (k: string) => CONFIG[k] };
  const servicio = new AuthService(
    prisma as never,
    config as never,
    jwt as never,
    passwords as never,
    sesiones as never,
    auditoria as never,
    dispositivos as never,
  );
  return {
    prisma,
    jwt,
    passwords,
    sesiones,
    auditoria,
    dispositivos,
    servicio,
  };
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

describe('AuthService: contraseña temporal vencida (S-M1)', () => {
  it('pasado el plazo responde 401 genérico y audita PASSWORD_TEMPORAL_VENCIDA', async () => {
    const { prisma, passwords, auditoria, servicio } = montar();
    prisma.usuario.findUnique.mockResolvedValue(
      usuarioBase({
        debeCambiarPassword: true,
        passwordTemporalExpiraEn: new Date(Date.now() - 1000),
      }),
    );
    passwords.verificar.mockResolvedValue(true);
    await expect(servicio.login(dto, ctx)).rejects.toMatchObject({
      status: 401,
    });
    expect(auditoria.registrar).toHaveBeenCalledWith(
      contiene({
        accion: 'LOGIN_FALLIDO',
        cambio: { motivo: 'PASSWORD_TEMPORAL_VENCIDA' },
      }),
    );
  });

  it('dentro del plazo permite continuar', async () => {
    const { prisma, passwords, servicio } = montar();
    prisma.usuario.findUnique.mockResolvedValue(
      usuarioBase({
        debeCambiarPassword: true,
        passwordTemporalExpiraEn: new Date(Date.now() + 3_600_000),
      }),
    );
    passwords.verificar.mockResolvedValue(true);
    await expect(servicio.login(dto, ctx)).resolves.toMatchObject({
      mfaToken: 'mfa-token',
    });
  });

  it('una contraseña ya cambiada no caduca aunque quede fecha antigua', async () => {
    const { prisma, passwords, servicio } = montar();
    prisma.usuario.findUnique.mockResolvedValue(
      usuarioBase({
        debeCambiarPassword: false,
        passwordTemporalExpiraEn: new Date(Date.now() - 1000),
      }),
    );
    passwords.verificar.mockResolvedValue(true);
    await expect(servicio.login(dto, ctx)).resolves.toBeDefined();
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
      where: { id: 'usu-1', clinicaId: 'cli-1' },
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

describe('AuthService: auditoría del segundo factor y del cambio de contraseña (AU-30)', () => {
  const secreto = new Secret({ size: 20 });
  const usuario = usuarioBase({
    mfaSecretoCifrado: cifrarSecreto(CLAVE, 'usu-1', secreto.base32),
  });

  function listo(etapa: 'VERIFICAR' | 'CONFIGURAR', u = usuario) {
    const m = montar();
    m.jwt.verifyAsync.mockResolvedValue({
      sub: 'usu-1',
      etapa,
      cliente: 'WEB',
      dispositivoId: 'dev',
    });
    m.prisma.usuario.findUnique.mockResolvedValue(u);
    m.prisma.usuario.update.mockResolvedValue({ intentosFallidos: 1 });
    return m;
  }

  it('un TOTP incorrecto audita LOGIN_FALLIDO con MFA_INVALIDO', async () => {
    const m = listo('VERIFICAR');
    await expect(
      m.servicio.verificarMfa({ mfaToken: 't', codigo: '000000' }, ctx),
    ).rejects.toMatchObject({ status: 401 });
    expect(m.auditoria.registrar).toHaveBeenCalledWith(
      contiene({
        accion: 'LOGIN_FALLIDO',
        cambio: { motivo: 'MFA_INVALIDO' },
      }),
    );
  });

  it('un código de recuperación inválido audita CODIGO_RECUPERACION_INVALIDO', async () => {
    const m = listo('VERIFICAR');
    m.prisma.codigoRecuperacion.updateMany.mockResolvedValue({ count: 0 });
    await expect(
      m.servicio.verificarMfa(
        { mfaToken: 't', codigoRecuperacion: 'AAAA-BBBB-CCCC-DDDD' },
        ctx,
      ),
    ).rejects.toMatchObject({ status: 401 });
    expect(m.auditoria.registrar).toHaveBeenCalledWith(
      contiene({
        accion: 'LOGIN_FALLIDO',
        cambio: { motivo: 'CODIGO_RECUPERACION_INVALIDO' },
      }),
    );
  });

  it('activarMfa rechaza si el MFA ya está activo (no se sobrescribe el secreto)', async () => {
    const m = listo('CONFIGURAR', { ...usuario, mfaActivo: true });
    await expect(
      m.servicio.activarMfa('t', '123456', {}),
    ).rejects.toMatchObject({ status: 401 });
    expect(m.sesiones.crear).not.toHaveBeenCalled();
  });

  it('la contraseña actual incorrecta audita PASSWORD_CAMBIO_FALLIDO con el cliente de la sesión', async () => {
    const m = montar();
    m.prisma.usuario.findFirst.mockResolvedValue(usuario);
    m.passwords.verificar.mockResolvedValue(false);
    const actor = {
      id: 'usu-1',
      clinicaId: 'cli-1',
      rol: 'DOCTOR',
      sesionId: 's',
      cliente: 'MOVIL',
      debeCambiarPassword: false,
    } as never;
    await expect(
      m.servicio.cambiarPassword(actor, { actual: 'x', nueva: 'y' }, {}),
    ).rejects.toMatchObject({ status: 401 });
    expect(m.auditoria.registrar).toHaveBeenCalledWith(
      contiene({ accion: 'PASSWORD_CAMBIO_FALLIDO', cliente: 'MOVIL' }),
    );
  });
});

describe('AuthService: mfaToken vencido o inválido', () => {
  it.each([
    ['firma o caducidad inválidas', () => Promise.reject(new Error('expired'))],
    [
      'etapa equivocada',
      () =>
        Promise.resolve({
          sub: 'usu-1',
          etapa: 'CONFIGURAR',
          cliente: 'WEB',
          dispositivoId: 'd',
        }),
    ],
  ])(
    '%s → 401 MFA_TOKEN_INVALIDO (distinto de CODIGO_INVALIDO)',
    async (_, verificar) => {
      const m = montar();
      m.jwt.verifyAsync.mockImplementation(verificar);
      const e = (await m.servicio
        .verificarMfa({ mfaToken: 't', codigo: '123456' }, ctx)
        .catch((x: unknown) => x)) as HttpException;
      expect(e.getStatus()).toBe(401);
      expect((e.getResponse() as { codigo: string }).codigo).toBe(
        'MFA_TOKEN_INVALIDO',
      );
      await expect(m.servicio.configurarMfa('t')).rejects.toMatchObject({
        status: 401,
      });
    },
  );
});

describe('AuthService: dispositivo de confianza (MFA solo la 1.ª vez y cada 90 días)', () => {
  const TOKEN = 'b'.repeat(43);
  const conToken = { ...dto, dispositivoConfianza: TOKEN };

  function conPassword(extra: Record<string, unknown> = {}) {
    const m = montar();
    m.prisma.usuario.findUnique.mockResolvedValue(
      usuarioBase({ mfaSecretoCifrado: 'cifrado', ...extra }),
    );
    m.passwords.verificar.mockResolvedValue(true);
    return m;
  }

  it('login con token válido del mismo usuario, cliente y dispositivo salta el MFA y emite la sesión', async () => {
    const { dispositivos, sesiones, prisma, jwt, servicio } = conPassword();
    dispositivos.usar.mockResolvedValue(true);
    const r = await servicio.login(conToken, ctx);
    expect(dispositivos.usar).toHaveBeenCalledWith(
      TOKEN,
      { usuarioId: 'usu-1', cliente: 'WEB', dispositivoId: 'dev' },
      ctx,
    );
    expect(r).toMatchObject({
      siguientePaso: 'COMPLETADO',
      resultado: { accessToken: 'a', refreshToken: 'rt' },
    });
    expect(jwt.signAsync).not.toHaveBeenCalled();
    expect(sesiones.crear).toHaveBeenCalledWith(
      contiene({ usuarioId: 'usu-1', cliente: 'WEB', dispositivoId: 'dev' }),
      prisma,
    );
    // Igual que un MFA correcto: reinicia el contador de fallos.
    expect(prisma.usuario.update).toHaveBeenCalledWith({
      where: { id: 'usu-1', clinicaId: 'cli-1' },
      data: { intentosFallidos: 0, bloqueadoHasta: null },
    });
    // No se emite otro token: la vigencia de 90 días es fija.
    expect(dispositivos.crear).not.toHaveBeenCalled();
  });

  it('token inválido (otro usuario, cliente, revocado o vencido): flujo MFA normal, mismo cuerpo que sin token', async () => {
    const { dispositivos, servicio } = conPassword();
    dispositivos.usar.mockResolvedValue(false);
    await expect(servicio.login(conToken, ctx)).resolves.toEqual({
      mfaToken: 'mfa-token',
      siguientePaso: 'VERIFICAR',
    });
  });

  it('sin token no consulta los dispositivos', async () => {
    const { dispositivos, servicio } = conPassword();
    await servicio.login(dto, ctx);
    expect(dispositivos.usar).not.toHaveBeenCalled();
  });

  it('el primer ingreso (CONFIGURAR MFA) no se salta aunque llegue un token', async () => {
    const { dispositivos, servicio } = conPassword({
      mfaActivo: false,
      mfaSecretoCifrado: null,
    });
    dispositivos.usar.mockResolvedValue(true);
    await expect(servicio.login(conToken, ctx)).resolves.toEqual({
      mfaToken: 'mfa-token',
      siguientePaso: 'CONFIGURAR',
    });
    expect(dispositivos.usar).not.toHaveBeenCalled();
  });

  it('con contraseña temporal pendiente de cambio no se salta el MFA', async () => {
    const { dispositivos, servicio } = conPassword({
      debeCambiarPassword: true,
      passwordTemporalExpiraEn: new Date(Date.now() + 3_600_000),
    });
    dispositivos.usar.mockResolvedValue(true);
    await expect(servicio.login(conToken, ctx)).resolves.toMatchObject({
      siguientePaso: 'VERIFICAR',
    });
    expect(dispositivos.usar).not.toHaveBeenCalled();
  });

  it('contraseña incorrecta con token válido: 401 sin mirar el token', async () => {
    const { dispositivos, passwords, servicio } = conPassword();
    passwords.verificar.mockResolvedValue(false);
    dispositivos.usar.mockResolvedValue(true);
    await expect(servicio.login(conToken, ctx)).rejects.toMatchObject({
      status: 401,
    });
    expect(dispositivos.usar).not.toHaveBeenCalled();
  });

  describe('emisión tras el MFA', () => {
    const secreto = new Secret({ size: 20 });
    const codigo = () =>
      new TOTP({
        secret: secreto,
        algorithm: 'SHA1',
        digits: 6,
        period: 30,
      }).generate();

    function listo(extra: Record<string, unknown> = {}) {
      const m = montar();
      m.jwt.verifyAsync.mockResolvedValue({
        sub: 'usu-1',
        etapa: 'VERIFICAR',
        cliente: 'MOVIL',
        dispositivoId: 'dev',
      });
      m.prisma.usuario.findUnique.mockResolvedValue(
        usuarioBase({
          mfaSecretoCifrado: cifrarSecreto(CLAVE, 'usu-1', secreto.base32),
          ...extra,
        }),
      );
      m.prisma.usuario.updateMany.mockResolvedValue({ count: 1 });
      return m;
    }

    it('verificarMfa correcto emite el token del mismo cliente y dispositivo (por defecto recordar = true)', async () => {
      const { dispositivos, prisma, servicio } = listo();
      const r = await servicio.verificarMfa(
        { mfaToken: 't', codigo: codigo() },
        ctx,
      );
      expect(dispositivos.crear).toHaveBeenCalledWith(
        contiene({
          usuarioId: 'usu-1',
          clinicaId: 'cli-1',
          cliente: 'MOVIL',
          dispositivoId: 'dev',
        }),
        prisma,
      );
      expect(r.dispositivoConfianza).toEqual({
        token: 'tok-confianza',
        expiraEn: new Date('2027-03-30T12:00:00.000Z'),
      });
    });

    it('verificarMfa con recordarDispositivo = false no emite token (equipo compartido)', async () => {
      const { dispositivos, servicio } = listo();
      const r = await servicio.verificarMfa(
        { mfaToken: 't', codigo: codigo(), recordarDispositivo: false },
        ctx,
      );
      expect(dispositivos.crear).not.toHaveBeenCalled();
      expect(r.dispositivoConfianza).toBeUndefined();
      expect(r.accessToken).toBe('a');
    });

    it('con un código de recuperación también emite el token', async () => {
      const { dispositivos, prisma, servicio } = listo();
      prisma.codigoRecuperacion.updateMany.mockResolvedValue({ count: 1 });
      await servicio.verificarMfa(
        { mfaToken: 't', codigoRecuperacion: 'ABCD-EFGH-JKMN-PQRS' },
        ctx,
      );
      expect(dispositivos.crear).toHaveBeenCalled();
    });

    it('con contraseña temporal pendiente no emite token (el cambio de contraseña lo revocaría)', async () => {
      const { dispositivos, servicio } = listo({ debeCambiarPassword: true });
      const r = await servicio.verificarMfa(
        { mfaToken: 't', codigo: codigo() },
        ctx,
      );
      expect(dispositivos.crear).not.toHaveBeenCalled();
      expect(r.dispositivoConfianza).toBeUndefined();
    });

    it('un TOTP incorrecto no emite token', async () => {
      const { dispositivos, servicio } = listo();
      await expect(
        servicio.verificarMfa({ mfaToken: 't', codigo: '000000' }, ctx),
      ).rejects.toMatchObject({ status: 401 });
      expect(dispositivos.crear).not.toHaveBeenCalled();
    });

    function paraActivar(recordar?: boolean) {
      const m = montar();
      m.jwt.verifyAsync.mockResolvedValue({
        sub: 'usu-1',
        etapa: 'CONFIGURAR',
        cliente: 'WEB',
        dispositivoId: 'dev',
      });
      m.prisma.usuario.findUnique.mockResolvedValue(
        usuarioBase({
          mfaActivo: false,
          mfaSecretoCifrado: cifrarSecreto(CLAVE, 'usu-1', secreto.base32),
        }),
      );
      m.prisma.usuario.updateMany.mockResolvedValue({ count: 1 });
      Object.assign(m.prisma, {
        codigoRecuperacion: { updateMany: jest.fn(), createMany: jest.fn() },
      });
      return { ...m, recordar };
    }

    it('activarMfa correcto emite el token; con recordarDispositivo = false no', async () => {
      const a = paraActivar();
      const r1 = await a.servicio.activarMfa('t', codigo(), ctx);
      expect(a.dispositivos.crear).toHaveBeenCalled();
      expect(r1.resultado.dispositivoConfianza?.token).toBe('tok-confianza');

      const b = paraActivar(false);
      const r2 = await b.servicio.activarMfa('t', codigo(), ctx, false);
      expect(b.dispositivos.crear).not.toHaveBeenCalled();
      expect(r2.resultado.dispositivoConfianza).toBeUndefined();
    });
  });
});
