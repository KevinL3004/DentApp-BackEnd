/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument -- respuestas HTTP dinámicas, como en las pruebas de agenda */
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configurarApp } from '../src/app.setup';
import { ALMACEN_OBJETOS } from '../src/modules/archivos/almacen-objetos';
import { PasswordService } from '../src/modules/auth/password.service';
import { PrismaService } from '../src/prisma/prisma.service';
import {
  api,
  crearPaciente,
  cuerpo,
  Entorno,
  nuevoId,
  prepararEntorno,
} from './helpers/agenda';
import { AlmacenFalso } from './helpers/almacen-falso';
import { bearer, Contexto, crearApp } from './helpers/app';

describe('B1: perfil, historia clínica, notas y archivos (e2e)', () => {
  let ctx: Contexto;
  let e: Entorno;
  const almacen = new AlmacenFalso();

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ALMACEN_OBJETOS)
      .useValue(almacen)
      .compile();
    const app = mod.createNestApplication<NestExpressApplication>();
    configurarApp(app);
    await app.init();
    ctx = {
      app,
      prisma: app.get(PrismaService),
      passwords: app.get(PasswordService),
      http: () => request(app.getHttpServer()),
    };
    e = await prepararEntorno(ctx, 'b1');
  });
  afterAll(() => ctx.app.close());

  const auditorias = (accion: string, entidadId: string) =>
    ctx.prisma.auditoria.findMany({ where: { accion, entidadId } });

  async function nuevoPaciente(extra: Record<string, unknown> = {}) {
    const { id, res } = await crearPaciente(e, 'doctor', extra);
    expect(res.status).toBe(201);
    return id;
  }
  const versionDe = async (id: string) =>
    (await ctx.prisma.paciente.findUniqueOrThrow({ where: { id } })).version;
  const dpiAleatorio = () => String(Math.floor(Math.random() * 9e12) + 1e12);

  describe('perfil y DPI', () => {
    it('guarda el DPI cifrado, lo muestra completo solo en el perfil y audita la lectura', async () => {
      const id = await nuevoPaciente();
      const dpi = dpiAleatorio();
      const r = await api(e, 'asistente').patch(`/pacientes/${id}`, {
        opId: nuevoId(),
        versionEsperada: 1,
        dpi,
        correo: ' Ana@Correo.GT ',
        ocupacion: 'Maestra',
        estadoCivil: 'CASADO',
        municipioCodigo: '0101',
      });
      expect(r.status).toBe(200);
      const fila = await ctx.prisma.paciente.findUniqueOrThrow({
        where: { id },
      });
      expect(fila.dpiCifrado).toBeTruthy();
      expect(fila.dpiCifrado).not.toContain(dpi);
      expect(fila.dpiHmac).toMatch(/^[0-9a-f]{64}$/);
      expect(fila.dpiFinal).toBe(dpi.slice(-4));
      expect(fila.correo).toBe('ana@correo.gt');
      // La operación idempotente no guarda el DPI en claro ni su hash simple.
      const op = await ctx.prisma.syncOperacion.findFirstOrThrow({
        where: { entidadId: id, tipo: 'PACIENTE_EDITAR' },
      });
      expect(JSON.stringify(op)).not.toContain(dpi);

      for (const quien of ['doctor', 'encargada', 'asistente'] as const) {
        const p = cuerpo(
          await api(e, quien).get(`/pacientes/${id}/perfil`).expect(200),
        );
        // Mínimo privilegio: la ASISTENTE solo ve los 4 últimos dígitos.
        expect(p.paciente.dpi).toBe(
          quien === 'asistente' ? `•••• •••• •${dpi.slice(-4)}` : dpi,
        );
        if (quien === 'asistente') {
          expect(JSON.stringify(p)).not.toContain(dpi);
        }
        expect(p.paciente.dpiParcial).toBe(`**** ***** ${dpi.slice(-4)}`);
        expect(p.paciente.municipioCodigo).toBe('0101');
        expect(p.resumen).toEqual({ saldo: '0.00', planesActivos: 0 });
        expect(p.alertas).toEqual([]);
      }
      expect((await auditorias('PACIENTE_PERFIL_LEIDO', id)).length).toBe(3);
      // La ficha y la búsqueda nunca llevan el DPI.
      const ficha = JSON.stringify(
        cuerpo(
          await api(e, 'doctor').get(`/pacientes/${id}/ficha`).expect(200),
        ),
      );
      expect(ficha).not.toContain(dpi);
      const aud = JSON.stringify(
        await ctx.prisma.auditoria.findMany({ where: { entidadId: id } }),
      );
      expect(aud).not.toContain(dpi);
    });

    it('ADMIN_TECNICO 403 y otra clínica 404 (IDOR)', async () => {
      const id = await nuevoPaciente();
      await api(e, 'admin').get(`/pacientes/${id}/perfil`).expect(403);
      await api(e, 'otro').get(`/pacientes/${id}/perfil`).expect(404);
      await api(e, 'otro')
        .patch(`/pacientes/${id}`, {
          opId: nuevoId(),
          versionEsperada: 1,
          dpi: dpiAleatorio(),
        })
        .expect(404);
      await api(e, 'otro')
        .put(`/pacientes/${id}/tutores`, { versionEsperada: 1, tutores: [] })
        .expect(404);
      await api(e, 'otro').get(`/pacientes/${id}/historia`).expect(404);
      await api(e, 'otro').get(`/pacientes/${id}/notas`).expect(404);
    });

    it('DPI duplicado 409 con el paciente, inválido 422, se puede quitar; el mismo DPI en otra clínica es válido', async () => {
      const dpi = dpiAleatorio();
      const a = await nuevoPaciente();
      const b = await nuevoPaciente();
      await api(e, 'doctor')
        .patch(`/pacientes/${a}`, { opId: nuevoId(), versionEsperada: 1, dpi })
        .expect(200);
      const dup = await api(e, 'doctor').patch(`/pacientes/${b}`, {
        opId: nuevoId(),
        versionEsperada: 1,
        dpi,
      });
      expect(dup.status).toBe(409);
      expect(cuerpo(dup).codigo).toBe('DPI_DUPLICADO');
      expect(cuerpo(dup).detalle.paciente.id).toBe(a);
      const mal = await api(e, 'doctor').patch(`/pacientes/${b}`, {
        opId: nuevoId(),
        versionEsperada: 1,
        dpi: '123',
      });
      expect(mal.status).toBe(422);
      expect(cuerpo(mal).codigo).toBe('DPI_INVALIDO');
      const muni = await api(e, 'doctor').patch(`/pacientes/${b}`, {
        opId: nuevoId(),
        versionEsperada: 1,
        municipioCodigo: '9999',
      });
      expect(cuerpo(muni).codigo).toBe('MUNICIPIO_INVALIDO');
      const otro = await crearPaciente(e, 'otro');
      await api(e, 'otro')
        .patch(`/pacientes/${otro.id}`, {
          opId: nuevoId(),
          versionEsperada: 1,
          dpi,
        })
        .expect(200);
      await api(e, 'doctor')
        .patch(`/pacientes/${a}`, {
          opId: nuevoId(),
          versionEsperada: 2,
          dpi: null,
        })
        .expect(200);
      const fila = await ctx.prisma.paciente.findUniqueOrThrow({
        where: { id: a },
      });
      expect([fila.dpiHmac, fila.dpiCifrado, fila.dpiFinal]).toEqual([
        null,
        null,
        null,
      ]);
      await api(e, 'doctor')
        .patch(`/pacientes/${b}`, { opId: nuevoId(), versionEsperada: 1, dpi })
        .expect(200);
    });

    it('catálogo de municipios solo para personal', async () => {
      const m = cuerpo(
        await api(e, 'asistente').get('/catalogos/municipios').expect(200),
      );
      expect(m.length).toBeGreaterThan(300);
      expect(m[0]).toMatchObject({ codigo: '0101', nombre: 'Guatemala' });
      await api(e, 'admin').get('/catalogos/municipios').expect(403);
    });
  });

  describe('tutores y menores', () => {
    it('un menor exige tutor; los ids ajenos dan 404; máximo 3', async () => {
      const id = await nuevoPaciente();
      const hace10 = new Date(Date.now() - 10 * 365.25 * 86_400_000)
        .toISOString()
        .slice(0, 10);
      const sin = await api(e, 'doctor').patch(`/pacientes/${id}`, {
        opId: nuevoId(),
        versionEsperada: 1,
        fechaNacimiento: hace10,
      });
      expect(sin.status).toBe(422);
      expect(cuerpo(sin).codigo).toBe('TUTOR_REQUERIDO');
      const dpiTutor = dpiAleatorio();
      const put = await api(e, 'asistente').put(`/pacientes/${id}/tutores`, {
        versionEsperada: 1,
        tutores: [
          {
            nombre: 'Marta',
            parentesco: 'MADRE',
            celular: '55550000',
            dpi: dpiTutor,
          },
        ],
      });
      expect(put.status).toBe(200);
      // La ASISTENTE que guarda el tutor solo recibe el DPI enmascarado.
      expect(cuerpo(put).tutores[0]).toMatchObject({
        celular: '+50255550000',
        dpi: `•••• •••• •${dpiTutor.slice(-4)}`,
      });
      const perfilDoctor = cuerpo(
        await api(e, 'doctor').get(`/pacientes/${id}/perfil`).expect(200),
      );
      expect(perfilDoctor.tutores[0].dpi).toBe(dpiTutor);
      const tutorFila = await ctx.prisma.tutorPaciente.findFirstOrThrow({
        where: { pacienteId: id },
      });
      expect(tutorFila.dpiCifrado).not.toContain(dpiTutor);
      await api(e, 'doctor')
        .patch(`/pacientes/${id}`, {
          opId: nuevoId(),
          versionEsperada: 2,
          fechaNacimiento: hace10,
        })
        .expect(200);
      const perfil = cuerpo(
        await api(e, 'doctor').get(`/pacientes/${id}/perfil`).expect(200),
      );
      expect(perfil.paciente.esMenor).toBe(true);
      expect(perfil.tutores).toHaveLength(1);
      const vaciar = await api(e, 'doctor').put(`/pacientes/${id}/tutores`, {
        versionEsperada: 3,
        tutores: [],
      });
      expect(cuerpo(vaciar).codigo).toBe('TUTOR_REQUERIDO');
      // versión vieja
      expect(
        (
          await api(e, 'doctor').put(`/pacientes/${id}/tutores`, {
            versionEsperada: 1,
            tutores: [],
          })
        ).status,
      ).toBe(409);
      // id de un tutor de OTRO paciente
      const otroPac = await nuevoPaciente();
      const r = await api(e, 'doctor').put(`/pacientes/${otroPac}/tutores`, {
        versionEsperada: await versionDe(otroPac),
        tutores: [
          {
            id: tutorFila.id,
            nombre: 'X',
            parentesco: 'OTRO',
            celular: '55551111',
          },
        ],
      });
      expect(r.status).toBe(404);
      const cuatro = Array.from({ length: 4 }, () => ({
        nombre: 'T',
        parentesco: 'OTRO',
        celular: '55551111',
      }));
      expect(
        (
          await api(e, 'doctor').put(`/pacientes/${otroPac}/tutores`, {
            versionEsperada: 1,
            tutores: cuatro,
          })
        ).status,
      ).toBe(400);
    });
  });

  describe('historia clínica', () => {
    const datos = {
      motivo: { motivoConsulta: 'Revisión' },
      antecedentesMedicos: { diabetes: { respuesta: 'SI', detalle: 'tipo 2' } },
      alergias: { penicilina: { respuesta: 'SI' } },
      medicamentos: { anticoagulantes: true },
    };

    it('solo DOCTOR escribe; alertas automáticas; versión anterior guardada; lecturas auditadas', async () => {
      const id = await nuevoPaciente();
      expect(
        cuerpo(
          await api(e, 'asistente')
            .get(`/pacientes/${id}/historia`)
            .expect(200),
        ),
      ).toBeNull();
      for (const quien of ['encargada', 'asistente', 'admin'] as const) {
        await api(e, quien)
          .put(`/pacientes/${id}/historia`, {
            versionEsperada: 0,
            formularioVersion: 1,
            datos,
          })
          .expect(403);
      }
      const g = await api(e, 'doctor').put(`/pacientes/${id}/historia`, {
        versionEsperada: 0,
        formularioVersion: 1,
        datos,
        alertasManuales: {
          agregar: [
            { clave: 'antecedentesMedicos.tiroides', visiblePaciente: false },
          ],
        },
      });
      expect(g.status).toBe(200);
      const claves = cuerpo(g)
        .alertas.map((a: any) => a.clave)
        .sort();
      expect(claves).toEqual(
        [
          'ALERGIA_ANTIBIOTICOS',
          'ANTICOAGULANTES',
          'DIABETES',
          'antecedentesMedicos.tiroides',
        ].sort(),
      );
      expect(
        cuerpo(g).alertas.find((a: any) => a.clave === 'DIABETES')
          .visiblePaciente,
      ).toBe(true);
      expect(
        cuerpo(g).alertas.find(
          (a: any) => a.clave === 'antecedentesMedicos.tiroides',
        ).visiblePaciente,
      ).toBe(false);

      // 2.º guardado: versión vieja → 409; correcta → guarda la anterior
      const viejo = await api(e, 'doctor').put(`/pacientes/${id}/historia`, {
        versionEsperada: 0,
        formularioVersion: 1,
        datos,
      });
      expect(viejo.status).toBe(409);
      const d2 = { ...datos, motivo: { motivoConsulta: 'Cambio' } };
      await api(e, 'doctor2')
        .put(`/pacientes/${id}/historia`, {
          versionEsperada: 1,
          formularioVersion: 1,
          datos: d2,
        })
        .expect(200);
      const lista = cuerpo(
        await api(e, 'doctor')
          .get(`/pacientes/${id}/historia/versiones`)
          .expect(200),
      );
      expect(lista).toHaveLength(1);
      expect(lista[0].version).toBe(1);
      const snap = cuerpo(
        await api(e, 'doctor')
          .get(`/pacientes/${id}/historia/versiones/1`)
          .expect(200),
      );
      expect(snap.datos.motivo.motivoConsulta).toBe('Revisión');
      await api(e, 'asistente')
        .get(`/pacientes/${id}/historia/versiones`)
        .expect(403);
      // las alertas manuales sobreviven al 2.º guardado
      const h = cuerpo(
        await api(e, 'encargada').get(`/pacientes/${id}/historia`).expect(200),
      );
      expect(h.version).toBe(2);
      expect(
        h.alertas.some((a: any) => a.clave === 'antecedentesMedicos.tiroides'),
      ).toBe(true);
      expect(
        (await auditorias('HISTORIA_LEIDA', id)).length,
      ).toBeGreaterThanOrEqual(2);
      expect((await auditorias('HISTORIA_GUARDADA', id)).length).toBe(2);
      expect((await auditorias('HISTORIA_VERSION_LEIDA', id)).length).toBe(1);
      // la auditoría no lleva texto clínico
      const aud = JSON.stringify(
        await ctx.prisma.auditoria.findMany({ where: { entidadId: id } }),
      );
      expect(aud).not.toContain('Revisión');
      expect(aud).not.toContain('tipo 2');
      // Otra clínica: 404 en todo.
      await api(e, 'otro')
        .put(`/pacientes/${id}/historia`, {
          versionEsperada: 2,
          formularioVersion: 1,
          datos,
        })
        .expect(404);
      await api(e, 'otro')
        .get(`/pacientes/${id}/historia/versiones/1`)
        .expect(404);
    });

    it('lista blanca estricta: claves desconocidas, formulario y alertas inválidos → 422', async () => {
      const id = await nuevoPaciente();
      const put = (c: object) =>
        api(e, 'doctor').put(`/pacientes/${id}/historia`, c);
      const r = await put({
        versionEsperada: 0,
        formularioVersion: 1,
        datos: { extra: 1 },
      });
      expect(r.status).toBe(422);
      expect(cuerpo(r).codigo).toBe('FORMULARIO_INVALIDO');
      expect(
        (await put({ versionEsperada: 0, formularioVersion: 2, datos: {} }))
          .status,
      ).toBe(422);
      const al = await put({
        versionEsperada: 0,
        formularioVersion: 1,
        datos: {},
        alertasManuales: { agregar: [{ clave: 'libre' }] },
      });
      expect(cuerpo(al).codigo).toBe('ALERTA_INVALIDA');
      expect(
        await ctx.prisma.historiaClinica.count({ where: { pacienteId: id } }),
      ).toBe(0);
    });

    it('los versiones son inmutables en la BD', async () => {
      const id = await nuevoPaciente();
      await api(e, 'doctor')
        .put(`/pacientes/${id}/historia`, {
          versionEsperada: 0,
          formularioVersion: 1,
          datos,
        })
        .expect(200);
      await api(e, 'doctor')
        .put(`/pacientes/${id}/historia`, {
          versionEsperada: 1,
          formularioVersion: 1,
          datos,
        })
        .expect(200);
      await expect(
        ctx.prisma.historiaVersion.deleteMany({
          where: { clinicaId: e.a.clinicaId },
        }),
      ).rejects.toThrow();
    });
  });

  describe('notas de evolución', () => {
    const nota = (extra: Record<string, unknown> = {}) => ({
      id: nuevoId(),
      comentario: 'Se realizó profilaxis',
      piezas: [16, 11],
      presion: { sistolica: 120, diastolica: 80 },
      pulso: 70,
      ...extra,
    });

    it('nace EQUIPO; COMPARTIDA y piezas inválidas se rechazan; solo DOCTOR escribe', async () => {
      const id = await nuevoPaciente();
      for (const quien of ['encargada', 'asistente', 'admin'] as const) {
        await api(e, quien).post(`/pacientes/${id}/notas`, nota()).expect(403);
      }
      const c = await api(e, 'doctor').post(`/pacientes/${id}/notas`, nota());
      expect(c.status).toBe(201);
      expect(cuerpo(c).visibilidad).toBe('EQUIPO');
      expect(cuerpo(c).piezas).toEqual([11, 16]);
      expect(cuerpo(c).editable).toBe(true);
      expect(
        cuerpo(
          await api(e, 'doctor').post(
            `/pacientes/${id}/notas`,
            nota({ visibilidad: 'COMPARTIDA' }),
          ),
        ).codigo,
      ).toBe('VISIBILIDAD_INVALIDA');
      expect(
        cuerpo(
          await api(e, 'doctor').post(
            `/pacientes/${id}/notas`,
            nota({ piezas: [19] }),
          ),
        ).codigo,
      ).toBe('PIEZA_INVALIDA');
      expect(
        cuerpo(
          await api(e, 'doctor').post(
            `/pacientes/${id}/notas`,
            nota({ citaId: randomUUID() }),
          ),
        ).codigo,
      ).toBe('CITA_NO_VALIDA');
      // reintento con el mismo id (mismo autor) no duplica; id ajeno 422
      const reintento = await api(e, 'doctor').post(`/pacientes/${id}/notas`, {
        ...nota(),
        id: cuerpo(c).id,
      });
      expect(cuerpo(reintento).id).toBe(cuerpo(c).id);
      expect(
        (
          await api(e, 'doctor2').post(`/pacientes/${id}/notas`, {
            ...nota(),
            id: cuerpo(c).id,
          })
        ).status,
      ).toBe(422);
      // otra clínica
      await api(e, 'otro').post(`/pacientes/${id}/notas`, nota()).expect(404);
    });

    it('visibilidad por rol: SOLO_DOCTORES no llega a ENCARGADA/ASISTENTE; adendas con visibilidad propia', async () => {
      const id = await nuevoPaciente();
      const equipo = cuerpo(
        await api(e, 'doctor')
          .post(`/pacientes/${id}/notas`, nota({ comentario: 'equipo' }))
          .expect(201),
      );
      const priv = cuerpo(
        await api(e, 'doctor')
          .post(
            `/pacientes/${id}/notas`,
            nota({ comentario: 'privada', visibilidad: 'SOLO_DOCTORES' }),
          )
          .expect(201),
      );
      await api(e, 'doctor')
        .post(`/notas/${equipo.id}/adendas`, { texto: 'adenda de equipo' })
        .expect(201);
      await api(e, 'doctor')
        .post(`/notas/${equipo.id}/adendas`, {
          texto: 'adenda privada',
          visibilidad: 'SOLO_DOCTORES',
        })
        .expect(201);
      const ids = async (
        quien: 'doctor' | 'doctor2' | 'encargada' | 'asistente',
      ) => {
        const r = cuerpo(
          await api(e, quien).get(`/pacientes/${id}/notas`).expect(200),
        );
        return {
          notas: r.items.map((i: any) => i.nota.id),
          adendas: r.items.flatMap((i: any) =>
            i.adendas.map((a: any) => a.texto),
          ),
        };
      };
      expect((await ids('doctor2')).notas.sort()).toEqual(
        [equipo.id, priv.id].sort(),
      );
      expect((await ids('doctor2')).adendas).toHaveLength(2);
      for (const quien of ['encargada', 'asistente'] as const) {
        const v = await ids(quien);
        expect(v.notas).toEqual([equipo.id]);
        expect(v.adendas).toEqual(['adenda de equipo']);
      }
      await api(e, 'asistente')
        .post(`/notas/${equipo.id}/adendas`, { texto: 'x' })
        .expect(403);
      expect(
        (await auditorias('NOTAS_LEIDAS', id)).length,
      ).toBeGreaterThanOrEqual(4);
    });

    it('edición 24 h con versiones; luego solo adenda; visibilidad cambia auditada; solo el autor', async () => {
      const id = await nuevoPaciente();
      const n = cuerpo(
        await api(e, 'doctor')
          .post(`/pacientes/${id}/notas`, nota())
          .expect(201),
      );
      const ed = await api(e, 'doctor').patch(`/notas/${n.id}`, {
        versionEsperada: 1,
        comentario: 'corregido',
      });
      expect(ed.status).toBe(200);
      expect(cuerpo(ed).version).toBe(2);
      expect(
        await ctx.prisma.notaVersion.count({ where: { notaId: n.id } }),
      ).toBe(1);
      expect((await auditorias('NOTA_EDITADA', n.id)).length).toBe(1);
      expect(
        (
          await api(e, 'doctor').patch(`/notas/${n.id}`, {
            versionEsperada: 1,
            comentario: 'z',
          })
        ).status,
      ).toBe(409);
      // otro doctor no es el autor
      const ajeno = await api(e, 'doctor2').patch(`/notas/${n.id}`, {
        versionEsperada: 2,
        comentario: 'z',
      });
      expect(cuerpo(ajeno).codigo).toBe('NOTA_NO_EDITABLE');
      await api(e, 'otro')
        .patch(`/notas/${n.id}`, { versionEsperada: 2, comentario: 'z' })
        .expect(404);
      await api(e, 'doctor')
        .patch(`/notas/${n.id}`, {
          versionEsperada: 2,
          visibilidad: 'COMPARTIDA',
        })
        .expect(422);
      // pasan las 24 h
      await ctx.prisma.notaEvolucion.update({
        where: { id: n.id },
        data: { editableHasta: new Date(Date.now() - 1000) },
      });
      const tarde = await api(e, 'doctor').patch(`/notas/${n.id}`, {
        versionEsperada: 2,
        comentario: 'tarde',
      });
      expect(tarde.status).toBe(409);
      expect(cuerpo(tarde).codigo).toBe('NOTA_NO_EDITABLE');
      // la visibilidad sí puede cambiar (auditado)
      const vis = await api(e, 'doctor').patch(`/notas/${n.id}`, {
        versionEsperada: 2,
        visibilidad: 'SOLO_DOCTORES',
      });
      expect(vis.status).toBe(200);
      const aud = await auditorias('NOTA_VISIBILIDAD_CAMBIADA', n.id);
      expect(aud).toHaveLength(1);
      expect((aud[0].cambio as any).plazoCerrado).toBe(true);
      await api(e, 'doctor')
        .post(`/notas/${n.id}/adendas`, { texto: 'Aclaración posterior' })
        .expect(201);
    });

    it('compartir y dejar de compartir son comandos explícitos y auditados; la nota compartida no se edita', async () => {
      const id = await nuevoPaciente();
      const n = cuerpo(
        await api(e, 'doctor')
          .post(`/pacientes/${id}/notas`, nota())
          .expect(201),
      );
      await api(e, 'asistente')
        .post(`/notas/${n.id}/compartir`, {
          versionEsperada: 1,
          confirmado: true,
        })
        .expect(403);
      expect(
        (
          await api(e, 'doctor').post(`/notas/${n.id}/compartir`, {
            versionEsperada: 1,
            confirmado: false,
          })
        ).status,
      ).toBe(400);
      await api(e, 'doctor2')
        .post(`/notas/${n.id}/compartir`, {
          versionEsperada: 1,
          confirmado: true,
        })
        .expect(403);
      await api(e, 'otro')
        .post(`/notas/${n.id}/compartir`, {
          versionEsperada: 1,
          confirmado: true,
        })
        .expect(404);
      const c = await api(e, 'doctor').post(`/notas/${n.id}/compartir`, {
        versionEsperada: 1,
        confirmado: true,
      });
      expect(c.status).toBe(200);
      expect(cuerpo(c).visibilidad).toBe('COMPARTIDA');
      expect((await auditorias('NOTA_COMPARTIDA', n.id)).length).toBe(1);
      expect(
        (
          await api(e, 'doctor').post(`/notas/${n.id}/compartir`, {
            versionEsperada: 2,
            confirmado: true,
          })
        ).status,
      ).toBe(409);
      expect(
        (
          await api(e, 'doctor').patch(`/notas/${n.id}`, {
            versionEsperada: 2,
            comentario: 'cambio',
          })
        ).status,
      ).toBe(409);
      // ENCARGADA y ASISTENTE ven las COMPARTIDA (PE-15)
      const v = cuerpo(
        await api(e, 'asistente').get(`/pacientes/${id}/notas`).expect(200),
      );
      expect(v.items.map((i: any) => i.nota.id)).toContain(n.id);
      const ad = cuerpo(
        await api(e, 'doctor')
          .post(`/notas/${n.id}/adendas`, { texto: 'a compartir' })
          .expect(201),
      );
      await api(e, 'doctor')
        .post(`/adendas/${ad.id}/compartir`, { confirmado: true })
        .expect(200);
      expect((await auditorias('ADENDA_COMPARTIDA', ad.id)).length).toBe(1);
      const d = await api(e, 'doctor').post(
        `/notas/${n.id}/dejar-de-compartir`,
        { versionEsperada: 2, confirmado: true },
      );
      expect(d.status).toBe(200);
      expect(cuerpo(d).visibilidad).toBe('SOLO_DOCTORES');
      expect((await auditorias('NOTA_DESCOMPARTIDA', n.id)).length).toBe(1);
      expect(
        (
          await api(e, 'doctor').post(`/notas/${n.id}/dejar-de-compartir`, {
            versionEsperada: 3,
            confirmado: true,
          })
        ).status,
      ).toBe(409);
      await api(e, 'otro')
        .post(`/adendas/${ad.id}/dejar-de-compartir`, { confirmado: true })
        .expect(404);
    });

    it('lista paginada de 20, filtros por pieza y doctor', async () => {
      const id = await nuevoPaciente();
      const base = new Date('2026-01-01T00:00:00Z');
      await ctx.prisma.notaEvolucion.createMany({
        data: Array.from({ length: 25 }, (_, i) => ({
          id: randomUUID(),
          clinicaId: e.a.clinicaId,
          pacienteId: id,
          autorId: i < 5 ? e.a.usuarios.doctor2.id : e.a.usuarios.doctor.id,
          fechaAtencion: new Date(base.getTime() + i * 86_400_000),
          piezas: i === 24 ? [18] : [],
          comentario: `nota ${i}`,
          editableHasta: new Date(),
          creadoEn: new Date(base.getTime() + i * 86_400_000),
        })),
      });
      const p1 = cuerpo(
        await api(e, 'doctor').get(`/pacientes/${id}/notas`).expect(200),
      );
      expect(p1.items).toHaveLength(20);
      expect(p1.items[0].nota.comentario).toBe('nota 24');
      expect(p1.siguienteCursor).toBeTruthy();
      const p2 = cuerpo(
        await api(e, 'doctor')
          .get(`/pacientes/${id}/notas?cursor=${p1.siguienteCursor}`)
          .expect(200),
      );
      expect(p2.items).toHaveLength(5);
      expect(p2.siguienteCursor).toBeNull();
      expect(p2.items[4].nota.comentario).toBe('nota 0');
      expect(
        cuerpo(await api(e, 'doctor').get(`/pacientes/${id}/notas?pieza=18`))
          .items,
      ).toHaveLength(1);
      expect(
        cuerpo(
          await api(e, 'doctor').get(
            `/pacientes/${id}/notas?doctorId=${e.a.usuarios.doctor2.id}`,
          ),
        ).items,
      ).toHaveLength(5);
      expect(
        (await api(e, 'doctor').get(`/pacientes/${id}/notas?cursor=basura`))
          .status,
      ).toBe(422);
    });
  });

  describe('archivos (R2 simulado)', () => {
    const imagen = (w = 40, h = 30, exif = false) => {
      let s = sharp({
        create: { width: w, height: h, channels: 3, background: '#0a0' },
      });
      if (exif) s = s.withExif({ IFD0: { Copyright: 'gps-privado' } });
      return s.jpeg().toBuffer();
    };
    const subir = (
      quien: 'doctor' | 'asistente' | 'otro' | 'admin',
      id: string,
      buf: Buffer,
      nombre = 'f.jpg',
    ) =>
      e.ctx
        .http()
        .post(`/api/v1/pacientes/${id}/foto`)
        .set('Authorization', bearer(e.s[quien]))
        .attach('archivo', buf, nombre);

    it('sube la foto re-codificada sin metadatos, la enlaza y emite URL de 5 min con no-store', async () => {
      const id = await nuevoPaciente();
      const r = await subir('asistente', id, await imagen(40, 30, true));
      expect(r.status).toBe(201);
      const { archivoId, version } = cuerpo(r);
      expect(version).toBe(2);
      const fila = await ctx.prisma.archivo.findUniqueOrThrow({
        where: { id: archivoId },
      });
      expect(fila.claveObjeto).toBe(
        `${e.a.clinicaId}/FOTO_PACIENTE/${archivoId}`,
      );
      expect(fila.estado).toBe('LISTO');
      const guardado = almacen.objetos.get(fila.claveObjeto)!;
      expect((await sharp(guardado.cuerpo).metadata()).exif).toBeUndefined();
      expect(guardado.cuerpo.includes(Buffer.from('gps-privado'))).toBe(false);
      expect(
        (await ctx.prisma.paciente.findUniqueOrThrow({ where: { id } }))
          .fotoArchivoId,
      ).toBe(archivoId);

      const u = await api(e, 'doctor').get(`/archivos/${archivoId}/url`);
      expect(u.status).toBe(200);
      expect(u.headers['cache-control']).toBe('no-store');
      expect(cuerpo(u).url).toContain(fila.claveObjeto);
      expect(almacen.ttlPedido).toBe(300);
      expect(
        new Date(cuerpo(u).expiraEn).getTime() - Date.now(),
      ).toBeLessThanOrEqual(300_000);
      expect((await auditorias('ARCHIVO_URL_EMITIDA', archivoId)).length).toBe(
        1,
      );
      // La URL no queda en la bitácora ni en la fila.
      expect(
        JSON.stringify(
          await ctx.prisma.auditoria.findMany({
            where: { entidadId: archivoId },
          }),
        ),
      ).not.toContain('r2.invalido');

      const c = await api(e, 'doctor').get(`/archivos/${archivoId}/contenido`);
      expect(c.status).toBe(200);
      expect(c.headers['cache-control']).toBe('private, no-store');
      expect(c.headers['content-type']).toContain('image/jpeg');
      expect(c.headers['referrer-policy']).toBe('no-referrer');

      // Fail secure: si el almacén falla o no devuelve cuerpo → 503 genérico, sin datos.
      for (const modo of ['error', 'sin-cuerpo'] as const) {
        almacen.fallo = modo;
        const f = await api(e, 'doctor').get(
          `/archivos/${archivoId}/contenido`,
        );
        expect(f.status).toBe(503);
        expect(cuerpo(f).codigo).toBe('ARCHIVO_NO_DISPONIBLE');
        expect(f.headers['content-type']).not.toContain('image/');
      }
      almacen.fallo = null;

      // IDOR: otra clínica y ADMIN_TECNICO
      await api(e, 'otro').get(`/archivos/${archivoId}/url`).expect(404);
      await api(e, 'otro').get(`/archivos/${archivoId}/contenido`).expect(404);
      await api(e, 'admin').get(`/archivos/${archivoId}/url`).expect(403);
      await api(e, 'doctor').get(`/archivos/${randomUUID()}/url`).expect(404);

      // Reemplazo: la anterior queda borrada y su objeto se elimina.
      const r2 = await subir('doctor', id, await imagen(10, 10));
      expect(r2.status).toBe(201);
      expect(
        (
          await ctx.prisma.archivo.findUniqueOrThrow({
            where: { id: archivoId },
          })
        ).borradoEn,
      ).not.toBeNull();
      expect(almacen.objetos.has(fila.claveObjeto)).toBe(false);
      await api(e, 'doctor').get(`/archivos/${archivoId}/url`).expect(404);
    });

    it('rechaza PDF, tipos falsos, archivos grandes, falta de archivo y pacientes ajenos', async () => {
      const id = await nuevoPaciente();
      const pdf = await subir(
        'doctor',
        id,
        Buffer.from('%PDF-1.7 contenido'),
        'foto.jpg',
      );
      expect(pdf.status).toBe(422);
      expect(cuerpo(pdf).codigo).toBe('ARCHIVO_TIPO_NO_PERMITIDO');
      const grande = await subir(
        'doctor',
        id,
        Buffer.concat([
          Buffer.from([0xff, 0xd8, 0xff]),
          Buffer.alloc(5 * 1024 * 1024 + 10),
        ]),
      );
      expect(grande.status).toBe(413);
      expect(cuerpo(grande).codigo).toBe('ARCHIVO_MUY_GRANDE');
      const sin = await e.ctx
        .http()
        .post(`/api/v1/pacientes/${id}/foto`)
        .set('Authorization', bearer(e.s.doctor));
      expect(sin.status).toBe(422);
      const corrupta = await subir(
        'doctor',
        id,
        Buffer.concat([
          Buffer.from([0xff, 0xd8, 0xff]),
          Buffer.from('no es una imagen'),
        ]),
      );
      expect(cuerpo(corrupta).codigo).toBe('ARCHIVO_INVALIDO');
      expect((await subir('otro', id, await imagen())).status).toBe(404);
      expect((await subir('admin', id, await imagen())).status).toBe(403);
      expect(almacen.objetos.size).toBeGreaterThanOrEqual(0);
      expect(
        (await ctx.prisma.paciente.findUniqueOrThrow({ where: { id } }))
          .fotoArchivoId,
      ).toBeNull();
    });
  });

  describe('Cache-Control en lecturas clínicas (auditoría final)', () => {
    it('pacientes, ficha, perfil, historia, versiones y notas responden no-store, también en errores', async () => {
      const id = await nuevoPaciente();
      const rutas = [
        '/pacientes?q=Ana',
        `/pacientes/${id}/ficha`,
        `/pacientes/${id}/perfil`,
        `/pacientes/${id}/historia`,
        `/pacientes/${id}/historia/versiones`,
        `/pacientes/${id}/notas`,
      ];
      for (const ruta of rutas) {
        const r = await api(e, 'doctor').get(ruta);
        expect([ruta, r.status, r.headers['cache-control']]).toEqual([
          ruta,
          200,
          'no-store',
        ]);
      }
      const ajeno = await api(e, 'doctor').get(
        `/pacientes/${randomUUID()}/historia`,
      );
      expect(ajeno.status).toBe(404);
      expect(ajeno.headers['cache-control']).toBe('no-store');
      const sinSesion = await ctx.http().get(`/api/v1/pacientes/${id}/ficha`);
      expect(sinSesion.status).toBe(401);
      expect(sinSesion.headers['cache-control']).toBe('no-store');
    });
  });
});

describe('B1: archivos con R2 sin configurar', () => {
  let ctx: Contexto;
  let e: Entorno;
  beforeAll(async () => {
    delete process.env.R2_ACCOUNT_ID;
    ctx = await crearApp();
    e = await prepararEntorno(ctx, 'b1x');
  });
  afterAll(() => ctx.app.close());

  it('arranca y responde 503 en las funciones de archivos', async () => {
    const { id } = await crearPaciente(e, 'doctor');
    const r = await e.ctx
      .http()
      .post(`/api/v1/pacientes/${id}/foto`)
      .set('Authorization', bearer(e.s.doctor))
      .attach('archivo', Buffer.from([0xff, 0xd8, 0xff, 0, 0]), 'f.jpg');
    expect(r.status).toBe(503);
    expect(cuerpo(r).codigo).toBe('ARCHIVOS_NO_DISPONIBLES');
    await api(e, 'doctor').get(`/archivos/${randomUUID()}/url`).expect(503);
    // el resto de la API sigue funcionando
    await api(e, 'doctor').get(`/pacientes/${id}/perfil`).expect(200);
  });
});
