import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '../../../generated/prisma/client';
import { esUuidV4 } from '../../../common/uuid';
import { PrismaService } from '../../../prisma/prisma.service';
import type { UsuarioAutenticado } from '../../auth/auth.tipos';
import { AuditarAgenda } from '../auditar';
import { ComandosService, MetaComando, SalidaComando } from '../comando';
import {
  errorAgenda,
  idInvalido,
  noEncontrado,
  versionDesactualizada,
} from '../errores';
import { exigirCupoConflictos } from '../evaluar-agendamiento';
import { bloqueoDto } from '../mapeo';
import { datosDe } from '../meta';
import { exigirGestor } from '../permisos';
import {
  exigirDentroDelHorizonte,
  instanteDeConsulta,
  MARGEN_DURACION_MAX_MS,
} from '../rangos';
import { exigirDoctor } from '../referencias';
import {
  CrearBloqueoDto,
  EditarBloqueoDto,
  EliminarBloqueoDto,
  ListarBloqueosDto,
  RevalidarBloqueoDto,
} from './bloqueos.dto';

type Tx = Prisma.TransactionClient;
const MS_DIA = 86_400_000;

@Injectable()
export class BloqueosService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly comandos: ComandosService,
    private readonly auditar: AuditarAgenda,
    private readonly config: ConfigService,
  ) {}

  private tiempos(inicio: string, fin: string) {
    const i = new Date(inicio);
    const f = new Date(fin);
    if (
      Number.isNaN(i.getTime()) ||
      Number.isNaN(f.getTime()) ||
      f <= i ||
      i.getTime() % 60_000 !== 0 ||
      f.getTime() % 60_000 !== 0
    ) {
      throw errorAgenda(422, 'RANGO_INVALIDO', 'Rango de fechas no válido');
    }
    if (f.getTime() <= Date.now())
      throw errorAgenda(422, 'BLOQUEO_PASADO', 'El horario ya pasó');
    exigirDentroDelHorizonte(f);
    return { inicio: i, fin: f };
  }

  /** Citas activas que caen bajo el bloqueo (de un doctor, o de cualquiera si es de la clínica). */
  private async citasBajo(
    tx: Tx,
    clinicaId: string,
    doctorId: string | null,
    inicio: Date,
    fin: Date,
  ) {
    return tx.cita.findMany({
      where: {
        clinicaId,
        borradoEn: null,
        estado: { in: ['SOLICITADA', 'AGENDADA', 'CONFIRMADA'] },
        inicio: {
          lt: fin,
          gt: new Date(inicio.getTime() - MARGEN_DURACION_MAX_MS),
        },
        fin: { gt: inicio },
        ...(doctorId ? { doctorId } : {}),
      },
      include: { paciente: { select: { nombres: true, apellidos: true } } },
      orderBy: { inicio: 'asc' },
    });
  }

  /** ¿Se guarda como conflicto (S1/AG-44d) o se rechaza con la lista de citas? */
  private async resolverChoque(
    tx: Tx,
    actor: UsuarioAutenticado,
    meta: MetaComando,
    citas: Awaited<ReturnType<BloqueosService['citasBajo']>>,
  ): Promise<boolean> {
    if (citas.length === 0) return false;
    const base = meta.fronteraCursor ?? null;
    if (
      meta.esSync &&
      meta.sinRed &&
      base !== null &&
      citas.every((c) => c.cambioSeq > base)
    ) {
      await exigirCupoConflictos(tx, {
        clinicaId: actor.clinicaId,
        actor,
        maxConflictos: this.config.getOrThrow<number>('AGENDA_MAX_CONFLICTOS'),
      });
      return true;
    }
    throw errorAgenda(409, 'BLOQUEO_CON_CITAS', 'Hay citas en ese horario', {
      citas: citas.map((c) => ({
        id: c.id,
        inicio: c.inicio.toISOString(),
        fin: c.fin.toISOString(),
        doctorId: c.doctorId,
        pacienteNombre: `${c.paciente.nombres} ${c.paciente.apellidos}`,
      })),
    });
  }

  async listar(actor: UsuarioAutenticado, q: ListarBloqueosDto) {
    exigirGestor(actor.rol);
    const desde = instanteDeConsulta(q.desde);
    const hasta = instanteDeConsulta(q.hasta);
    if (hasta <= desde || hasta.getTime() - desde.getTime() > 400 * MS_DIA) {
      throw errorAgenda(422, 'RANGO_INVALIDO', 'Rango de fechas no válido');
    }
    const filas = await this.prisma.bloqueo.findMany({
      where: {
        clinicaId: actor.clinicaId,
        borradoEn: null,
        inicio: { lt: hasta },
        fin: { gt: desde },
        ...(q.doctorId
          ? { OR: [{ doctorId: q.doctorId }, { doctorId: null }] }
          : {}),
      },
      orderBy: { inicio: 'asc' },
    });
    return filas.map(bloqueoDto);
  }

  crear(actor: UsuarioAutenticado, dto: CrearBloqueoDto, meta: MetaComando) {
    const m = { ...meta, opId: dto.opId };
    return this.comandos.ejecutar(
      {
        actor,
        meta,
        tipo: 'BLOQUEO_CREAR',
        opId: dto.opId,
        entidadId: dto.id,
        datos: datosDe(dto),
      },
      async (tx): Promise<SalidaComando> => {
        if (!esUuidV4(dto.id)) throw idInvalido();
        if (
          await tx.bloqueo.findUnique({
            where: { id: dto.id },
            select: { id: true },
          })
        )
          throw idInvalido();
        if (dto.doctorId) await exigirDoctor(tx, actor.clinicaId, dto.doctorId);
        if (dto.tipo === 'OTRO' && !dto.motivoTexto)
          throw errorAgenda(422, 'TEXTO_REQUERIDO', 'Falta el motivo');
        const { inicio, fin } = this.tiempos(dto.inicio, dto.fin);
        const citas = await this.citasBajo(
          tx,
          actor.clinicaId,
          dto.doctorId ?? null,
          inicio,
          fin,
        );
        const conflicto = await this.resolverChoque(tx, actor, meta, citas);
        await tx.bloqueo.create({
          data: {
            id: dto.id,
            clinicaId: actor.clinicaId,
            doctorId: dto.doctorId ?? null,
            inicio,
            fin,
            tipo: dto.tipo,
            motivoTexto: dto.motivoTexto ?? null,
            origen: actor.cliente === 'WEB' ? 'WEB' : 'MOVIL',
            conflicto,
            creadoPorId: actor.id,
          },
        });
        await this.auditar.registrar(
          tx,
          actor,
          m,
          'BLOQUEO_CREADO',
          'Bloqueo',
          dto.id,
          {
            doctorId: dto.doctorId ?? null,
            tipo: dto.tipo,
            inicio: inicio.toISOString(),
            fin: fin.toISOString(),
          },
        );
        if (conflicto)
          await this.auditar.registrar(
            tx,
            actor,
            m,
            'BLOQUEO_CONFLICTO_REGISTRADO',
            'Bloqueo',
            dto.id,
            {},
          );
        return {
          resultado: conflicto ? 'CONFLICTO_HORARIO' : 'APLICADA',
          avisos: [],
          ids: { bloqueos: [dto.id] },
        };
      },
    );
  }

  private async cargar(
    tx: Tx,
    actor: UsuarioAutenticado,
    id: string,
    version: number,
  ) {
    const b = await tx.bloqueo.findFirst({
      where: { id, clinicaId: actor.clinicaId, borradoEn: null },
    });
    if (!b) throw noEncontrado();
    if (b.version !== version) throw versionDesactualizada(bloqueoDto(b));
    return b;
  }

  editar(
    actor: UsuarioAutenticado,
    id: string,
    dto: EditarBloqueoDto,
    meta: MetaComando,
  ) {
    const m = { ...meta, opId: dto.opId };
    return this.comandos.ejecutar(
      {
        actor,
        meta,
        tipo: 'BLOQUEO_EDITAR',
        opId: dto.opId,
        entidadId: id,
        versionEsperada: dto.versionEsperada,
        datos: datosDe(dto),
      },
      async (tx): Promise<SalidaComando> => {
        const b = await this.cargar(tx, actor, id, dto.versionEsperada);
        if (b.fin.getTime() <= Date.now())
          throw errorAgenda(422, 'BLOQUEO_PASADO', 'El horario ya pasó');
        const doctorId = dto.doctorId === undefined ? b.doctorId : dto.doctorId;
        if (doctorId && doctorId !== b.doctorId)
          await exigirDoctor(tx, actor.clinicaId, doctorId);
        const tipo = dto.tipo ?? b.tipo;
        const motivoTexto =
          dto.motivoTexto === undefined ? b.motivoTexto : dto.motivoTexto;
        if (tipo === 'OTRO' && !motivoTexto)
          throw errorAgenda(422, 'TEXTO_REQUERIDO', 'Falta el motivo');
        const { inicio, fin } = this.tiempos(
          dto.inicio ?? b.inicio.toISOString(),
          dto.fin ?? b.fin.toISOString(),
        );
        const citas = await this.citasBajo(
          tx,
          actor.clinicaId,
          doctorId,
          inicio,
          fin,
        );
        const conflicto = await this.resolverChoque(tx, actor, meta, citas);
        await tx.bloqueo.update({
          where: { id, clinicaId: actor.clinicaId },
          data: {
            doctorId,
            inicio,
            fin,
            tipo,
            motivoTexto,
            conflicto,
            version: { increment: 1 },
          },
        });
        await this.auditar.registrar(
          tx,
          actor,
          m,
          'BLOQUEO_EDITADO',
          'Bloqueo',
          id,
          {
            anterior: {
              inicio: b.inicio.toISOString(),
              fin: b.fin.toISOString(),
              doctorId: b.doctorId,
            },
            nuevo: {
              inicio: inicio.toISOString(),
              fin: fin.toISOString(),
              doctorId,
            },
          },
        );
        if (b.conflicto && !conflicto)
          await this.auditar.registrar(
            tx,
            actor,
            m,
            'BLOQUEO_CONFLICTO_RESUELTO',
            'Bloqueo',
            id,
            { via: 'EDICION' },
          );
        if (!b.conflicto && conflicto)
          await this.auditar.registrar(
            tx,
            actor,
            m,
            'BLOQUEO_CONFLICTO_REGISTRADO',
            'Bloqueo',
            id,
            {},
          );
        return {
          resultado: conflicto ? 'CONFLICTO_HORARIO' : 'APLICADA',
          avisos: [],
          ids: { bloqueos: [id] },
        };
      },
    );
  }

  eliminar(
    actor: UsuarioAutenticado,
    id: string,
    dto: EliminarBloqueoDto,
    meta: MetaComando,
  ) {
    const m = { ...meta, opId: dto.opId };
    return this.comandos.ejecutar(
      {
        actor,
        meta,
        tipo: 'BLOQUEO_ELIMINAR',
        opId: dto.opId,
        entidadId: id,
        versionEsperada: dto.versionEsperada,
        datos: datosDe(dto),
      },
      async (tx): Promise<SalidaComando> => {
        const b = await this.cargar(tx, actor, id, dto.versionEsperada);
        if (b.fin.getTime() <= Date.now())
          throw errorAgenda(422, 'BLOQUEO_PASADO', 'El horario ya pasó');
        await tx.bloqueo.update({
          where: { id, clinicaId: actor.clinicaId },
          data: { borradoEn: new Date(), version: { increment: 1 } },
        });
        await this.auditar.registrar(
          tx,
          actor,
          m,
          'BLOQUEO_ELIMINADO',
          'Bloqueo',
          id,
          {},
        );
        return { resultado: 'APLICADA', avisos: [], ids: { bloqueos: [id] } };
      },
    );
  }

  revalidar(
    actor: UsuarioAutenticado,
    id: string,
    dto: RevalidarBloqueoDto,
    meta: MetaComando,
  ) {
    const m = { ...meta, opId: dto.opId };
    return this.comandos.ejecutar(
      {
        actor,
        meta,
        tipo: 'BLOQUEO_REVALIDAR',
        opId: dto.opId,
        entidadId: id,
        versionEsperada: dto.versionEsperada,
        datos: datosDe(dto),
      },
      async (tx): Promise<SalidaComando> => {
        const b = await this.cargar(tx, actor, id, dto.versionEsperada);
        if (!b.conflicto)
          throw errorAgenda(
            409,
            'TRANSICION_INVALIDA',
            'El bloqueo no está en conflicto',
          );
        const citas = await this.citasBajo(
          tx,
          actor.clinicaId,
          b.doctorId,
          b.inicio,
          b.fin,
        );
        if (citas.length > 0) {
          // Revalidar nunca guarda conflicto: siempre responde con la lista (meta sin red).
          await this.resolverChoque(
            tx,
            actor,
            { ...meta, sinRed: false },
            citas,
          );
        }
        await tx.bloqueo.update({
          where: { id, clinicaId: actor.clinicaId },
          data: { conflicto: false, version: { increment: 1 } },
        });
        await this.auditar.registrar(
          tx,
          actor,
          m,
          'BLOQUEO_CONFLICTO_RESUELTO',
          'Bloqueo',
          id,
          { via: 'SIN_CHOQUE' },
        );
        return { resultado: 'APLICADA', avisos: [], ids: { bloqueos: [id] } };
      },
    );
  }
}
