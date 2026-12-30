import { HttpException, Logger } from '@nestjs/common';
import { argLlamada, contiene } from '../../../test/helpers/llamadas';
import { sha256Hex } from './cripto';
import {
  MAX_SOLICITUDES_HORA,
  MINUTOS_ENLACE,
  RecuperacionPasswordService,
} from './recuperacion-password.service';

const AHORA = new Date('2026-12-30T12:00:00.000Z');
const ctx = { ip: '10.0.0.9', userAgent: 'ua' };

function usuarioBase(extra: Record<string, unknown> = {}) {
  return {
    id: 'usu-1',
    clinicaId: 'cli-1',
    nombre: 'Dra. Ana López',
    correo: 'ana@clinica.gt',
    passwordHash: 'hash-actual',
    rol: 'DOCTOR',
    borradoEn: null,
    bloqueadoHasta: new Date(AHORA.getTime() + 600_000),
    intentosFallidos: 3,
    debeCambiarPassword: false,
    ...extra,
  };
}

function montar() {
  const prisma = {
    usuario: {
      findUnique: jest.fn().mockResolvedValue(null),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    restablecimientoPassword: {
      count: jest.fn().mockResolvedValue(0),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      create: jest.fn().mockResolvedValue({ id: 'rp-1' }),
      findUnique: jest.fn().mockResolvedValue(null),
      findFirst: jest.fn().mockResolvedValue(null),
    },
    $executeRaw: jest.fn().mockResolvedValue(1),
    $transaction: jest.fn(),
  };
  prisma.$transaction.mockImplementation((fn: (tx: unknown) => unknown) =>
    fn(prisma),
  );
  const config = {
    getOrThrow: (k: string) =>
      ({
        URL_WEB: 'https://dentapp.estratok11.com',
        RESTABLECIMIENTO_MAX_POR_HORA: 30,
      })[k],
  };
  const passwords = {
    verificar: jest.fn().mockResolvedValue(false),
    hash: jest.fn().mockResolvedValue('hash-nuevo'),
  };
  const sesiones = { revocarDeUsuario: jest.fn().mockResolvedValue(undefined) };
  const auditoria = { registrar: jest.fn().mockResolvedValue(undefined) };
  const correo = { enviar: jest.fn().mockResolvedValue(true) };
  const servicio = new RecuperacionPasswordService(
    prisma as never,
    config as never,
    passwords as never,
    sesiones as never,
    auditoria as never,
    correo as never,
  );
  return { prisma, passwords, sesiones, auditoria, correo, servicio };
}

/** Lanza la solicitud y espera el trabajo en segundo plano. */
async function olvido(m: ReturnType<typeof montar>, correo = 'ana@clinica.gt') {
  m.servicio.solicitar(correo, ctx);
  await m.servicio.esperarPendientes();
}

const tokenDelCorreo = (m: ReturnType<typeof montar>) => {
  const { texto } = argLlamada<{ texto: string }>(m.correo.enviar);
  return /#t=([A-Za-z0-9_-]+)/.exec(texto)![1];
};

beforeEach(() =>
  jest.useFakeTimers({ now: AHORA, doNotFake: ['setImmediate', 'nextTick'] }),
);
afterEach(() => jest.useRealTimers());

describe('RecuperacionPasswordService.solicitar (sin enumeración)', () => {
  it('solicitar no espera al trabajo: devuelve antes de consultar (mismo tiempo exista o no)', () => {
    const m = montar();
    expect(m.servicio.solicitar('ana@clinica.gt', ctx)).toBeUndefined();
    return m.servicio.esperarPendientes();
  });

  it('correo inexistente: no crea token, no envía ni audita', async () => {
    const m = montar();
    await olvido(m, 'nadie@clinica.gt');
    expect(m.prisma.restablecimientoPassword.create).not.toHaveBeenCalled();
    expect(m.correo.enviar).not.toHaveBeenCalled();
    expect(m.auditoria.registrar).not.toHaveBeenCalled();
  });

  it.each([
    ['desactivado', { borradoEn: new Date() }],
    ['paciente', { rol: 'PACIENTE' }],
    ['admin técnico (no inicia sesión)', { rol: 'ADMIN_TECNICO' }],
  ])(
    'usuario %s: no crea token ni envía, y lo audita como NO_APLICA',
    async (_n, extra) => {
      const m = montar();
      m.prisma.usuario.findUnique.mockResolvedValue(usuarioBase(extra));
      await olvido(m);
      expect(m.prisma.restablecimientoPassword.create).not.toHaveBeenCalled();
      expect(m.correo.enviar).not.toHaveBeenCalled();
      expect(argLlamada(m.auditoria.registrar)).toMatchObject({
        accion: 'PASSWORD_OLVIDO_SOLICITADO',
        cambio: { resultado: 'NO_APLICA' },
      });
    },
  );

  it('personal activo sin enlace vigente: guarda solo el hash, vence a los 30 min y envía el enlace con fragmento', async () => {
    const m = montar();
    m.prisma.usuario.findUnique.mockResolvedValue(usuarioBase());
    await olvido(m);
    expect(m.prisma.restablecimientoPassword.findFirst).toHaveBeenCalledWith(
      contiene({
        where: {
          usuarioId: 'usu-1',
          usadoEn: null,
          borradoEn: null,
          expiraEn: { gt: AHORA },
        },
      }),
    );
    const token = tokenDelCorreo(m);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const { data } = argLlamada<{ data: Record<string, unknown> }>(
      m.prisma.restablecimientoPassword.create,
    );
    expect(data).toEqual({
      clinicaId: 'cli-1',
      usuarioId: 'usu-1',
      tokenHash: sha256Hex(token),
      expiraEn: new Date(AHORA.getTime() + MINUTOS_ENLACE * 60_000),
    });
    const enviado = argLlamada<{ para: string; texto: string; html: string }>(
      m.correo.enviar,
    );
    expect(enviado.para).toBe('ana@clinica.gt');
    expect(enviado.texto).toContain(
      `https://dentapp.estratok11.com/restablecer-password#t=${token}`,
    );
    // Sin datos del usuario en el correo.
    expect(enviado.html).not.toContain('Ana');
    const evento = argLlamada<Record<string, unknown>>(m.auditoria.registrar);
    expect(evento).toMatchObject({
      accion: 'PASSWORD_OLVIDO_SOLICITADO',
      usuarioId: 'usu-1',
      cambio: { resultado: 'ENVIADO' },
    });
    expect(JSON.stringify(evento)).not.toContain(token);
    // El cliente que lo pide no se conoce: no se registra uno inventado.
    expect(evento.cliente).toBeNull();
  });

  it('con un enlace vigente no lo anula ni crea ni envía otro (un tercero no puede invalidar el de la víctima)', async () => {
    const m = montar();
    m.prisma.usuario.findUnique.mockResolvedValue(usuarioBase());
    m.prisma.restablecimientoPassword.findFirst.mockResolvedValue({
      id: 'rp-vigente',
    });
    await olvido(m);
    expect(m.prisma.restablecimientoPassword.updateMany).not.toHaveBeenCalled();
    expect(m.prisma.restablecimientoPassword.create).not.toHaveBeenCalled();
    expect(m.correo.enviar).not.toHaveBeenCalled();
    expect(argLlamada(m.auditoria.registrar)).toMatchObject({
      cambio: { resultado: 'VIGENTE' },
    });
  });

  it('tope global por hora (RESTABLECIMIENTO_MAX_POR_HORA): no crea ni envía y avisa en el log sin datos personales', async () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    const m = montar();
    m.prisma.usuario.findUnique.mockResolvedValue(usuarioBase());
    // 1.ª cuenta: las del usuario (0); 2.ª: todas las de la última hora (= tope).
    m.prisma.restablecimientoPassword.count
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(30);
    await olvido(m);
    expect(m.prisma.restablecimientoPassword.count).toHaveBeenLastCalledWith({
      where: { creadoEn: { gte: new Date(AHORA.getTime() - 3_600_000) } },
    });
    expect(m.prisma.restablecimientoPassword.create).not.toHaveBeenCalled();
    expect(m.correo.enviar).not.toHaveBeenCalled();
    expect(argLlamada(m.auditoria.registrar)).toMatchObject({
      cambio: { resultado: 'LIMITE_GLOBAL' },
    });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('ana@clinica.gt');
    warn.mockRestore();
  });

  it('por debajo del tope global sí crea y envía', async () => {
    const m = montar();
    m.prisma.usuario.findUnique.mockResolvedValue(usuarioBase());
    m.prisma.restablecimientoPassword.count
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(29);
    await olvido(m);
    expect(m.prisma.restablecimientoPassword.create).toHaveBeenCalled();
    expect(m.correo.enviar).toHaveBeenCalled();
  });

  it(`límite por correo: con ${MAX_SOLICITUDES_HORA} solicitudes en la última hora no crea otra ni envía`, async () => {
    const m = montar();
    m.prisma.usuario.findUnique.mockResolvedValue(usuarioBase());
    m.prisma.restablecimientoPassword.count.mockResolvedValue(
      MAX_SOLICITUDES_HORA,
    );
    await olvido(m);
    expect(m.prisma.restablecimientoPassword.count).toHaveBeenCalledWith({
      where: {
        usuarioId: 'usu-1',
        creadoEn: { gte: new Date(AHORA.getTime() - 3_600_000) },
      },
    });
    expect(m.prisma.restablecimientoPassword.create).not.toHaveBeenCalled();
    expect(m.correo.enviar).not.toHaveBeenCalled();
    expect(argLlamada(m.auditoria.registrar)).toMatchObject({
      cambio: { resultado: 'LIMITE' },
    });
  });

  it('serializa todas las solicitudes (candado asesor antes de mirar el vigente y contar)', async () => {
    const m = montar();
    m.prisma.usuario.findUnique.mockResolvedValue(usuarioBase());
    await olvido(m);
    expect(m.prisma.$executeRaw).toHaveBeenCalled();
    const ordenCandado = m.prisma.$executeRaw.mock.invocationCallOrder[0];
    const ordenVigente =
      m.prisma.restablecimientoPassword.findFirst.mock.invocationCallOrder[0];
    expect(ordenCandado).toBeLessThan(ordenVigente);
  });

  it('sin correo configurado: el token se crea igual, no lanza y se audita NO_ENVIADO', async () => {
    const m = montar();
    m.prisma.usuario.findUnique.mockResolvedValue(usuarioBase());
    m.correo.enviar.mockResolvedValue(false);
    await olvido(m);
    expect(argLlamada(m.auditoria.registrar)).toMatchObject({
      cambio: { resultado: 'NO_ENVIADO' },
    });
  });

  it('un fallo interno no se propaga (la respuesta ya fue 202)', async () => {
    const m = montar();
    m.prisma.usuario.findUnique.mockRejectedValue(new Error('BD caída'));
    await expect(olvido(m)).resolves.toBeUndefined();
  });
});

describe('RecuperacionPasswordService.restablecer', () => {
  const TOKEN = 'c'.repeat(43);
  const NUEVA = 'tortuga-violeta-montaña-27';

  function conToken(extra: Record<string, unknown> = {}, usuario = {}) {
    const m = montar();
    m.prisma.restablecimientoPassword.findUnique.mockResolvedValue({
      id: 'rp-1',
      usuarioId: 'usu-1',
      clinicaId: 'cli-1',
      usadoEn: null,
      borradoEn: null,
      expiraEn: new Date(AHORA.getTime() + 60_000),
      usuario: usuarioBase(usuario),
      ...extra,
    });
    m.prisma.restablecimientoPassword.updateMany.mockResolvedValue({
      count: 1,
    });
    return m;
  }

  const error = async (p: Promise<unknown>) =>
    (await p.catch((e: unknown) => e)) as HttpException;

  it('token válido: cambia la contraseña, desbloquea, consume el token, cierra todas las sesiones y revoca dispositivos', async () => {
    const m = conToken();
    await m.servicio.restablecer(TOKEN, NUEVA, ctx);
    expect(m.prisma.restablecimientoPassword.findUnique).toHaveBeenCalledWith(
      contiene({ where: { tokenHash: sha256Hex(TOKEN) } }),
    );
    // Consumo atómico y condicionado (un solo uso).
    expect(m.prisma.restablecimientoPassword.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'rp-1',
        usadoEn: null,
        borradoEn: null,
        expiraEn: { gt: AHORA },
      },
      data: { usadoEn: AHORA },
    });
    expect(m.prisma.usuario.updateMany).toHaveBeenCalledWith({
      where: { id: 'usu-1', clinicaId: 'cli-1', borradoEn: null },
      data: {
        passwordHash: 'hash-nuevo',
        debeCambiarPassword: false,
        passwordTemporalExpiraEn: null,
        intentosFallidos: 0,
        bloqueadoHasta: null,
      },
    });
    // Todas las sesiones (sin excepción) con un motivo que también revoca los dispositivos.
    expect(m.sesiones.revocarDeUsuario).toHaveBeenCalledWith(
      'cli-1',
      'usu-1',
      'RESTABLECIMIENTO',
      undefined,
      m.prisma,
    );
    expect(argLlamada(m.auditoria.registrar)).toMatchObject({
      accion: 'PASSWORD_RESTABLECIDO',
      usuarioId: 'usu-1',
    });
  });

  it('no toca el MFA (el siguiente login lo pide)', async () => {
    const m = conToken();
    await m.servicio.restablecer(TOKEN, NUEVA, ctx);
    const { data } = argLlamada<{ data: Record<string, unknown> }>(
      m.prisma.usuario.updateMany,
    );
    expect(Object.keys(data)).not.toEqual(
      expect.arrayContaining(['mfaActivo']),
    );
    expect(data).not.toHaveProperty('mfaSecretoCifrado');
  });

  it.each([
    ['inexistente', null],
    ['usado', { usadoEn: new Date() }],
    ['invalidado por otra solicitud', { borradoEn: new Date() }],
    ['vencido', { expiraEn: new Date(AHORA.getTime() - 1) }],
  ])('token %s: mismo 400 ENLACE_INVALIDO y nada cambia', async (_n, extra) => {
    const m = conToken(extra ?? {});
    if (extra === null)
      m.prisma.restablecimientoPassword.findUnique.mockResolvedValue(null);
    const e = await error(m.servicio.restablecer(TOKEN, NUEVA, ctx));
    expect(e.getStatus()).toBe(400);
    expect(e.getResponse()).toMatchObject({ codigo: 'ENLACE_INVALIDO' });
    expect(m.prisma.usuario.updateMany).not.toHaveBeenCalled();
    expect(m.sesiones.revocarDeUsuario).not.toHaveBeenCalled();
  });

  it.each([
    ['desactivado', { borradoEn: new Date() }],
    ['paciente', { rol: 'PACIENTE' }],
  ])('usuario %s: mismo error genérico', async (_n, usuario) => {
    const m = conToken({}, usuario);
    const e = await error(m.servicio.restablecer(TOKEN, NUEVA, ctx));
    expect(e.getResponse()).toMatchObject({ codigo: 'ENLACE_INVALIDO' });
  });

  it('token mal formado: error genérico sin consultar la BD', async () => {
    const m = conToken();
    const e = await error(m.servicio.restablecer('no-es-un-token', NUEVA, ctx));
    expect(e.getResponse()).toMatchObject({ codigo: 'ENLACE_INVALIDO' });
    expect(m.prisma.restablecimientoPassword.findUnique).not.toHaveBeenCalled();
  });

  it('dos usos simultáneos: el que pierde el consumo condicionado recibe el error genérico', async () => {
    const m = conToken();
    m.prisma.restablecimientoPassword.updateMany.mockResolvedValue({
      count: 0,
    });
    const e = await error(m.servicio.restablecer(TOKEN, NUEVA, ctx));
    expect(e.getResponse()).toMatchObject({ codigo: 'ENLACE_INVALIDO' });
    expect(m.prisma.usuario.updateMany).not.toHaveBeenCalled();
  });

  it('aplica la política de contraseñas y no consume el token si falla', async () => {
    const m = conToken();
    const e = await error(m.servicio.restablecer(TOKEN, 'corta', ctx));
    expect(e.getStatus()).toBe(400);
    expect(e.getResponse()).toMatchObject({ codigo: 'PASSWORD_DEBIL' });
    const e2 = await error(
      m.servicio.restablecer(TOKEN, 'ana-lopez-consultorio', ctx),
    );
    expect(e2.getResponse()).toMatchObject({ codigo: 'PASSWORD_DEBIL' });
    expect(m.prisma.restablecimientoPassword.updateMany).not.toHaveBeenCalled();
  });

  it('la nueva igual a la actual: 400 PASSWORD_IGUAL sin consumir el token', async () => {
    const m = conToken();
    m.passwords.verificar.mockResolvedValue(true);
    const e = await error(m.servicio.restablecer(TOKEN, NUEVA, ctx));
    expect(e.getResponse()).toMatchObject({ codigo: 'PASSWORD_IGUAL' });
    expect(m.prisma.restablecimientoPassword.updateMany).not.toHaveBeenCalled();
  });
});
