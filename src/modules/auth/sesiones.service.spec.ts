import { HttpException } from '@nestjs/common';
import { argLlamada, contiene } from '../../../test/helpers/llamadas';
import { SesionesService } from './sesiones.service';
import { sha256Hex } from './cripto';

const AHORA = new Date('2026-12-02T12:00:00.000Z');
const min = (n: number) => n * 60_000;
const hora = (n: number) => n * 3_600_000;
const dia = (n: number) => n * 86_400_000;
const hace = (ms: number) => new Date(AHORA.getTime() - ms);
const en = (ms: number) => new Date(AHORA.getTime() + ms);

const CONFIG: Record<string, number> = {
  JWT_ACCESS_TTL_S: 900,
  WEB_INACTIVIDAD_MIN: 30,
  WEB_SESION_MAX_H: 12,
  MOVIL_REFRESH_DIAS: 30,
  REFRESH_GRACIA_S: 30,
};

function montar(config: Record<string, number> = CONFIG) {
  const prisma = {
    refreshToken: {
      findUnique: jest.fn(),
      count: jest.fn().mockResolvedValue(0),
      updateMany: jest.fn(),
      create: jest.fn().mockResolvedValue({}),
    },
    sesion: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    dispositivoConfianza: {
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    $transaction: jest.fn(),
    $queryRaw: jest.fn().mockResolvedValue([]),
  };
  prisma.$transaction.mockImplementation((fn: (tx: unknown) => unknown) =>
    fn(prisma),
  );
  const auditoria = { registrar: jest.fn().mockResolvedValue(undefined) };
  const jwt = { signAsync: jest.fn().mockResolvedValue('jwt-firmado') };
  const configuracion = { getOrThrow: (k: string) => config[k] };
  const servicio = new SesionesService(
    prisma as never,
    configuracion as never,
    jwt as never,
    auditoria as never,
  );
  return { prisma, auditoria, jwt, servicio };
}

function sesionBase(extra: Record<string, unknown> = {}) {
  return {
    id: 'ses-1',
    clinicaId: 'cli-1',
    usuarioId: 'usu-1',
    cliente: 'WEB',
    revocadaEn: null,
    borradoEn: null,
    expiraEn: en(hora(6)),
    ultimaActividadEn: hace(min(1)),
    ip: null,
    usuario: {
      id: 'usu-1',
      clinicaId: 'cli-1',
      rol: 'DOCTOR',
      borradoEn: null,
      debeCambiarPassword: false,
    },
    ...extra,
  };
}

beforeEach(() => {
  jest.useFakeTimers({ now: AHORA });
});
afterEach(() => jest.useRealTimers());

describe('SesionesService.crear', () => {
  it('revoca las sesiones previas del mismo dispositivo y crea sesión + refresh', async () => {
    const { prisma, servicio } = montar();
    prisma.sesion.create.mockResolvedValue({
      id: 'ses-9',
      expiraEn: en(hora(12)),
    });
    const r = await servicio.crear({
      usuarioId: 'usu-1',
      clinicaId: 'cli-1',
      cliente: 'WEB',
      dispositivoId: 'dev-1',
      ip: '1.1.1.1',
      userAgent: 'x'.repeat(500),
    });
    expect(prisma.sesion.updateMany).toHaveBeenCalledWith({
      where: { usuarioId: 'usu-1', dispositivoId: 'dev-1', revocadaEn: null },
      data: contiene({
        motivoRevocacion: 'NUEVO_LOGIN_DISPOSITIVO',
      }),
    });
    const datos = argLlamada<{
      data: { expiraEn: Date; dispositivoNombre: string };
    }>(prisma.sesion.create).data;
    expect(datos.expiraEn).toEqual(en(hora(12))); // WEB: 12 h fijas
    expect(datos.dispositivoNombre).toHaveLength(200);
    const hashGuardado = argLlamada<{ data: { tokenHash: string } }>(
      prisma.refreshToken.create,
    ).data.tokenHash;
    expect(hashGuardado).toBe(sha256Hex(r.refreshToken));
    expect(r.refreshToken).not.toBe(hashGuardado);
  });

  it('MOVIL expira a los 30 días', async () => {
    const { prisma, servicio } = montar();
    prisma.sesion.create.mockResolvedValue({ id: 's', expiraEn: en(dia(30)) });
    await servicio.crear({
      usuarioId: 'u',
      clinicaId: 'c',
      cliente: 'MOVIL',
      dispositivoId: 'd',
    });
    expect(
      argLlamada<{ data: { expiraEn: Date } }>(prisma.sesion.create).data
        .expiraEn,
    ).toEqual(en(dia(30)));
  });
});

describe('SesionesService.rotar (AU-11, AU-12, AU-13)', () => {
  const token = 'token-original';
  const hash = sha256Hex(token);
  const registro = (
    extra: Record<string, unknown> = {},
    sesion = sesionBase(),
  ) => ({
    id: 'rt-1',
    sesionId: 'ses-1',
    clinicaId: 'cli-1',
    tokenHash: hash,
    usadoEn: null,
    borradoEn: null,
    sesion,
    ...extra,
  });
  const ctx = { ip: '9.9.9.9', userAgent: 'ua' };

  it('rota: marca el anterior como usado y emite uno nuevo distinto', async () => {
    const { prisma, servicio } = montar();
    prisma.refreshToken.findUnique.mockResolvedValue(registro());
    prisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });
    const r = await servicio.rotar(token, 'WEB', ctx);
    expect(prisma.refreshToken.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { tokenHash: hash } }),
    );
    expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { id: 'rt-1', usadoEn: null },
      data: { usadoEn: AHORA },
    });
    expect(r.refreshToken).not.toBe(token);
    expect(
      argLlamada<{ data: { tokenHash: string } }>(prisma.refreshToken.create)
        .data.tokenHash,
    ).toBe(sha256Hex(r.refreshToken));
    expect(r.sesion.id).toBe('ses-1');
  });

  it('token desconocido → 401 SESION_INVALIDA', async () => {
    const { prisma, servicio } = montar();
    prisma.refreshToken.findUnique.mockResolvedValue(null);
    await expect(servicio.rotar(token, 'WEB', ctx)).rejects.toMatchObject({
      status: 401,
    });
  });

  it('reutilización: revoca la sesión (REUTILIZACION), audita y responde 401', async () => {
    const { prisma, auditoria, servicio } = montar();
    prisma.refreshToken.findUnique.mockResolvedValue(
      registro({ usadoEn: hace(min(5)) }),
    );
    await expect(servicio.rotar(token, 'WEB', ctx)).rejects.toMatchObject({
      status: 401,
    });
    expect(prisma.sesion.updateMany).toHaveBeenCalledWith({
      where: { id: 'ses-1', revocadaEn: null },
      data: contiene({ motivoRevocacion: 'REUTILIZACION' }),
    });
    expect(auditoria.registrar).toHaveBeenCalledWith(
      expect.objectContaining({
        accion: 'REFRESH_REUTILIZADO',
        clinicaId: 'cli-1',
        usuarioId: 'usu-1',
        ip: '9.9.9.9',
        cambio: { sesionId: 'ses-1' },
      }),
    );
    expect(prisma.refreshToken.create).not.toHaveBeenCalled();
  });

  it('doble petición simultánea con gracia: la perdedora recibe 401 sin revocar la sesión', async () => {
    const { prisma, auditoria, servicio } = montar();
    prisma.refreshToken.findUnique.mockResolvedValue(registro());
    prisma.refreshToken.updateMany.mockResolvedValue({ count: 0 });
    await expect(servicio.rotar(token, 'WEB', ctx)).rejects.toMatchObject({
      status: 401,
    });
    expect(prisma.sesion.updateMany).not.toHaveBeenCalled();
    expect(auditoria.registrar).toHaveBeenCalledWith(
      contiene({ accion: 'REFRESH_CONCURRENTE' }),
    );
    expect(prisma.refreshToken.create).not.toHaveBeenCalled();
  });

  it('uso concurrente sin gracia (REFRESH_GRACIA_S=0) cuenta como reutilización', async () => {
    const { prisma, auditoria, servicio } = montar({
      ...CONFIG,
      REFRESH_GRACIA_S: 0,
    });
    prisma.refreshToken.findUnique.mockResolvedValue(registro());
    prisma.refreshToken.updateMany.mockResolvedValue({ count: 0 });
    await expect(servicio.rotar(token, 'WEB', ctx)).rejects.toMatchObject({
      status: 401,
    });
    expect(auditoria.registrar).toHaveBeenCalledWith(
      contiene({ accion: 'REFRESH_REUTILIZADO' }),
    );
    expect(prisma.refreshToken.create).not.toHaveBeenCalled();
  });

  it('sesión revocada → 401 sin consumir el token', async () => {
    const { prisma, servicio } = montar();
    prisma.refreshToken.findUnique.mockResolvedValue(
      registro({}, sesionBase({ revocadaEn: hace(min(1)) })),
    );
    await expect(servicio.rotar(token, 'WEB', ctx)).rejects.toMatchObject({
      status: 401,
    });
    expect(prisma.refreshToken.updateMany).not.toHaveBeenCalled();
  });

  it('WEB: expiración absoluta de 12 h → 401', async () => {
    const { prisma, servicio } = montar();
    prisma.refreshToken.findUnique.mockResolvedValue(
      registro({}, sesionBase({ expiraEn: hace(1000) })),
    );
    await expect(servicio.rotar(token, 'WEB', ctx)).rejects.toMatchObject({
      status: 401,
    });
  });

  it('WEB: más de 30 min de inactividad revoca con INACTIVIDAD y responde 401', async () => {
    const { prisma, servicio } = montar();
    prisma.refreshToken.findUnique.mockResolvedValue(
      registro({}, sesionBase({ ultimaActividadEn: hace(min(31)) })),
    );
    await expect(servicio.rotar(token, 'WEB', ctx)).rejects.toMatchObject({
      status: 401,
    });
    expect(prisma.sesion.updateMany).toHaveBeenCalledWith({
      where: { id: 'ses-1', revocadaEn: null },
      data: contiene({ motivoRevocacion: 'INACTIVIDAD' }),
    });
  });

  it('WEB: la expiración no se desliza al rotar', async () => {
    const { prisma, servicio } = montar();
    prisma.refreshToken.findUnique.mockResolvedValue(registro());
    prisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });
    await servicio.rotar(token, 'WEB', ctx);
    const datos = argLlamada<{
      data: { expiraEn?: Date; ultimaActividadEn: Date };
    }>(prisma.sesion.update).data;
    expect(datos.expiraEn).toBeUndefined();
    expect(datos.ultimaActividadEn).toEqual(AHORA);
  });

  it('MOVIL: sigue válido tras 20 días sin actividad y desliza la expiración 30 días', async () => {
    const { prisma, servicio } = montar();
    prisma.refreshToken.findUnique.mockResolvedValue(
      registro(
        {},
        sesionBase({
          cliente: 'MOVIL',
          ultimaActividadEn: hace(dia(20)),
          expiraEn: en(dia(10)),
        }),
      ),
    );
    prisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });
    await servicio.rotar(token, 'MOVIL', ctx);
    expect(
      argLlamada<{ data: { expiraEn: Date } }>(prisma.sesion.update).data
        .expiraEn,
    ).toEqual(en(dia(30)));
  });

  it('canal distinto al de la sesión (cookie para una sesión móvil) → 401', async () => {
    const { prisma, servicio } = montar();
    prisma.refreshToken.findUnique.mockResolvedValue(
      registro({}, sesionBase({ cliente: 'MOVIL' })),
    );
    await expect(servicio.rotar(token, 'WEB', ctx)).rejects.toMatchObject({
      status: 401,
    });
  });

  it('usuario desactivado → 401', async () => {
    const { prisma, servicio } = montar();
    const sesion = sesionBase();
    sesion.usuario.borradoEn = hace(1000) as never;
    prisma.refreshToken.findUnique.mockResolvedValue(registro({}, sesion));
    await expect(servicio.rotar(token, 'WEB', ctx)).rejects.toMatchObject({
      status: 401,
    });
  });
});

describe('SesionesService.rotar: período de gracia (REFRESH_GRACIA_S)', () => {
  const token = 'token-reenviado';
  const hash = sha256Hex(token);
  const ctx = { ip: '9.9.9.9', userAgent: 'ua' };
  const usado = (hace_ms: number, sesion = sesionBase()) => ({
    id: 'rt-1',
    sesionId: 'ses-1',
    clinicaId: 'cli-1',
    tokenHash: hash,
    usadoEn: hace(hace_ms),
    borradoEn: null,
    sesion,
  });

  it('reuso dentro de la gracia: invalida los sucesores, emite un par nuevo y audita en gracia sin revocar', async () => {
    const { prisma, auditoria, servicio } = montar();
    prisma.refreshToken.findUnique.mockResolvedValue(usado(10_000));
    prisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });
    const r = await servicio.rotar(token, 'WEB', ctx);
    expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({
      where: {
        sesionId: 'ses-1',
        usadoEn: null,
        borradoEn: null,
        creadoEn: { gte: hace(10_000) }, // solo sucesores emitidos desde el uso del token
      },
      data: { borradoEn: AHORA },
    });
    expect(r.refreshToken).not.toBe(token);
    expect(prisma.refreshToken.create).toHaveBeenCalledTimes(1);
    expect(prisma.sesion.updateMany).not.toHaveBeenCalled(); // no se revoca
    expect(auditoria.registrar).toHaveBeenCalledTimes(1);
    expect(auditoria.registrar).toHaveBeenCalledWith(
      contiene({ accion: 'REFRESH_REUTILIZADO_EN_GRACIA', usuarioId: 'usu-1' }),
    );
    // Se audita fuera de la transacción (sin `tx`): evita el interbloqueo con exigirOtroDoctor
    expect(auditoria.registrar.mock.calls[0]).toHaveLength(1);
    expect(auditoria.registrar.mock.invocationCallOrder[0]).toBeGreaterThan(
      prisma.refreshToken.create.mock.invocationCallOrder[0],
    );
  });

  it('justo en el límite de la gracia (30 s) todavía vale', async () => {
    const { prisma, servicio } = montar();
    prisma.refreshToken.findUnique.mockResolvedValue(usado(30_000));
    prisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });
    await expect(servicio.rotar(token, 'WEB', ctx)).resolves.toBeDefined();
  });

  it('fuera de la gracia: revoca la sesión (REUTILIZACION) y audita REFRESH_REUTILIZADO', async () => {
    const { prisma, auditoria, servicio } = montar();
    prisma.refreshToken.findUnique.mockResolvedValue(usado(31_000));
    await expect(servicio.rotar(token, 'WEB', ctx)).rejects.toMatchObject({
      status: 401,
    });
    expect(prisma.sesion.updateMany).toHaveBeenCalledWith({
      where: { id: 'ses-1', revocadaEn: null },
      data: contiene({ motivoRevocacion: 'REUTILIZACION' }),
    });
    expect(auditoria.registrar).toHaveBeenCalledWith(
      contiene({ accion: 'REFRESH_REUTILIZADO' }),
    );
    expect(prisma.refreshToken.create).not.toHaveBeenCalled();
  });

  it('REFRESH_GRACIA_S=0 desactiva la gracia: el reuso inmediato revoca', async () => {
    const { prisma, servicio } = montar({ ...CONFIG, REFRESH_GRACIA_S: 0 });
    prisma.refreshToken.findUnique.mockResolvedValue(usado(1_000));
    await expect(servicio.rotar(token, 'WEB', ctx)).rejects.toMatchObject({
      status: 401,
    });
    expect(prisma.sesion.updateMany).toHaveBeenCalledWith({
      where: { id: 'ses-1', revocadaEn: null },
      data: contiene({ motivoRevocacion: 'REUTILIZACION' }),
    });
  });

  it.each([
    ['sesión revocada', sesionBase({ revocadaEn: hace(1000) })],
    ['sesión expirada', sesionBase({ expiraEn: hace(1000) })],
    ['canal distinto', sesionBase({ cliente: 'MOVIL' })],
  ])('%s: no aplica la gracia y se revoca', async (_, sesion) => {
    const { prisma, servicio } = montar();
    prisma.refreshToken.findUnique.mockResolvedValue(usado(5_000, sesion));
    await expect(servicio.rotar(token, 'WEB', ctx)).rejects.toMatchObject({
      status: 401,
    });
    expect(prisma.refreshToken.create).not.toHaveBeenCalled();
    expect(prisma.sesion.updateMany).toHaveBeenCalled();
  });

  it('usuario desactivado: no aplica la gracia', async () => {
    const { prisma, servicio } = montar();
    const sesion = sesionBase();
    sesion.usuario.borradoEn = hace(1000) as never;
    prisma.refreshToken.findUnique.mockResolvedValue(usado(5_000, sesion));
    await expect(servicio.rotar(token, 'WEB', ctx)).rejects.toMatchObject({
      status: 401,
    });
    expect(prisma.refreshToken.create).not.toHaveBeenCalled();
  });

  it('si un sucesor ya se usó (el cliente sí recibió la rotación) es un reuso real: se revoca', async () => {
    const { prisma, auditoria, servicio } = montar();
    prisma.refreshToken.findUnique.mockResolvedValue(usado(5_000));
    prisma.refreshToken.count.mockResolvedValue(1);
    await expect(servicio.rotar(token, 'WEB', ctx)).rejects.toMatchObject({
      status: 401,
    });
    expect(prisma.refreshToken.create).not.toHaveBeenCalled();
    expect(auditoria.registrar).toHaveBeenCalledWith(
      contiene({ accion: 'REFRESH_REUTILIZADO' }),
    );
  });

  it('H3: dos reenvíos simultáneos: el que pierde la carrera recibe 401 REFRESH_CONCURRENTE, se audita y no revoca', async () => {
    const { prisma, auditoria, servicio } = montar();
    prisma.refreshToken.findUnique.mockResolvedValue(usado(5_000));
    // reemitidos previos = 0; sin sucesores usados; al volver del bloqueo ya hay 1 reemitido
    prisma.refreshToken.count
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(1);
    const e = (await servicio
      .rotar(token, 'WEB', ctx)
      .catch((x: unknown) => x)) as HttpException;
    expect(e.getStatus()).toBe(401);
    expect((e.getResponse() as { codigo: string }).codigo).toBe(
      'REFRESH_CONCURRENTE',
    );
    expect(prisma.sesion.updateMany).not.toHaveBeenCalled();
    expect(prisma.refreshToken.updateMany).not.toHaveBeenCalled();
    expect(prisma.refreshToken.create).not.toHaveBeenCalled();
    expect(auditoria.registrar).toHaveBeenCalledWith(
      contiene({ accion: 'REFRESH_CONCURRENTE' }),
    );
  });

  it('H2: un token que estaba sin usar al llegar y ya está usado tras esperar el bloqueo es una carrera, no un reenvío', async () => {
    const { prisma, auditoria, servicio } = montar();
    prisma.refreshToken.findUnique
      .mockResolvedValueOnce({ id: 'rt-1', sesionId: 'ses-1', usadoEn: null })
      .mockResolvedValueOnce(usado(100));
    await expect(servicio.rotar(token, 'WEB', ctx)).rejects.toMatchObject({
      status: 401,
    });
    expect(prisma.sesion.updateMany).not.toHaveBeenCalled();
    expect(prisma.refreshToken.create).not.toHaveBeenCalled();
    expect(auditoria.registrar).toHaveBeenCalledWith(
      contiene({ accion: 'REFRESH_CONCURRENTE' }),
    );
  });

  it('H2: bloquea la fila de la sesión antes de leer el estado del token', async () => {
    const { prisma, servicio } = montar();
    prisma.refreshToken.findUnique.mockResolvedValue(usado(10_000));
    prisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });
    await servicio.rotar(token, 'WEB', ctx);
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    expect(prisma.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      prisma.refreshToken.updateMany.mock.invocationCallOrder[0],
    );
  });

  it('H1: un sucesor invalidado por la gracia que se presenta sin usar es reuso real: revoca y audita REFRESH_REUTILIZADO', async () => {
    const { prisma, auditoria, servicio } = montar();
    prisma.refreshToken.findUnique.mockResolvedValue({
      id: 'rt-2',
      sesionId: 'ses-1',
      clinicaId: 'cli-1',
      usadoEn: null,
      borradoEn: hace(2_000),
      sesion: sesionBase(),
    });
    await expect(servicio.rotar(token, 'WEB', ctx)).rejects.toMatchObject({
      status: 401,
    });
    expect(prisma.sesion.updateMany).toHaveBeenCalledWith({
      where: { id: 'ses-1', revocadaEn: null },
      data: contiene({ motivoRevocacion: 'REUTILIZACION' }),
    });
    expect(auditoria.registrar).toHaveBeenCalledWith(
      contiene({ accion: 'REFRESH_REUTILIZADO' }),
    );
    expect(prisma.refreshToken.create).not.toHaveBeenCalled();
  });

  it('el audit en gracia indica si la IP o el user-agent difieren de los de la sesión, sin bloquear', async () => {
    const { prisma, auditoria, servicio } = montar();
    const sesion = sesionBase({
      ip: '1.1.1.1',
      dispositivoNombre: 'navegador-a',
    });
    prisma.refreshToken.findUnique.mockResolvedValue(usado(5_000, sesion));
    prisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });
    await expect(
      servicio.rotar(token, 'WEB', { ip: '2.2.2.2', userAgent: 'navegador-b' }),
    ).resolves.toBeDefined();
    expect(auditoria.registrar).toHaveBeenCalledWith(
      contiene({
        accion: 'REFRESH_REUTILIZADO_EN_GRACIA',
        cambio: {
          sesionId: 'ses-1',
          ipDistinta: true,
          userAgentDistinto: true,
        },
      }),
    );
  });

  it('con la misma IP y user-agent no marca diferencias', async () => {
    const { prisma, auditoria, servicio } = montar();
    const sesion = sesionBase({ ip: '1.1.1.1', dispositivoNombre: 'ua' });
    prisma.refreshToken.findUnique.mockResolvedValue(usado(5_000, sesion));
    prisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });
    await servicio.rotar(token, 'WEB', { ip: '1.1.1.1', userAgent: 'ua' });
    expect(auditoria.registrar).toHaveBeenCalledWith(
      contiene({
        cambio: {
          sesionId: 'ses-1',
          ipDistinta: false,
          userAgentDistinto: false,
        },
      }),
    );
  });
});

describe('SesionesService.autenticar (guard)', () => {
  it('sesión válida devuelve el rol y la clínica de la BD', async () => {
    const { prisma, servicio } = montar();
    prisma.sesion.findUnique.mockResolvedValue(sesionBase());
    await expect(servicio.autenticar('ses-1', 'usu-1')).resolves.toEqual({
      id: 'usu-1',
      clinicaId: 'cli-1',
      rol: 'DOCTOR',
      sesionId: 'ses-1',
      cliente: 'WEB',
      debeCambiarPassword: false,
    });
  });

  it.each([
    ['inexistente', null],
    ['revocada', sesionBase({ revocadaEn: hace(1000) })],
    ['expirada', sesionBase({ expiraEn: hace(1000) })],
    ['de otro usuario', sesionBase({ usuarioId: 'otro' })],
  ])('sesión %s → 401', async (_, sesion) => {
    const { prisma, servicio } = montar();
    prisma.sesion.findUnique.mockResolvedValue(sesion);
    await expect(servicio.autenticar('ses-1', 'usu-1')).rejects.toMatchObject({
      status: 401,
    });
  });

  it('usuario desactivado → 401 inmediato (AU-14b)', async () => {
    const { prisma, servicio } = montar();
    const sesion = sesionBase();
    sesion.usuario.borradoEn = hace(1000) as never;
    prisma.sesion.findUnique.mockResolvedValue(sesion);
    await expect(servicio.autenticar('ses-1', 'usu-1')).rejects.toMatchObject({
      status: 401,
    });
  });

  it('WEB con más de 30 min de inactividad → revoca y 401', async () => {
    const { prisma, servicio } = montar();
    prisma.sesion.findUnique.mockResolvedValue(
      sesionBase({ ultimaActividadEn: hace(min(45)) }),
    );
    await expect(servicio.autenticar('ses-1', 'usu-1')).rejects.toMatchObject({
      status: 401,
    });
    expect(prisma.sesion.updateMany).toHaveBeenCalled();
  });

  it('actualiza la última actividad solo si pasó más de 60 s', async () => {
    const { prisma, servicio } = montar();
    prisma.sesion.findUnique.mockResolvedValue(
      sesionBase({ ultimaActividadEn: hace(30_000) }),
    );
    await servicio.autenticar('ses-1', 'usu-1');
    expect(prisma.sesion.update).not.toHaveBeenCalled();

    prisma.sesion.findUnique.mockResolvedValue(
      sesionBase({ ultimaActividadEn: hace(min(5)) }),
    );
    await servicio.autenticar('ses-1', 'usu-1');
    expect(prisma.sesion.update).toHaveBeenCalledTimes(1);
  });
});

describe('SesionesService: revocaciones y gestión', () => {
  it('revocarDeUsuario revoca todas menos la exceptuada', async () => {
    const { prisma, servicio } = montar();
    await servicio.revocarDeUsuario('cli-1', 'usu-1', 'PASSWORD', 'ses-actual');
    expect(prisma.sesion.updateMany).toHaveBeenCalledWith({
      where: {
        clinicaId: 'cli-1',
        usuarioId: 'usu-1',
        revocadaEn: null,
        id: { not: 'ses-actual' },
      },
      data: { revocadaEn: AHORA, motivoRevocacion: 'PASSWORD' },
    });
  });

  it.each([
    'LOGOUT_TODAS',
    'PASSWORD',
    'RESTABLECIMIENTO',
    'PASSWORD_TEMPORAL',
    'MFA_RESET',
    'DESACTIVACION',
  ] as const)(
    'revocarDeUsuario con %s revoca también los dispositivos de confianza',
    async (motivo) => {
      const { prisma, servicio } = montar();
      await servicio.revocarDeUsuario('cli-1', 'usu-1', motivo, 'ses-actual');
      expect(prisma.dispositivoConfianza.updateMany).toHaveBeenCalledWith({
        where: { clinicaId: 'cli-1', usuarioId: 'usu-1', revocadoEn: null },
        data: { revocadoEn: AHORA, motivoRevocacion: motivo },
      });
    },
  );

  it.each(['LOGOUT', 'ROL', 'INACTIVIDAD'] as const)(
    'revocarDeUsuario con %s NO toca los dispositivos de confianza',
    async (motivo) => {
      const { prisma, servicio } = montar();
      await servicio.revocarDeUsuario('cli-1', 'usu-1', motivo);
      expect(prisma.dispositivoConfianza.updateMany).not.toHaveBeenCalled();
    },
  );

  it('cerrarPropia responde 404 si la sesión no es del usuario', async () => {
    const { prisma, servicio } = montar();
    prisma.sesion.updateMany.mockResolvedValue({ count: 0 });
    const actor = {
      id: 'usu-1',
      clinicaId: 'cli-1',
      rol: 'DOCTOR',
      sesionId: 's',
      cliente: 'WEB',
      debeCambiarPassword: false,
    } as never;
    await expect(
      servicio.cerrarPropia(actor, 'ajena', {}),
    ).rejects.toMatchObject({ status: 404 });
    expect(prisma.sesion.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({
        clinicaId: 'cli-1',
        usuarioId: 'usu-1',
      }) as never,
      data: expect.anything() as never,
    });
  });

  it('emite el JWT de acceso solo con sub y sid', async () => {
    const { jwt, servicio } = montar();
    const r = await servicio.emitirAccessToken('ses-1', 'usu-1');
    expect(jwt.signAsync).toHaveBeenCalledWith(
      { sub: 'usu-1', sid: 'ses-1' },
      expect.objectContaining({
        audience: 'dentapp-api',
        issuer: 'dentapp-api',
        expiresIn: 900,
        algorithm: 'HS256',
      }),
    );
    expect(r.accessExpiraEn).toEqual(en(900_000));
  });
});
