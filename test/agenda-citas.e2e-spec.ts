import { cargoIdDeOp } from '../src/common/uuid';
import { Contexto, crearApp } from './helpers/app';
import {
  api,
  crearPaciente,
  cuerpo,
  Entorno,
  nuevoId,
  prepararEntorno,
  proximo,
} from './helpers/agenda';

describe('Agenda: pacientes, citas y cobros (e2e)', () => {
  let ctx: Contexto;
  let e: Entorno;
  let d1: string;
  let d2: string;
  let motivos: Record<string, { id: string }>;
  beforeAll(async () => {
    ctx = await crearApp();
    e = await prepararEntorno(ctx, 'ct');
    d1 = e.a.usuarios.doctor.id;
    d2 = e.a.usuarios.doctor2.id;
    const cfg = cuerpo(await api(e, 'doctor').get('/agenda/configuracion'));
    motivos = Object.fromEntries(
      cfg.catalogos.MOTIVO_CANCELACION.map((m: any) => [m.codigo, m]),
    );
  });
  afterAll(() => ctx.app.close());

  const cita = (
    quien: 'doctor' | 'encargada' | 'asistente' | 'admin' | 'otro',
    p: Record<string, unknown>,
  ) => {
    const id = nuevoId();
    const opId = nuevoId();
    return {
      id,
      opId,
      req: api(e, quien).post('/agenda/citas', {
        opId,
        id,
        duracionMin: 30,
        ...p,
      }),
    };
  };

  describe('pacientes', () => {
    it('alta, duplicado, teléfono, id y referencias', async () => {
      const { id, res, origen } = await crearPaciente(e, 'asistente');
      expect(res.status).toBe(201);
      const p = cuerpo(res).entidades.pacientes[0];
      expect(p).toMatchObject({ id, primeraAtencionEn: null, version: 1 });
      expect(p).not.toHaveProperty('busqueda');
      const dup = await api(e, 'asistente')
        .post('/pacientes', {
          opId: nuevoId(),
          id: nuevoId(),
          nombres: 'Otra',
          apellidos: 'Persona',
          telefono: p.telefono,
          origenId: origen,
        })
        .expect(409);
      expect(cuerpo(dup).codigo).toBe('POSIBLE_DUPLICADO');
      expect(cuerpo(dup).detalle.candidatos[0]).toMatchObject({
        id,
        telefonoParcial: expect.stringMatching(/^\+502 \*\*\*\*-\d{4}$/),
      });
      await api(e, 'asistente')
        .post('/pacientes', {
          opId: nuevoId(),
          id: nuevoId(),
          nombres: 'Otra',
          apellidos: 'Persona',
          telefono: p.telefono,
          origenId: origen,
          confirmarNoDuplicado: true,
        })
        .expect(201);
      expect(
        cuerpo(
          await api(e, 'asistente')
            .post('/pacientes', {
              opId: nuevoId(),
              id: nuevoId(),
              nombres: 'X',
              apellidos: 'Y',
              telefono: '55551234',
              origenId: origen,
            })
            .expect(422),
        ).codigo,
      ).toBe('TELEFONO_INVALIDO');
      expect(
        cuerpo(
          await api(e, 'asistente')
            .post('/pacientes', {
              opId: nuevoId(),
              id: 'no-uuid',
              nombres: 'X',
              apellidos: 'Y',
              telefono: '+50255551234',
              origenId: origen,
            })
            .expect(422),
        ).codigo,
      ).toBe('ID_INVALIDO');
      // id ya existente (también en otra clínica) → mismo 422
      expect(
        cuerpo(
          await api(e, 'asistente')
            .post('/pacientes', {
              opId: nuevoId(),
              id,
              nombres: 'X',
              apellidos: 'Y',
              telefono: '+50255550000',
              origenId: origen,
            })
            .expect(422),
        ).codigo,
      ).toBe('ID_INVALIDO');
      // el origen debe ser de la clínica y estar activo
      const cfgB = cuerpo(
        await api(e, 'otro').get('/agenda/configuracion').expect(200),
      );
      const origenB = cfgB.catalogos.ORIGEN_PACIENTE[0].id;
      expect(
        cuerpo(
          await api(e, 'asistente')
            .post('/pacientes', {
              opId: nuevoId(),
              id: nuevoId(),
              nombres: 'X',
              apellidos: 'Y',
              telefono: '+50255557777',
              origenId: origenB,
            })
            .expect(404),
        ).codigo,
      ).toBe('NO_ENCONTRADO');
      const otro = cuerpo(
        await api(e, 'asistente').get('/agenda/configuracion'),
      );
      void otro;
    });

    it('origen "Otro" exige texto; roles: ADMIN_TECNICO → 403', async () => {
      const cfg = cuerpo(await api(e, 'doctor').get('/agenda/configuracion'));
      const otroId = cfg.catalogos.ORIGEN_PACIENTE.find(
        (x: any) => x.codigo === 'OTRO',
      ).id;
      const base = {
        opId: nuevoId(),
        id: nuevoId(),
        nombres: 'Con',
        apellidos: 'Otro',
        telefono: '+50255559991',
        origenId: otroId,
      };
      expect(
        cuerpo(await api(e, 'asistente').post('/pacientes', base).expect(422))
          .codigo,
      ).toBe('TEXTO_REQUERIDO');
      await api(e, 'asistente')
        .post('/pacientes', { ...base, opId: nuevoId(), origenTexto: 'Radio' })
        .expect(201);
      await api(e, 'admin')
        .post('/pacientes', { ...base, opId: nuevoId(), id: nuevoId() })
        .expect(403);
      await api(e, 'admin').get('/pacientes?q=ana').expect(403);
    });

    it('búsqueda: sin tildes, comodines escapados, teléfono enmascarado; ficha y otra clínica', async () => {
      const { id, res } = await crearPaciente(e, 'doctor', {
        nombres: 'José Ángel',
        apellidos: 'Búsquedaúnica',
      });
      expect(res.status).toBe(201);
      const r = cuerpo(
        await api(e, 'asistente')
          .get('/pacientes?q=jose%20angel%20busquedaunica')
          .expect(200),
      );
      expect(r).toHaveLength(1);
      expect(r[0]).toMatchObject({ id, proximaCita: null });
      expect(r[0].telefonoParcial).toMatch(/^\+502 \*\*\*\*-\d{4}$/);
      expect(r[0]).not.toHaveProperty('telefono');
      expect(
        cuerpo(
          await api(e, 'asistente').get('/pacientes?q=%25%25%25').expect(200),
        ),
      ).toEqual([]);
      expect(
        cuerpo(await api(e, 'asistente').get('/pacientes?q=___').expect(200)),
      ).toEqual([]);
      await api(e, 'asistente').get('/pacientes?q=a').expect(400);
      expect(
        cuerpo(
          await api(e, 'otro').get('/pacientes?q=busquedaunica').expect(200),
        ),
      ).toEqual([]);
      const f = cuerpo(
        await api(e, 'asistente').get(`/pacientes/${id}/ficha`).expect(200),
      );
      expect(f).toMatchObject({
        esNuevo: true,
        saldo: '0.00',
        cargosPendientes: [],
      });
      expect(f).not.toHaveProperty('retenido');
      expect(
        cuerpo(
          await api(e, 'doctor').get(`/pacientes/${id}/ficha`).expect(200),
        ),
      ).toHaveProperty('retenido', '0.00');
      expect(
        cuerpo(await api(e, 'otro').get(`/pacientes/${id}/ficha`).expect(404))
          .codigo,
      ).toBe('NO_ENCONTRADO');
    });

    it('editar: versión, camposCambiados en la bitácora y consentimiento de WhatsApp', async () => {
      const { id } = await crearPaciente(e, 'doctor');
      await api(e, 'asistente')
        .patch(`/pacientes/${id}`, {
          opId: nuevoId(),
          versionEsperada: 5,
          nota: 'x',
        })
        .expect(409);
      const r = cuerpo(
        await api(e, 'asistente')
          .patch(`/pacientes/${id}`, {
            opId: nuevoId(),
            versionEsperada: 1,
            nota: 'dato privado',
            aceptaWhatsapp: true,
          })
          .expect(200),
      );
      expect(r.entidades.pacientes[0]).toMatchObject({
        version: 2,
        aceptaWhatsapp: true,
        aceptaWhatsappPorId: e.a.usuarios.asistente.id,
      });
      await api(e, 'otro')
        .patch(`/pacientes/${id}`, {
          opId: nuevoId(),
          versionEsperada: 2,
          nota: 'x',
        })
        .expect(404);
      const aud = await ctx.prisma.auditoria.findFirst({
        where: { accion: 'PACIENTE_EDITADO', entidadId: id },
      });
      expect(aud?.cambio).toEqual({
        camposCambiados: ['nota', 'aceptaWhatsapp'],
      });
    });
  });

  describe('citas', () => {
    it('crear: AGENDADA, anticipo del paciente nuevo con id uuidv5(opId), idempotencia y OP_ID_EN_USO', async () => {
      const { id: pid } = await crearPaciente(e, 'doctor');
      const inicio = proximo(2, 9, 0, 3, 0);
      const c = cita('asistente', {
        pacienteId: pid,
        doctorId: d1,
        inicio,
        motivo: 'Limpieza',
      });
      const r = await c.req.expect(201);
      const b = cuerpo(r);
      expect(b).toMatchObject({ resultado: 'APLICADA', repetida: false });
      expect(b.entidades.citas[0]).toMatchObject({
        id: c.id,
        estado: 'AGENDADA',
        esPrimeraCita: true,
        canal: 'MOVIL',
        version: 1,
        duracionMin: 30,
      });
      expect(b.entidades.cargos[0]).toMatchObject({
        id: cargoIdDeOp(c.opId),
        tipo: 'ANTICIPO',
        origen: 'PACIENTE_NUEVO',
        estado: 'PENDIENTE',
        monto: '200.00',
        montoSugerido: '200.00',
        citaId: c.id,
        pacienteId: pid,
      });
      // repetición idempotente (mismo opId y contenido)
      const rep = cuerpo(
        await api(e, 'asistente')
          .post('/agenda/citas', {
            opId: c.opId,
            id: c.id,
            duracionMin: 30,
            pacienteId: pid,
            doctorId: d1,
            inicio,
            motivo: 'Limpieza',
          })
          .expect(201),
      );
      expect(rep.repetida).toBe(true);
      expect(await ctx.prisma.cita.count({ where: { id: c.id } })).toBe(1);
      expect(await ctx.prisma.cargo.count({ where: { pacienteId: pid } })).toBe(
        1,
      );
      // mismo opId con otro contenido
      const otro = await api(e, 'asistente')
        .post('/agenda/citas', {
          opId: c.opId,
          id: c.id,
          duracionMin: 45,
          pacienteId: pid,
          doctorId: d1,
          inicio,
        })
        .expect(409);
      expect(cuerpo(otro).codigo).toBe('OP_ID_EN_USO');
      // el mismo opId por otro usuario no revela nada: es una operación nueva (y el id ya existe)
      expect(
        cuerpo(
          await api(e, 'doctor')
            .post('/agenda/citas', {
              opId: c.opId,
              id: c.id,
              duracionMin: 30,
              pacienteId: pid,
              doctorId: d1,
              inicio,
              motivo: 'Limpieza',
            })
            .expect(422),
        ).codigo,
      ).toBe('ID_INVALIDO');
    });

    it('solapamiento del doctor: 409 con sugerencias; citas contiguas sí; sobrecupo solo G', async () => {
      const { id: p1 } = await crearPaciente(e, 'doctor');
      const { id: p2 } = await crearPaciente(e, 'doctor');
      const t = proximo(3, 9, 0, 3, 1);
      await cita('asistente', {
        pacienteId: p1,
        doctorId: d1,
        inicio: t,
      }).req.expect(201);
      const choque = await cita('asistente', {
        pacienteId: p2,
        doctorId: d1,
        inicio: proximo(3, 9, 15, 3, 1),
      }).req.expect(409);
      expect(cuerpo(choque)).toMatchObject({
        codigo: 'SOLAPE_DOCTOR',
        detalle: { citas: [{ id: expect.any(String) }] },
      });
      expect(
        new Date(cuerpo(choque).detalle.citas[0].inicio).toISOString(),
      ).toBe(new Date(t).toISOString());
      expect(cuerpo(choque).detalle.sugerencias.length).toBeGreaterThan(0);
      // contigua: empieza justo cuando termina la otra
      await cita('asistente', {
        pacienteId: p2,
        doctorId: d1,
        inicio: proximo(3, 9, 30, 3, 1),
      }).req.expect(201);
      // otro doctor a la misma hora: libre, y avisa que el paciente ya tiene otra cita
      const otro = cuerpo(
        await cita('asistente', {
          pacienteId: p1,
          doctorId: d2,
          inicio: t,
        }).req.expect(201),
      );
      expect(otro.avisos).toContain('PACIENTE_CON_OTRA_CITA');
      // sobrecupo
      const sc = {
        pacienteId: p2,
        doctorId: d1,
        inicio: proximo(3, 9, 0, 3, 1),
        sobrecupo: { motivo: 'Urgencia' },
      };
      await cita('asistente', sc).req.expect(403);
      const ok = cuerpo(await cita('encargada', sc).req.expect(201));
      expect(ok.entidades.citas[0]).toMatchObject({
        sobrecupo: true,
        sobrecupoMotivo: 'Urgencia',
      });
      const vista = cuerpo(
        await api(e, 'asistente')
          .get(`/agenda/citas/${ok.entidades.citas[0].id}`)
          .expect(200),
      );
      expect(vista.citas[0].sobrecupoMotivo).toBeNull();
    });

    it('concurrencia: dos peticiones al mismo doctor y hora → una 201 y una 409', async () => {
      const { id: p1 } = await crearPaciente(e, 'doctor');
      const { id: p2 } = await crearPaciente(e, 'doctor');
      const inicio = proximo(4, 10, 0, 3, 1);
      const rs = await Promise.all([
        cita('asistente', { pacienteId: p1, doctorId: d1, inicio }).req,
        cita('encargada', { pacienteId: p2, doctorId: d1, inicio }).req,
      ]);
      expect(rs.map((r) => r.status).sort()).toEqual([201, 409]);
    });

    it('la restricción de la BD rechaza el solape aunque no se use el candado (23P01)', async () => {
      const { id: p1 } = await crearPaciente(e, 'doctor');
      const t = new Date(proximo(5, 10, 0, 3, 1));
      const base = {
        clinicaId: e.a.clinicaId,
        pacienteId: p1,
        doctorId: d1,
        estadoCambiadoPorId: d1,
        creadoPorId: d1,
        esPrimeraCita: false,
        duracionMin: 30,
      };
      await ctx.prisma.cita.create({
        data: {
          ...base,
          id: nuevoId(),
          inicio: t,
          fin: new Date(t.getTime() + 1_800_000),
        },
      });
      await expect(
        ctx.prisma.cita.create({
          data: {
            ...base,
            id: nuevoId(),
            inicio: new Date(t.getTime() + 900_000),
            fin: new Date(t.getTime() + 2_700_000),
            duracionMin: 30,
          },
        }),
      ).rejects.toThrow();
      // una cita de otra clínica con un paciente de esta: la FK compuesta lo impide (H-03)
      await expect(
        ctx.prisma.cita.create({
          data: {
            ...base,
            id: nuevoId(),
            clinicaId: e.b.clinicaId,
            doctorId: e.b.usuarios.doctor.id,
            inicio: t,
            fin: new Date(t.getTime() + 1_800_000),
          },
        }),
      ).rejects.toThrow();
    });

    it('fuera de horario, pasado y registro tardío por rol', async () => {
      const { id: p1 } = await crearPaciente(e, 'doctor');
      const sabado = proximo(6, 9, 0, 3, 1);
      const sin = await cita('asistente', {
        pacienteId: p1,
        doctorId: d1,
        inicio: sabado,
      }).req.expect(409);
      expect(cuerpo(sin)).toMatchObject({
        codigo: 'FUERA_DE_HORARIO',
        detalle: { motivos: ['CERRADO'] },
      });
      await cita('asistente', {
        pacienteId: p1,
        doctorId: d1,
        inicio: sabado,
        confirmarFueraDeHorario: true,
      }).req.expect(403);
      const ok = cuerpo(
        await cita('doctor', {
          pacienteId: p1,
          doctorId: d1,
          inicio: sabado,
          confirmarFueraDeHorario: true,
        }).req.expect(201),
      );
      expect(ok.entidades.citas[0].fueraDeHorario).toBe(true);
      const pausa = await cita('doctor', {
        pacienteId: p1,
        doctorId: d2,
        inicio: proximo(2, 12, 15, 3, 2),
      }).req.expect(409);
      expect(cuerpo(pausa).detalle.motivos).toEqual(['PAUSA']);
      // pasado
      const ayer = new Date(Date.now() - 86_400_000).toISOString();
      expect(
        cuerpo(
          await cita('doctor', {
            pacienteId: p1,
            doctorId: d1,
            inicio: ayer.replace(/:\d\d\.\d+Z$/, ':00Z'),
          }).req.expect(422),
        ).codigo,
      ).toBe('CITA_EN_PASADO');
      const tardio = {
        pacienteId: p1,
        doctorId: d1,
        inicio: ayer.replace(/:\d\d\.\d+Z$/, ':00Z'),
        registroTardio: true,
        confirmarFueraDeHorario: true,
      };
      await cita('asistente', tardio).req.expect(403);
      const t = cuerpo(await cita('doctor', tardio).req.expect(201));
      expect(t.entidades.citas[0]).toMatchObject({
        estado: 'ATENDIDA',
        registroTardio: true,
      });
      expect(t.entidades.cargos).toEqual([]);
      const f = cuerpo(await api(e, 'doctor').get(`/pacientes/${p1}/ficha`));
      expect(f.esNuevo).toBe(false);
    });

    it('referencias de otra clínica o inexistentes → 404; doctor inválido → 422', async () => {
      const { id: p1 } = await crearPaciente(e, 'doctor');
      const { id: pB } = await crearPaciente(e, 'otro');
      const inicio = proximo(2, 14, 0, 3, 3);
      const fallos = async (
        extra: Record<string, unknown>,
        estado: number,
        codigo: string,
      ) => {
        const r = await cita('doctor', {
          pacienteId: p1,
          doctorId: d1,
          inicio,
          ...extra,
        }).req.expect(estado);
        expect(cuerpo(r).codigo).toBe(codigo);
      };
      await fallos({ pacienteId: pB }, 404, 'NO_ENCONTRADO');
      await fallos({ doctorId: e.b.usuarios.doctor.id }, 404, 'NO_ENCONTRADO');
      await fallos({ sillonId: nuevoId() }, 404, 'NO_ENCONTRADO');
      await fallos({ reprogramadaDesdeId: nuevoId() }, 404, 'NO_ENCONTRADO');
      await fallos(
        { doctorId: e.a.usuarios.asistente.id },
        422,
        'DOCTOR_NO_VALIDO',
      );
      // sillón de otra clínica
      const sB = cuerpo(
        await api(e, 'otro')
          .post('/agenda/sillones', { nombre: 'Sala B' })
          .expect(201),
      );
      await fallos({ sillonId: sB.id }, 404, 'NO_ENCONTRADO');
      // cita de otra clínica en cada acción → 404 uniforme
      const cB = cuerpo(
        await cita('otro', {
          pacienteId: pB,
          doctorId: e.b.usuarios.doctor.id,
          inicio: proximo(2, 9, 0, 3, 3),
        }).req.expect(201),
      ).entidades.citas[0];
      for (const [ruta, cuerpoReq] of [
        ['confirmar', { respuesta: 'ASISTIRA', medio: 'LLAMADA' }],
        ['atender', {}],
        ['no-asistio', {}],
        [
          'cancelar',
          { canceladaPor: 'PACIENTE', motivoCancelacionId: motivos.OLVIDO.id },
        ],
        ['reprogramar', { inicio }],
        ['corregir-estado', { estadoNuevo: 'AGENDADA', motivo: 'x' }],
        ['aviso', { medio: 'LLAMADA' }],
        ['revalidar', {}],
      ] as [string, object][]) {
        const r = await api(e, 'doctor')
          .post(`/agenda/citas/${cB.id}/${ruta}`, {
            opId: nuevoId(),
            versionEsperada: 1,
            ...cuerpoReq,
          })
          .expect(404);
        expect(cuerpo(r)).toMatchObject({
          statusCode: 404,
          codigo: 'NO_ENCONTRADO',
        });
      }
      await api(e, 'doctor')
        .patch(`/agenda/citas/${cB.id}`, {
          opId: nuevoId(),
          versionEsperada: 1,
          motivo: 'x',
        })
        .expect(404);
      await api(e, 'doctor').get(`/agenda/citas/${cB.id}`).expect(404);
    });

    it('sillón: ocupado → 409 SOLAPE_SILLON con sillones libres; nunca se fuerza; inactivo → 422', async () => {
      const s1 = cuerpo(
        await api(e, 'doctor')
          .post('/agenda/sillones', { nombre: `S1-${Date.now()}` })
          .expect(201),
      );
      const s2 = cuerpo(
        await api(e, 'doctor')
          .post('/agenda/sillones', { nombre: `S2-${Date.now()}` })
          .expect(201),
      );
      const { id: p1 } = await crearPaciente(e, 'doctor');
      const { id: p2 } = await crearPaciente(e, 'doctor');
      const inicio = proximo(2, 15, 0, 3, 4);
      await cita('asistente', {
        pacienteId: p1,
        doctorId: d1,
        sillonId: s1.id,
        inicio,
      }).req.expect(201);
      const r = await cita('encargada', {
        pacienteId: p2,
        doctorId: d2,
        sillonId: s1.id,
        inicio,
        sobrecupo: { motivo: 'x' },
      }).req.expect(409);
      expect(cuerpo(r).codigo).toBe('SOLAPE_SILLON');
      expect(cuerpo(r).detalle.sillonesLibres).toContain(s2.id);
      expect(cuerpo(r).detalle.sillonesLibres).not.toContain(s1.id);
      await cita('asistente', {
        pacienteId: p2,
        doctorId: d2,
        sillonId: s2.id,
        inicio,
      }).req.expect(201);
      await api(e, 'doctor')
        .patch(`/agenda/sillones/${s2.id}`, {
          activo: false,
          versionEsperada: 1,
        })
        .expect(200);
      expect(
        cuerpo(
          await cita('asistente', {
            pacienteId: p2,
            doctorId: d2,
            sillonId: s2.id,
            inicio: proximo(2, 16, 0, 3, 4),
          }).req.expect(422),
        ).codigo,
      ).toBe('SILLON_NO_VALIDO');
    });

    it('estados: confirmar, editar conserva la confirmación, reprogramar la limpia; versión y transiciones', async () => {
      const { id: p1 } = await crearPaciente(e, 'doctor');
      const c = cita('asistente', {
        pacienteId: p1,
        doctorId: d1,
        inicio: proximo(3, 11, 0, 3, 4),
      });
      await c.req.expect(201);
      const conf = cuerpo(
        await api(e, 'asistente')
          .post(`/agenda/citas/${c.id}/confirmar`, {
            opId: nuevoId(),
            versionEsperada: 1,
            respuesta: 'ASISTIRA',
            medio: 'LLAMADA',
          })
          .expect(200),
      );
      expect(conf.entidades.citas[0]).toMatchObject({
        estado: 'CONFIRMADA',
        confirmacionRespuesta: 'ASISTIRA',
        version: 2,
      });
      expect(
        cuerpo(
          await api(e, 'asistente')
            .post(`/agenda/citas/${c.id}/confirmar`, {
              opId: nuevoId(),
              versionEsperada: 2,
              respuesta: 'ASISTIRA',
              medio: 'LLAMADA',
            })
            .expect(409),
        ).codigo,
      ).toBe('TRANSICION_INVALIDA');
      const stale = await api(e, 'asistente')
        .patch(`/agenda/citas/${c.id}`, {
          opId: nuevoId(),
          versionEsperada: 1,
          motivo: 'x',
        })
        .expect(409);
      expect(cuerpo(stale)).toMatchObject({
        codigo: 'VERSION_DESACTUALIZADA',
        detalle: { actual: { id: c.id, version: 2 } },
      });
      const ed = cuerpo(
        await api(e, 'asistente')
          .patch(`/agenda/citas/${c.id}`, {
            opId: nuevoId(),
            versionEsperada: 2,
            motivo: 'Control',
            duracionMin: 45,
          })
          .expect(200),
      );
      expect(ed.entidades.citas[0]).toMatchObject({
        estado: 'CONFIRMADA',
        motivo: 'Control',
        duracionMin: 45,
        version: 3,
      });
      const rep = cuerpo(
        await api(e, 'asistente')
          .post(`/agenda/citas/${c.id}/reprogramar`, {
            opId: nuevoId(),
            versionEsperada: 3,
            inicio: proximo(3, 14, 0, 3, 4),
          })
          .expect(200),
      );
      expect(rep.entidades.citas[0]).toMatchObject({
        estado: 'AGENDADA',
        confirmacionRespuesta: 'SIN_RESPUESTA',
        reprogramaciones: 1,
        avisoEstado: 'PENDIENTE',
        avisoMotivo: 'REPROGRAMACION',
        version: 4,
      });
      expect(rep.entidades.cargos).toEqual([]);
      const dp = cuerpo(
        await api(e, 'asistente')
          .post(`/agenda/citas/${c.id}/atender`, {
            opId: nuevoId(),
            versionEsperada: 4,
          })
          .expect(409),
      );
      expect(dp.codigo).toBe('DEMASIADO_PRONTO');
      expect(
        cuerpo(
          await api(e, 'asistente')
            .post(`/agenda/citas/${c.id}/no-asistio`, {
              opId: nuevoId(),
              versionEsperada: 4,
            })
            .expect(409),
        ).codigo,
      ).toBe('DEMASIADO_PRONTO');
      // reprogramar con "cuenta como cancelación" lo pueden marcar los tres roles
      const cc = cuerpo(
        await api(e, 'asistente')
          .post(`/agenda/citas/${c.id}/reprogramar`, {
            opId: nuevoId(),
            versionEsperada: 4,
            inicio: proximo(3, 15, 0, 3, 4),
            cuentaComoCancelacion: true,
          })
          .expect(200),
      );
      expect(cc.entidades.cargos[0]).toMatchObject({
        tipo: 'CANCELACION',
        origen: 'REPROGRAMACION_COMO_CANCELACION',
        estado: 'PENDIENTE',
        monto: '100.00',
      });
      // aviso: pendiente → WhatsApp sin consentimiento exige la bandera
      const sinConsent = await api(e, 'asistente')
        .post(`/agenda/citas/${c.id}/aviso`, {
          opId: nuevoId(),
          versionEsperada: 5,
          medio: 'WHATSAPP',
        })
        .expect(422);
      expect(cuerpo(sinConsent).codigo).toBe(
        'CONSENTIMIENTO_WHATSAPP_REQUERIDO',
      );
      const av = cuerpo(
        await api(e, 'asistente')
          .post(`/agenda/citas/${c.id}/aviso`, {
            opId: nuevoId(),
            versionEsperada: 5,
            medio: 'WHATSAPP',
            sinConsentimientoWhatsapp: true,
          })
          .expect(200),
      );
      expect(av.entidades.citas[0]).toMatchObject({
        avisoEstado: 'NOTIFICADO',
        avisoSinConsentimientoWhatsapp: true,
      });
      expect(
        cuerpo(
          await api(e, 'asistente')
            .post(`/agenda/citas/${c.id}/aviso`, {
              opId: nuevoId(),
              versionEsperada: 6,
              medio: 'LLAMADA',
            })
            .expect(409),
        ).codigo,
      ).toBe('TRANSICION_INVALIDA');
    });

    it('cancelar: cobro, anticipo anulado, sin cobro y "por la clínica" solo G; texto de "Otro"', async () => {
      const { id: p1 } = await crearPaciente(e, 'doctor');
      const c = cita('asistente', {
        pacienteId: p1,
        doctorId: d1,
        inicio: proximo(2, 9, 0, 3, 5),
      });
      const creada = cuerpo(await c.req.expect(201));
      const anticipoId = creada.entidades.cargos[0].id;
      const base = {
        opId: nuevoId(),
        versionEsperada: 1,
        canceladaPor: 'PACIENTE',
        motivoCancelacionId: motivos.OLVIDO.id,
      };
      await api(e, 'asistente')
        .post(`/agenda/citas/${c.id}/cancelar`, {
          ...base,
          canceladaPor: 'CLINICA',
        })
        .expect(403);
      await api(e, 'asistente')
        .post(`/agenda/citas/${c.id}/cancelar`, {
          ...base,
          sinCobro: { motivo: 'x' },
        })
        .expect(403);
      expect(
        cuerpo(
          await api(e, 'asistente')
            .post(`/agenda/citas/${c.id}/cancelar`, {
              ...base,
              motivoCancelacionId: motivos.OTRO.id,
            })
            .expect(422),
        ).codigo,
      ).toBe('TEXTO_REQUERIDO');
      expect(
        cuerpo(
          await api(e, 'asistente')
            .post(`/agenda/citas/${c.id}/cancelar`, {
              ...base,
              motivoCancelacionId: nuevoId(),
            })
            .expect(404),
        ).codigo,
      ).toBe('NO_ENCONTRADO');
      const r = cuerpo(
        await api(e, 'asistente')
          .post(`/agenda/citas/${c.id}/cancelar`, base)
          .expect(200),
      );
      expect(r.entidades.citas[0]).toMatchObject({
        estado: 'CANCELADA',
        canceladaPor: 'PACIENTE',
        avisoEstado: 'PENDIENTE',
        avisoMotivo: 'CANCELACION',
      });
      expect(r.entidades.citas[0].anticipacionHoras).toBeGreaterThan(50);
      const cargos = r.entidades.cargos as any[];
      expect(cargos.find((x) => x.tipo === 'CANCELACION')).toMatchObject({
        origen: 'CANCELACION_PACIENTE',
        estado: 'PENDIENTE',
        monto: '100.00',
      });
      expect(cargos.find((x) => x.id === anticipoId)).toMatchObject({
        estado: 'ANULADO',
      });
      expect(
        cuerpo(
          await api(e, 'asistente')
            .post(`/agenda/citas/${c.id}/cancelar`, {
              ...base,
              versionEsperada: 2,
              opId: nuevoId(),
            })
            .expect(409),
        ).codigo,
      ).toBe('TRANSICION_INVALIDA');
      // el motivo queda en la fila, no en la bitácora
      const aud = await ctx.prisma.auditoria.findFirst({
        where: { accion: 'CITA_CANCELADA', entidadId: c.id },
      });
      expect(aud?.cambio).toMatchObject({
        canceladaPor: 'PACIENTE',
        catalogoClave: 'OLVIDO',
      });
      // sin cobro (G) y por la clínica (G)
      const c2 = cita('asistente', {
        pacienteId: p1,
        doctorId: d2,
        inicio: proximo(2, 9, 0, 3, 5),
      });
      await c2.req.expect(201);
      const sc = cuerpo(
        await api(e, 'encargada')
          .post(`/agenda/citas/${c2.id}/cancelar`, {
            opId: nuevoId(),
            versionEsperada: 1,
            canceladaPor: 'PACIENTE',
            motivoCancelacionId: motivos.TRABAJO.id,
            sinCobro: { motivo: 'Fuerza mayor' },
          })
          .expect(200),
      );
      expect(
        sc.entidades.cargos.find((x: any) => x.tipo === 'CANCELACION'),
      ).toMatchObject({ estado: 'EXONERADO', exoneradoMotivo: 'Fuerza mayor' });
      const c3 = cita('asistente', {
        pacienteId: p1,
        doctorId: d1,
        inicio: proximo(3, 9, 0, 3, 5),
      });
      await c3.req.expect(201);
      const cl = cuerpo(
        await api(e, 'doctor')
          .post(`/agenda/citas/${c3.id}/cancelar`, {
            opId: nuevoId(),
            versionEsperada: 1,
            canceladaPor: 'CLINICA',
            motivoCancelacionId: motivos.ENFERMEDAD.id,
          })
          .expect(200),
      );
      expect(
        cl.entidades.cargos.filter((x: any) => x.tipo === 'CANCELACION'),
      ).toEqual([]);
    });

    it('anticipo pagado + cancelación → RETENIDO sin cobro de cancelación; corregir el estado lo restaura', async () => {
      const { id: p1 } = await crearPaciente(e, 'doctor');
      const c = cita('asistente', {
        pacienteId: p1,
        doctorId: d1,
        inicio: proximo(2, 10, 0, 3, 6),
      });
      const anticipo = cuerpo(await c.req.expect(201)).entidades.cargos[0];
      await api(e, 'asistente')
        .post(`/cargos/${anticipo.id}/pagos`, {
          opId: nuevoId(),
          id: nuevoId(),
          monto: '200.00',
          pagadoEn: new Date().toISOString(),
          medio: 'EFECTIVO',
        })
        .expect(201);
      const r = cuerpo(
        await api(e, 'asistente')
          .post(`/agenda/citas/${c.id}/cancelar`, {
            opId: nuevoId(),
            versionEsperada: 1,
            canceladaPor: 'PACIENTE',
            motivoCancelacionId: motivos.OLVIDO.id,
          })
          .expect(200),
      );
      expect(
        r.entidades.cargos.find((x: any) => x.id === anticipo.id).estado,
      ).toBe('RETENIDO');
      const f = cuerpo(await api(e, 'doctor').get(`/pacientes/${p1}/ficha`));
      // B4 (§10.1): el anticipo pagado retenido REEMPLAZA el cobro de cancelación
      expect(
        r.entidades.cargos.filter((x: any) => x.tipo === 'CANCELACION'),
      ).toEqual([]);
      expect(f.saldo).toBe('0.00');
      expect(f.retenido).toBe('200.00');
      // la siguiente cita de un paciente aún nuevo pide otro anticipo (RETENIDO no cuenta)
      const c2 = cita('asistente', {
        pacienteId: p1,
        doctorId: d1,
        inicio: proximo(2, 11, 0, 3, 6),
      });
      const n = cuerpo(await c2.req.expect(201));
      expect(n.entidades.cargos[0]).toMatchObject({
        tipo: 'ANTICIPO',
        estado: 'PENDIENTE',
      });
      await api(e, 'asistente')
        .post(`/agenda/citas/${c.id}/corregir-estado`, {
          opId: nuevoId(),
          versionEsperada: 2,
          estadoNuevo: 'AGENDADA',
          motivo: 'x',
        })
        .expect(403);
      // al volver a activa la cita, el anticipo retenido no se restaura porque ya hay otro vigente
      const corr = cuerpo(
        await api(e, 'doctor')
          .post(`/agenda/citas/${c.id}/corregir-estado`, {
            opId: nuevoId(),
            versionEsperada: 2,
            estadoNuevo: 'AGENDADA',
            motivo: 'Fue un error',
          })
          .expect(200),
      );
      expect(corr.entidades.citas[0]).toMatchObject({
        estado: 'AGENDADA',
        canceladaPor: null,
        correccionMotivo: 'Fue un error',
      });
      // no hay CANCELACION que anular; el anticipo sigue RETENIDO porque ya hay otro vigente
      expect(
        corr.entidades.cargos.find((x: any) => x.tipo === 'CANCELACION'),
      ).toBeUndefined();
      expect(
        (
          await ctx.prisma.cargo.findUniqueOrThrow({
            where: { id: anticipo.id },
          })
        ).estado,
      ).toBe('RETENIDO');
    });

    it('no asistió y atendida: citas ya iniciadas (preparadas en la BD), cobro y paciente deja de ser nuevo', async () => {
      const { id: p1 } = await crearPaciente(e, 'doctor');
      const { id: p2 } = await crearPaciente(e, 'doctor');
      const ahora = Date.now();
      const mk = async (
        pacienteId: string,
        minAtras: number,
        doctorId: string,
        sobrecupo = false,
      ) => {
        const inicio = new Date(
          Math.floor((ahora - minAtras * 60_000) / 60_000) * 60_000,
        );
        const id = nuevoId();
        await ctx.prisma.cita.create({
          data: {
            id,
            clinicaId: e.a.clinicaId,
            pacienteId,
            doctorId,
            inicio,
            fin: new Date(inicio.getTime() + 1_800_000),
            duracionMin: 30,
            estadoCambiadoPorId: d1,
            creadoPorId: d1,
            esPrimeraCita: true,
            ...(sobrecupo
              ? { sobrecupo: true, sobrecupoMotivo: 'prueba' }
              : {}),
          },
        });
        return id;
      };
      const anticipoDe = async (pacienteId: string, citaId: string) =>
        ctx.prisma.cargo.create({
          data: {
            id: nuevoId(),
            clinicaId: e.a.clinicaId,
            pacienteId,
            citaId,
            tipo: 'ANTICIPO',
            origen: 'PACIENTE_NUEVO',
            montoSugerido: 200,
            monto: 200,
            generadoPorId: d1,
          },
        });
      const na = await mk(p1, 5, d1);
      const antic = await anticipoDe(p1, na);
      expect(
        cuerpo(
          await api(e, 'asistente')
            .post(`/agenda/citas/${na}/no-asistio`, {
              opId: nuevoId(),
              versionEsperada: 1,
            })
            .expect(409),
        ).codigo,
      ).toBe('DEMASIADO_PRONTO');
      const na2 = await mk(p1, 20, d2);
      const r = cuerpo(
        await api(e, 'asistente')
          .post(`/agenda/citas/${na2}/no-asistio`, {
            opId: nuevoId(),
            versionEsperada: 1,
            justificacion: 'No contestó',
          })
          .expect(200),
      );
      expect(r.entidades.citas[0]).toMatchObject({
        estado: 'NO_ASISTIO',
        noAsistioJustificacion: 'No contestó',
      });
      expect(r.entidades.cargos[0]).toMatchObject({
        tipo: 'CANCELACION',
        origen: 'NO_ASISTIO',
        estado: 'PENDIENTE',
      });
      void antic;
      // atendida: el anticipo pendiente avisa pero no bloquea; el paciente deja de ser nuevo
      const at = await mk(p2, 1, d1, true);
      await anticipoDe(p2, at);
      const a = cuerpo(
        await api(e, 'asistente')
          .post(`/agenda/citas/${at}/atender`, {
            opId: nuevoId(),
            versionEsperada: 1,
          })
          .expect(200),
      );
      expect(a.avisos).toContain('ANTICIPO_PENDIENTE');
      expect(a.entidades.citas[0].estado).toBe('ATENDIDA');
      expect(
        (await ctx.prisma.paciente.findUniqueOrThrow({ where: { id: p2 } }))
          .primeraAtencionEn,
      ).not.toBeNull();
    });
  });

  describe('pagos', () => {
    it('reglas del pago: saldo, referencia, fecha, duplicada, anular y saldo del paciente', async () => {
      const { id: p1 } = await crearPaciente(e, 'doctor');
      const c = cita('asistente', {
        pacienteId: p1,
        doctorId: d1,
        inicio: proximo(2, 13, 0, 3, 7),
      });
      const anticipo = cuerpo(await c.req.expect(201)).entidades.cargos[0];
      const pago = (quien: any, extra: object, estado: number) =>
        api(e, quien)
          .post(`/cargos/${anticipo.id}/pagos`, {
            opId: nuevoId(),
            id: nuevoId(),
            monto: '50.00',
            pagadoEn: new Date().toISOString(),
            medio: 'EFECTIVO',
            ...extra,
          })
          .expect(estado);
      expect(
        cuerpo(await pago('asistente', { monto: '250.00' }, 422)).codigo,
      ).toBe('MONTO_EXCEDE_SALDO');
      expect(
        cuerpo(await pago('asistente', { monto: '50.5' }, 422)).codigo,
      ).toBe('MONTO_INVALIDO');
      expect(
        cuerpo(await pago('asistente', { monto: '0.00' }, 422)).codigo,
      ).toBe('MONTO_INVALIDO');
      expect(
        cuerpo(await pago('asistente', { medio: 'TRANSFERENCIA' }, 422)).codigo,
      ).toBe('REFERENCIA_REQUERIDA');
      expect(
        cuerpo(
          await pago(
            'asistente',
            { pagadoEn: new Date(Date.now() + 3_600_000).toISOString() },
            422,
          ),
        ).codigo,
      ).toBe('FECHA_PAGO_INVALIDA');
      expect(
        cuerpo(
          await pago(
            'asistente',
            { pagadoEn: new Date(Date.now() - 61 * 86_400_000).toISOString() },
            422,
          ),
        ).codigo,
      ).toBe('FECHA_PAGO_INVALIDA');
      expect(cuerpo(await pago('asistente', { id: 'x' }, 422)).codigo).toBe(
        'ID_INVALIDO',
      );
      const ref = `Boleta ${Date.now()}`;
      const p = cuerpo(
        await pago('asistente', { medio: 'DEPOSITO', referencia: ref }, 201),
      );
      expect(p.entidades.pagos[0]).toMatchObject({
        referencia: ref.replace(/\s+/g, '').toUpperCase(),
        pacienteId: p1,
        monto: '50.00',
        version: 1,
      });
      expect(p.entidades.cargos[0]).toMatchObject({
        estado: 'PENDIENTE',
        version: 2,
      });
      expect(
        cuerpo(
          await pago(
            'doctor',
            { medio: 'DEPOSITO', referencia: ref.toLowerCase() },
            409,
          ),
        ).codigo,
      ).toBe('REFERENCIA_DUPLICADA');
      const f1 = cuerpo(
        await api(e, 'asistente').get(`/pacientes/${p1}/ficha`),
      );
      expect(f1.saldo).toBe('150.00');
      // completa el pago (150) y luego un G puede pagar de más (saldo a favor)
      const resto = cuerpo(await pago('asistente', { monto: '150.00' }, 201));
      expect(resto.entidades.cargos[0].estado).toBe('PAGADO');
      expect(
        cuerpo(await pago('asistente', { monto: '1.00' }, 422)).codigo,
      ).toBe('MONTO_EXCEDE_SALDO');
      await pago('encargada', { monto: '10.00' }, 201);
      expect(
        cuerpo(await api(e, 'asistente').get(`/pacientes/${p1}/ficha`)).saldo,
      ).toBe('-10.00');
      // anular: solo G; el cargo vuelve a PENDIENTE
      const pagoId = resto.entidades.pagos[0].id;
      await api(e, 'asistente')
        .post(`/pagos/${pagoId}/anular`, {
          opId: nuevoId(),
          versionEsperada: 1,
          motivo: 'x',
        })
        .expect(403);
      const an = cuerpo(
        await api(e, 'doctor')
          .post(`/pagos/${pagoId}/anular`, {
            opId: nuevoId(),
            versionEsperada: 1,
            motivo: 'Error de monto',
          })
          .expect(200),
      );
      expect(an.entidades.pagos[0]).toMatchObject({
        anuladoMotivo: 'Error de monto',
        version: 2,
      });
      expect(an.entidades.cargos[0].estado).toBe('PENDIENTE');
      expect(
        cuerpo(
          await api(e, 'doctor')
            .post(`/pagos/${pagoId}/anular`, {
              opId: nuevoId(),
              versionEsperada: 2,
              motivo: 'otra vez',
            })
            .expect(409),
        ).codigo,
      ).toBe('PAGO_YA_ANULADO');
      // exonerar con pagos vigentes no se puede; ajustar monto no baja de lo pagado
      const cg = (
        await ctx.prisma.cargo.findUniqueOrThrow({ where: { id: anticipo.id } })
      ).version;
      expect(
        cuerpo(
          await api(e, 'doctor')
            .post(`/cargos/${anticipo.id}/exonerar`, {
              opId: nuevoId(),
              versionEsperada: cg,
              motivo: 'x',
            })
            .expect(409),
        ).codigo,
      ).toBe('CARGO_NO_EDITABLE');
      expect(
        cuerpo(
          await api(e, 'doctor')
            .post(`/cargos/${anticipo.id}/ajustar-monto`, {
              opId: nuevoId(),
              versionEsperada: cg,
              monto: '10.00',
              motivo: 'x',
            })
            .expect(422),
        ).codigo,
      ).toBe('MONTO_INVALIDO');
      const aj = cuerpo(
        await api(e, 'doctor')
          .post(`/cargos/${anticipo.id}/ajustar-monto`, {
            opId: nuevoId(),
            versionEsperada: cg,
            monto: '300.00',
            motivo: 'Tratamiento mayor',
          })
          .expect(200),
      );
      expect(aj.entidades.cargos[0]).toMatchObject({
        monto: '300.00',
        montoSugerido: '200.00',
        ajusteMotivo: 'Tratamiento mayor',
      });
      await api(e, 'asistente')
        .post(`/cargos/${anticipo.id}/ajustar-monto`, {
          opId: nuevoId(),
          versionEsperada: cg + 1,
          monto: '1.00',
          motivo: 'x',
        })
        .expect(403);
      // ASISTENTE no ve los motivos de dinero
      const vista = cuerpo(
        await api(e, 'asistente').get(`/agenda/citas/${c.id}`),
      );
      expect(vista.cargos[0].ajusteMotivo).toBeNull();
      expect(
        cuerpo(await api(e, 'doctor').get(`/agenda/citas/${c.id}`)).cargos[0]
          .ajusteMotivo,
      ).toBe('Tratamiento mayor');
    });

    it('exonerar un cargo sin pagos y cargo de otra clínica → 404', async () => {
      const { id: p1 } = await crearPaciente(e, 'doctor');
      const c = cita('asistente', {
        pacienteId: p1,
        doctorId: d1,
        inicio: proximo(3, 13, 0, 3, 7),
      });
      const a = cuerpo(await c.req.expect(201)).entidades.cargos[0];
      await api(e, 'otro')
        .post(`/cargos/${a.id}/exonerar`, {
          opId: nuevoId(),
          versionEsperada: 1,
          motivo: 'x',
        })
        .expect(404);
      await api(e, 'otro')
        .post(`/cargos/${a.id}/pagos`, {
          opId: nuevoId(),
          id: nuevoId(),
          monto: '1.00',
          pagadoEn: new Date().toISOString(),
          medio: 'EFECTIVO',
        })
        .expect(404);
      const ex = cuerpo(
        await api(e, 'encargada')
          .post(`/cargos/${a.id}/exonerar`, {
            opId: nuevoId(),
            versionEsperada: 1,
            motivo: 'Cortesía',
          })
          .expect(200),
      );
      expect(ex.entidades.cargos[0]).toMatchObject({
        estado: 'EXONERADO',
        exoneradoMotivo: 'Cortesía',
        exoneradoPorId: e.a.usuarios.encargada.id,
      });
      expect(
        cuerpo(
          await api(e, 'asistente')
            .post(`/cargos/${a.id}/pagos`, {
              opId: nuevoId(),
              id: nuevoId(),
              monto: '1.00',
              pagadoEn: new Date().toISOString(),
              medio: 'EFECTIVO',
            })
            .expect(409),
        ).codigo,
      ).toBe('CARGO_NO_EDITABLE');
    });
  });

  describe('consulta de agenda', () => {
    it('espacios: sin datos de pacientes; sugerencias; citas por rango; ADMIN_TECNICO → 403', async () => {
      const f = proximo(5, 9, 0, 3, 8).slice(0, 10);
      const r = cuerpo(
        await api(e, 'asistente')
          .get(`/agenda/espacios?desde=${f}&hasta=${f}&doctorId=${d1}`)
          .expect(200),
      );
      expect(r.dias).toHaveLength(1);
      expect(r.dias[0]).toMatchObject({
        fecha: f,
        cerrado: false,
        hayLibres: true,
        citasActivas: 0,
      });
      expect(r.dias[0].huecos[0]).toMatchObject({ doctorIds: [d1] });
      expect(JSON.stringify(r)).not.toMatch(/paciente/i);
      const s = cuerpo(
        await api(e, 'asistente')
          .get(
            `/agenda/espacios/sugerencias?doctorId=${d1}&desde=${proximo(5, 9, 0, 3, 8)}&n=2`,
          )
          .expect(200),
      );
      expect(s.sugerencias).toHaveLength(2);
      await api(e, 'asistente')
        .get(`/agenda/espacios?desde=${f}&hasta=2030-01-01`)
        .expect(422);
      await api(e, 'asistente')
        .get(
          `/agenda/espacios/sugerencias?doctorId=${e.b.usuarios.doctor.id}&desde=${proximo(5, 9, 0, 3, 8)}`,
        )
        .expect(404);
      await api(e, 'admin')
        .get(`/agenda/espacios?desde=${f}&hasta=${f}`)
        .expect(403);
      const rango = cuerpo(
        await api(e, 'asistente')
          .get(
            `/agenda/citas?desde=${proximo(1, 0, 0, 1, 0)}&hasta=${proximo(1, 0, 0, 1, 7)}`,
          )
          .expect(200),
      );
      expect(rango.citas.length).toBeGreaterThan(0);
      await api(e, 'asistente')
        .get(
          `/agenda/citas?desde=2026-01-01T00:00:00Z&hasta=2027-01-01T00:00:00Z`,
        )
        .expect(422);
      // las citas de la otra clínica no aparecen
      expect(
        cuerpo(
          await api(e, 'otro')
            .get(
              `/agenda/citas?desde=${proximo(1, 0, 0, 1, 0)}&hasta=${proximo(1, 0, 0, 1, 7)}`,
            )
            .expect(200),
        ).citas.every((c: any) => c.doctorId === e.b.usuarios.doctor.id),
      ).toBe(true);
    });
  });
});
