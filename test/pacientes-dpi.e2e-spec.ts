/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access -- respuestas HTTP dinámicas, como en las pruebas de agenda */
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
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
import { Contexto } from './helpers/app';

describe('DPI: ASISTENTE no cambia ni borra un DPI existente (e2e)', () => {
  let ctx: Contexto;
  let e: Entorno;

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ALMACEN_OBJETOS)
      .useValue(new AlmacenFalso())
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
    e = await prepararEntorno(ctx, 'dpi');
  });
  afterAll(() => ctx.app.close());

  const dpiAleatorio = () => String(Math.floor(Math.random() * 9e12) + 1e12);
  const paciente = async (extra: Record<string, unknown> = {}) => {
    const { id, res } = await crearPaciente(e, 'doctor', extra);
    expect(res.status).toBe(201);
    return id;
  };
  const fila = (id: string) =>
    ctx.prisma.paciente.findUniqueOrThrow({ where: { id } });
  const editar = (
    rol: 'doctor' | 'asistente' | 'encargada',
    id: string,
    version: number,
    dpi: string | null,
  ) =>
    api(e, rol).patch(`/pacientes/${id}`, {
      opId: nuevoId(),
      versionEsperada: version,
      dpi,
    });
  const tutoresPut = (
    rol: 'doctor' | 'asistente' | 'encargada',
    id: string,
    version: number,
    tutores: Record<string, unknown>[],
  ) =>
    api(e, rol).put(`/pacientes/${id}/tutores`, {
      versionEsperada: version,
      tutores,
    });
  const tutor = (extra: Record<string, unknown> = {}) => ({
    nombre: 'Marta',
    parentesco: 'MADRE',
    celular: '55550000',
    ...extra,
  });

  describe('PATCH /pacientes/:id', () => {
    it('la ASISTENTE registra el DPI si el paciente no tiene', async () => {
      const id = await paciente();
      const dpi = dpiAleatorio();
      await editar('asistente', id, 1, dpi).expect(200);
      expect((await fila(id)).dpiFinal).toBe(dpi.slice(-4));
    });

    it('la ASISTENTE no cambia ni borra un DPI existente (403) y el DPI sigue igual', async () => {
      const id = await paciente();
      await editar('doctor', id, 1, dpiAleatorio()).expect(200);
      const antes = await fila(id);
      const cambiar = await editar('asistente', id, 2, dpiAleatorio());
      expect(cambiar.status).toBe(403);
      expect(cuerpo(cambiar).codigo).toBe('ACCION_NO_PERMITIDA');
      const borrar = await editar('asistente', id, 2, null);
      expect(borrar.status).toBe(403);
      expect(cuerpo(borrar).codigo).toBe('ACCION_NO_PERMITIDA');
      const despues = await fila(id);
      expect(despues.dpiHmac).toBe(antes.dpiHmac);
      expect(despues.dpiCifrado).toBe(antes.dpiCifrado);
      expect(despues.version).toBe(antes.version);
    });

    it('la ASISTENTE con el mismo DPI recibe 403 y el reintento con el mismo opId repite el 403', async () => {
      const id = await paciente();
      const dpi = dpiAleatorio();
      await editar('doctor', id, 1, dpi).expect(200);
      const opId = nuevoId();
      const cuerpoPeticion = { opId, versionEsperada: 2, dpi };
      const a = await api(e, 'asistente').patch(
        `/pacientes/${id}`,
        cuerpoPeticion,
      );
      const b = await api(e, 'asistente').patch(
        `/pacientes/${id}`,
        cuerpoPeticion,
      );
      for (const r of [a, b]) {
        expect(r.status).toBe(403);
        expect(cuerpo(r).codigo).toBe('ACCION_NO_PERMITIDA');
      }
    });

    it('el 409 DPI_DUPLICADO no revela al dueño a la ASISTENTE, pero sí al gestor', async () => {
      const dpi = dpiAleatorio();
      const a = await paciente();
      const b = await paciente();
      await editar('doctor', a, 1, dpi).expect(200);
      const asis = await editar('asistente', b, 1, dpi);
      expect(asis.status).toBe(409);
      expect(cuerpo(asis).codigo).toBe('DPI_DUPLICADO');
      expect(JSON.stringify(cuerpo(asis))).not.toContain(a);
      expect(cuerpo(asis).detalle?.paciente).toBeUndefined();
      const doc = await editar('doctor', b, 1, dpi);
      expect(cuerpo(doc).detalle.paciente.id).toBe(a);
    });

    it('la ASISTENTE puede editar otros campos sin tocar el DPI', async () => {
      const id = await paciente();
      await editar('doctor', id, 1, dpiAleatorio()).expect(200);
      await api(e, 'asistente')
        .patch(`/pacientes/${id}`, {
          opId: nuevoId(),
          versionEsperada: 2,
          ocupacion: 'Maestra',
        })
        .expect(200);
    });

    it('DOCTOR y ENCARGADA cambian y borran el DPI', async () => {
      const id = await paciente();
      await editar('doctor', id, 1, dpiAleatorio()).expect(200);
      const nuevo = dpiAleatorio();
      await editar('encargada', id, 2, nuevo).expect(200);
      expect((await fila(id)).dpiFinal).toBe(nuevo.slice(-4));
      await editar('doctor', id, 3, null).expect(200);
      expect((await fila(id)).dpiHmac).toBeNull();
    });
  });

  describe('PUT /pacientes/:id/tutores', () => {
    const tutorDe = (id: string) =>
      ctx.prisma.tutorPaciente.findFirstOrThrow({
        where: { pacienteId: id, borradoEn: null },
      });

    async function conTutorConDpi() {
      const id = await paciente();
      const dpi = dpiAleatorio();
      await tutoresPut('doctor', id, 1, [tutor({ dpi })]).expect(200);
      return { id, dpi, t: await tutorDe(id) };
    }

    it('guardar un tutor sin `dpi` conserva el DPI (ASISTENTE y DOCTOR)', async () => {
      const { id, dpi, t } = await conTutorConDpi();
      await tutoresPut('asistente', id, 2, [
        tutor({ id: t.id, celular: '55559999' }),
      ]).expect(200);
      const tras = await tutorDe(id);
      expect(tras.celular).toBe('+50255559999');
      expect(tras.dpiHmac).toBe(t.dpiHmac);
      expect(tras.dpiCifrado).toBe(t.dpiCifrado);
      await tutoresPut('doctor', id, 3, [tutor({ id: t.id })]).expect(200);
      expect((await tutorDe(id)).dpiHmac).toBe(t.dpiHmac);
      const perfil = cuerpo(
        await api(e, 'doctor').get(`/pacientes/${id}/perfil`).expect(200),
      );
      expect(perfil.tutores[0].dpi).toBe(dpi);
    });

    it('la ASISTENTE registra el DPI de un tutor que no tenía', async () => {
      const id = await paciente();
      await tutoresPut('asistente', id, 1, [tutor()]).expect(200);
      const t = await tutorDe(id);
      expect(t.dpiHmac).toBeNull();
      const dpi = dpiAleatorio();
      await tutoresPut('asistente', id, 2, [tutor({ id: t.id, dpi })]).expect(
        200,
      );
      const perfil = cuerpo(
        await api(e, 'doctor').get(`/pacientes/${id}/perfil`).expect(200),
      );
      expect(perfil.tutores[0].dpi).toBe(dpi);
    });

    it('la ASISTENTE con el mismo DPI del tutor recibe 403 (sin oráculo)', async () => {
      const { id, dpi, t } = await conTutorConDpi();
      const r = await tutoresPut('asistente', id, 2, [
        tutor({ id: t.id, dpi }),
      ]);
      expect(r.status).toBe(403);
      expect(cuerpo(r).codigo).toBe('ACCION_NO_PERMITIDA');
    });

    it('la ASISTENTE no retira un tutor con DPI (403, nada cambia) pero sí uno sin DPI', async () => {
      const { id, t } = await conTutorConDpi();
      const r = await tutoresPut('asistente', id, 2, [
        tutor({ nombre: 'Otra' }),
      ]);
      expect(r.status).toBe(403);
      expect(cuerpo(r).codigo).toBe('ACCION_NO_PERMITIDA');
      const tras = await tutorDe(id);
      expect(tras.id).toBe(t.id);
      expect(tras.dpiHmac).toBe(t.dpiHmac);
      expect((await fila(id)).version).toBe(2);
      const id2 = await paciente();
      await tutoresPut('asistente', id2, 1, [tutor()]).expect(200);
      await tutoresPut('asistente', id2, 2, [
        tutor({ nombre: 'Nueva', dpi: dpiAleatorio() }),
      ]).expect(200);
      expect((await tutorDe(id2)).nombre).toBe('Nueva');
    });

    it('la ASISTENTE no cambia ni borra el DPI de un tutor (403) y queda igual', async () => {
      const { id, t } = await conTutorConDpi();
      const cambiar = await tutoresPut('asistente', id, 2, [
        tutor({ id: t.id, dpi: dpiAleatorio() }),
      ]);
      expect(cambiar.status).toBe(403);
      expect(cuerpo(cambiar).codigo).toBe('ACCION_NO_PERMITIDA');
      const borrar = await tutoresPut('asistente', id, 2, [
        tutor({ id: t.id, dpi: null }),
      ]);
      expect(borrar.status).toBe(403);
      expect(cuerpo(borrar).codigo).toBe('ACCION_NO_PERMITIDA');
      const tras = await tutorDe(id);
      expect(tras.dpiHmac).toBe(t.dpiHmac);
      expect(tras.dpiCifrado).toBe(t.dpiCifrado);
    });

    it('la ASISTENTE no cambia nombre ni parentesco de un tutor con DPI (403) pero sí el celular; el gestor sí', async () => {
      const { id, t } = await conTutorConDpi();
      for (const cambio of [{ nombre: 'Otra' }, { parentesco: 'PADRE' }]) {
        const r = await tutoresPut('asistente', id, 2, [
          tutor({ id: t.id, ...cambio }),
        ]);
        expect(r.status).toBe(403);
        expect(cuerpo(r).codigo).toBe('ACCION_NO_PERMITIDA');
      }
      await tutoresPut('asistente', id, 2, [
        tutor({ id: t.id, celular: '55551111' }),
      ]).expect(200);
      const tras = await tutorDe(id);
      expect([tras.nombre, tras.parentesco, tras.celular]).toEqual([
        'Marta',
        'MADRE',
        '+50255551111',
      ]);
      await tutoresPut('doctor', id, 3, [
        tutor({ id: t.id, nombre: 'Otra', parentesco: 'PADRE' }),
      ]).expect(200);
    });

    it('la ASISTENTE con `dpi: null` en un tutor sin DPI no cambia nada', async () => {
      const id = await paciente();
      await tutoresPut('asistente', id, 1, [tutor({ dpi: null })]).expect(200);
      expect((await tutorDe(id)).dpiHmac).toBeNull();
    });

    it('DOCTOR y ENCARGADA cambian y borran el DPI de un tutor', async () => {
      const { id, t } = await conTutorConDpi();
      const nuevo = dpiAleatorio();
      await tutoresPut('encargada', id, 2, [
        tutor({ id: t.id, dpi: nuevo }),
      ]).expect(200);
      const cambiado = await tutorDe(id);
      expect(cambiado.dpiHmac).not.toBe(t.dpiHmac);
      await tutoresPut('doctor', id, 3, [
        tutor({ id: t.id, dpi: null }),
      ]).expect(200);
      const borrado = await tutorDe(id);
      expect([borrado.dpiHmac, borrado.dpiCifrado]).toEqual([null, null]);
    });
  });
});
