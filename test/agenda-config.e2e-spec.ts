import { Contexto, crearApp, ORIGEN } from './helpers/app';
import {
  api,
  crearPaciente,
  cuerpo,
  Entorno,
  nuevoId,
  prepararEntorno,
  proximo,
} from './helpers/agenda';

describe('Agenda: configuración (e2e)', () => {
  let ctx: Contexto;
  let e: Entorno;
  beforeAll(async () => {
    ctx = await crearApp();
    e = await prepararEntorno(ctx, 'cf');
  });
  afterAll(() => ctx.app.close());

  it('rol × ruta de configuración: G sí; ASISTENTE, ADMIN_TECNICO → 403', async () => {
    for (const q of ['doctor', 'encargada'] as const)
      await api(e, q).get('/agenda/configuracion').expect(200);
    for (const q of ['asistente', 'admin'] as const) {
      await api(e, q).get('/agenda/configuracion').expect(403);
      await api(e, q)
        .put('/agenda/montos', {
          montoAnticipo: '1.00',
          montoCancelacion: '1.00',
          versionEsperada: 1,
        })
        .expect(403);
      await api(e, q).post('/agenda/sillones', { nombre: 'X' }).expect(403);
      await api(e, q)
        .get(
          '/agenda/bloqueos?desde=2026-12-01T00:00:00Z&hasta=2026-12-30T00:00:00Z',
        )
        .expect(403);
    }
  });

  it('una clínica nueva trae horario provisional, catálogos base y contador', async () => {
    const c = cuerpo(
      await api(e, 'doctor').get('/agenda/configuracion').expect(200),
    );
    expect(c.clinica).toMatchObject({
      horarioProvisional: true,
      montoAnticipo: '200.00',
      montoCancelacion: '100.00',
    });
    expect(c.horarioClinica.dias).toHaveLength(7);
    expect(c.catalogos.ORIGEN_PACIENTE.map((x: any) => x.codigo)).toContain(
      'OTRO',
    );
    expect(c.catalogos.MOTIVO_CANCELACION).toHaveLength(7);
    expect(c.doctores).toHaveLength(2);
  });

  it('horario: valida, guarda, quita lo provisional y detecta versión vieja', async () => {
    const c = cuerpo(await api(e, 'doctor').get('/agenda/configuracion'));
    const dias = c.horarioClinica.dias;
    const malo = dias.map((d: any) => ({ ...d }));
    malo[0].apertura = 1200;
    const r1 = await api(e, 'doctor')
      .put('/agenda/horarios/clinica', {
        dias: malo,
        versionEsperada: c.horarioClinica.version,
      })
      .expect(422);
    expect(cuerpo(r1).codigo).toBe('HORARIO_INVALIDO');
    const r2 = await api(e, 'encargada')
      .put('/agenda/horarios/clinica', {
        dias,
        versionEsperada: c.horarioClinica.version,
      })
      .expect(200);
    expect(cuerpo(r2).horario.version).toBe(c.horarioClinica.version + 1);
    const r3 = await api(e, 'doctor')
      .put('/agenda/horarios/clinica', {
        dias,
        versionEsperada: c.horarioClinica.version,
      })
      .expect(409);
    expect(cuerpo(r3).codigo).toBe('VERSION_DESACTUALIZADA');
    const c2 = cuerpo(await api(e, 'doctor').get('/agenda/configuracion'));
    expect(c2.clinica.horarioProvisional).toBe(false);
  });

  it('horario por doctor: crear, versión obligatoria al repetir, quitar; doctor de otra clínica → 404', async () => {
    const dias = cuerpo(await api(e, 'doctor').get('/agenda/configuracion'))
      .horarioClinica.dias;
    const d = e.a.usuarios.doctor2.id;
    const r = await api(e, 'doctor')
      .put(`/agenda/horarios/doctores/${d}`, { dias })
      .expect(200);
    await api(e, 'doctor')
      .put(`/agenda/horarios/doctores/${d}`, { dias })
      .expect(409);
    await api(e, 'doctor')
      .put(`/agenda/horarios/doctores/${e.b.usuarios.doctor.id}`, { dias })
      .expect(404);
    await api(e, 'doctor')
      .put(`/agenda/horarios/doctores/${e.a.usuarios.asistente.id}`, { dias })
      .expect(422);
    const v = cuerpo(r).horario.version;
    const del = await api(e, 'doctor')
      .del(`/agenda/horarios/doctores/${d}?versionEsperada=${v}`)
      .expect(200);
    expect(cuerpo(del).citasFueraDeHorario).toEqual([]);
  });

  it('montos: formato, tope y versión', async () => {
    const v = cuerpo(await api(e, 'doctor').get('/agenda/configuracion'))
      .clinica.version;
    expect(
      cuerpo(
        await api(e, 'doctor')
          .put('/agenda/montos', {
            montoAnticipo: '1.5',
            montoCancelacion: '1.00',
            versionEsperada: v,
          })
          .expect(422),
      ).codigo,
    ).toBe('MONTO_INVALIDO');
    expect(
      cuerpo(
        await api(e, 'doctor')
          .put('/agenda/montos', {
            montoAnticipo: '20000.01',
            montoCancelacion: '1.00',
            versionEsperada: v,
          })
          .expect(422),
      ).codigo,
    ).toBe('MONTO_INVALIDO');
    const ok = await api(e, 'doctor')
      .put('/agenda/montos', {
        montoAnticipo: '250',
        montoCancelacion: '120.50',
        versionEsperada: v,
      })
      .expect(200);
    expect(cuerpo(ok)).toMatchObject({
      montoAnticipo: '250.00',
      montoCancelacion: '120.50',
    });
    await api(e, 'doctor')
      .put('/agenda/montos', {
        montoAnticipo: '250',
        montoCancelacion: '120.50',
        versionEsperada: v,
      })
      .expect(409);
    // restaurar para otras pruebas de esta clínica
    await api(e, 'doctor')
      .put('/agenda/montos', {
        montoAnticipo: '200',
        montoCancelacion: '100',
        versionEsperada: v + 1,
      })
      .expect(200);
  });

  it('sillones: nombre único sin distinguir mayúsculas, desactivar lista citas afectadas', async () => {
    const s = cuerpo(
      await api(e, 'doctor')
        .post('/agenda/sillones', { nombre: 'Sillón 1' })
        .expect(201),
    );
    expect(
      cuerpo(
        await api(e, 'doctor')
          .post('/agenda/sillones', { nombre: 'sillón 1' })
          .expect(409),
      ).codigo,
    ).toBe('NOMBRE_DUPLICADO');
    const r = await api(e, 'doctor')
      .patch(`/agenda/sillones/${s.id}`, {
        activo: false,
        versionEsperada: s.version,
      })
      .expect(200);
    expect(cuerpo(r).sillon.activo).toBe(false);
    expect(cuerpo(r).citasFuturasAfectadas).toEqual([]);
  });

  it('catálogos: crear, duplicado, OTRO no se desactiva, orden completo', async () => {
    const cat = cuerpo<any[]>(
      await api(e, 'doctor')
        .get('/agenda/catalogos/MOTIVO_CANCELACION')
        .expect(200),
    );
    const otro = cat.find((x) => x.codigo === 'OTRO');
    expect(
      cuerpo(
        await api(e, 'doctor')
          .patch(`/agenda/catalogos/entradas/${otro.id}`, {
            activo: false,
            versionEsperada: otro.version,
          })
          .expect(422),
      ).codigo,
    ).toBe('OTRO_NO_DESACTIVABLE');
    const nueva = cuerpo(
      await api(e, 'doctor')
        .post('/agenda/catalogos/MOTIVO_CANCELACION', { nombre: 'Viaje' })
        .expect(201),
    );
    expect(nueva.codigo).toMatch(/^C_[0-9A-F]{8}$/);
    await api(e, 'doctor')
      .post('/agenda/catalogos/MOTIVO_CANCELACION', { nombre: 'VIAJE' })
      .expect(409);
    const todas = cuerpo<any[]>(
      await api(e, 'doctor').get('/agenda/catalogos/MOTIVO_CANCELACION'),
    );
    const incompleto = todas
      .slice(1)
      .map((x) => ({ id: x.id, versionEsperada: x.version }));
    expect(
      cuerpo(
        await api(e, 'doctor')
          .put('/agenda/catalogos/MOTIVO_CANCELACION/orden', {
            orden: incompleto,
          })
          .expect(422),
      ).codigo,
    ).toBe('ORDEN_INCOMPLETO');
    const invertido = [...todas]
      .reverse()
      .map((x) => ({ id: x.id, versionEsperada: x.version }));
    const r = cuerpo<any[]>(
      await api(e, 'doctor')
        .put('/agenda/catalogos/MOTIVO_CANCELACION/orden', { orden: invertido })
        .expect(200),
    );
    expect(r.map((x) => x.id)).toEqual(invertido.map((x) => x.id));
    expect(r.map((x) => x.orden)).toEqual(r.map((_, i) => (i + 1) * 10));
    await api(e, 'doctor')
      .put('/agenda/catalogos/MOTIVO_CANCELACION/orden', { orden: invertido })
      .expect(409);
  });

  it('bloqueos: crear, tipo OTRO exige motivo, pasado, editar, revalidar y eliminar', async () => {
    const id = nuevoId();
    const inicio = proximo(2, 10);
    const fin = proximo(2, 11);
    expect(
      cuerpo(
        await api(e, 'doctor')
          .post('/agenda/bloqueos', {
            opId: nuevoId(),
            id: nuevoId(),
            inicio,
            fin,
            tipo: 'OTRO',
          })
          .expect(422),
      ).codigo,
    ).toBe('TEXTO_REQUERIDO');
    expect(
      cuerpo(
        await api(e, 'doctor')
          .post('/agenda/bloqueos', {
            opId: nuevoId(),
            id: nuevoId(),
            inicio: '2020-01-01T10:00:00Z',
            fin: '2020-01-01T11:00:00Z',
            tipo: 'CURSO',
          })
          .expect(422),
      ).codigo,
    ).toBe('BLOQUEO_PASADO');
    const r = cuerpo(
      await api(e, 'encargada')
        .post('/agenda/bloqueos', {
          opId: nuevoId(),
          id,
          inicio,
          fin,
          tipo: 'CURSO',
        })
        .expect(201),
    );
    expect(r.resultado).toBe('APLICADA');
    const b = r.entidades.bloqueos[0];
    expect(b).toMatchObject({ conflicto: false, origen: 'MOVIL' });
    const ed = cuerpo(
      await api(e, 'doctor')
        .patch(`/agenda/bloqueos/${id}`, {
          opId: nuevoId(),
          versionEsperada: 1,
          tipo: 'PERSONAL',
        })
        .expect(200),
    );
    expect(ed.entidades.bloqueos[0].version).toBe(2);
    await api(e, 'doctor')
      .patch(`/agenda/bloqueos/${id}`, {
        opId: nuevoId(),
        versionEsperada: 1,
        tipo: 'PERSONAL',
      })
      .expect(409);
    const lista = cuerpo<any[]>(
      await api(e, 'doctor')
        .get(`/agenda/bloqueos?desde=${proximo(2, 0)}&hasta=${proximo(2, 23)}`)
        .expect(200),
    );
    expect(lista.map((x) => x.id)).toContain(id);
    await api(e, 'doctor')
      .del(`/agenda/bloqueos/${id}?versionEsperada=2&opId=${nuevoId()}`)
      .expect(200);
    await api(e, 'doctor').get(`/agenda/bloqueos/${id}`).expect(404);
  });

  it('PATCH de bloqueos: motivoTexto null lo borra; doctorId null pasa a toda la clínica y revalida citas', async () => {
    const d1 = e.a.usuarios.doctor.id;
    const id = nuevoId();
    const inicio = proximo(3, 10, 0, 3, 1);
    const fin = proximo(3, 11, 0, 3, 1);
    const creado = cuerpo(
      await api(e, 'doctor')
        .post('/agenda/bloqueos', {
          opId: nuevoId(),
          id,
          doctorId: d1,
          inicio,
          fin,
          tipo: 'CURSO',
          motivoTexto: 'Ortodoncia',
        })
        .expect(201),
    );
    expect(creado.entidades.bloqueos[0]).toMatchObject({
      motivoTexto: 'Ortodoncia',
      doctorId: d1,
      version: 1,
    });
    // sin el campo no cambia; null lo limpia
    const igual = cuerpo(
      await api(e, 'doctor')
        .patch(`/agenda/bloqueos/${id}`, {
          opId: nuevoId(),
          versionEsperada: 1,
          tipo: 'PERSONAL',
        })
        .expect(200),
    );
    expect(igual.entidades.bloqueos[0].motivoTexto).toBe('Ortodoncia');
    const limpio = cuerpo(
      await api(e, 'doctor')
        .patch(`/agenda/bloqueos/${id}`, {
          opId: nuevoId(),
          versionEsperada: 2,
          motivoTexto: null,
        })
        .expect(200),
    );
    expect(limpio.entidades.bloqueos[0]).toMatchObject({
      motivoTexto: null,
      version: 3,
    });
    // un bloqueo de tipo OTRO no puede quedarse sin motivo
    const otro = await api(e, 'doctor')
      .patch(`/agenda/bloqueos/${id}`, {
        opId: nuevoId(),
        versionEsperada: 3,
        tipo: 'OTRO',
      })
      .expect(422);
    expect(cuerpo(otro).codigo).toBe('TEXTO_REQUERIDO');
    // doctorId null: de un doctor a toda la clínica
    const clinica = cuerpo(
      await api(e, 'doctor')
        .patch(`/agenda/bloqueos/${id}`, {
          opId: nuevoId(),
          versionEsperada: 3,
          doctorId: null,
        })
        .expect(200),
    );
    expect(clinica.entidades.bloqueos[0]).toMatchObject({
      doctorId: null,
      version: 4,
      conflicto: false,
    });
    // y si hay una cita de otro doctor en ese horario, la revalidación lo impide con la lista de citas
    const { id: pid } = await crearPaciente(e, 'doctor');
    const d2 = e.a.usuarios.doctor2.id;
    const cid = nuevoId();
    await api(e, 'doctor')
      .post('/agenda/citas', {
        opId: nuevoId(),
        id: cid,
        pacienteId: pid,
        doctorId: d2,
        inicio: proximo(3, 10, 0, 3, 1),
        duracionMin: 30,
      })
      .expect(409); // choca con el bloqueo de la clínica
    const bid = nuevoId();
    await api(e, 'doctor')
      .post('/agenda/bloqueos', {
        opId: nuevoId(),
        id: bid,
        doctorId: d1,
        inicio: proximo(3, 14, 0, 3, 1),
        fin: proximo(3, 15, 0, 3, 1),
        tipo: 'CURSO',
      })
      .expect(201);
    await api(e, 'doctor')
      .post('/agenda/citas', {
        opId: nuevoId(),
        id: cid,
        pacienteId: pid,
        doctorId: d2,
        inicio: proximo(3, 14, 0, 3, 1),
        duracionMin: 30,
      })
      .expect(201);
    const choque = await api(e, 'doctor')
      .patch(`/agenda/bloqueos/${bid}`, {
        opId: nuevoId(),
        versionEsperada: 1,
        doctorId: null,
      })
      .expect(409);
    expect(cuerpo(choque)).toMatchObject({
      codigo: 'BLOQUEO_CON_CITAS',
      detalle: { citas: [{ id: cid, doctorId: d2 }] },
    });
    expect(cuerpo(choque).detalle.citas[0]).toHaveProperty('pacienteNombre');
    expect(
      (await ctx.prisma.bloqueo.findUniqueOrThrow({ where: { id: bid } }))
        .doctorId,
    ).toBe(d1);
  });

  it('listas por rango: parámetro presente pero mal formado o rango inválido → 422 RANGO_INVALIDO; ausente → 400', async () => {
    for (const ruta of [
      '/agenda/bloqueos?desde=ayer&hasta=2026-12-30T00:00:00Z',
      '/agenda/bloqueos?desde=2026-12-30T00:00:00Z&hasta=2026-12-01T00:00:00Z',
      '/agenda/citas?desde=2026-13-45T00:00:00Z&hasta=2026-12-30T00:00:00Z',
      '/agenda/espacios?desde=2026-12-01&hasta=nunca',
      `/agenda/espacios/sugerencias?doctorId=${e.a.usuarios.doctor.id}&desde=mañana`,
    ]) {
      const r = await api(e, 'doctor').get(ruta).expect(422);
      expect(cuerpo(r).codigo).toBe('RANGO_INVALIDO');
    }
    await api(e, 'doctor')
      .get('/agenda/bloqueos?desde=2026-12-01T00:00:00Z')
      .expect(400);
    await api(e, 'doctor').get('/agenda/citas').expect(400);
  });

  it('CORS: preflight de PUT/DELETE con X-Dispositivo-Id permitido; otras cabeceras, métodos y orígenes no', async () => {
    const pre = (origen: string, metodo: string, cab: string) =>
      ctx
        .http()
        .options('/api/v1/agenda/montos')
        .set('Origin', origen)
        .set('Access-Control-Request-Method', metodo)
        .set('Access-Control-Request-Headers', cab);
    const ok = await pre(
      ORIGEN,
      'PUT',
      'authorization,content-type,x-dispositivo-id',
    ).expect(204);
    expect(ok.headers['access-control-allow-origin']).toBe(ORIGEN);
    expect(ok.headers['access-control-allow-credentials']).toBe('true');
    expect(ok.headers['access-control-allow-methods']).toBe(
      'GET,POST,PUT,PATCH,DELETE,OPTIONS',
    );
    expect(ok.headers['access-control-allow-headers']).toBe(
      'Content-Type,Authorization,X-Dispositivo-Id',
    );
    expect(
      (await pre(ORIGEN, 'DELETE', 'x-dispositivo-id').expect(204)).headers[
        'access-control-allow-origin'
      ],
    ).toBe(ORIGEN);
    const otraCab = await pre(ORIGEN, 'PUT', 'x-evil');
    expect(otraCab.headers['access-control-allow-headers']).not.toMatch(
      /evil/i,
    );
    const ajeno = await pre('https://otro.example', 'PUT', 'authorization');
    expect(ajeno.headers['access-control-allow-origin']).toBeUndefined();
  });
});
