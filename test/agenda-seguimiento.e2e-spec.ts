import { randomUUID } from 'node:crypto';
import { liberarDispositivos } from '../src/cli/dispositivos-liberar.core';
import { AuditoriaService } from '../src/modules/auditoria/auditoria.service';
import { Contexto, crearApp } from './helpers/app';
import {
  api,
  crearPaciente,
  cuerpo,
  Entorno,
  nuevoId,
  prepararEntorno,
} from './helpers/agenda';

type Quien = keyof Entorno['s'];

describe('Agenda: seguimiento (e2e)', () => {
  let ctx: Contexto;
  let e: Entorno;
  let d1: string;
  let motivos: Record<string, { id: string }>;
  beforeAll(async () => {
    ctx = await crearApp();
    e = await prepararEntorno(ctx, 'sg');
    d1 = e.a.usuarios.doctor.id;
    const cfg = cuerpo(await api(e, 'doctor').get('/agenda/configuracion'));
    motivos = Object.fromEntries(
      cfg.catalogos.MOTIVO_CANCELACION.map((m: any) => [m.codigo, m]),
    );
  });
  afterAll(() => ctx.app.close());

  const pull = (quien: Quien, disp: string, ruta = '/sync/inicial') =>
    ctx
      .http()
      .get(`/api/v1${ruta}`)
      .set('Authorization', `Bearer ${e.s[quien].accessToken}`)
      .set('X-Dispositivo-Id', disp);

  describe('R-1: token de página firmado', () => {
    it('un token sin firma, alterado o de otro usuario → 422 CURSOR_INVALIDO; el legítimo pagina', async () => {
      const primera = cuerpo(await pull('asistente', e.disp).expect(200));
      expect(primera.siguiente).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
      await pull(
        'asistente',
        e.disp,
        `/sync/inicial?pagina=${primera.siguiente}`,
      ).expect(200);
      const [carga, firma] = (primera.siguiente as string).split('.');
      const sinFirma = await pull(
        'asistente',
        e.disp,
        `/sync/inicial?pagina=${carga}`,
      ).expect(422);
      expect(cuerpo(sinFirma).codigo).toBe('CURSOR_INVALIDO');
      const distinta = Buffer.from(
        JSON.stringify({
          ...JSON.parse(Buffer.from(carga, 'base64url').toString()),
          s: 'pagos',
        }),
      ).toString('base64url');
      await pull(
        'asistente',
        e.disp,
        `/sync/inicial?pagina=${distinta}.${firma}`,
      ).expect(422);
      // un token válido de un usuario no sirve a otro
      await pull(
        'encargada',
        e.disp,
        `/sync/inicial?pagina=${primera.siguiente}`,
      ).expect(422);
    });
  });

  describe('dispositivos: cupo atómico, expiración y liberación', () => {
    it('15 pulls simultáneos con dispositivos nuevos no superan el cupo de 10', async () => {
      const rs = await Promise.all(
        Array.from({ length: 15 }, () => pull('doctor2', randomUUID())),
      );
      expect(rs.filter((r) => r.status === 200)).toHaveLength(10);
      expect(
        rs
          .filter((r) => r.status === 422)
          .every((r) => cuerpo(r).codigo === 'DEMASIADOS_DISPOSITIVOS'),
      ).toBe(true);
      expect(
        await ctx.prisma.dispositivoSync.count({
          where: { usuarioId: e.a.usuarios.doctor2.id },
        }),
      ).toBe(10);
    });

    it('un dispositivo sin contacto en 90 días no cuenta para el cupo (y al volver cuenta de nuevo)', async () => {
      const usuarioId = e.a.usuarios.doctor2.id;
      const viejos = await ctx.prisma.dispositivoSync.findMany({
        where: { usuarioId },
        take: 2,
      });
      await ctx.prisma.dispositivoSync.updateMany({
        where: { id: { in: viejos.map((v) => v.id) } },
        data: { ultimoContactoEn: new Date(Date.now() - 91 * 86_400_000) },
      });
      // quedan 8 activos: caben dos nuevos y el tercero ya no
      await pull('doctor2', randomUUID()).expect(200);
      await pull('doctor2', randomUUID()).expect(200);
      expect(
        cuerpo(await pull('doctor2', randomUUID()).expect(422)).codigo,
      ).toBe('DEMASIADOS_DISPOSITIVOS');
      // un dispositivo vencido que vuelve cuenta como nuevo: ya no cabe
      expect(
        cuerpo(await pull('doctor2', viejos[0].dispositivoId).expect(422))
          .codigo,
      ).toBe('DEMASIADOS_DISPOSITIVOS');
    });

    it('liberarDispositivos borra uno o todos los de un usuario y audita sin datos personales', async () => {
      const usuarioId = e.a.usuarios.doctor2.id;
      const auditoria = ctx.app.get(AuditoriaService);
      const uno = await ctx.prisma.dispositivoSync.findFirstOrThrow({
        where: { usuarioId },
      });
      expect(
        await liberarDispositivos(
          ctx.prisma,
          auditoria,
          usuarioId,
          uno.dispositivoId,
        ),
      ).toBe(1);
      expect(
        await liberarDispositivos(
          ctx.prisma,
          auditoria,
          usuarioId,
          randomUUID(),
        ),
      ).toBe(0);
      await pull('doctor2', randomUUID()).expect(200); // cupo recuperado
      const n = await liberarDispositivos(ctx.prisma, auditoria, usuarioId);
      expect(n).toBeGreaterThanOrEqual(10);
      expect(
        await ctx.prisma.dispositivoSync.count({ where: { usuarioId } }),
      ).toBe(0);
      const aud = await ctx.prisma.auditoria.findMany({
        where: {
          clinicaId: e.a.clinicaId,
          accion: 'SYNC_DISPOSITIVO_LIBERADO',
        },
      });
      expect(aud.length).toBe(2);
      expect(aud[0].cambio).toMatchObject({ origen: 'CLI' });
      expect(JSON.stringify(aud)).not.toContain(uno.dispositivoId);
      expect(
        await liberarDispositivos(ctx.prisma, auditoria, randomUUID()),
      ).toBe(0);
    });
  });

  describe('atender y no asistió limpian el conflicto (I-1)', () => {
    it.each([
      ['atender', 'ATENDIDA', 20],
      ['no-asistio', 'NO_ASISTIO', 40],
    ])(
      '%s una cita en conflicto → conflicto = null, auditoría y cupo liberado',
      async (ruta, via, minAtras) => {
        const { id: p } = await crearPaciente(e, 'doctor');
        const inicio = new Date(
          Math.floor((Date.now() - minAtras * 60_000) / 60_000) * 60_000,
        );
        const id = nuevoId();
        await ctx.prisma.cita.create({
          data: {
            id,
            clinicaId: e.a.clinicaId,
            pacienteId: p,
            doctorId: d1,
            inicio,
            fin: new Date(inicio.getTime() + 1_800_000),
            duracionMin: 30,
            estadoCambiadoPorId: d1,
            creadoPorId: e.a.usuarios.doctor2.id,
            esPrimeraCita: false,
            conflicto: 'SOLAPE_DOCTOR',
          },
        });
        const enConflicto = () =>
          ctx.prisma.cita.count({
            where: {
              creadoPorId: e.a.usuarios.doctor2.id,
              conflicto: { not: null },
              estado: { in: ['AGENDADA', 'CONFIRMADA'] },
            },
          });
        const antes = await enConflicto();
        const r = cuerpo(
          await api(e, 'asistente')
            .post(`/agenda/citas/${id}/${ruta}`, {
              opId: nuevoId(),
              versionEsperada: 1,
            })
            .expect(200),
        );
        expect(r.entidades.citas[0]).toMatchObject({
          estado: via,
          conflicto: null,
        });
        const aud = await ctx.prisma.auditoria.findFirst({
          where: { accion: 'CITA_CONFLICTO_RESUELTO', entidadId: id },
        });
        expect(aud?.cambio).toMatchObject({
          conflictoAnterior: 'SOLAPE_DOCTOR',
          via,
        });
        expect(await enConflicto()).toBe(antes - 1);
        void motivos;
      },
    );
  });
});
