import { randomUUID } from 'node:crypto';
import { exigirCupoConflictos } from '../src/modules/agenda/evaluar-agendamiento';
import { ErrorGoogle, GOOGLE_API } from '../src/modules/google/google-api';
import { GoogleWorker } from '../src/modules/google/google.worker';
import { GoogleTokens } from '../src/modules/google/tokens.service';
import {
  GoogleImportacionService,
  MAX_EVENTOS,
  MAX_PAGINAS_CALENDARIO,
} from '../src/modules/google/importacion.service';
import {
  COOKIE_GOAUTH,
  crearEstado,
  SCOPES_GOOGLE,
  secretoEstado,
} from '../src/modules/google/oauth';
import { Contexto, crearApp } from './helpers/app';
import {
  api,
  crearPaciente,
  cuerpo,
  Entorno,
  nuevoId,
  prepararEntorno,
  proximo,
  sesionDirecta,
} from './helpers/agenda';
import { GoogleApiFalsa } from './helpers/google-api-falsa';

const RETORNO = process.env.GOOGLE_RETORNO_WEB!;
const CORREO = 'clinica.dental@gmail.com';
const CAL_DOC = 'doctora.perez@group.calendar.google.com';

describe('Google Calendar: importación única (e2e, con Google simulada)', () => {
  let ctx: Contexto;
  let fake: GoogleApiFalsa;
  let e: Entorno;
  let d1: string;
  const tick = () => ctx.app.get(GoogleWorker).tick();

  beforeAll(async () => {
    fake = new GoogleApiFalsa();
    ctx = await crearApp((b) => b.overrideProvider(GOOGLE_API).useValue(fake));
    e = await prepararEntorno(ctx, 'go');
    d1 = e.a.usuarios.doctor.id;
  });
  afterAll(() => ctx.app.close());
  beforeEach(() => {
    fake.limpiarFallos();
    fake.revocarOk = true;
    fake.tamanoPagina = 250;
  });

  /** Inicia la conexión y devuelve lo que el navegador llevaría a Google y de vuelta. */
  async function iniciar(
    quien: keyof Entorno['s'],
    correo: string,
    code = randomUUID(),
    extra: { scope?: string; sinRefresh?: boolean } = {},
  ) {
    fake.cuenta(
      correo,
      fake.cuentas.get(correo)?.calendarios.slice(1) ?? [],
      fake.cuentas.get(correo)?.eventos ?? {},
    );
    fake.codigo(code, correo, extra);
    const r = await api(e, quien).post('/agenda/google/conexion').expect(200);
    const url = new URL(cuerpo(r).url);
    const cookie = (r.headers['set-cookie'] as unknown as string[]).find((c) =>
      c.startsWith(`${COOKIE_GOAUTH}=`),
    )!;
    return {
      r,
      url,
      state: url.searchParams.get('state')!,
      nonce: cookie.split(';')[0].split('=')[1],
      cookie,
      code,
    };
  }
  let ipN = 0;
  const volver = (p: {
    state: string;
    nonce?: string | null;
    code?: string;
    error?: string;
    scope?: string;
  }) => {
    const q = new URLSearchParams();
    if (p.code) q.set('code', p.code);
    q.set('state', p.state);
    if (p.error) q.set('error', p.error);
    // Una IP distinta por llamada: el callback tiene su propio límite (10/min por IP).
    const req = ctx
      .http()
      .get(`/api/v1/agenda/google/callback?${q}`)
      .set('X-Forwarded-For', `10.88.${Math.floor(++ipN / 250)}.${ipN % 250}`);
    return p.nonce === null || p.nonce === undefined
      ? req
      : req.set('Cookie', `${COOKIE_GOAUTH}=${p.nonce}`);
  };
  const resultado = (res: {
    status: number;
    headers: Record<string, unknown>;
  }) => {
    expect(res.status).toBe(302);
    const u = new URL(res.headers.location as string);
    expect(`${u.origin}${u.pathname}`).toBe(RETORNO);
    return Object.fromEntries(u.searchParams);
  };
  const conexion = () =>
    ctx.prisma.googleConexion.findUnique({
      where: { clinicaId: e.a.clinicaId },
    });
  async function conectarOk(
    correo = CORREO,
    quien: keyof Entorno['s'] = 'doctor',
  ) {
    const i = await iniciar(quien, correo);
    expect(
      resultado(await volver({ state: i.state, nonce: i.nonce, code: i.code })),
    ).toMatchObject({ resultado: 'ok' });
  }

  describe('roles y estado', () => {
    it('solo DOCTOR y ENCARGADA; ASISTENTE, ADMIN_TECNICO → 403; el estado inicial está vacío', async () => {
      for (const q of ['doctor', 'encargada'] as const) {
        const s = cuerpo(await api(e, q).get('/agenda/google').expect(200));
        expect(s).toMatchObject({
          habilitado: true,
          conectado: false,
          conexion: null,
          importacion: { estado: 'NUNCA', importados: 0 },
        });
      }
      for (const q of ['asistente', 'admin'] as const) {
        await api(e, q).get('/agenda/google').expect(403);
        await api(e, q).post('/agenda/google/conexion').expect(403);
        await api(e, q).get('/agenda/google/calendarios').expect(403);
        await api(e, q)
          .put('/agenda/google/calendarios', {
            versionEsperada: 1,
            modo: 'CLINICA',
            calendarioClinicaId: 'x',
            doctores: [],
          })
          .expect(403);
        await api(e, q)
          .post('/agenda/google/importacion/reintentar')
          .expect(403);
        await api(e, q).del('/agenda/google/conexion').expect(403);
      }
      await ctx.http().get('/api/v1/agenda/google').expect(401);
    });
  });

  describe('OAuth (§1)', () => {
    it('iniciar: URL con scopes de SOLO LECTURA, PKCE y state; cookie de un solo uso; sin tokens en la respuesta', async () => {
      const i = await iniciar('doctor', CORREO);
      expect(i.r.headers['cache-control']).toBe('no-store');
      expect(i.url.origin + i.url.pathname).toBe(
        'https://accounts.google.com/o/oauth2/v2/auth',
      );
      expect(i.url.searchParams.get('scope')).toBe(SCOPES_GOOGLE.join(' '));
      expect(i.url.searchParams.get('scope')).not.toMatch(
        /\.owned|events(\s|$)/,
      );
      expect(Object.fromEntries(i.url.searchParams)).toMatchObject({
        response_type: 'code',
        access_type: 'offline',
        prompt: 'consent',
        code_challenge_method: 'S256',
        redirect_uri: process.env.GOOGLE_REDIRECT_URI,
        client_id: process.env.GOOGLE_CLIENT_ID,
      });
      expect(i.url.searchParams.get('code_challenge')).toMatch(
        /^[A-Za-z0-9_-]{43}$/,
      );
      expect(i.cookie).toMatch(/HttpOnly/i);
      expect(i.cookie).toMatch(/SameSite=Lax/i);
      expect(i.cookie).toMatch(/Path=\/api\/v1\/agenda\/google\/callback/);
      expect(i.cookie).toMatch(/Secure/i);
      expect(JSON.stringify(cuerpo(i.r))).not.toMatch(/token/i);
    });

    it('flujo completo: el callback guarda la conexión cifrada y redirige a la web con resultado=ok', async () => {
      const i = await iniciar('doctor', CORREO);
      const res = await volver({
        state: i.state,
        nonce: i.nonce,
        code: i.code,
      });
      expect(resultado(res)).toEqual({ resultado: 'ok' });
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.headers['referrer-policy']).toBe('no-referrer');
      expect(
        (res.headers['set-cookie'] as unknown as string[]).join(';'),
      ).toMatch(/dentapp_goauth=;/);
      const c = (await conexion())!;
      expect(c).toMatchObject({
        cuentaCorreo: CORREO,
        estado: 'ACTIVA',
        modo: 'POR_DOCTOR',
        conectadoPorId: d1,
        llaveVersion: 1,
      });
      const plano = [...fake.refresh.keys()][0];
      expect(c.refreshTokenCifrado).not.toContain(plano);
      expect(c.refreshTokenCifrado).toMatch(/^v\d+\./i);
      expect(c.scopes).toContain('calendar.events.readonly');
      const filas = JSON.stringify(
        await ctx.prisma.auditoria.findMany({
          where: { clinicaId: e.a.clinicaId },
        }),
      );
      expect(filas).toContain('GOOGLE_CONECTADO');
      expect(filas).not.toMatch(/RT-|AT-|clinica\.dental/);
      const estado = cuerpo(
        await api(e, 'doctor').get('/agenda/google').expect(200),
      );
      expect(estado.conexion).toMatchObject({
        cuentaCorreo: CORREO,
        estado: 'ACTIVA',
        modo: 'POR_DOCTOR',
        version: 1,
      });
      expect(JSON.stringify(estado)).not.toMatch(/RT-|AT-|refresh/i);
      // el código es de un solo uso: repetir el callback con él falla en Google
      const otro = await iniciar('doctor', CORREO, i.code);
      fake.codigos.delete(i.code);
      expect(
        resultado(
          await volver({ state: otro.state, nonce: otro.nonce, code: i.code }),
        ),
      ).toMatchObject({ resultado: 'error', motivo: 'GOOGLE_NO_RESPONDE' });
    });

    it.each([
      [
        'sin cookie',
        (i: any) => ({ state: i.state, nonce: null, code: i.code }),
        'ESTADO_INVALIDO',
      ],
      [
        'cookie de otro nonce',
        (i: any) => ({ state: i.state, nonce: 'otro', code: i.code }),
        'ESTADO_INVALIDO',
      ],
      [
        'state alterado',
        (i: any) => ({
          state: `${i.state.slice(0, -3)}AAA`,
          nonce: i.nonce,
          code: i.code,
        }),
        'ESTADO_INVALIDO',
      ],
      [
        'state basura',
        (i: any) => ({ state: 'basura', nonce: i.nonce, code: i.code }),
        'ESTADO_INVALIDO',
      ],
      [
        'otro error de Google',
        (i: any) => ({ state: i.state, nonce: i.nonce, error: 'server_error' }),
        'GOOGLE_RECHAZO',
      ],
      [
        'sin code',
        (i: any) => ({ state: i.state, nonce: i.nonce }),
        'GOOGLE_RECHAZO',
      ],
    ])(
      'callback rechazado: %s → resultado=error&motivo=%s y nada guardado',
      async (_n, armar, motivo) => {
        const antes = await ctx.prisma.googleConexion.count({
          where: { clinicaId: e.b.clinicaId },
        });
        const i = await iniciar('otro', 'otra.clinica@gmail.com');
        const r = resultado(
          await volver(
            (armar as (i: unknown) => Parameters<typeof volver>[0])(i),
          ),
        );
        expect(r).toEqual({ resultado: 'error', motivo });
        expect(
          await ctx.prisma.googleConexion.count({
            where: { clinicaId: e.b.clinicaId },
          }),
        ).toBe(antes);
      },
    );

    it('access_denied → cancelado; state vencido → ESTADO_INVALIDO; sesión revocada, rol ASISTENTE o clínica distinta → SESION_INVALIDA', async () => {
      const i = await iniciar('otro', 'otra.clinica@gmail.com');
      expect(
        resultado(
          await volver({
            state: i.state,
            nonce: i.nonce,
            error: 'access_denied',
          }),
        ),
      ).toEqual({ resultado: 'cancelado' });
      const secreto = secretoEstado(process.env.GOOGLE_TOKEN_KEY!);
      const viejo = crearEstado(
        secreto,
        { u: e.b.usuarios.doctor.id, s: randomUUID(), c: e.b.clinicaId },
        Date.now() - 11 * 60_000,
      );
      expect(
        resultado(
          await volver({ state: viejo.state, nonce: viejo.nonce, code: 'x' }),
        ),
      ).toMatchObject({ motivo: 'ESTADO_INVALIDO' });
      // sesión que ya no existe / revocada
      const sesionB = await ctx.prisma.sesion.findFirstOrThrow({
        where: { usuarioId: e.b.usuarios.doctor.id },
      });
      const fresco = crearEstado(secreto, {
        u: e.b.usuarios.doctor.id,
        s: sesionB.id,
        c: e.b.clinicaId,
      });
      await ctx.prisma.sesion.update({
        where: { id: sesionB.id },
        data: { revocadaEn: new Date() },
      });
      expect(
        resultado(
          await volver({ state: fresco.state, nonce: fresco.nonce, code: 'x' }),
        ),
      ).toMatchObject({ motivo: 'SESION_INVALIDA' });
      // rol ASISTENTE (aunque el state esté bien firmado)
      const sa = await ctx.prisma.sesion.findFirstOrThrow({
        where: { usuarioId: e.a.usuarios.asistente.id },
      });
      const delAsistente = crearEstado(secreto, {
        u: e.a.usuarios.asistente.id,
        s: sa.id,
        c: e.a.clinicaId,
      });
      expect(
        resultado(
          await volver({
            state: delAsistente.state,
            nonce: delAsistente.nonce,
            code: 'x',
          }),
        ),
      ).toMatchObject({ motivo: 'SESION_INVALIDA' });
      // clínica del state distinta a la del usuario
      const sd = await ctx.prisma.sesion.findFirstOrThrow({
        where: { usuarioId: d1 },
      });
      const cruzada = crearEstado(secreto, {
        u: d1,
        s: sd.id,
        c: e.b.clinicaId,
      });
      expect(
        resultado(
          await volver({
            state: cruzada.state,
            nonce: cruzada.nonce,
            code: 'x',
          }),
        ),
      ).toMatchObject({ motivo: 'SESION_INVALIDA' });
      expect(
        await ctx.prisma.googleConexion.count({
          where: { clinicaId: { in: [e.a.clinicaId, e.b.clinicaId] } },
        }),
      ).toBe(
        await ctx.prisma.googleConexion.count({
          where: { clinicaId: e.a.clinicaId },
        }),
      );
      // se restaura la sesión de B para el resto de pruebas
      await ctx.prisma.sesion.update({
        where: { id: sesionB.id },
        data: { revocadaEn: null },
      });
    });

    it('permisos parciales → permisos_insuficientes y se revoca; sin refresh token → SIN_PERMISO_PERMANENTE; Google caída → GOOGLE_NO_RESPONDE', async () => {
      const parcial = await iniciar('otro', 'parcial@gmail.com', randomUUID(), {
        scope: SCOPES_GOOGLE[0],
      });
      expect(
        resultado(
          await volver({
            state: parcial.state,
            nonce: parcial.nonce,
            code: parcial.code,
          }),
        ),
      ).toEqual({ resultado: 'permisos_insuficientes' });
      expect(fake.revocados.length).toBeGreaterThan(0);
      const sin = await iniciar('otro', 'sinrefresh@gmail.com', randomUUID(), {
        sinRefresh: true,
      });
      expect(
        resultado(
          await volver({ state: sin.state, nonce: sin.nonce, code: sin.code }),
        ),
      ).toEqual({ resultado: 'error', motivo: 'SIN_PERMISO_PERMANENTE' });
      const caida = await iniciar('otro', 'caida@gmail.com');
      fake.fallar('intercambiarCodigo', new ErrorGoogle('RED'));
      expect(
        resultado(
          await volver({
            state: caida.state,
            nonce: caida.nonce,
            code: caida.code,
          }),
        ),
      ).toEqual({ resultado: 'error', motivo: 'GOOGLE_NO_RESPONDE' });
      expect(
        await ctx.prisma.googleConexion.count({
          where: { clinicaId: e.b.clinicaId },
        }),
      ).toBe(0);
    });

    it('GC-12: la conexión de una clínica no existe para otra', async () => {
      await conectarOk();
      const b = cuerpo(await api(e, 'otro').get('/agenda/google').expect(200));
      expect(b).toMatchObject({ conectado: false, conexion: null });
      await api(e, 'otro').del('/agenda/google/conexion').expect(404);
      expect(
        cuerpo(
          await api(e, 'otro').get('/agenda/google/calendarios').expect(409),
        ).codigo,
      ).toBe('GOOGLE_SIN_CONEXION');
      await api(e, 'doctor').del('/agenda/google/conexion').expect(200); // limpieza
    });
  });

  describe('calendarios, importación y cierre (§4)', () => {
    const hora = (n: number) => proximo(3, 8 + n, 0, 6, 0);
    // Viernes: sin citas de otras pruebas, para los casos que no deben chocar.
    const libre = (n: number) => proximo(5, 8 + n, 0, 6, 0);
    const mas = (iso: string, min: number) =>
      new Date(new Date(iso).getTime() + min * 60_000).toISOString();
    const timed = (
      id: string,
      desde: string,
      min: number,
      extra: object = {},
    ) => ({
      id,
      status: 'confirmed',
      start: { dateTime: desde },
      end: { dateTime: mas(desde, min) },
      ...extra,
    });
    let versionConexion = 1;

    async function configurar(eventos: object[]) {
      fake.cuentas.set(CORREO, {
        calendarios: [
          { id: CORREO, nombre: 'Principal', principal: true },
          { id: CAL_DOC, nombre: 'Dra. Pérez', principal: false },
        ],
        eventos: { [CAL_DOC]: eventos as never[] },
      });
      await conectarOk();
      const c = (await conexion())!;
      versionConexion = c.version;
    }
    const guardar = (extra: object = {}) =>
      api(e, 'doctor').put('/agenda/google/calendarios', {
        versionEsperada: versionConexion,
        modo: 'POR_DOCTOR',
        doctores: [{ doctorId: d1, calendarioId: CAL_DOC }],
        ...extra,
      });
    const reiniciar = async () => {
      await ctx.prisma.googleConexion.deleteMany({
        where: { clinicaId: e.a.clinicaId },
      });
      await ctx.prisma.googleImportacion.deleteMany({
        where: { clinicaId: e.a.clinicaId },
      });
      fake.refresh.clear();
    };

    it('lista los calendarios vivos y valida la asignación (cuenta, doctor, versión)', async () => {
      await reiniciar();
      await configurar([]);
      const lista = cuerpo(
        await api(e, 'doctor').get('/agenda/google/calendarios').expect(200),
      ).calendarios;
      expect(lista).toEqual([
        { id: CORREO, nombre: 'Principal', principal: true },
        { id: CAL_DOC, nombre: 'Dra. Pérez', principal: false },
      ]);
      expect(
        cuerpo(
          await guardar({
            doctores: [{ doctorId: d1, calendarioId: 'ajeno@gmail.com' }],
          }).expect(422),
        ).codigo,
      ).toBe('GOOGLE_CALENDARIO_NO_VALIDO');
      await guardar({
        doctores: [{ doctorId: e.b.usuarios.doctor.id, calendarioId: CAL_DOC }],
      }).expect(404);
      await guardar({
        doctores: [
          { doctorId: e.a.usuarios.asistente.id, calendarioId: CAL_DOC },
        ],
      }).expect(422);
      await guardar({
        doctores: [{ doctorId: d1, calendarioId: null }],
      }).expect(422); // nada que importar
      await guardar({ modo: 'CLINICA', calendarioClinicaId: null }).expect(422);
      expect(
        cuerpo(await guardar({ versionEsperada: 99 }).expect(409)).codigo,
      ).toBe('VERSION_DESACTUALIZADA');
      expect(
        await ctx.prisma.googleImportacion.count({
          where: { clinicaId: e.a.clinicaId },
        }),
      ).toBe(0);
      const ok = cuerpo(await guardar().expect(200));
      expect(ok.conexion).toMatchObject({
        modo: 'POR_DOCTOR',
        version: versionConexion + 1,
      });
      expect(
        ok.conexion.doctores.find((d: any) => d.doctorId === d1).calendario,
      ).toEqual({ id: CAL_DOC, nombre: 'Dra. Pérez' });
      expect(ok.importacion.estado).toBe('PENDIENTE');
      const aud = await ctx.prisma.auditoria.findFirst({
        where: {
          clinicaId: e.a.clinicaId,
          accion: 'GOOGLE_CALENDARIOS_CAMBIADOS',
        },
      });
      expect(aud?.cambio).toEqual({
        modo: 'POR_DOCTOR',
        doctores: [{ doctorId: d1, conCalendario: true }],
      });
      expect(JSON.stringify(aud)).not.toContain(CAL_DOC);
    });

    it('importa: expandidos, filtros, todo el día, conflicto con una cita; al terminar revoca y borra los tokens', async () => {
      await reiniciar();
      const { id: p } = await crearPaciente(e, 'doctor');
      const choque = hora(2);
      await api(e, 'doctor')
        .post('/agenda/citas', {
          opId: nuevoId(),
          id: nuevoId(),
          pacienteId: p,
          doctorId: d1,
          inicio: choque,
          duracionMin: 30,
        })
        .expect(201);
      await configurar([
        timed('libre', hora(5), 60),
        timed('choca', choque, 60),
        timed('transparente', hora(6), 60, { transparency: 'transparent' }),
        timed('cancelado', hora(7), 60, { status: 'cancelled' }),
        timed('propio', hora(8), 60, { dentappId: 'x' }),
        timed('rechazado', hora(9), 60, { respuestaPropia: 'declined' }),
        {
          id: 'dia',
          status: 'confirmed',
          start: { date: '2027-01-12' },
          end: { date: '2027-01-13' },
        },
      ]);
      const refresh = [...fake.refresh.keys()][0];
      const cursor0 = cuerpo(
        await api(e, 'asistente').get('/sync/inicial').expect(200),
      ).cursor as string;
      await guardar().expect(200);
      const desde = new Date();
      expect(await tick()).toBeGreaterThan(0);

      const est = cuerpo(
        await api(e, 'doctor').get('/agenda/google').expect(200),
      );
      expect(est.importacion).toMatchObject({
        estado: 'TERMINADA',
        importados: 3,
        enConflicto: 1,
        omitidos: 4,
        truncada: false,
      });
      expect(est).toMatchObject({ conectado: false, conexion: null });
      const bloqueos = await ctx.prisma.bloqueo.findMany({
        where: { clinicaId: e.a.clinicaId, origen: 'GOOGLE' },
        orderBy: { inicio: 'asc' },
      });
      expect(bloqueos).toHaveLength(3);
      for (const b of bloqueos)
        expect(b).toMatchObject({
          tipo: 'GOOGLE',
          origen: 'GOOGLE',
          motivoTexto: null,
          doctorId: d1,
          creadoPorId: d1,
        });
      expect(bloqueos.filter((b) => b.conflicto)).toHaveLength(1);
      expect(bloqueos.find((b) => b.conflicto)!.inicio.toISOString()).toBe(
        new Date(choque).toISOString(),
      );
      const dia = bloqueos.find(
        (b) => b.inicio.toISOString() === '2027-01-12T06:00:00.000Z',
      )!;
      expect(dia.fin.toISOString()).toBe('2027-01-13T06:00:00.000Z');
      // los tokens ya no existen y el permiso se revocó en Google
      expect(await conexion()).toBeNull();
      expect(fake.revocados).toContain(refresh);
      const aud = await ctx.prisma.auditoria.findMany({
        where: {
          creadoEn: { gte: desde },
          clinicaId: e.a.clinicaId,
          accion: {
            in: ['GOOGLE_IMPORTACION_TERMINADA', 'GOOGLE_DESCONECTADO'],
          },
        },
        orderBy: { creadoEn: 'asc' },
      });
      expect(aud.map((a) => a.accion).sort()).toEqual([
        'GOOGLE_DESCONECTADO',
        'GOOGLE_IMPORTACION_TERMINADA',
      ]);
      expect(
        aud.find((a) => a.accion === 'GOOGLE_IMPORTACION_TERMINADA')!.cambio,
      ).toEqual({ importados: 3, enConflicto: 1, omitidos: 4 });
      expect(
        aud.find((a) => a.accion === 'GOOGLE_DESCONECTADO')!.cambio,
      ).toEqual({ motivo: 'IMPORTACION_TERMINADA', revocadoEnGoogle: true });
      // el móvil los recibe por el pull normal, con su origen
      const pull = cuerpo(
        await api(e, 'asistente')
          .get(`/sync/cambios?desde=${cursor0}`)
          .expect(200),
      );
      const deGoogle = pull.bloqueos.filter((b: any) => b.origen === 'GOOGLE');
      expect(deGoogle).toHaveLength(3);
      expect(deGoogle.filter((b: any) => b.conflicto)).toHaveLength(1);
      // los bloqueos importados no consumen el tope de conflictos del usuario que importó
      await ctx.prisma.bloqueo.updateMany({
        where: { clinicaId: e.a.clinicaId, origen: 'GOOGLE' },
        data: { conflicto: true },
      });
      await expect(
        ctx.prisma.$transaction((tx) =>
          exigirCupoConflictos(tx, {
            clinicaId: e.a.clinicaId,
            actor: { id: d1 },
            maxConflictos: 1,
          }),
        ),
      ).resolves.toBeUndefined();
    });

    it('una cita SOLICITADA (portal) también ocupa el horario: el evento que la cruza queda en conflicto', async () => {
      await reiniciar();
      const { id: p } = await crearPaciente(e, 'doctor');
      const choque = hora(3);
      const cid = nuevoId();
      await api(e, 'doctor')
        .post('/agenda/citas', {
          opId: nuevoId(),
          id: cid,
          pacienteId: p,
          doctorId: d1,
          inicio: choque,
          duracionMin: 30,
        })
        .expect(201);
      await ctx.prisma.cita.update({
        where: { id: cid },
        data: { estado: 'SOLICITADA' },
      });
      await configurar([timed('choca-solicitada', choque, 60)]);
      await guardar().expect(200);
      expect(await tick()).toBeGreaterThan(0);
      const est = cuerpo(
        await api(e, 'doctor').get('/agenda/google').expect(200),
      );
      expect(est.importacion).toMatchObject({
        estado: 'TERMINADA',
        importados: 1,
        enConflicto: 1,
      });
    });

    it('terminada la importación no se puede reconectar ni reimportar (una sola vez)', async () => {
      expect(
        cuerpo(
          await api(e, 'doctor').post('/agenda/google/conexion').expect(409),
        ).codigo,
      ).toBe('GOOGLE_IMPORTACION_YA_REALIZADA');
      const i = await iniciar('doctor', CORREO).catch(() => null);
      expect(i).toBeNull();
      await api(e, 'doctor').get('/agenda/google/calendarios').expect(409);
      expect(await tick()).toBe(0);
    });

    it('es reanudable: un fallo a mitad se reintenta con espera y no duplica ni cuenta de más', async () => {
      await reiniciar();
      await ctx.prisma.bloqueo.deleteMany({
        where: { clinicaId: e.a.clinicaId, origen: 'GOOGLE' },
      });
      fake.tamanoPagina = 2;
      await configurar(
        [0, 1, 2, 3, 4].map((n) => timed(`ev${n}`, libre(n), 30)),
      );
      await guardar().expect(200);
      const importacion = ctx.app.get(GoogleImportacionService);
      expect(await importacion.paso()).toBe(true); // página 1
      fake.fallar('listarEventos', new ErrorGoogle('SERVIDOR', 503));
      expect(await importacion.paso()).toBe(true); // página 2 falla
      let imp = await ctx.prisma.googleImportacion.findUniqueOrThrow({
        where: { clinicaId: e.a.clinicaId },
      });
      expect(imp).toMatchObject({
        estado: 'EN_CURSO',
        intentos: 1,
        importados: 2,
      });
      expect(imp.proximoIntento.getTime()).toBeGreaterThan(Date.now());
      expect(await importacion.paso()).toBe(false); // todavía no toca
      await ctx.prisma.googleImportacion.update({
        where: { id: imp.id },
        // Un minuto atrás: el reloj de la BD (Docker) puede ir unos segundos por detrás del de la máquina.
        data: { proximoIntento: new Date(Date.now() - 60_000) },
      });
      await tick();
      imp = await ctx.prisma.googleImportacion.findUniqueOrThrow({
        where: { clinicaId: e.a.clinicaId },
      });
      expect(imp).toMatchObject({
        estado: 'TERMINADA',
        importados: 5,
        enConflicto: 0,
        omitidos: 0,
      });
      expect(
        await ctx.prisma.bloqueo.count({
          where: { clinicaId: e.a.clinicaId, origen: 'GOOGLE' },
        }),
      ).toBe(5);
    });

    it('un fallo definitivo deja la importación FALLIDA; solo entonces se puede reintentar a mano', async () => {
      await reiniciar();
      await ctx.prisma.bloqueo.deleteMany({
        where: { clinicaId: e.a.clinicaId, origen: 'GOOGLE' },
      });
      await configurar([timed('uno', hora(1), 30)]);
      await guardar().expect(200);
      expect(
        cuerpo(
          await api(e, 'doctor')
            .post('/agenda/google/importacion/reintentar')
            .expect(409),
        ).codigo,
      ).toBe('GOOGLE_IMPORTACION_NO_FALLIDA');
      fake.fallar('listarEventos', new ErrorGoogle('NO_AUTORIZADO', 403), 5);
      await tick();
      const est = cuerpo(
        await api(e, 'doctor').get('/agenda/google').expect(200),
      );
      expect(est.importacion).toMatchObject({
        estado: 'FALLIDA',
        error: 'NO_AUTORIZADO',
      });
      expect(est.conectado).toBe(true); // los tokens siguen mientras haya algo que reintentar
      fake.limpiarFallos();
      const r = await api(e, 'doctor')
        .post('/agenda/google/importacion/reintentar')
        .expect(202);
      expect(cuerpo(r).importacion.estado).toBe('PENDIENTE');
      await tick();
      expect(
        cuerpo(await api(e, 'doctor').get('/agenda/google').expect(200))
          .importacion,
      ).toMatchObject({ estado: 'TERMINADA', importados: 1 });
    });

    it('permiso revocado en Google (invalid_grant): la conexión queda REVOCADA y al reconectar se reanuda', async () => {
      await reiniciar();
      await ctx.prisma.bloqueo.deleteMany({
        where: { clinicaId: e.a.clinicaId, origen: 'GOOGLE' },
      });
      await configurar([timed('uno', libre(1), 30)]);
      await guardar().expect(200);
      // El access token de guardar() sigue en memoria: se olvida para forzar el refresh que va a fallar.
      ctx.app.get(GoogleTokens).olvidar((await conexion())!.id);
      fake.fallar('refrescar', new ErrorGoogle('INVALID_GRANT', 400));
      await tick();
      expect((await conexion())!.estado).toBe('REVOCADA');
      expect(
        await ctx.prisma.auditoria.count({
          where: {
            clinicaId: e.a.clinicaId,
            accion: 'GOOGLE_PERMISO_REVOCADO',
          },
        }),
      ).toBeGreaterThan(0);
      expect(await tick()).toBe(0); // pausada hasta reconectar
      expect(
        cuerpo(
          await api(e, 'doctor').get('/agenda/google/calendarios').expect(409),
        ).codigo,
      ).toBe('GOOGLE_PERMISO_CADUCADO');
      await conectarOk(); // misma cuenta: conserva calendarios y la importación continúa
      expect((await conexion())!.estado).toBe('ACTIVA');
      await tick();
      expect(
        cuerpo(await api(e, 'doctor').get('/agenda/google').expect(200))
          .importacion,
      ).toMatchObject({ estado: 'TERMINADA', importados: 1 });
    });

    it('reconectar con OTRA cuenta avisa, borra los calendarios elegidos y revoca el token anterior', async () => {
      await reiniciar();
      await configurar([timed('uno', hora(1), 30)]);
      await guardar().expect(200);
      const anterior = [...fake.refresh.keys()][0];
      fake.cuenta('otra.cuenta@gmail.com');
      const i = await iniciar('encargada', 'otra.cuenta@gmail.com');
      expect(
        resultado(
          await volver({ state: i.state, nonce: i.nonce, code: i.code }),
        ),
      ).toEqual({ resultado: 'ok', aviso: 'OTRA_CUENTA' });
      expect(fake.revocados).toContain(anterior);
      const c = (await conexion())!;
      expect(c).toMatchObject({
        cuentaCorreo: 'otra.cuenta@gmail.com',
        modo: 'POR_DOCTOR',
        calendarioClinicaId: null,
        conectadoPorId: e.a.usuarios.encargada.id,
      });
      expect(
        await ctx.prisma.googleCalendarioDoctor.count({
          where: { conexionId: c.id },
        }),
      ).toBe(0);
    });

    it('desconectar/cancelar: borra los tokens, revoca en Google (o avisa si falla) y deja la importación incompleta', async () => {
      await reiniciar();
      await configurar([timed('uno', hora(1), 30)]);
      await guardar().expect(200);
      const refresh = [...fake.refresh.keys()].pop()!;
      const r = await api(e, 'doctor')
        .del('/agenda/google/conexion')
        .expect(200);
      expect(cuerpo(r)).toEqual({ revocadoEnGoogle: true });
      expect(fake.revocados).toContain(refresh);
      expect(await conexion()).toBeNull();
      expect(
        await ctx.prisma.googleCalendarioDoctor.count({
          where: { clinicaId: e.a.clinicaId },
        }),
      ).toBe(0);
      expect(
        cuerpo(await api(e, 'doctor').get('/agenda/google').expect(200))
          .importacion,
      ).toMatchObject({ estado: 'FALLIDA', error: 'DESCONECTADA' });
      await api(e, 'doctor').del('/agenda/google/conexion').expect(404);
      // si Google no confirma la revocación: desconexión parcial, pero los tokens ya no están
      await conectarOk();
      fake.revocarOk = false;
      expect(
        cuerpo(
          await api(e, 'doctor').del('/agenda/google/conexion').expect(200),
        ),
      ).toEqual({ revocadoEnGoogle: false });
      expect(await conexion()).toBeNull();
    });

    it('el título de los eventos nunca se pide a Google ni se guarda: el motivo del bloqueo importado es nulo', async () => {
      const llamadas = fake.llamadas.filter(
        (l) => l.metodo === 'listarEventos',
      );
      expect(llamadas.length).toBeGreaterThan(0);
      const motivos = await ctx.prisma.bloqueo.findMany({
        where: { clinicaId: e.a.clinicaId, origen: 'GOOGLE' },
        select: { motivoTexto: true },
      });
      expect(motivos.every((m) => m.motivoTexto === null)).toBe(true);
      void sesionDirecta;
    });

    describe('endurecimiento (revisión de seguridad)', () => {
      const impDeClinica = () =>
        ctx.prisma.googleImportacion.findUniqueOrThrow({
          where: { clinicaId: e.a.clinicaId },
        });

      it('el cierre es atómico: la última página marca TERMINADA y borra los tokens en la misma transacción, aunque la revocación se caiga', async () => {
        await reiniciar();
        await configurar([timed('a', libre(1), 30)]);
        await guardar().expect(200);
        const refresh = [...fake.refresh.keys()].pop()!;
        const espia = jest
          .spyOn(fake, 'revocar')
          .mockRejectedValueOnce(new Error('caída tras el commit'));
        await ctx.app.get(GoogleImportacionService).paso();
        espia.mockRestore();
        expect(await conexion()).toBeNull();
        expect(await impDeClinica()).toMatchObject({
          estado: 'TERMINADA',
          importados: 1,
        });
        expect(fake.revocados).not.toContain(refresh); // se cayó: el usuario puede revocar desde su cuenta de Google
      });

      it('el tick limpia una importación TERMINADA que aún conserva la conexión (revoca y borra los tokens)', async () => {
        await reiniciar();
        await configurar([]);
        await guardar().expect(200);
        const refresh = [...fake.refresh.keys()].pop()!;
        await ctx.prisma.googleImportacion.update({
          where: { clinicaId: e.a.clinicaId },
          data: { estado: 'TERMINADA', terminadaEn: new Date() },
        });
        await tick();
        expect(await conexion()).toBeNull();
        expect(fake.revocados).toContain(refresh);
        expect((await impDeClinica()).estado).toBe('TERMINADA');
      });

      it('el worker no tiene efecto si la configuración cambió durante la página (versión)', async () => {
        await reiniciar();
        await ctx.prisma.bloqueo.deleteMany({
          where: { clinicaId: e.a.clinicaId, origen: 'GOOGLE' },
        });
        await configurar([timed('a', libre(1), 30), timed('b', libre(2), 30)]);
        await guardar().expect(200);
        const original = fake.listarEventos.bind(fake);
        const espia = jest
          .spyOn(fake, 'listarEventos')
          .mockImplementationOnce(async (...args) => {
            await ctx.prisma.googleImportacion.update({
              where: { clinicaId: e.a.clinicaId },
              data: { version: { increment: 1 } },
            });
            return original(...args);
          });
        await ctx.app.get(GoogleImportacionService).paso();
        espia.mockRestore();
        expect(
          await ctx.prisma.bloqueo.count({
            where: { clinicaId: e.a.clinicaId, origen: 'GOOGLE' },
          }),
        ).toBe(0);
        expect(await impDeClinica()).toMatchObject({
          estado: 'PENDIENTE',
          importados: 0,
        });
        expect(await conexion()).not.toBeNull();
      });

      it('PUT /calendarios responde 409 mientras la importación está EN_CURSO', async () => {
        await reiniciar();
        fake.tamanoPagina = 1;
        await configurar([timed('a', libre(1), 30), timed('b', libre(2), 30)]);
        await guardar().expect(200);
        await ctx.app.get(GoogleImportacionService).paso();
        expect((await impDeClinica()).estado).toBe('EN_CURSO');
        const c = (await conexion())!;
        versionConexion = c.version;
        expect(cuerpo(await guardar().expect(409)).codigo).toBe(
          'GOOGLE_IMPORTACION_EN_CURSO',
        );
      });

      it('callback: si la importación termina mientras se conecta, no se guarda la conexión y se revoca', async () => {
        await reiniciar();
        await ctx.prisma.googleImportacion.create({
          data: {
            clinicaId: e.a.clinicaId,
            iniciadaPorId: d1,
            ventanaDesde: new Date(),
            ventanaHasta: new Date(Date.now() + 86_400_000),
            calendarios: [],
          },
        });
        fake.cuenta(CORREO);
        const i = await iniciar('doctor', CORREO);
        const original = fake.listarCalendarios.bind(fake);
        const espia = jest
          .spyOn(fake, 'listarCalendarios')
          .mockImplementationOnce(async (t) => {
            await ctx.prisma.googleImportacion.update({
              where: { clinicaId: e.a.clinicaId },
              data: { estado: 'TERMINADA', terminadaEn: new Date() },
            });
            return original(t);
          });
        const r = resultado(
          await volver({ state: i.state, nonce: i.nonce, code: i.code }),
        );
        espia.mockRestore();
        expect(r).toMatchObject({ resultado: 'error', motivo: 'YA_IMPORTADO' });
        expect(await conexion()).toBeNull();
        expect(fake.revocados.length).toBeGreaterThan(0);
      });

      it('callback: un usuario que debe cambiar su contraseña ya no es válido (misma validación que el guard)', async () => {
        await reiniciar();
        const i = await iniciar('doctor', CORREO);
        await ctx.prisma.usuario.update({
          where: { id: d1 },
          data: { debeCambiarPassword: true },
        });
        try {
          expect(
            resultado(
              await volver({ state: i.state, nonce: i.nonce, code: i.code }),
            ),
          ).toMatchObject({ resultado: 'error', motivo: 'SESION_INVALIDA' });
        } finally {
          await ctx.prisma.usuario.update({
            where: { id: d1 },
            data: { debeCambiarPassword: false },
          });
        }
        expect(await conexion()).toBeNull();
      });

      it('un evento que hace fallar el mapeo cuenta como omitido y no detiene la importación; importados cuenta los insertados', async () => {
        await reiniciar();
        await ctx.prisma.bloqueo.deleteMany({
          where: { clinicaId: e.a.clinicaId, origen: 'GOOGLE' },
        });
        await configurar([
          timed('ok', libre(1), 30),
          { id: 'roto', status: 'confirmed', start: null, end: null },
          {
            id: 'roto2',
            status: 'confirmed',
            start: { date: 'xx' },
            end: { date: 'yy' },
          },
        ]);
        await guardar().expect(200);
        await tick();
        expect(await impDeClinica()).toMatchObject({
          estado: 'TERMINADA',
          importados: 1,
          omitidos: 2,
        });
      });

      it('el tope de eventos recorta la página: no se inserta más de lo permitido y queda TRUNCADA', async () => {
        await reiniciar();
        await ctx.prisma.bloqueo.deleteMany({
          where: { clinicaId: e.a.clinicaId, origen: 'GOOGLE' },
        });
        await configurar([1, 2, 3].map((n) => timed(`tope${n}`, libre(n), 30)));
        await guardar().expect(200);
        await ctx.prisma.googleConexion.deleteMany({
          where: { clinicaId: { not: e.a.clinicaId } },
        });
        await ctx.prisma.googleImportacion.update({
          where: { clinicaId: e.a.clinicaId },
          data: { importados: MAX_EVENTOS - 1 },
        });
        await ctx.app.get(GoogleImportacionService).paso();
        expect(await impDeClinica()).toMatchObject({
          estado: 'TERMINADA',
          errorCodigo: 'TRUNCADA',
          importados: MAX_EVENTOS,
        });
        expect(
          await ctx.prisma.bloqueo.count({
            where: { clinicaId: e.a.clinicaId, origen: 'GOOGLE' },
          }),
        ).toBe(1);
      });

      it('tope de páginas por calendario: una paginación sin fin se corta como TRUNCADA', async () => {
        await reiniciar();
        await configurar([]);
        await guardar().expect(200);
        // Restos de otras ejecuciones (otras clínicas) no deben contar como páginas de esta.
        await ctx.prisma.googleConexion.deleteMany({
          where: { clinicaId: { not: e.a.clinicaId } },
        });
        const espia = jest
          .spyOn(fake, 'listarEventos')
          .mockResolvedValue({ eventos: [], siguiente: 'sin-fin' });
        const importacion = ctx.app.get(GoogleImportacionService);
        let vueltas = 0;
        while (await importacion.paso()) {
          if (++vueltas > MAX_PAGINAS_CALENDARIO + 5) break;
        }
        espia.mockRestore();
        expect(vueltas).toBe(MAX_PAGINAS_CALENDARIO);
        expect(await impDeClinica()).toMatchObject({
          estado: 'TERMINADA',
          errorCodigo: 'TRUNCADA',
        });
        expect(await conexion()).toBeNull();
      });
    });
  });
});
