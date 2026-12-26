import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomBytes } from 'node:crypto';
import { Prisma } from '../../../generated/prisma/client';
import type { TipoCatalogo } from '../../../generated/prisma/enums';
import { bloquearClinica } from '../../../common/bloquear-clinica';
import { centavosATexto, montoACentavos } from '../../../common/dinero';
import { PrismaService } from '../../../prisma/prisma.service';
import type { UsuarioAutenticado } from '../../auth/auth.tipos';
import { AuditarAgenda } from '../auditar';
import { conReintento, MetaComando } from '../comando';
import { errorAgenda, noEncontrado, versionDesactualizada } from '../errores';
import { motivosFueraDeHorario } from '../espacios/espacios';
import { cargarContextoHorario } from '../horario-contexto';
import { catalogoDto, clinicaDto, horarioDto, sillonDto } from '../mapeo';
import { exigirGestor } from '../permisos';
import { exigirDoctor } from '../referencias';
import {
  CrearEntradaDto,
  CrearSillonDto,
  DiaHorarioDto,
  EditarEntradaDto,
  EditarSillonDto,
  GuardarHorarioClinicaDto,
  GuardarHorarioDoctorDto,
  MontosDto,
  OrdenCatalogoDto,
} from './configuracion.dto';
import { validarDias } from './horario-validacion';

type Tx = Prisma.TransactionClient;
type Meta = Pick<MetaComando, 'ip' | 'userAgent' | 'cliente' | 'esSync'>;
/** Catálogos administrables por GET/POST /agenda/catalogos/:tipo (incluye MOTIVO_RECHAZO_PLAN del plan de tratamiento, PT-09). */
export type TipoCatalogoCfg = TipoCatalogo;

@Injectable()
export class ConfiguracionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditar: AuditarAgenda,
    private readonly config: ConfigService,
  ) {}

  /** Transacción de configuración: rol G → candado de clínica → cuerpo (sin opId; usan versionEsperada). */
  private ejecutar<T>(
    actor: UsuarioAutenticado,
    fn: (tx: Tx) => Promise<T>,
  ): Promise<T> {
    exigirGestor(actor.rol);
    return conReintento(() =>
      this.prisma.$transaction(
        async (tx) => {
          await bloquearClinica(tx, actor.clinicaId);
          return fn(tx);
        },
        { maxWait: 5000, timeout: 20000 },
      ),
    );
  }

  async obtener(actor: UsuarioAutenticado) {
    exigirGestor(actor.rol);
    const c = actor.clinicaId;
    const [clinica, horarios, sillones, entradas, doctores] = await Promise.all(
      [
        this.prisma.clinica.findUniqueOrThrow({ where: { id: c } }),
        this.prisma.horarioAtencion.findMany({
          where: { clinicaId: c, borradoEn: null },
        }),
        this.prisma.sillon.findMany({
          where: { clinicaId: c, borradoEn: null },
          orderBy: { nombre: 'asc' },
        }),
        this.prisma.catalogoEntrada.findMany({
          where: { clinicaId: c, borradoEn: null },
          orderBy: [{ orden: 'asc' }, { nombre: 'asc' }],
        }),
        this.prisma.usuario.findMany({
          where: { clinicaId: c, rol: 'DOCTOR' },
          orderBy: { nombre: 'asc' },
        }),
      ],
    );
    return {
      clinica: clinicaDto(clinica),
      horarioClinica: horarios.find((h) => h.doctorId === null)
        ? horarioDto(horarios.find((h) => h.doctorId === null)!)
        : null,
      horariosDoctor: horarios
        .filter((h) => h.doctorId !== null)
        .map(horarioDto),
      sillones: sillones.map(sillonDto),
      catalogos: {
        ORIGEN_PACIENTE: entradas
          .filter((e) => e.catalogo === 'ORIGEN_PACIENTE')
          .map(catalogoDto),
        MOTIVO_CANCELACION: entradas
          .filter((e) => e.catalogo === 'MOTIVO_CANCELACION')
          .map(catalogoDto),
      },
      doctores: doctores.map((d) => ({
        id: d.id,
        nombre: d.nombre,
        activo: d.borradoEn === null,
      })),
    };
  }

  // ---------- Horarios ----------

  /** Citas futuras activas que quedan fuera de horario o en bloqueo con la configuración vigente. */
  private async citasFueraDeHorario(tx: Tx, clinicaId: string) {
    const ahora = new Date();
    const lejos = new Date(ahora.getTime() + 800 * 86_400_000);
    const ctx = await cargarContextoHorario(tx, clinicaId, ahora, lejos);
    return ctx.citas
      .filter((c) => c.inicio >= ahora.getTime())
      .filter(
        (c) =>
          motivosFueraDeHorario({
            zona: ctx.zona,
            horarioClinica: ctx.horarioClinica,
            horariosDoctor: ctx.horariosDoctor,
            bloqueos: ctx.bloqueos,
            cita: { doctorId: c.doctorId, inicio: c.inicio, fin: c.fin },
          }).motivos.length > 0,
      )
      .map((c) => ({
        id: c.id,
        inicio: new Date(c.inicio).toISOString(),
        fin: new Date(c.fin).toISOString(),
        doctorId: c.doctorId,
      }));
  }

  private dias(dto: DiaHorarioDto[]) {
    return validarDias(dto) as unknown as Prisma.InputJsonValue;
  }

  guardarHorarioClinica(
    actor: UsuarioAutenticado,
    dto: GuardarHorarioClinicaDto,
    meta: Meta,
  ) {
    return this.ejecutar(actor, async (tx) => {
      const dias = this.dias(dto.dias);
      const existente = await tx.horarioAtencion.findFirst({
        where: { clinicaId: actor.clinicaId, doctorId: null, borradoEn: null },
      });
      if (existente && existente.version !== dto.versionEsperada) {
        throw versionDesactualizada(horarioDto(existente));
      }
      const horario = existente
        ? await tx.horarioAtencion.update({
            where: { id: existente.id },
            data: { dias, version: { increment: 1 } },
          })
        : await tx.horarioAtencion.create({
            data: { clinicaId: actor.clinicaId, dias },
          });
      const clinica = await tx.clinica.findUniqueOrThrow({
        where: { id: actor.clinicaId },
      });
      if (clinica.horarioProvisional) {
        await tx.clinica.update({
          where: { id: actor.clinicaId },
          data: { horarioProvisional: false, version: { increment: 1 } },
        });
      }
      await this.auditar.registrar(
        tx,
        actor,
        meta,
        'HORARIO_CLINICA_EDITADO',
        'HorarioAtencion',
        horario.id,
        {
          anterior: existente?.dias ?? null,
          nuevo: dias,
        },
      );
      return {
        horario: horarioDto(horario),
        citasFueraDeHorario: await this.citasFueraDeHorario(
          tx,
          actor.clinicaId,
        ),
      };
    });
  }

  guardarHorarioDoctor(
    actor: UsuarioAutenticado,
    doctorId: string,
    dto: GuardarHorarioDoctorDto,
    meta: Meta,
  ) {
    return this.ejecutar(actor, async (tx) => {
      await exigirDoctor(tx, actor.clinicaId, doctorId);
      const dias = this.dias(dto.dias);
      const existente = await tx.horarioAtencion.findFirst({
        where: { clinicaId: actor.clinicaId, doctorId, borradoEn: null },
      });
      let horario;
      if (dto.versionEsperada === undefined) {
        if (existente) throw versionDesactualizada(horarioDto(existente));
        horario = await tx.horarioAtencion.create({
          data: { clinicaId: actor.clinicaId, doctorId, dias },
        });
      } else {
        if (!existente) throw noEncontrado();
        if (existente.version !== dto.versionEsperada)
          throw versionDesactualizada(horarioDto(existente));
        horario = await tx.horarioAtencion.update({
          where: { id: existente.id },
          data: { dias, version: { increment: 1 } },
        });
      }
      await this.auditar.registrar(
        tx,
        actor,
        meta,
        'HORARIO_DOCTOR_EDITADO',
        'HorarioAtencion',
        horario.id,
        {
          doctorId,
          anterior: existente?.dias ?? null,
          nuevo: dias,
        },
      );
      return {
        horario: horarioDto(horario),
        citasFueraDeHorario: await this.citasFueraDeHorario(
          tx,
          actor.clinicaId,
        ),
      };
    });
  }

  quitarHorarioDoctor(
    actor: UsuarioAutenticado,
    doctorId: string,
    versionEsperada: number,
    meta: Meta,
  ) {
    return this.ejecutar(actor, async (tx) => {
      const existente = await tx.horarioAtencion.findFirst({
        where: { clinicaId: actor.clinicaId, doctorId, borradoEn: null },
      });
      if (!existente) throw noEncontrado();
      if (existente.version !== versionEsperada)
        throw versionDesactualizada(horarioDto(existente));
      await tx.horarioAtencion.update({
        where: { id: existente.id },
        data: { borradoEn: new Date(), version: { increment: 1 } },
      });
      await this.auditar.registrar(
        tx,
        actor,
        meta,
        'HORARIO_DOCTOR_ELIMINADO',
        'HorarioAtencion',
        existente.id,
        {
          doctorId,
          anterior: existente.dias,
        },
      );
      return {
        citasFueraDeHorario: await this.citasFueraDeHorario(
          tx,
          actor.clinicaId,
        ),
      };
    });
  }

  // ---------- Sillones ----------

  listarSillones(actor: UsuarioAutenticado) {
    exigirGestor(actor.rol);
    return this.prisma.sillon
      .findMany({
        where: { clinicaId: actor.clinicaId, borradoEn: null },
        orderBy: { nombre: 'asc' },
      })
      .then((l) => l.map(sillonDto));
  }

  private async nombreSillonLibre(
    tx: Tx,
    clinicaId: string,
    nombre: string,
    excluirId?: string,
  ) {
    const dup = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM sillones WHERE "clinicaId" = ${clinicaId}::uuid AND lower(nombre) = lower(${nombre})
        AND (${excluirId ?? null}::uuid IS NULL OR id <> ${excluirId ?? null}::uuid) LIMIT 1`;
    if (dup.length > 0)
      throw errorAgenda(
        409,
        'NOMBRE_DUPLICADO',
        'Ya existe un sillón con ese nombre',
      );
  }

  crearSillon(actor: UsuarioAutenticado, dto: CrearSillonDto, meta: Meta) {
    return this.ejecutar(actor, async (tx) => {
      await this.nombreSillonLibre(tx, actor.clinicaId, dto.nombre);
      const s = await tx.sillon.create({
        data: { clinicaId: actor.clinicaId, nombre: dto.nombre },
      });
      await this.auditar.registrar(
        tx,
        actor,
        meta,
        'SILLON_CREADO',
        'Sillon',
        s.id,
        { nuevo: { nombre: s.nombre } },
      );
      return sillonDto(s);
    });
  }

  editarSillon(
    actor: UsuarioAutenticado,
    id: string,
    dto: EditarSillonDto,
    meta: Meta,
  ) {
    return this.ejecutar(actor, async (tx) => {
      const s = await tx.sillon.findFirst({
        where: { id, clinicaId: actor.clinicaId, borradoEn: null },
      });
      if (!s) throw noEncontrado();
      if (s.version !== dto.versionEsperada)
        throw versionDesactualizada(sillonDto(s));
      if (
        dto.nombre !== undefined &&
        dto.nombre.toLowerCase() !== s.nombre.toLowerCase()
      ) {
        await this.nombreSillonLibre(tx, actor.clinicaId, dto.nombre, id);
      }
      const nuevo = await tx.sillon.update({
        where: { id, clinicaId: actor.clinicaId },
        data: {
          nombre: dto.nombre ?? s.nombre,
          activo: dto.activo ?? s.activo,
          version: { increment: 1 },
        },
      });
      let citasFuturasAfectadas: {
        id: string;
        inicio: string;
        fin: string;
        doctorId: string;
      }[] = [];
      if (dto.activo === false && s.activo) {
        const citas = await tx.cita.findMany({
          where: {
            clinicaId: actor.clinicaId,
            sillonId: id,
            borradoEn: null,
            estado: { in: ['SOLICITADA', 'AGENDADA', 'CONFIRMADA'] },
            inicio: { gte: new Date() },
          },
          orderBy: { inicio: 'asc' },
        });
        citasFuturasAfectadas = citas.map((c) => ({
          id: c.id,
          inicio: c.inicio.toISOString(),
          fin: c.fin.toISOString(),
          doctorId: c.doctorId,
        }));
      }
      const accion =
        dto.activo === false && s.activo
          ? 'SILLON_DESACTIVADO'
          : dto.activo === true && !s.activo
            ? 'SILLON_REACTIVADO'
            : 'SILLON_EDITADO';
      await this.auditar.registrar(tx, actor, meta, accion, 'Sillon', id, {
        anterior: { nombre: s.nombre, activo: s.activo },
        nuevo: { nombre: nuevo.nombre, activo: nuevo.activo },
      });
      return { sillon: sillonDto(nuevo), citasFuturasAfectadas };
    });
  }

  // ---------- Montos ----------

  guardarMontos(actor: UsuarioAutenticado, dto: MontosDto, meta: Meta) {
    return this.ejecutar(actor, async (tx) => {
      const max = this.config.getOrThrow<number>('PAGO_MONTO_MAXIMO') * 100;
      const anticipo = montoACentavos(dto.montoAnticipo, max);
      const cancelacion = montoACentavos(dto.montoCancelacion, max);
      const c = await tx.clinica.findUniqueOrThrow({
        where: { id: actor.clinicaId },
      });
      if (c.version !== dto.versionEsperada)
        throw versionDesactualizada(clinicaDto(c));
      const n = await tx.clinica.update({
        where: { id: actor.clinicaId },
        data: {
          montoAnticipo: centavosATexto(anticipo),
          montoCancelacion: centavosATexto(cancelacion),
          version: { increment: 1 },
        },
      });
      await this.auditar.registrar(
        tx,
        actor,
        meta,
        'MONTOS_EDITADOS',
        'Clinica',
        actor.clinicaId,
        {
          anterior: {
            montoAnticipo: c.montoAnticipo.toString(),
            montoCancelacion: c.montoCancelacion.toString(),
          },
          nuevo: {
            montoAnticipo: n.montoAnticipo.toString(),
            montoCancelacion: n.montoCancelacion.toString(),
          },
        },
      );
      return clinicaDto(n);
    });
  }

  // ---------- Catálogos ----------

  listarCatalogo(actor: UsuarioAutenticado, tipo: TipoCatalogoCfg) {
    exigirGestor(actor.rol);
    return this.prisma.catalogoEntrada
      .findMany({
        where: { clinicaId: actor.clinicaId, catalogo: tipo, borradoEn: null },
        orderBy: [{ orden: 'asc' }, { nombre: 'asc' }],
      })
      .then((l) => l.map(catalogoDto));
  }

  private async nombreEntradaLibre(
    tx: Tx,
    clinicaId: string,
    tipo: TipoCatalogoCfg,
    nombre: string,
    excluirId?: string,
  ) {
    const dup = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM catalogo_entradas WHERE "clinicaId" = ${clinicaId}::uuid AND catalogo = ${tipo}::"TipoCatalogo"
        AND lower(nombre) = lower(${nombre}) AND (${excluirId ?? null}::uuid IS NULL OR id <> ${excluirId ?? null}::uuid) LIMIT 1`;
    if (dup.length > 0)
      throw errorAgenda(
        409,
        'NOMBRE_DUPLICADO',
        'Ya existe una opción con ese nombre',
      );
  }

  crearEntrada(
    actor: UsuarioAutenticado,
    tipo: TipoCatalogoCfg,
    dto: CrearEntradaDto,
    meta: Meta,
  ) {
    return this.ejecutar(actor, async (tx) => {
      await this.nombreEntradaLibre(tx, actor.clinicaId, tipo, dto.nombre);
      const max = await tx.catalogoEntrada.aggregate({
        where: { clinicaId: actor.clinicaId, catalogo: tipo },
        _max: { orden: true },
      });
      const e = await tx.catalogoEntrada.create({
        data: {
          clinicaId: actor.clinicaId,
          catalogo: tipo,
          codigo: `C_${randomBytes(4).toString('hex').toUpperCase()}`,
          nombre: dto.nombre,
          orden: (max._max.orden ?? 0) + 10,
        },
      });
      await this.auditar.registrar(
        tx,
        actor,
        meta,
        'CATALOGO_ENTRADA_CREADA',
        'CatalogoEntrada',
        e.id,
        {
          catalogo: tipo,
          catalogoClave: e.codigo,
        },
      );
      return catalogoDto(e);
    });
  }

  editarEntrada(
    actor: UsuarioAutenticado,
    id: string,
    dto: EditarEntradaDto,
    meta: Meta,
  ) {
    return this.ejecutar(actor, async (tx) => {
      const e = await tx.catalogoEntrada.findFirst({
        where: { id, clinicaId: actor.clinicaId, borradoEn: null },
      });
      if (!e) throw noEncontrado();
      if (e.version !== dto.versionEsperada)
        throw versionDesactualizada(catalogoDto(e));
      if (dto.activo === false && e.pideTexto) {
        throw errorAgenda(
          422,
          'OTRO_NO_DESACTIVABLE',
          '«Otro» no se puede desactivar',
        );
      }
      if (
        dto.nombre !== undefined &&
        dto.nombre.toLowerCase() !== e.nombre.toLowerCase()
      ) {
        await this.nombreEntradaLibre(
          tx,
          actor.clinicaId,
          e.catalogo,
          dto.nombre,
          id,
        );
      }
      const n = await tx.catalogoEntrada.update({
        where: { id, clinicaId: actor.clinicaId },
        data: {
          nombre: dto.nombre ?? e.nombre,
          activo: dto.activo ?? e.activo,
          version: { increment: 1 },
        },
      });
      await this.auditar.registrar(
        tx,
        actor,
        meta,
        'CATALOGO_ENTRADA_EDITADA',
        'CatalogoEntrada',
        id,
        {
          catalogoClave: e.codigo,
          anterior: { nombre: e.nombre, activo: e.activo },
          nuevo: { nombre: n.nombre, activo: n.activo },
        },
      );
      return catalogoDto(n);
    });
  }

  ordenarCatalogo(
    actor: UsuarioAutenticado,
    tipo: TipoCatalogoCfg,
    dto: OrdenCatalogoDto,
    meta: Meta,
  ) {
    return this.ejecutar(actor, async (tx) => {
      const todas = await tx.catalogoEntrada.findMany({
        where: { clinicaId: actor.clinicaId, catalogo: tipo, borradoEn: null },
      });
      const ids = new Set(dto.orden.map((o) => o.id));
      if (
        ids.size !== dto.orden.length ||
        ids.size !== todas.length ||
        todas.some((e) => !ids.has(e.id))
      ) {
        throw errorAgenda(
          422,
          'ORDEN_INCOMPLETO',
          'Debes enviar todas las entradas del catálogo',
        );
      }
      const porId = new Map(todas.map((e) => [e.id, e]));
      for (const o of dto.orden) {
        const e = porId.get(o.id)!;
        if (e.version !== o.versionEsperada)
          throw versionDesactualizada(catalogoDto(e));
      }
      for (const [i, o] of dto.orden.entries()) {
        const e = porId.get(o.id)!;
        const orden = (i + 1) * 10;
        if (e.orden !== orden) {
          await tx.catalogoEntrada.update({
            where: { id: e.id, clinicaId: actor.clinicaId },
            data: { orden, version: { increment: 1 } },
          });
        }
      }
      await this.auditar.registrar(
        tx,
        actor,
        meta,
        'CATALOGO_REORDENADO',
        'CatalogoEntrada',
        actor.clinicaId,
        {
          catalogo: tipo,
          anterior: todas
            .sort((a, b) => a.orden - b.orden)
            .map((e) => e.codigo),
          nuevo: dto.orden.map((o) => porId.get(o.id)!.codigo),
        },
      );
      const nuevas = await tx.catalogoEntrada.findMany({
        where: { clinicaId: actor.clinicaId, catalogo: tipo, borradoEn: null },
        orderBy: { orden: 'asc' },
      });
      return nuevas.map(catalogoDto);
    });
  }
}
