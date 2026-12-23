import { randomUUID } from 'node:crypto';
import { liberarDispositivos } from '../src/cli/dispositivos-liberar.core';
import { AuditoriaService } from '../src/modules/auditoria/auditoria.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { firmarToken, verificarToken } from '../src/common/token-firmado';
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
      // uno activo: liberar uno vencido no devuelve cupo
      const uno = await ctx.prisma.dispositivoSync.findFirstOrThrow({
        where: { usuarioId },
        orderBy: { ultimoContactoEn: 'desc' },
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

  describe('token de página: dispositivo y caducidad', () => {
    it('un token de otro dispositivo o caducado → 422 CURSOR_INVALIDO', async () => {
      const secreto = process.env.SYNC_TOKEN_SECRET!;
      const disp = randomUUID();
      const primera = cuerpo(await pull('encargada', disp).expect(200));
      const carga = verificarToken(
        secreto,
        primera.siguiente as string,
      ) as Record<string, unknown>;
      expect(carga.d).toBe(disp);
      expect(carga.x as number).toBeGreaterThan(Date.now());
      expect(carga.x as number).toBeLessThanOrEqual(Date.now() + 3_600_000);
      await pull(
        'encargada',
        disp,
        `/sync/inicial?pagina=${primera.siguiente}`,
      ).expect(200);
      // otro dispositivo del mismo usuario
      const otro = await pull(
        'encargada',
        randomUUID(),
        `/sync/inicial?pagina=${primera.siguiente}`,
      ).expect(422);
      expect(cuerpo(otro).codigo).toBe('CURSOR_INVALIDO');
      // caducado (firmado con el secreto real pero con la caducidad vencida)
      const vencido = firmarToken(secreto, { ...carga, x: Date.now() - 1 });
      const r = await pull(
        'encargada',
        disp,
        `/sync/inicial?pagina=${vencido}`,
      ).expect(422);
      expect(cuerpo(r).codigo).toBe('CURSOR_INVALIDO');
    });
  });

  describe('el cupo de dispositivos se decide antes de aplicar el lote', () => {
    it('un push desde un dispositivo nuevo sin cupo → 422 y ninguna operación se aplica', async () => {
      const usuarioId = e.a.usuarios.asistente.id;
      const ya = await ctx.prisma.dispositivoSync.count({
        where: { usuarioId },
      });
      for (let i = ya; i < 10; i++)
        await pull('asistente', randomUUID()).expect(200);
      const cfg = cuerpo(await api(e, 'doctor').get('/agenda/configuracion'));
      const origen = cfg.catalogos.ORIGEN_PACIENTE[1].id;
      const pid = nuevoId();
      const nuevoDisp = randomUUID();
      const c = cuerpo(await pull('asistente', e.disp).expect(200))
        .cursor as string;
      const r = await api(e, 'asistente').post('/sync/operaciones', {
        dispositivoId: nuevoDisp,
        cursorBase: c,
        operaciones: [
          {
            opId: nuevoId(),
            tipo: 'PACIENTE_CREAR',
            entidadId: pid,
            sinRed: false,
            datos: {
              nombres: 'Sin',
              apellidos: 'Cupo',
              telefono: '+50255119999',
              origenId: origen,
            },
          },
        ],
      });
      expect(r.status).toBe(422);
      expect(cuerpo(r).codigo).toBe('DEMASIADOS_DISPOSITIVOS');
      expect(await ctx.prisma.paciente.count({ where: { id: pid } })).toBe(0);
      expect(
        await ctx.prisma.dispositivoSync.count({
          where: { dispositivoId: nuevoDisp },
        }),
      ).toBe(0);
    });

    it('dos lotes simultáneos desde dispositivos nuevos con un solo cupo libre: uno se aplica y el otro recibe 422 sin aplicarse', async () => {
      const usuarioId = e.a.usuarios.encargada.id;
      await liberarDispositivos(
        ctx.prisma,
        ctx.app.get(AuditoriaService),
        usuarioId,
      );
      const c = cuerpo(await pull('encargada', randomUUID()).expect(200))
        .cursor as string;
      for (let i = 0; i < 8; i++)
        await pull('encargada', randomUUID()).expect(200); // 9 activos: queda un cupo
      const cfg = cuerpo(await api(e, 'doctor').get('/agenda/configuracion'));
      const origen = cfg.catalogos.ORIGEN_PACIENTE[2].id;
      const lote = (pid: string, disp: string) =>
        api(e, 'encargada').post('/sync/operaciones', {
          dispositivoId: disp,
          cursorBase: c,
          operaciones: [
            {
              opId: nuevoId(),
              tipo: 'PACIENTE_CREAR',
              entidadId: pid,
              sinRed: false,
              datos: {
                nombres: 'Carrera',
                apellidos: 'Cupo',
                telefono: `+5025511${Math.floor(Math.random() * 9000 + 1000)}`,
                origenId: origen,
              },
            },
          ],
        });
      const [p1, p2] = [nuevoId(), nuevoId()];
      const rs = await Promise.all([
        lote(p1, randomUUID()),
        lote(p2, randomUUID()),
      ]);
      expect(rs.map((r) => r.status).sort()).toEqual([200, 422]);
      const aplicados = await ctx.prisma.paciente.count({
        where: { id: { in: [p1, p2] } },
      });
      expect(aplicados).toBe(1);
      expect(
        await ctx.prisma.dispositivoSync.count({ where: { usuarioId } }),
      ).toBe(10);
    });

    it('un dispositivo ya registrado conserva su último contacto al empezar el lote (realizadaEn sigue acotado)', async () => {
      const antes = await ctx.prisma.dispositivoSync.findFirstOrThrow({
        where: { usuarioId: e.a.usuarios.asistente.id, dispositivoId: e.disp },
      });
      const c = cuerpo(await pull('asistente', e.disp).expect(200))
        .cursor as string;
      const t0 = Date.now();
      await api(e, 'asistente')
        .post('/sync/operaciones', {
          dispositivoId: e.disp,
          cursorBase: c,
          operaciones: [
            {
              opId: nuevoId(),
              tipo: 'CITA_ATENDER',
              entidadId: nuevoId(),
              versionEsperada: 1,
              sinRed: false,
              datos: {},
            },
          ],
        })
        .expect(200);
      const despues = await ctx.prisma.dispositivoSync.findFirstOrThrow({
        where: { id: antes.id },
      });
      expect(despues.ultimoContactoEn.getTime()).toBeGreaterThanOrEqual(
        t0 - 5000,
      );
    });
  });

  describe('timeout del cupo de dispositivos → 503 REINTENTAR', () => {
    it('si otra transacción retiene el candado del usuario, responde 503 con Retry-After en vez de un error genérico', async () => {
      const usuarioId = e.a.usuarios.doctor.id;
      const prisma = ctx.app.get(PrismaService);
      let soltar!: () => void;
      const compuerta = new Promise<void>((r) => (soltar = r));
      let dentro!: () => void;
      const adentro = new Promise<void>((r) => (dentro = r));
      const reten = prisma.$transaction(
        async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`dispositivos:${usuarioId}`}, 0))`;
          dentro();
          await compuerta;
        },
        { timeout: 30_000 },
      );
      await adentro;
      try {
        const r = await pull('doctor', randomUUID());
        expect(r.status).toBe(503);
        expect(cuerpo(r).codigo).toBe('REINTENTAR');
        expect(r.headers['retry-after']).toBe('2');
      } finally {
        soltar();
        await reten;
      }
    }, 60_000);
  });
});

describe('POST /auth/refresh: límite propio (REFRESH_LIMITE_POR_MIN)', () => {
  let ctx: Contexto;
  beforeAll(async () => {
    ctx = await crearApp();
  });
  afterAll(() => ctx.app.close());

  const refresh = (ip: string) =>
    ctx
      .http()
      .post('/api/v1/auth/refresh')
      .set('X-Forwarded-For', ip)
      .send({ refreshToken: 'token-inexistente' });
  const login = (ip: string) =>
    ctx.http().post('/api/v1/auth/login').set('X-Forwarded-For', ip).send({
      correo: 'nadie@prueba.gt',
      password: 'x',
      cliente: 'MOVIL',
      dispositivoId: randomUUID(),
    });

  it('admite 30 refresh por minuto y por IP (no 10) y responde 429 al pasar; el login sigue en 10', async () => {
    const ip = '10.77.1.1';
    const estados: number[] = [];
    for (let i = 0; i < 32; i++) estados.push((await refresh(ip)).status);
    expect(estados.slice(0, 30).every((s) => s === 401)).toBe(true); // 401 por token inválido, no 429
    expect(estados.slice(30).every((s) => s === 429)).toBe(true);
    const lim = await refresh(ip);
    expect(cuerpo(lim)).toMatchObject({
      statusCode: 429,
      codigo: 'DEMASIADOS_INTENTOS',
    });
    expect(lim.headers['retry-after']).toBeDefined();
    // el contador del refresh no consume el del login (rutas separadas) y el login mantiene su tope de 10
    const ip2 = '10.77.2.2';
    const l: number[] = [];
    for (let i = 0; i < 12; i++) l.push((await login(ip2)).status);
    expect(l.slice(0, 10).every((s) => s !== 429)).toBe(true);
    expect(l[10]).toBe(429);
    expect((await refresh(ip2)).status).toBe(401);
  });
});
