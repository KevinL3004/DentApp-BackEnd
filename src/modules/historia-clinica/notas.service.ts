import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client';
import { Rol, VisibilidadNota } from '../../generated/prisma/enums';
import { codigoPg } from '../../common/bloquear-clinica';
import { fechaLocal } from '../../common/zona';
import { PrismaService } from '../../prisma/prisma.service';
import {
  accionNoPermitida,
  errorAgenda,
  idInvalido,
  noEncontrado,
  versionDesactualizada,
} from '../agenda/errores';
import { exigirPaciente } from '../agenda/referencias';
import type { MetaAuditoria } from '../archivos/archivos.service';
import type { AccionAuditoria } from '../auditoria/acciones';
import { AuditoriaService } from '../auditoria/auditoria.service';
import type { UsuarioAutenticado } from '../auth/auth.tipos';
import type {
  CompartirDto,
  ConfirmarDto,
  CrearAdendaDto,
  CrearNotaDto,
  EditarNotaDto,
  ListarNotasDto,
} from './historia-clinica.dto';
import {
  codificarCursor,
  decodificarCursor,
  editableHasta,
  normalizarPiezas,
  textoEditable,
  visibilidadesLegibles,
} from './notas-reglas';

const TAM_PAGINA = 20;
const exigirDoctor = (rol: Rol) => {
  if (rol !== Rol.DOCTOR) throw accionNoPermitida();
};

type NotaConAdendas = Prisma.NotaEvolucionGetPayload<{
  include: { adendas: true };
}>;

@Injectable()
export class NotasService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditoria: AuditoriaService,
  ) {}

  private audit(
    tx: Prisma.TransactionClient,
    actor: UsuarioAutenticado,
    meta: MetaAuditoria,
    accion: AccionAuditoria,
    entidadId: string,
    cambio: Record<string, unknown>,
    entidad = 'NotaEvolucion',
  ) {
    return this.auditoria.registrar(
      {
        clinicaId: actor.clinicaId,
        usuarioId: actor.id,
        accion,
        entidad,
        entidadId,
        cambio,
        ...meta,
      },
      tx,
    );
  }

  private async nombres(clinicaId: string, ids: string[]) {
    const us = await this.prisma.usuario.findMany({
      where: { clinicaId, id: { in: [...new Set(ids)] } },
      select: { id: true, nombre: true },
    });
    return new Map(us.map((u) => [u.id, { id: u.id, nombre: u.nombre }]));
  }

  private notaDto(
    n: Prisma.NotaEvolucionGetPayload<object>,
    autor: { id: string; nombre: string } | undefined,
    ahora: Date,
  ) {
    return {
      id: n.id,
      pacienteId: n.pacienteId,
      autor: autor ?? { id: n.autorId, nombre: null },
      fechaAtencion: n.fechaAtencion.toISOString().slice(0, 10),
      citaId: n.citaId,
      piezas: n.piezas,
      presion:
        n.presionSistolica === null
          ? null
          : { sistolica: n.presionSistolica, diastolica: n.presionDiastolica },
      pulso: n.pulso,
      comentario: n.comentario,
      visibilidad: n.visibilidad,
      compartidaEn: n.compartidaEn?.toISOString() ?? null,
      editableHasta: n.editableHasta.toISOString(),
      editable: textoEditable(ahora, n.editableHasta),
      version: n.version,
      creadoEn: n.creadoEn.toISOString(),
      actualizadoEn: n.actualizadoEn.toISOString(),
    };
  }

  // ------------------------------------------------------------------------------ lectura

  /** Notas de un paciente, de la más reciente a la más antigua (PE-14), filtradas por rol (PE-15). */
  async listar(
    actor: UsuarioAutenticado,
    pacienteId: string,
    q: ListarNotasDto,
    meta: MetaAuditoria,
  ) {
    const paciente = await this.prisma.paciente.findFirst({
      where: { id: pacienteId, clinicaId: actor.clinicaId, borradoEn: null },
      select: { id: true },
    });
    if (!paciente) throw noEncontrado();
    const visibles = visibilidadesLegibles(actor.rol);
    const where: Prisma.NotaEvolucionWhereInput = {
      clinicaId: actor.clinicaId,
      pacienteId,
      borradoEn: null,
      visibilidad: { in: visibles },
      ...(q.pieza !== undefined ? { piezas: { has: q.pieza } } : {}),
      ...(q.doctorId ? { autorId: q.doctorId } : {}),
    };
    const pagina = await this.pagina(where, q.cursor, visibles);
    const nombres = await this.nombres(actor.clinicaId, [
      ...pagina.filas.map((n) => n.autorId),
      ...pagina.filas.flatMap((n) => n.adendas.map((a) => a.autorId)),
    ]);
    const ahora = new Date();
    await this.auditoria.registrar({
      clinicaId: actor.clinicaId,
      usuarioId: actor.id,
      accion: 'NOTAS_LEIDAS',
      entidad: 'Paciente',
      entidadId: pacienteId,
      cambio: { cantidad: pagina.filas.length },
      ...meta,
    });
    return {
      items: pagina.filas.map((n) => ({
        nota: this.notaDto(n, nombres.get(n.autorId), ahora),
        adendas: n.adendas.map((a) => ({
          id: a.id,
          autor: nombres.get(a.autorId) ?? { id: a.autorId, nombre: null },
          texto: a.texto,
          visibilidad: a.visibilidad,
          compartidaEn: a.compartidaEn?.toISOString() ?? null,
          creadoEn: a.creadoEn.toISOString(),
        })),
      })),
      siguienteCursor: pagina.siguiente,
    };
  }

  private async pagina(
    where: Prisma.NotaEvolucionWhereInput,
    cursorTexto: string | undefined,
    visiblesAdenda: VisibilidadNota[],
  ) {
    const condiciones: Prisma.NotaEvolucionWhereInput[] = [where];
    if (cursorTexto !== undefined) {
      const c = decodificarCursor(cursorTexto);
      if (!c) throw errorAgenda(422, 'CURSOR_INVALIDO', 'Cursor no válido');
      const fecha = new Date(`${c.f}T00:00:00Z`);
      const creado = new Date(c.c);
      condiciones.push({
        OR: [
          { fechaAtencion: { lt: fecha } },
          { fechaAtencion: fecha, creadoEn: { lt: creado } },
          { fechaAtencion: fecha, creadoEn: creado, id: { lt: c.i } },
        ],
      });
    }
    const filas: NotaConAdendas[] = await this.prisma.notaEvolucion.findMany({
      where: { AND: condiciones },
      orderBy: [
        { fechaAtencion: 'desc' },
        { creadoEn: 'desc' },
        { id: 'desc' },
      ],
      take: TAM_PAGINA + 1,
      include: {
        adendas: {
          where: { visibilidad: { in: visiblesAdenda } },
          orderBy: { creadoEn: 'asc' },
        },
      },
    });
    const hayMas = filas.length > TAM_PAGINA;
    const pagina = filas.slice(0, TAM_PAGINA);
    const ultima = pagina[pagina.length - 1];
    return {
      filas: pagina,
      siguiente:
        hayMas && ultima
          ? codificarCursor({
              f: ultima.fechaAtencion.toISOString().slice(0, 10),
              c: ultima.creadoEn.toISOString(),
              i: ultima.id,
            })
          : null,
    };
  }

  /**
   * Para el portal (PP-32): SOLO notas COMPARTIDA y sus adendas COMPARTIDA, con lista blanca de campos
   * (sin autor interno, sin visibilidad, sin versiones). B4 la llama con `contextoPortal` y audita
   * `NOTAS_LEIDAS` con `cuentaPacienteId`.
   */
  async notasCompartidasParaPortal(
    clinicaId: string,
    pacienteId: string,
    cursor?: string,
  ) {
    const pagina = await this.pagina(
      { clinicaId, pacienteId, borradoEn: null, visibilidad: 'COMPARTIDA' },
      cursor,
      ['COMPARTIDA'],
    );
    const nombres = await this.nombres(
      clinicaId,
      pagina.filas.map((n) => n.autorId),
    );
    return {
      items: pagina.filas.map((n) => ({
        id: n.id,
        fechaAtencion: n.fechaAtencion.toISOString().slice(0, 10),
        doctor: nombres.get(n.autorId)?.nombre ?? null,
        piezas: n.piezas,
        comentario: n.comentario,
        adendas: n.adendas.map((a) => ({
          id: a.id,
          texto: a.texto,
          creadoEn: a.creadoEn.toISOString(),
        })),
      })),
      siguienteCursor: pagina.siguiente,
    };
  }

  // ----------------------------------------------------------------------------- escritura

  async crear(
    actor: UsuarioAutenticado,
    pacienteId: string,
    dto: CrearNotaDto,
    meta: MetaAuditoria,
  ) {
    exigirDoctor(actor.rol);
    if (dto.visibilidad === 'COMPARTIDA') {
      throw errorAgenda(
        422,
        'VISIBILIDAD_INVALIDA',
        'Para compartir con el paciente usa el comando compartir',
      );
    }
    const piezas = normalizarPiezas(dto.piezas);
    if (!piezas)
      throw errorAgenda(422, 'PIEZA_INVALIDA', 'Pieza FDI no válida');
    const visibilidad = (dto.visibilidad ?? 'EQUIPO') as VisibilidadNota;
    const clinicaId = actor.clinicaId;
    try {
      return await this.crearEnTx(
        actor,
        pacienteId,
        dto,
        meta,
        piezas,
        visibilidad,
      );
    } catch (e) {
      if (codigoPg(e) !== '23505') throw e;
      // Dos peticiones con el mismo id a la vez: gana una; la otra devuelve lo ya guardado si es suyo.
      const previa = await this.prisma.notaEvolucion.findUnique({
        where: { id: dto.id },
      });
      if (
        previa &&
        previa.clinicaId === clinicaId &&
        previa.pacienteId === pacienteId &&
        previa.autorId === actor.id
      ) {
        const nombres = await this.nombres(clinicaId, [previa.autorId]);
        return this.notaDto(previa, nombres.get(previa.autorId), new Date());
      }
      throw versionDesactualizada({ version: previa?.version ?? null });
    }
  }

  private crearEnTx(
    actor: UsuarioAutenticado,
    pacienteId: string,
    dto: CrearNotaDto,
    meta: MetaAuditoria,
    piezas: number[],
    visibilidad: VisibilidadNota,
  ) {
    const clinicaId = actor.clinicaId;
    return this.prisma.$transaction(async (tx) => {
      await exigirPaciente(tx, clinicaId, pacienteId);
      const previa = await tx.notaEvolucion.findUnique({
        where: { id: dto.id },
      });
      if (previa) {
        // Reintento del mismo cliente: devuelve lo ya guardado. Cualquier otro caso es un id ajeno.
        if (
          previa.clinicaId === clinicaId &&
          previa.pacienteId === pacienteId &&
          previa.autorId === actor.id
        ) {
          const nombres = await this.nombres(clinicaId, [previa.autorId]);
          return this.notaDto(previa, nombres.get(previa.autorId), new Date());
        }
        throw idInvalido();
      }
      const clinica = await tx.clinica.findUniqueOrThrow({
        where: { id: clinicaId },
        select: { zonaHoraria: true },
      });
      const ahora = new Date();
      const hoy = fechaLocal(ahora.getTime(), clinica.zonaHoraria);
      const fecha = dto.fechaAtencion ?? hoy;
      if (fecha > hoy || Number.isNaN(Date.parse(`${fecha}T00:00:00Z`))) {
        throw errorAgenda(422, 'FECHA_INVALIDA', 'Fecha de atención no válida');
      }
      if (dto.citaId) {
        const cita = await tx.cita.findFirst({
          where: {
            id: dto.citaId,
            clinicaId,
            pacienteId,
            estado: 'ATENDIDA',
            borradoEn: null,
          },
          select: { id: true },
        });
        if (!cita) {
          throw errorAgenda(
            422,
            'CITA_NO_VALIDA',
            'La cita no es válida para esta nota',
          );
        }
      }
      const nota = await tx.notaEvolucion.create({
        data: {
          id: dto.id,
          clinicaId,
          pacienteId,
          autorId: actor.id,
          fechaAtencion: new Date(`${fecha}T00:00:00Z`),
          citaId: dto.citaId ?? null,
          piezas,
          presionSistolica: dto.presion?.sistolica ?? null,
          presionDiastolica: dto.presion?.diastolica ?? null,
          pulso: dto.pulso ?? null,
          comentario: dto.comentario,
          visibilidad,
          creadoEn: ahora,
          editableHasta: editableHasta(ahora),
        },
      });
      await this.audit(tx, actor, meta, 'NOTA_CREADA', nota.id, {
        visibilidad,
      });
      const nombres = await this.nombres(clinicaId, [actor.id]);
      return this.notaDto(nota, nombres.get(actor.id), ahora);
    });
  }

  /**
   * Transacción de escritura: un choque de unicidad (23505: versión de nota repetida, id repetido)
   * significa que otra petición ganó la carrera → 409 con la versión real, nunca 500.
   */
  private async escribir<T>(
    fn: (tx: Prisma.TransactionClient) => Promise<T>,
    idNota?: string,
    clinicaId?: string,
  ): Promise<T> {
    try {
      return await this.prisma.$transaction(fn);
    } catch (e) {
      if (codigoPg(e) !== '23505') throw e;
      const real =
        idNota && clinicaId
          ? await this.prisma.notaEvolucion.findFirst({
              where: { id: idNota, clinicaId },
              select: { version: true },
            })
          : null;
      throw versionDesactualizada({ version: real?.version ?? null });
    }
  }

  /** La nota de la clínica del actor o 404 uniforme (nunca de otra clínica). */
  private async exigirNota(
    tx: Prisma.TransactionClient,
    actor: UsuarioAutenticado,
    id: string,
  ) {
    const n = await tx.notaEvolucion.findFirst({
      where: { id, clinicaId: actor.clinicaId, borradoEn: null },
    });
    if (!n) throw noEncontrado();
    return n;
  }

  private async guardarVersion(
    tx: Prisma.TransactionClient,
    actor: UsuarioAutenticado,
    n: Prisma.NotaEvolucionGetPayload<object>,
  ) {
    await tx.notaVersion.create({
      data: {
        clinicaId: n.clinicaId,
        notaId: n.id,
        version: n.version,
        piezas: n.piezas,
        comentario: n.comentario,
        visibilidad: n.visibilidad,
        autorId: actor.id,
      },
    });
  }

  /** Actualiza con guarda de versión; 0 filas = alguien escribió antes (409). */
  private async actualizar(
    tx: Prisma.TransactionClient,
    n: Prisma.NotaEvolucionGetPayload<object>,
    data: Prisma.NotaEvolucionUncheckedUpdateManyInput,
  ) {
    const r = await tx.notaEvolucion.updateMany({
      where: { id: n.id, clinicaId: n.clinicaId, version: n.version },
      data: { ...data, version: { increment: 1 } },
    });
    if (r.count !== 1) throw versionDesactualizada({ version: n.version });
    return tx.notaEvolucion.findUniqueOrThrow({ where: { id: n.id } });
  }

  async editar(
    actor: UsuarioAutenticado,
    id: string,
    dto: EditarNotaDto,
    meta: MetaAuditoria,
  ) {
    exigirDoctor(actor.rol);
    if (dto.visibilidad === 'COMPARTIDA') {
      throw errorAgenda(
        422,
        'VISIBILIDAD_INVALIDA',
        'Para compartir con el paciente usa el comando compartir',
      );
    }
    const piezas =
      dto.piezas === undefined ? undefined : normalizarPiezas(dto.piezas);
    if (piezas === null)
      throw errorAgenda(422, 'PIEZA_INVALIDA', 'Pieza FDI no válida');
    return this.escribir(
      async (tx) => {
        const n = await this.exigirNota(tx, actor, id);
        if (n.autorId !== actor.id) {
          throw errorAgenda(
            409,
            'NOTA_NO_EDITABLE',
            'Solo el autor edita su nota',
          );
        }
        if (n.version !== dto.versionEsperada) {
          throw versionDesactualizada({ version: n.version });
        }
        const cambiaTexto =
          (dto.comentario !== undefined && dto.comentario !== n.comentario) ||
          (piezas !== undefined &&
            JSON.stringify(piezas) !==
              JSON.stringify([...n.piezas].sort((a, b) => a - b)));
        const cambiaVisibilidad =
          dto.visibilidad !== undefined && dto.visibilidad !== n.visibilidad;
        if (
          n.visibilidad === 'COMPARTIDA' &&
          (cambiaTexto || dto.visibilidad !== undefined)
        ) {
          // Lo que el paciente ya ve no cambia en silencio: primero se deja de compartir.
          throw errorAgenda(
            409,
            'NOTA_NO_EDITABLE',
            'La nota está compartida con el paciente; deja de compartirla primero',
            { motivo: 'COMPARTIDA' },
          );
        }
        const ahora = new Date();
        const cerrada = !textoEditable(ahora, n.editableHasta);
        if (cambiaTexto && cerrada) {
          throw errorAgenda(
            409,
            'NOTA_NO_EDITABLE',
            'Pasaron 24 horas: agrega una adenda',
            { motivo: 'PLAZO' },
          );
        }
        if (!cambiaTexto && !cambiaVisibilidad) {
          const nombres = await this.nombres(actor.clinicaId, [n.autorId]);
          return this.notaDto(n, nombres.get(n.autorId), ahora);
        }
        await this.guardarVersion(tx, actor, n);
        const nueva = await this.actualizar(tx, n, {
          ...(cambiaTexto && dto.comentario !== undefined
            ? { comentario: dto.comentario }
            : {}),
          ...(cambiaTexto && piezas !== undefined ? { piezas } : {}),
          ...(cambiaVisibilidad
            ? { visibilidad: dto.visibilidad as VisibilidadNota }
            : {}),
        });
        if (cambiaTexto) {
          await this.audit(tx, actor, meta, 'NOTA_EDITADA', id, {
            campos: [
              ...(dto.comentario !== undefined ? ['comentario'] : []),
              ...(piezas !== undefined ? ['piezas'] : []),
            ],
          });
        }
        if (cambiaVisibilidad) {
          await this.audit(tx, actor, meta, 'NOTA_VISIBILIDAD_CAMBIADA', id, {
            de: n.visibilidad,
            a: dto.visibilidad,
            plazoCerrado: cerrada,
          });
        }
        const nombres = await this.nombres(actor.clinicaId, [nueva.autorId]);
        return this.notaDto(nueva, nombres.get(nueva.autorId), ahora);
      },
      id,
      actor.clinicaId,
    );
  }

  /** Comando explícito: el paciente verá el texto tal como está. Solo el autor (mínimo privilegio). */
  async compartir(
    actor: UsuarioAutenticado,
    id: string,
    dto: CompartirDto,
    meta: MetaAuditoria,
  ) {
    exigirDoctor(actor.rol);
    return this.escribir(
      async (tx) => {
        const n = await this.exigirNota(tx, actor, id);
        if (n.autorId !== actor.id) throw accionNoPermitida();
        if (n.version !== dto.versionEsperada) {
          throw versionDesactualizada({ version: n.version });
        }
        if (n.visibilidad === 'COMPARTIDA') {
          throw errorAgenda(409, 'YA_COMPARTIDA', 'La nota ya está compartida');
        }
        await this.guardarVersion(tx, actor, n);
        const ahora = new Date();
        const nueva = await this.actualizar(tx, n, {
          visibilidad: 'COMPARTIDA',
          compartidaEn: ahora,
          compartidaPorId: actor.id,
        });
        await this.audit(tx, actor, meta, 'NOTA_COMPARTIDA', id, {
          pacienteId: n.pacienteId,
        });
        const nombres = await this.nombres(actor.clinicaId, [nueva.autorId]);
        return this.notaDto(nueva, nombres.get(nueva.autorId), ahora);
      },
      id,
      actor.clinicaId,
    );
  }

  /** Vuelve a SOLO_DOCTORES (lo más restrictivo; fail secure). */
  async dejarDeCompartir(
    actor: UsuarioAutenticado,
    id: string,
    dto: CompartirDto,
    meta: MetaAuditoria,
  ) {
    exigirDoctor(actor.rol);
    return this.escribir(
      async (tx) => {
        const n = await this.exigirNota(tx, actor, id);
        if (n.autorId !== actor.id) throw accionNoPermitida();
        if (n.version !== dto.versionEsperada) {
          throw versionDesactualizada({ version: n.version });
        }
        if (n.visibilidad !== 'COMPARTIDA') {
          throw errorAgenda(409, 'NO_COMPARTIDA', 'La nota no está compartida');
        }
        await this.guardarVersion(tx, actor, n);
        const nueva = await this.actualizar(tx, n, {
          visibilidad: 'SOLO_DOCTORES',
          compartidaEn: null,
          compartidaPorId: null,
        });
        await this.audit(tx, actor, meta, 'NOTA_DESCOMPARTIDA', id, {
          pacienteId: n.pacienteId,
        });
        const nombres = await this.nombres(actor.clinicaId, [nueva.autorId]);
        return this.notaDto(nueva, nombres.get(nueva.autorId), new Date());
      },
      id,
      actor.clinicaId,
    );
  }

  // ---------------------------------------------------------------------------- adendas

  async crearAdenda(
    actor: UsuarioAutenticado,
    notaId: string,
    dto: CrearAdendaDto,
    meta: MetaAuditoria,
  ) {
    exigirDoctor(actor.rol);
    if (dto.visibilidad === 'COMPARTIDA') {
      throw errorAgenda(
        422,
        'VISIBILIDAD_INVALIDA',
        'Para compartir con el paciente usa el comando compartir',
      );
    }
    return this.escribir(
      async (tx) => {
        await this.exigirNota(tx, actor, notaId);
        const id = dto.id ?? randomUUID();
        const previa = await tx.notaAdenda.findUnique({ where: { id } });
        if (previa) {
          if (
            previa.clinicaId === actor.clinicaId &&
            previa.notaId === notaId &&
            previa.autorId === actor.id
          ) {
            return this.adendaDto(previa);
          }
          throw idInvalido();
        }
        const a = await tx.notaAdenda.create({
          data: {
            id,
            clinicaId: actor.clinicaId,
            notaId,
            autorId: actor.id,
            texto: dto.texto,
            visibilidad: (dto.visibilidad ?? 'EQUIPO') as VisibilidadNota,
          },
        });
        await this.audit(
          tx,
          actor,
          meta,
          'ADENDA_CREADA',
          id,
          { notaId },
          'NotaAdenda',
        );
        return this.adendaDto(a);
      },
      notaId,
      actor.clinicaId,
    );
  }

  private adendaDto(a: Prisma.NotaAdendaGetPayload<object>) {
    return {
      id: a.id,
      notaId: a.notaId,
      autorId: a.autorId,
      texto: a.texto,
      visibilidad: a.visibilidad,
      compartidaEn: a.compartidaEn?.toISOString() ?? null,
      creadoEn: a.creadoEn.toISOString(),
    };
  }

  async compartirAdenda(
    actor: UsuarioAutenticado,
    id: string,
    compartir: boolean,
    _dto: ConfirmarDto,
    meta: MetaAuditoria,
  ) {
    exigirDoctor(actor.rol);
    return this.prisma.$transaction(async (tx) => {
      const a = await tx.notaAdenda.findFirst({
        where: { id, clinicaId: actor.clinicaId },
      });
      if (!a) throw noEncontrado();
      if (a.autorId !== actor.id) throw accionNoPermitida();
      if (compartir && a.visibilidad === 'COMPARTIDA') {
        throw errorAgenda(409, 'YA_COMPARTIDA', 'La adenda ya está compartida');
      }
      if (!compartir && a.visibilidad !== 'COMPARTIDA') {
        throw errorAgenda(409, 'NO_COMPARTIDA', 'La adenda no está compartida');
      }
      const nueva = await tx.notaAdenda.update({
        where: { id },
        data: compartir
          ? {
              visibilidad: 'COMPARTIDA',
              compartidaEn: new Date(),
              compartidaPorId: actor.id,
            }
          : {
              visibilidad: 'SOLO_DOCTORES',
              compartidaEn: null,
              compartidaPorId: null,
            },
      });
      await this.audit(
        tx,
        actor,
        meta,
        compartir ? 'ADENDA_COMPARTIDA' : 'ADENDA_DESCOMPARTIDA',
        id,
        { notaId: a.notaId },
        'NotaAdenda',
      );
      return this.adendaDto(nueva);
    });
  }
}
