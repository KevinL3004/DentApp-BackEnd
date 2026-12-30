import type { Rol } from '../../generated/prisma/enums';
import type { PrismaService } from '../../prisma/prisma.service';
import type { UsuarioAutenticado } from '../auth/auth.tipos';
import { InicioService } from './inicio.service';

const CLINICA = '11111111-1111-4111-8111-111111111111';
const AHORA = new Date('2027-01-01T05:30:00Z'); // 2026-12-31 23:30 en Guatemala

/** Prisma falso: registra cada llamada y devuelve respuestas mínimas. */
function prismaFalso() {
  type Args = { where: Record<string, unknown> };
  const llamadas: { modelo: string; op: string; args: Args }[] = [];
  const respuesta: Record<string, unknown> = {
    'usuario.findFirstOrThrow': { nombre: 'Dra. Ana' },
    'clinica.findUniqueOrThrow': {
      nombre: 'Sonrisas',
      zonaHoraria: 'America/Guatemala',
      moneda: 'GTQ',
    },
    'cita.groupBy': [
      { estado: 'AGENDADA', _count: { _all: 2 } },
      { estado: 'SOLICITADA', _count: { _all: 1 } },
      { estado: 'ATENDIDA', _count: { _all: 3 } },
      { estado: 'NO_ASISTIO', _count: { _all: 1 } },
      { estado: 'CANCELADA', _count: { _all: 4 } },
    ],
    'cita.findMany': [],
    'cita.count': 1,
    'comprobantePortal.count': 2,
    'solicitudPortal.count': 3,
    'paciente.count': 5,
    'pago.aggregate': { _sum: { monto: '150.50' } },
    'cargo.groupBy': [{ pacienteId: 'p1', _sum: { monto: '300.00' } }],
    'pago.groupBy': [{ pacienteId: 'p1', _sum: { monto: '100.00' } }],
  };
  const modelo = (nombre: string) =>
    new Proxy(
      {},
      {
        get:
          (_t, op: string) =>
          (args: Args): Promise<unknown> => {
            llamadas.push({ modelo: nombre, op, args });
            return Promise.resolve(respuesta[`${nombre}.${op}`]);
          },
      },
    );
  const tx = new Proxy({}, { get: (_t, n: string) => modelo(n) });
  let opciones: unknown;
  const prisma = {
    $transaction: (fn: (t: unknown) => unknown, o: unknown) => {
      opciones = o;
      return fn(tx);
    },
  } as unknown as PrismaService;
  return { prisma, llamadas, opciones: () => opciones };
}

const actor = (rol: Rol): UsuarioAutenticado => ({
  id: '22222222-2222-4222-8222-222222222222',
  clinicaId: CLINICA,
  rol,
  sesionId: 's',
  cliente: 'WEB',
  debeCambiarPassword: false,
});

describe('InicioService.resumen', () => {
  it.each<Rol>(['DOCTOR', 'ASISTENTE_ENCARGADA'])(
    '%s recibe finanzas (cobrado y saldo pendiente)',
    async (rol) => {
      const f = prismaFalso();
      const r = await new InicioService(f.prisma).resumen(actor(rol), AHORA);
      expect(r.finanzas).toEqual({
        cobradoHoy: '150.50',
        cobradoMes: '150.50',
        saldoPendienteTotal: '200.00',
        moneda: 'GTQ',
      });
    },
  );

  it('ASISTENTE: sin la clave finanzas y sin consultar cargos ni pagos', async () => {
    const f = prismaFalso();
    const r = await new InicioService(f.prisma).resumen(
      actor('ASISTENTE'),
      AHORA,
    );
    expect('finanzas' in r).toBe(false);
    expect(
      f.llamadas.filter((l) => l.modelo === 'cargo' || l.modelo === 'pago'),
    ).toEqual([]);
  });

  it('todas las consultas filtran por la clínica de la sesión y van en REPEATABLE READ', async () => {
    const f = prismaFalso();
    await new InicioService(f.prisma).resumen(actor('DOCTOR'), AHORA);
    expect(f.opciones()).toEqual({ isolationLevel: 'RepeatableRead' });
    for (const l of f.llamadas) {
      const where = l.args.where;
      const clinica = where.clinicaId ?? where.id;
      expect([l.modelo, l.op, clinica]).toEqual([l.modelo, l.op, CLINICA]);
    }
    expect(f.llamadas.length).toBeGreaterThan(10);
  });

  it('rangos en la zona de la clínica: hoy es el 31 de diciembre local aunque en UTC ya sea enero', async () => {
    const f = prismaFalso();
    const r = await new InicioService(f.prisma).resumen(actor('DOCTOR'), AHORA);
    expect(r.hoy.fecha).toBe('2026-12-31');
    expect(r.semana.map((d) => d.fecha)[0]).toBe('2026-12-31');
    const porEstado = f.llamadas.find(
      (l) => l.modelo === 'cita' && l.op === 'groupBy',
    )!;
    expect(porEstado.args.where.inicio).toEqual({
      gte: new Date('2026-12-31T06:00:00Z'),
      lt: new Date('2027-01-01T06:00:00Z'),
    });
    const nuevos = f.llamadas.find(
      (l) => l.modelo === 'paciente' && l.args.where.creadoEn,
    )!;
    expect(nuevos.args.where.creadoEn).toEqual({
      gte: new Date('2026-12-01T06:00:00Z'),
      lt: new Date('2027-01-01T06:00:00Z'),
    });
  });

  it('contadores del día por estado (pendientes = SOLICITADA + AGENDADA + CONFIRMADA)', async () => {
    const f = prismaFalso();
    const r = await new InicioService(f.prisma).resumen(
      actor('ASISTENTE'),
      AHORA,
    );
    expect(r.hoy).toMatchObject({
      citasTotal: 11,
      citasPendientes: 3,
      citasAtendidas: 3,
      citasNoAsistio: 1,
      citasCanceladas: 4,
    });
    expect(r.usuario).toEqual({ nombre: 'Dra. Ana', rol: 'ASISTENTE' });
    expect(r.pendientes).toEqual({
      comprobantesPorRevisar: 2,
      solicitudesAccesoPortal: 3,
      citasPorAceptar: 1,
    });
  });
});
