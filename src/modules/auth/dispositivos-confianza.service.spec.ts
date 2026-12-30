import { argLlamada, contiene } from '../../../test/helpers/llamadas';
import { sha256Hex } from './cripto';
import {
  DispositivosConfianzaService,
  MAX_DISPOSITIVOS_CONFIANZA,
  resumirUserAgent,
  revocarDispositivosDeUsuario,
} from './dispositivos-confianza.service';

const AHORA = new Date('2026-12-30T12:00:00.000Z');
const DIA = 86_400_000;

function montar() {
  const prisma = {
    dispositivoConfianza: {
      create: jest
        .fn()
        .mockImplementation(({ data }: { data: object }) =>
          Promise.resolve({ id: 'dc-nuevo', ...data }),
        ),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn(),
    },
    sesion: { findUnique: jest.fn() },
    auditoria: { create: jest.fn() },
    $transaction: jest.fn(),
  };
  prisma.$transaction.mockImplementation((fn: (tx: unknown) => unknown) =>
    fn(prisma),
  );
  const auditoria = { registrar: jest.fn().mockResolvedValue(undefined) };
  const servicio = new DispositivosConfianzaService(
    prisma as never,
    auditoria as never,
  );
  return { prisma, auditoria, servicio };
}

const datos = {
  usuarioId: 'usu-1',
  clinicaId: 'cli-1',
  cliente: 'WEB' as const,
  dispositivoId: '11111111-1111-4111-8111-111111111111',
  userAgent:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
  ip: '10.0.0.1',
};

beforeEach(() => jest.useFakeTimers({ now: AHORA }));
afterEach(() => jest.useRealTimers());

describe('DispositivosConfianzaService.crear', () => {
  it('vence a los 90 días exactos y guarda solo el SHA-256 del token', async () => {
    const { prisma, servicio } = montar();
    const r = await servicio.crear(datos, prisma as never);
    expect(r.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(r.expiraEn).toEqual(new Date(AHORA.getTime() + 90 * DIA));
    const { data } = argLlamada<{ data: Record<string, unknown> }>(
      prisma.dispositivoConfianza.create,
    );
    expect(data).toMatchObject({
      usuarioId: 'usu-1',
      clinicaId: 'cli-1',
      cliente: 'WEB',
      dispositivoId: datos.dispositivoId,
      tokenHash: sha256Hex(r.token),
      expiraEn: r.expiraEn,
      descripcion: 'Chrome en macOS',
    });
    // Nunca el token en claro ni la IP.
    expect(JSON.stringify(data)).not.toContain(r.token);
    expect(JSON.stringify(data)).not.toContain('10.0.0.1');
  });

  it('reemplaza el token anterior del mismo dispositivo', async () => {
    const { prisma, servicio } = montar();
    await servicio.crear(datos, prisma as never);
    expect(prisma.dispositivoConfianza.updateMany).toHaveBeenCalledWith({
      where: {
        usuarioId: 'usu-1',
        dispositivoId: datos.dispositivoId,
        revocadoEn: null,
      },
      data: { revocadoEn: AHORA, motivoRevocacion: 'REEMPLAZADO' },
    });
  });

  it(`con ${MAX_DISPOSITIVOS_CONFIANZA} activos, el 11.º revoca el más antiguo`, async () => {
    const { prisma, servicio } = montar();
    const activos = Array.from(
      { length: MAX_DISPOSITIVOS_CONFIANZA },
      (_, i) => ({ id: `dc-${i}` }),
    );
    prisma.dispositivoConfianza.findMany.mockResolvedValue(activos);
    await servicio.crear(datos, prisma as never);
    expect(prisma.dispositivoConfianza.findMany).toHaveBeenCalledWith(
      contiene({
        where: contiene({
          usuarioId: 'usu-1',
          revocadoEn: null,
          expiraEn: { gt: AHORA },
        }),
        orderBy: [{ creadoEn: 'asc' }, { id: 'asc' }],
      }),
    );
    expect(prisma.dispositivoConfianza.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['dc-0'] }, revocadoEn: null },
      data: { revocadoEn: AHORA, motivoRevocacion: 'LIMITE' },
    });
  });

  it(`con menos de ${MAX_DISPOSITIVOS_CONFIANZA} activos no revoca ninguno por límite`, async () => {
    const { prisma, servicio } = montar();
    prisma.dispositivoConfianza.findMany.mockResolvedValue(
      Array.from({ length: MAX_DISPOSITIVOS_CONFIANZA - 1 }, (_, i) => ({
        id: `dc-${i}`,
      })),
    );
    await servicio.crear(datos, prisma as never);
    const motivos = (
      prisma.dispositivoConfianza.updateMany.mock.calls as [
        { data: { motivoRevocacion: string } },
      ][]
    ).map(([a]) => a.data.motivoRevocacion);
    expect(motivos).not.toContain('LIMITE');
  });

  it('audita DISPOSITIVO_CONFIANZA_CREADO sin el token', async () => {
    const { prisma, auditoria, servicio } = montar();
    const r = await servicio.crear(datos, prisma as never);
    const evento = argLlamada<Record<string, unknown>>(auditoria.registrar);
    expect(evento).toMatchObject({
      accion: 'DISPOSITIVO_CONFIANZA_CREADO',
      entidad: 'DispositivoConfianza',
      entidadId: 'dc-nuevo',
      usuarioId: 'usu-1',
    });
    expect(JSON.stringify(evento)).not.toContain(r.token);
  });
});

describe('DispositivosConfianzaService.usar (saltar el MFA)', () => {
  const token = 'a'.repeat(43);
  const condiciones = {
    usuarioId: 'usu-1',
    cliente: 'WEB' as const,
    dispositivoId: datos.dispositivoId,
  };

  it('token válido del mismo usuario, cliente y dispositivo: true y solo actualiza ultimoUsoEn', async () => {
    const { prisma, auditoria, servicio } = montar();
    prisma.dispositivoConfianza.findFirst.mockResolvedValue({
      id: 'dc-1',
      clinicaId: 'cli-1',
    });
    prisma.dispositivoConfianza.updateMany.mockResolvedValue({ count: 1 });
    await expect(servicio.usar(token, condiciones, {})).resolves.toBe(true);
    expect(prisma.dispositivoConfianza.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'dc-1',
        tokenHash: sha256Hex(token),
        usuarioId: 'usu-1',
        cliente: 'WEB',
        dispositivoId: datos.dispositivoId,
        revocadoEn: null,
        borradoEn: null,
        expiraEn: { gt: AHORA },
      },
      // 90 días FIJOS: el uso no extiende expiraEn.
      data: { ultimoUsoEn: AHORA },
    });
    expect(argLlamada(auditoria.registrar)).toMatchObject({
      accion: 'DISPOSITIVO_CONFIANZA_USADO',
      entidadId: 'dc-1',
    });
  });

  it('busca por hash con todas las condiciones (otro usuario, cliente, dispositivo, revocado o vencido no coinciden)', async () => {
    const { prisma, servicio } = montar();
    prisma.dispositivoConfianza.findFirst.mockResolvedValue(null);
    await expect(servicio.usar(token, condiciones, {})).resolves.toBe(false);
    expect(prisma.dispositivoConfianza.findFirst).toHaveBeenCalledWith(
      contiene({
        where: {
          tokenHash: sha256Hex(token),
          usuarioId: 'usu-1',
          cliente: 'WEB',
          dispositivoId: datos.dispositivoId,
          revocadoEn: null,
          borradoEn: null,
          expiraEn: { gt: AHORA },
        },
      }),
    );
    expect(prisma.dispositivoConfianza.updateMany).not.toHaveBeenCalled();
  });

  it('el uso y la auditoría van en la misma transacción: si la bitácora falla, falla todo', async () => {
    const { prisma, auditoria, servicio } = montar();
    prisma.dispositivoConfianza.findFirst.mockResolvedValue({
      id: 'dc-1',
      clinicaId: 'cli-1',
    });
    prisma.dispositivoConfianza.updateMany.mockResolvedValue({ count: 1 });
    await servicio.usar(token, condiciones, {});
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(argLlamada(auditoria.registrar, 0, 1)).toBe(prisma);
    auditoria.registrar.mockRejectedValue(new Error('bitácora'));
    await expect(servicio.usar(token, condiciones, {})).rejects.toThrow(
      'bitácora',
    );
  });

  it('si otra petición lo revoca entre la lectura y la escritura: false', async () => {
    const { prisma, auditoria, servicio } = montar();
    prisma.dispositivoConfianza.findFirst.mockResolvedValue({
      id: 'dc-1',
      clinicaId: 'cli-1',
    });
    prisma.dispositivoConfianza.updateMany.mockResolvedValue({ count: 0 });
    await expect(servicio.usar(token, condiciones, {})).resolves.toBe(false);
    expect(auditoria.registrar).not.toHaveBeenCalled();
  });

  it.each([undefined, '', 'corto', 'x'.repeat(42) + '!'])(
    'token ausente o mal formado (%p): false sin consultar la BD',
    async (malo) => {
      const { prisma, servicio } = montar();
      await expect(servicio.usar(malo, condiciones, {})).resolves.toBe(false);
      expect(prisma.dispositivoConfianza.findFirst).not.toHaveBeenCalled();
    },
  );
});

describe('revocarDispositivosDeUsuario', () => {
  it('revoca todos los activos del usuario y audita la cantidad', async () => {
    const { prisma, auditoria } = montar();
    prisma.dispositivoConfianza.updateMany.mockResolvedValue({ count: 3 });
    await revocarDispositivosDeUsuario(
      prisma as never,
      auditoria as never,
      'cli-1',
      'usu-1',
      'PASSWORD',
    );
    expect(prisma.dispositivoConfianza.updateMany).toHaveBeenCalledWith({
      where: { clinicaId: 'cli-1', usuarioId: 'usu-1', revocadoEn: null },
      data: { revocadoEn: AHORA, motivoRevocacion: 'PASSWORD' },
    });
    expect(argLlamada(auditoria.registrar)).toMatchObject({
      accion: 'DISPOSITIVO_CONFIANZA_REVOCADO',
      usuarioId: 'usu-1',
      // Sin la cadena "password" en la bitácora (prueba de claves sensibles de usuarios.e2e).
      cambio: { motivo: 'CLAVE', cantidad: 3 },
    });
  });

  it('sin dispositivos activos no audita', async () => {
    const { prisma, auditoria } = montar();
    await revocarDispositivosDeUsuario(
      prisma as never,
      auditoria as never,
      'cli-1',
      'usu-1',
      'PASSWORD',
    );
    expect(auditoria.registrar).not.toHaveBeenCalled();
  });
});

describe('DispositivosConfianzaService: gestión propia', () => {
  const actor = {
    id: 'usu-1',
    clinicaId: 'cli-1',
    rol: 'DOCTOR',
    sesionId: 'ses-1',
    cliente: 'WEB',
    debeCambiarPassword: false,
  } as never;

  it('listar devuelve solo los activos propios y marca el actual por el dispositivo de la sesión', async () => {
    const { prisma, servicio } = montar();
    prisma.sesion.findUnique.mockResolvedValue({
      dispositivoId: datos.dispositivoId,
    });
    prisma.dispositivoConfianza.findMany.mockResolvedValue([
      {
        id: 'dc-1',
        cliente: 'WEB',
        descripcion: 'Chrome en macOS',
        dispositivoId: datos.dispositivoId,
        tokenHash: 'h',
        creadoEn: AHORA,
        ultimoUsoEn: null,
        expiraEn: AHORA,
      },
      {
        id: 'dc-2',
        cliente: 'MOVIL',
        descripcion: null,
        dispositivoId: 'otro',
        tokenHash: 'h2',
        creadoEn: AHORA,
        ultimoUsoEn: AHORA,
        expiraEn: AHORA,
      },
    ]);
    const r = await servicio.listar(actor);
    expect(prisma.dispositivoConfianza.findMany).toHaveBeenCalledWith(
      contiene({
        where: {
          clinicaId: 'cli-1',
          usuarioId: 'usu-1',
          revocadoEn: null,
          borradoEn: null,
          expiraEn: { gt: AHORA },
        },
      }),
    );
    expect(r.map((d) => [d.id, d.actual])).toEqual([
      ['dc-1', true],
      ['dc-2', false],
    ]);
    // Ni el hash ni el dispositivoId salen en la respuesta.
    expect(JSON.stringify(r)).not.toContain('"h"');
    expect(Object.keys(r[0]).sort()).toEqual(
      [
        'actual',
        'cliente',
        'creadoEn',
        'descripcion',
        'expiraEn',
        'id',
        'ultimoUsoEn',
      ].sort(),
    );
  });

  it('revocarPropio de uno ajeno responde 404 (filtra por usuario y clínica de la sesión)', async () => {
    const { prisma, auditoria, servicio } = montar();
    prisma.dispositivoConfianza.updateMany.mockResolvedValue({ count: 0 });
    await expect(
      servicio.revocarPropio(actor, 'dc-ajeno', {}),
    ).rejects.toMatchObject({ status: 404 });
    expect(prisma.dispositivoConfianza.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'dc-ajeno',
        clinicaId: 'cli-1',
        usuarioId: 'usu-1',
        revocadoEn: null,
      },
      data: { revocadoEn: AHORA, motivoRevocacion: 'USUARIO' },
    });
    expect(auditoria.registrar).not.toHaveBeenCalled();
  });

  it('revocarPropio de uno propio audita DISPOSITIVO_CONFIANZA_REVOCADO', async () => {
    const { prisma, auditoria, servicio } = montar();
    prisma.dispositivoConfianza.updateMany.mockResolvedValue({ count: 1 });
    await servicio.revocarPropio(actor, 'dc-1', {});
    expect(argLlamada(auditoria.registrar)).toMatchObject({
      accion: 'DISPOSITIVO_CONFIANZA_REVOCADO',
      entidadId: 'dc-1',
      cambio: { motivo: 'USUARIO' },
    });
  });
});

describe('resumirUserAgent', () => {
  it.each([
    [
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Edg/131.0',
      'Edge en Windows',
    ],
    [
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0',
      'Firefox en Windows',
    ],
    [
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
      'Safari en iOS',
    ],
    ['Dart/3.4 (dart:io)', 'App móvil'],
    ['algo-raro', 'Navegador'],
  ])('%s → %s', (ua, esperado) => {
    expect(resumirUserAgent(ua)).toBe(esperado);
  });

  it('sin user-agent devuelve null', () => {
    expect(resumirUserAgent(null)).toBeNull();
    expect(resumirUserAgent(undefined)).toBeNull();
  });
});
