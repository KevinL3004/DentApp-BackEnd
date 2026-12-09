import { bloquearClinica } from '../src/common/bloquear-clinica';
import { Contexto, crearApp, iniciarSesion, bearer } from './helpers/app';
import {
  api,
  cuerpo,
  Entorno,
  nuevoId,
  prepararEntorno,
  proximo,
} from './helpers/agenda';
import { crearPaciente } from './helpers/agenda';

describe('Agenda: candados, cursor y cuenta desactivada (e2e)', () => {
  let ctx: Contexto;
  let e: Entorno;
  beforeAll(async () => {
    ctx = await crearApp();
    e = await prepararEntorno(ctx, 'cc');
  });
  afterAll(() => ctx.app.close());

  it('orden de candados clinicas → sync_contador → resto: mezcla concurrente sin interbloqueos ni números repetidos', async () => {
    const d1 = e.a.usuarios.doctor.id;
    const d2 = e.a.usuarios.doctor2.id;
    const pacientes = await Promise.all(
      [0, 1, 2].map(() => crearPaciente(e, 'doctor')),
    );
    const cfg = cuerpo(await api(e, 'doctor').get('/agenda/configuracion'));
    const bloq = nuevoId();
    const tareas = [
      api(e, 'doctor').post(`/usuarios/${d2}/desactivacion`),
      api(e, 'encargada').patch(`/usuarios/${e.a.usuarios.asistente.id}`, {
        nombre: 'Nombre nuevo',
        version: 1,
      }),
      api(e, 'doctor').put('/agenda/montos', {
        montoAnticipo: '210',
        montoCancelacion: '110',
        versionEsperada: cfg.clinica.version,
      }),
      api(e, 'doctor').put('/agenda/horarios/clinica', {
        dias: cfg.horarioClinica.dias,
        versionEsperada: cfg.horarioClinica.version,
      }),
      api(e, 'encargada').post('/agenda/sillones', {
        nombre: `Concurrente ${Date.now()}`,
      }),
      ...pacientes.map((p, i) =>
        api(e, 'asistente').post('/agenda/citas', {
          opId: nuevoId(),
          id: nuevoId(),
          pacienteId: p.id,
          doctorId: d1,
          inicio: proximo(2, 9 + i, 0, 3, 40),
        }),
      ),
      api(e, 'doctor').post('/sync/operaciones', {
        dispositivoId: e.disp,
        cursorBase: cuerpo(await api(e, 'doctor').get('/sync/inicial')).cursor,
        operaciones: [
          {
            opId: nuevoId(),
            tipo: 'BLOQUEO_CREAR',
            entidadId: bloq,
            sinRed: false,
            datos: {
              inicio: proximo(3, 9, 0, 3, 41),
              fin: proximo(3, 10, 0, 3, 41),
              tipo: 'CURSO',
            },
          },
        ],
      }),
    ];
    const rs = await Promise.all(tareas);
    expect(rs.map((r) => r.status).filter((s) => s >= 500)).toEqual([]);
    // montos y horario comparten la versión de la clínica: el horario puede ganar y dejar 409 a los montos
    expect([200, 409]).toContain(rs[2].status);
    expect([rs[0].status, rs[1].status, rs[3].status, rs[4].status]).toEqual([
      200, 200, 200, 201,
    ]);
    expect(rs.slice(5, 8).map((r) => r.status)).toEqual([201, 201, 201]);
    expect(cuerpo(rs[8]).resultados[0].resultado).toBe('APLICADA');
    // los cambioSeq de la clínica son únicos entre todas las tablas sincronizables
    const filas = await ctx.prisma.$queryRaw<
      { total: bigint; distintos: bigint; maximo: number; valor: number }[]
    >`
      SELECT count(*) AS total, count(DISTINCT s) AS distintos, max(s) AS maximo,
             (SELECT valor FROM sync_contador WHERE "clinicaId" = ${e.a.clinicaId}::uuid) AS valor
      FROM (
        SELECT "cambioSeq" AS s FROM citas WHERE "clinicaId" = ${e.a.clinicaId}::uuid
        UNION ALL SELECT "cambioSeq" FROM pacientes WHERE "clinicaId" = ${e.a.clinicaId}::uuid
        UNION ALL SELECT "cambioSeq" FROM cargos WHERE "clinicaId" = ${e.a.clinicaId}::uuid
        UNION ALL SELECT "cambioSeq" FROM sillones WHERE "clinicaId" = ${e.a.clinicaId}::uuid
        UNION ALL SELECT "cambioSeq" FROM bloqueos WHERE "clinicaId" = ${e.a.clinicaId}::uuid
        UNION ALL SELECT "cambioSeq" FROM horarios_atencion WHERE "clinicaId" = ${e.a.clinicaId}::uuid
        UNION ALL SELECT "cambioSeq" FROM catalogo_entradas WHERE "clinicaId" = ${e.a.clinicaId}::uuid
        UNION ALL SELECT "cambioSeq" FROM usuarios WHERE "clinicaId" = ${e.a.clinicaId}::uuid AND "cambioSeq" > 0
      ) t`;
    expect(Number(filas[0].total)).toBe(Number(filas[0].distintos));
    expect(Number(filas[0].valor)).toBeGreaterThanOrEqual(
      Number(filas[0].maximo),
    );
  });

  it('el cursor nunca salta una fila confirmada tarde (transacciones intercaladas)', async () => {
    const c0 = cuerpo(await api(e, 'asistente').get('/sync/inicial'))
      .cursor as string;
    let liberar!: () => void;
    const compuerta = new Promise<void>((r) => (liberar = r));
    let dentro!: () => void;
    const adentro = new Promise<void>((r) => (dentro = r));
    const t1 = ctx.prisma.$transaction(async (tx) => {
      await bloquearClinica(tx, e.a.clinicaId);
      await tx.sillon.create({
        data: { clinicaId: e.a.clinicaId, nombre: `Tarde A ${Date.now()}` },
      });
      dentro();
      await compuerta;
    });
    await adentro;
    const t2 = ctx.prisma.$transaction(async (tx) => {
      await bloquearClinica(tx, e.a.clinicaId);
      await tx.sillon.create({
        data: { clinicaId: e.a.clinicaId, nombre: `Tarde B ${Date.now()}` },
      });
    });
    // mientras la primera sigue abierta, un pull no ve nada ni avanza más allá de lo confirmado
    const medio = cuerpo(
      await api(e, 'asistente').get(`/sync/cambios?desde=${c0}`).expect(200),
    );
    expect(medio.sillones).toEqual([]);
    liberar();
    await Promise.all([t1, t2]);
    const despues = cuerpo(
      await api(e, 'asistente')
        .get(`/sync/cambios?desde=${medio.cursor}`)
        .expect(200),
    );
    expect(despues.sillones.map((s: any) => s.nombre.slice(0, 7))).toEqual([
      'Tarde A',
      'Tarde B',
    ]);
    expect(despues.sillones[0].cambioSeq).toBeLessThan(
      despues.sillones[1].cambioSeq,
    );
  });

  it('CUENTA_DESACTIVADA: el móvil borra datos solo con este código; otras causas siguen siendo SESION_INVALIDA', async () => {
    const quien = e.a.usuarios.encargada;
    const sesion = await iniciarSesion(ctx, quien, { cliente: 'MOVIL' });
    const otra = await iniciarSesion(ctx, e.a.usuarios.asistente, {
      cliente: 'MOVIL',
    });
    await ctx
      .http()
      .get('/api/v1/sync/inicial')
      .set('Authorization', bearer(sesion))
      .expect(200);
    await api(e, 'doctor')
      .post(`/usuarios/${quien.id}/desactivacion`)
      .expect(200);
    const r1 = await ctx
      .http()
      .get('/api/v1/sync/inicial')
      .set('Authorization', bearer(sesion))
      .expect(401);
    expect(cuerpo(r1).codigo).toBe('CUENTA_DESACTIVADA');
    const r2 = await ctx
      .http()
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: sesion.refreshToken })
      .expect(401);
    expect(cuerpo(r2).codigo).toBe('CUENTA_DESACTIVADA');
    // el login de una cuenta desactivada sigue siendo el 401 genérico
    const login = await ctx
      .http()
      .post('/api/v1/auth/login')
      .set('X-Forwarded-For', '10.9.9.9')
      .send({
        correo: quien.correo,
        password: 'caballo-azul-reloj-nube',
        cliente: 'MOVIL',
        dispositivoId: nuevoId(),
      })
      .expect(401);
    expect(cuerpo(login).codigo).not.toBe('CUENTA_DESACTIVADA');
    // cierre de sesión normal → SESION_INVALIDA (conserva los datos)
    await ctx
      .http()
      .post('/api/v1/auth/logout')
      .set('Authorization', bearer(otra))
      .send({})
      .expect(204);
    const r3 = await ctx
      .http()
      .get('/api/v1/sync/inicial')
      .set('Authorization', bearer(otra))
      .expect(401);
    expect(cuerpo(r3).codigo).toBe('SESION_INVALIDA');
    const r4 = await ctx
      .http()
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: otra.refreshToken })
      .expect(401);
    expect(cuerpo(r4).codigo).toBe('SESION_INVALIDA');
  });
});
