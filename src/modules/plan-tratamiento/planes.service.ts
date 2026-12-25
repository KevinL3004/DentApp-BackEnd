import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '../../generated/prisma/client';
import type { CatalogoTratamiento } from '../../generated/prisma/client';
import {
  bloquearClinica,
  codigoPg,
  nombreRestriccion,
} from '../../common/bloquear-clinica';
import {
  centavosATexto,
  decimalACentavos,
  montoACentavos,
} from '../../common/dinero';
import { hashOperacion } from '../../common/hash-canonico';
import { cargoIdDeOp, esUuidV4, uuidv5 } from '../../common/uuid';
import { esFechaValida, fechaLocal } from '../../common/zona';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditarAgenda } from '../agenda/auditar';
import { conReintento, type MetaComando } from '../agenda/comando';
import {
  accionNoPermitida,
  errorAgenda,
  idInvalido,
  noEncontrado,
  versionDesactualizada,
} from '../agenda/errores';
import { esGestor } from '../agenda/permisos';
import { exigirDoctor, exigirPaciente } from '../agenda/referencias';
import { CuentaService } from '../pagos/cuenta.service';
import { AuditoriaService } from '../auditoria/auditoria.service';
import type { UsuarioAutenticado } from '../auth/auth.tipos';
import { planDto, type CargoConPagos, type PlanDto } from './plan-mapeo';
import {
  calcularVencimiento,
  exigirTransicion,
  normalizarPiezas,
  planEditable,
  requiereGestor,
  resolverMontos,
  todasRealizadas,
} from './plan-reglas';
import {
  AceptarPlanDto,
  AgregarLineaDto,
  CorregirLineaDto,
  CrearPlanDto,
  EditarLineaDto,
  LineaInDto,
  QuitarLineaDto,
  RealizarLineaDto,
  RechazarPlanDto,
  VersionOpDto,
} from './plan.dto';

type Tx = Prisma.TransactionClient;
type Lectura = Pick<MetaComando, 'ip' | 'userAgent' | 'cliente'>;

const noEditable = () =>
  errorAgenda(409, 'PLAN_NO_EDITABLE', 'El plan ya no se puede editar');
const lineaNoEditable = () =>
  errorAgenda(409, 'LINEA_NO_EDITABLE', 'La línea ya no se puede editar');

@Injectable()
export class PlanesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditar: AuditarAgenda,
    private readonly auditoria: AuditoriaService,
    private readonly config: ConfigService,
    private readonly cuenta: CuentaService,
  ) {}

  // ------------------------------------------------------------------ lecturas

  /** Reparto FIFO del crédito del paciente (abonos y anticipos aplicados) entre sus cargos: fuente única `CuentaService`. */
  async cubiertoPorAbono(
    db: Tx,
    clinicaId: string,
    pacienteId: string,
  ): Promise<Map<string, number> | undefined> {
    return (await this.cuenta.resumen(clinicaId, pacienteId, db))
      .cubiertoPorAbono;
  }

  /**
   * Carga planes de la clínica con líneas, cargos y totales. Con el cliente raíz todo se lee en UNA
   * transacción REPEATABLE READ (cargos, pagos y reparto de abonos del mismo instante); dentro de
   * un comando usa la transacción del llamador. Los ids ajenos se omiten.
   */
  cargarPlanes(
    db: Tx | PrismaService,
    clinicaId: string,
    where: Prisma.PlanTratamientoWhereInput,
  ): Promise<PlanDto[]> {
    return db instanceof PrismaService
      ? db.$transaction((tx) => this.cargarPlanesEn(tx, clinicaId, where), {
          isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
        })
      : this.cargarPlanesEn(db, clinicaId, where);
  }

  private async cargarPlanesEn(
    db: Tx,
    clinicaId: string,
    where: Prisma.PlanTratamientoWhereInput,
  ): Promise<PlanDto[]> {
    const planes = await db.planTratamiento.findMany({
      where: { ...where, clinicaId, borradoEn: null },
      include: {
        lineas: {
          where: { borradoEn: null },
          orderBy: [{ orden: 'asc' }, { creadoEn: 'asc' }],
        },
        doctor: { select: { id: true, nombre: true, colegiado: true } },
      },
      orderBy: { creadoEn: 'desc' },
      take: 100,
    });
    const lineaIds = planes.flatMap((p) => p.lineas.map((l) => l.id));
    const cargos: CargoConPagos[] = lineaIds.length
      ? await db.cargo.findMany({
          where: { clinicaId, planLineaId: { in: lineaIds }, borradoEn: null },
          include: {
            pagos: {
              where: { borradoEn: null },
              select: { monto: true, anuladoEn: true },
            },
          },
        })
      : [];
    const porPaciente = new Map<
      string,
      { ultima: Date | null; abonos?: Map<string, number> }
    >();
    for (const p of planes) {
      if (porPaciente.has(p.pacienteId)) continue;
      const cita = await db.cita.findFirst({
        where: {
          clinicaId,
          pacienteId: p.pacienteId,
          estado: 'ATENDIDA',
          borradoEn: null,
        },
        orderBy: { inicio: 'desc' },
        select: { inicio: true },
      });
      porPaciente.set(p.pacienteId, {
        ultima: cita?.inicio ?? null,
        abonos: await this.cubiertoPorAbono(db, clinicaId, p.pacienteId),
      });
    }
    return planes.map((plan) => {
      const ids = new Set(plan.lineas.map((l) => l.id));
      const ctx = porPaciente.get(plan.pacienteId)!;
      const abierto =
        (plan.estado === 'PROPUESTO' || plan.estado === 'ACEPTADO') &&
        plan.lineas.some((l) => l.estado === 'PENDIENTE');
      return planDto({
        plan,
        cargos: cargos.filter((c) => c.planLineaId && ids.has(c.planLineaId)),
        venceEn: abierto
          ? calcularVencimiento({
              creadoEn: plan.creadoEn,
              ultimaAtendida: ctx.ultima,
              reactivadoEn: plan.reactivadoEn,
            })
          : null,
        cubiertoPorAbono: ctx.abonos,
      });
    });
  }

  /**
   * `GET /planes/opciones` (todo PERSONAL): lo mínimo para crear y rechazar planes. Doctores activos
   * (mismo criterio que `exigirDoctor`) y motivos de rechazo activos de la clínica de la sesión; sin
   * datos de contacto. `pideTexto` dice qué motivo exige `motivoTexto` (OTRO).
   */
  async opciones(actor: UsuarioAutenticado) {
    const clinicaId = actor.clinicaId;
    const [doctores, motivosRechazo] = await Promise.all([
      this.prisma.usuario.findMany({
        where: { clinicaId, rol: 'DOCTOR', borradoEn: null },
        select: { id: true, nombre: true },
        orderBy: [{ nombre: 'asc' }, { id: 'asc' }],
      }),
      this.prisma.catalogoEntrada.findMany({
        where: {
          clinicaId,
          catalogo: 'MOTIVO_RECHAZO_PLAN',
          activo: true,
          borradoEn: null,
        },
        select: { id: true, nombre: true, pideTexto: true },
        orderBy: [{ orden: 'asc' }, { nombre: 'asc' }],
      }),
    ]);
    return { doctores, motivosRechazo };
  }

  async listar(actor: UsuarioAutenticado, pacienteId: string, meta: Lectura) {
    const p = await this.prisma.paciente.findFirst({
      where: { id: pacienteId, clinicaId: actor.clinicaId, borradoEn: null },
      select: { id: true },
    });
    if (!p) throw noEncontrado();
    const planes = await this.cargarPlanes(this.prisma, actor.clinicaId, {
      pacienteId,
    });
    await this.auditarLectura(actor, 'Paciente', pacienteId, 'LISTA', meta);
    return planes;
  }

  async leer(
    actor: UsuarioAutenticado,
    planId: string,
    meta: Lectura,
    via: 'API' | 'PDF' = 'API',
  ): Promise<PlanDto> {
    const [plan] = await this.cargarPlanes(this.prisma, actor.clinicaId, {
      id: planId,
    });
    if (!plan) throw noEncontrado();
    await this.auditarLectura(actor, 'PlanTratamiento', planId, via, meta);
    return plan;
  }

  private auditarLectura(
    actor: UsuarioAutenticado,
    entidad: string,
    entidadId: string,
    via: string,
    meta: Lectura,
  ) {
    return this.auditoria.registrar({
      clinicaId: actor.clinicaId,
      usuarioId: actor.id,
      accion: 'PLAN_LEIDO',
      entidad,
      entidadId,
      cambio: { via },
      ip: meta.ip,
      userAgent: meta.userAgent,
      cliente: meta.cliente,
    });
  }

  // ------------------------------------------------------------------ infraestructura de comandos

  /**
   * Comando de plan: candado de clínica → idempotencia por `opId` (tabla `sync_operaciones`, mismo
   * mecanismo y clave que la agenda) → `aplicar` (devuelve el id del plan) → `PlanDto` actualizado.
   */
  private async ejecutar(
    p: {
      actor: UsuarioAutenticado;
      meta: MetaComando;
      tipo: string;
      opId: string;
      entidadId: string;
      versionEsperada?: number;
      datos: Record<string, unknown>;
    },
    aplicar: (tx: Tx) => Promise<string>,
  ): Promise<PlanDto> {
    const { actor, meta } = p;
    const hash = hashOperacion({
      tipo: p.tipo,
      entidadId: p.entidadId,
      versionEsperada: p.versionEsperada,
      datos: p.datos,
    });
    try {
      return await conReintento(() =>
        this.prisma.$transaction(
          async (tx) => {
            await bloquearClinica(tx, actor.clinicaId);
            const previa = await tx.syncOperacion.findUnique({
              where: {
                clinicaId_usuarioId_dispositivoId_opId: {
                  clinicaId: actor.clinicaId,
                  usuarioId: actor.id,
                  dispositivoId: meta.dispositivoId,
                  opId: p.opId,
                },
              },
            });
            let planId: string;
            if (previa) {
              if (previa.hash !== hash) {
                throw errorAgenda(
                  409,
                  'OP_ID_EN_USO',
                  'El opId ya se usó con otro contenido',
                );
              }
              planId = (previa.respuesta as { planId: string }).planId;
            } else {
              try {
                planId = await aplicar(tx);
              } catch (e) {
                // Antes de `conReintento`: su traducción genérica de PK no distingue estos casos.
                throw this.traducir(e);
              }
              await tx.syncOperacion.create({
                data: {
                  clinicaId: actor.clinicaId,
                  usuarioId: actor.id,
                  dispositivoId: meta.dispositivoId,
                  opId: p.opId,
                  hash,
                  tipo: p.tipo,
                  entidadId: p.entidadId,
                  resultado: 'APLICADA',
                  respuesta: { planId },
                },
              });
            }
            const [plan] = await this.cargarPlanes(tx, actor.clinicaId, {
              id: planId,
            });
            return plan;
          },
          { maxWait: 5000, timeout: 20000 },
        ),
      );
    } catch (e) {
      throw this.traducir(e);
    }
  }

  private traducir(e: unknown): unknown {
    if (codigoPg(e) === '23505' || (e as { code?: string })?.code === 'P2002') {
      const t = nombreRestriccion(e);
      if (t.includes('plan_activo_unico')) {
        return errorAgenda(
          409,
          'PLAN_ACTIVO_EXISTE',
          'El paciente ya tiene un plan activo con ese doctor',
        );
      }
      if (t.includes('cargo_unico_por_linea')) {
        return errorAgenda(409, 'LINEA_NO_EDITABLE', 'La línea ya tiene cargo');
      }
      if (
        t.includes('cargos_pkey') ||
        t.includes('planes_tratamiento_pkey') ||
        t.includes('planes_lineas_pkey')
      ) {
        return errorAgenda(
          409,
          'OP_ID_EN_USO',
          'El opId o el id ya se usaron en otra operación',
        );
      }
    }
    return e;
  }

  /** Lee el plan, comprueba `versionEsperada` (409 con la versión real) y lo devuelve. */
  private async planActual(
    tx: Tx,
    clinicaId: string,
    planId: string,
    versionEsperada: number,
  ) {
    const plan = await tx.planTratamiento.findFirst({
      where: { id: planId, clinicaId, borradoEn: null },
    });
    if (!plan) throw noEncontrado();
    if (plan.version !== versionEsperada) {
      throw versionDesactualizada({ version: plan.version });
    }
    return plan;
  }

  /** Sube la versión del plan (con los cambios dados) y guarda el snapshot (PT-05). */
  private async guardarVersion(
    tx: Tx,
    actor: UsuarioAutenticado,
    plan: { id: string; version: number },
    data: Prisma.PlanTratamientoUncheckedUpdateManyInput = {},
  ) {
    const r = await tx.planTratamiento.updateMany({
      where: { id: plan.id, clinicaId: actor.clinicaId, version: plan.version },
      data: { ...data, version: { increment: 1 } },
    });
    if (r.count === 0) throw versionDesactualizada({ version: plan.version });
    await this.snapshot(tx, actor, plan.id, plan.version + 1);
  }

  private async snapshot(
    tx: Tx,
    actor: UsuarioAutenticado,
    planId: string,
    version: number,
  ) {
    const p = await tx.planTratamiento.findFirstOrThrow({
      where: { id: planId, clinicaId: actor.clinicaId },
      include: { lineas: { orderBy: [{ orden: 'asc' }, { creadoEn: 'asc' }] } },
    });
    await tx.planVersion.create({
      data: {
        clinicaId: actor.clinicaId,
        planId,
        version,
        snapshot: JSON.parse(JSON.stringify(p)) as Prisma.InputJsonValue,
        autorId: actor.id,
      },
    });
  }

  private audit(
    tx: Tx,
    actor: UsuarioAutenticado,
    meta: MetaComando,
    accion: Parameters<AuditarAgenda['registrar']>[3],
    planId: string,
    cambio: Record<string, unknown>,
  ) {
    return this.auditar.registrar(
      tx,
      actor,
      meta,
      accion,
      'PlanTratamiento',
      planId,
      cambio,
    );
  }

  // ------------------------------------------------------------------ líneas

  /** Valida y resuelve una línea (catálogo, piezas, montos, permiso y motivo). */
  private async resolverLinea(
    tx: Tx,
    actor: UsuarioAutenticado,
    dto: Pick<
      LineaInDto,
      'piezas' | 'precio' | 'descuento' | 'montoCobrar' | 'precioMotivo'
    >,
    catalogoId: string,
    actual?: {
      catalogoId: string;
      precio: number;
      descuento: number;
      precioMotivo: string | null;
    },
    precargado?: CatalogoTratamiento,
  ) {
    const cat =
      precargado ??
      (await tx.catalogoTratamiento.findFirst({
        where: { id: catalogoId, clinicaId: actor.clinicaId, borradoEn: null },
      }));
    if (!cat) throw noEncontrado();
    if (!cat.activo && actual?.catalogoId !== cat.id) {
      throw errorAgenda(
        422,
        'TRATAMIENTO_INACTIVO',
        'El tratamiento está desactivado',
      );
    }
    const precioCatalogo = decimalACentavos(cat.precioSugerido);
    const montos = resolverMontos({ precioCatalogo, actual, dto });
    if (
      requiereGestor({ precioCatalogo, actual, resultado: montos }) &&
      !esGestor(actor.rol)
    ) {
      throw accionNoPermitida();
    }
    if (montos.montoCobrar > this.maximoCargo()) {
      throw errorAgenda(422, 'MONTO_INVALIDO', 'Monto no válido');
    }
    // RN-PT-01: al editar, el motivo solo se exige si precio o descuento cambian respecto de la
    // línea actual (no respecto del precio de catálogo vigente, que puede haber cambiado).
    const sinCambio =
      !!actual &&
      actual.catalogoId === cat.id &&
      actual.precio === montos.precio &&
      actual.descuento === montos.descuento;
    const necesitaMotivo =
      montos.precio !== precioCatalogo || montos.descuento > 0;
    const precioMotivo = sinCambio
      ? esGestor(actor.rol)
        ? (dto.precioMotivo ?? actual.precioMotivo)
        : actual.precioMotivo
      : necesitaMotivo
        ? (dto.precioMotivo ?? actual?.precioMotivo ?? null)
        : null;
    if (!sinCambio && necesitaMotivo && !precioMotivo) {
      throw errorAgenda(
        422,
        'MOTIVO_REQUERIDO',
        'Falta el motivo del precio o descuento',
      );
    }
    return { cat, montos, precioMotivo };
  }

  private centavosDec = (c: number) => centavosATexto(c);

  async crear(
    actor: UsuarioAutenticado,
    pacienteId: string,
    dto: CrearPlanDto,
    meta: MetaComando,
  ) {
    return this.ejecutar(
      {
        actor,
        meta,
        tipo: 'PLAN_CREAR',
        opId: dto.opId,
        entidadId: dto.id,
        datos: {
          pacienteId,
          doctorTratanteId: dto.doctorTratanteId,
          lineas: dto.lineas,
        },
      },
      async (tx) => {
        if (!esUuidV4(dto.id)) throw idInvalido();
        await exigirPaciente(tx, actor.clinicaId, pacienteId);
        await exigirDoctor(tx, actor.clinicaId, dto.doctorTratanteId);
        const activo = await tx.planTratamiento.findFirst({
          where: {
            clinicaId: actor.clinicaId,
            pacienteId,
            doctorTratanteId: dto.doctorTratanteId,
            estado: { in: ['PROPUESTO', 'ACEPTADO'] },
            borradoEn: null,
          },
          select: { id: true },
        });
        if (activo) {
          throw errorAgenda(
            409,
            'PLAN_ACTIVO_EXISTE',
            'El paciente ya tiene un plan activo con ese doctor',
            { planId: activo.id },
          );
        }
        if (
          await tx.planTratamiento.findUnique({
            where: { id: dto.id },
            select: { id: true },
          })
        ) {
          throw idInvalido();
        }
        const filas: Prisma.PlanLineaCreateManyInput[] = [];
        const catalogo = new Map(
          (
            await tx.catalogoTratamiento.findMany({
              where: {
                clinicaId: actor.clinicaId,
                borradoEn: null,
                id: { in: [...new Set(dto.lineas.map((l) => l.catalogoId))] },
              },
            })
          ).map((c) => [c.id, c]),
        );
        for (const [i, l] of dto.lineas.entries()) {
          const id = l.id ?? uuidv5(dto.opId, `linea:${i}`);
          const r = await this.resolverLinea(
            tx,
            actor,
            l,
            l.catalogoId,
            undefined,
            catalogo.get(l.catalogoId),
          );
          filas.push({
            id,
            clinicaId: actor.clinicaId,
            planId: dto.id,
            catalogoId: r.cat.id,
            nombre: r.cat.nombre,
            piezas: normalizarPiezas(l.piezas),
            fechaProgramada: this.fecha(l.fechaProgramada),
            precio: this.centavosDec(r.montos.precio),
            descuento: this.centavosDec(r.montos.descuento),
            montoCobrar: this.centavosDec(r.montos.montoCobrar),
            precioMotivo: r.precioMotivo,
            orden: i,
          });
        }
        if (new Set(filas.map((f) => f.id)).size !== filas.length) {
          throw idInvalido();
        }
        await tx.planTratamiento.create({
          data: {
            id: dto.id,
            clinicaId: actor.clinicaId,
            pacienteId,
            doctorTratanteId: dto.doctorTratanteId,
            creadoPorId: actor.id,
          },
        });
        await tx.planLinea.createMany({ data: filas });
        await this.snapshot(tx, actor, dto.id, 1);
        await this.audit(tx, actor, meta, 'PLAN_CREADO', dto.id, {
          pacienteId,
          lineas: filas.length,
        });
        return dto.id;
      },
    );
  }

  private fecha(f: string | null | undefined): Date | null {
    if (!f) return null;
    if (!esFechaValida(f)) {
      throw errorAgenda(422, 'FECHA_INVALIDA', 'Fecha no válida');
    }
    return new Date(`${f}T00:00:00.000Z`);
  }

  async agregarLinea(
    actor: UsuarioAutenticado,
    planId: string,
    dto: AgregarLineaDto,
    meta: MetaComando,
  ) {
    const { opId, versionEsperada, ...linea } = dto;
    return this.ejecutar(
      {
        actor,
        meta,
        tipo: 'PLAN_LINEA_AGREGAR',
        opId,
        entidadId: planId,
        versionEsperada,
        datos: linea,
      },
      async (tx) => {
        const plan = await this.planActual(
          tx,
          actor.clinicaId,
          planId,
          versionEsperada,
        );
        if (!planEditable(plan.estado)) throw noEditable();
        const activas = await tx.planLinea.aggregate({
          where: { planId, clinicaId: actor.clinicaId, borradoEn: null },
          _max: { orden: true },
          _count: true,
        });
        if (activas._count >= 100) {
          throw errorAgenda(
            422,
            'LIMITE_LINEAS',
            'El plan tiene demasiadas líneas',
          );
        }
        const id = linea.id ?? uuidv5(opId, 'linea');
        const r = await this.resolverLinea(tx, actor, linea, linea.catalogoId);
        await tx.planLinea.create({
          data: {
            id,
            clinicaId: actor.clinicaId,
            planId,
            catalogoId: r.cat.id,
            nombre: r.cat.nombre,
            piezas: normalizarPiezas(linea.piezas),
            fechaProgramada: this.fecha(linea.fechaProgramada),
            precio: this.centavosDec(r.montos.precio),
            descuento: this.centavosDec(r.montos.descuento),
            montoCobrar: this.centavosDec(r.montos.montoCobrar),
            precioMotivo: r.precioMotivo,
            orden: (activas._max.orden ?? -1) + 1,
          },
        });
        await this.guardarVersion(tx, actor, plan);
        await this.audit(tx, actor, meta, 'PLAN_EDITADO', planId, {
          operacion: 'LINEA_AGREGADA',
          lineaId: id,
        });
        return planId;
      },
    );
  }

  private async lineaDelPlan(
    tx: Tx,
    clinicaId: string,
    planId: string,
    lineaId: string,
  ) {
    const l = await tx.planLinea.findFirst({
      where: { id: lineaId, planId, clinicaId, borradoEn: null },
    });
    if (!l) throw noEncontrado();
    return l;
  }

  async editarLinea(
    actor: UsuarioAutenticado,
    planId: string,
    lineaId: string,
    dto: EditarLineaDto,
    meta: MetaComando,
  ) {
    const { opId, versionEsperada, ...cambios } = dto;
    return this.ejecutar(
      {
        actor,
        meta,
        tipo: 'PLAN_LINEA_EDITAR',
        opId,
        entidadId: planId,
        versionEsperada,
        datos: { lineaId, ...cambios },
      },
      async (tx) => {
        const plan = await this.planActual(
          tx,
          actor.clinicaId,
          planId,
          versionEsperada,
        );
        const l = await this.lineaDelPlan(tx, actor.clinicaId, planId, lineaId);
        if (!planEditable(plan.estado) || l.estado !== 'PENDIENTE') {
          throw l.estado !== 'PENDIENTE' ? lineaNoEditable() : noEditable();
        }
        const r = await this.resolverLinea(tx, actor, cambios, l.catalogoId, {
          catalogoId: l.catalogoId,
          precio: decimalACentavos(l.precio),
          descuento: decimalACentavos(l.descuento),
          precioMotivo: l.precioMotivo,
        });
        const fecha = cambios.fechaProgramada as string | null | undefined;
        await tx.planLinea.updateMany({
          where: { id: lineaId, clinicaId: actor.clinicaId, planId },
          data: {
            piezas:
              cambios.piezas !== undefined
                ? normalizarPiezas(cambios.piezas)
                : undefined,
            fechaProgramada:
              fecha === undefined ? undefined : this.fecha(fecha),
            precio: this.centavosDec(r.montos.precio),
            descuento: this.centavosDec(r.montos.descuento),
            montoCobrar: this.centavosDec(r.montos.montoCobrar),
            precioMotivo: r.precioMotivo,
            version: { increment: 1 },
          },
        });
        await this.guardarVersion(tx, actor, plan);
        await this.audit(tx, actor, meta, 'PLAN_EDITADO', planId, {
          operacion: 'LINEA_EDITADA',
          lineaId,
        });
        return planId;
      },
    );
  }

  async quitarLinea(
    actor: UsuarioAutenticado,
    planId: string,
    lineaId: string,
    dto: QuitarLineaDto,
    meta: MetaComando,
  ) {
    return this.ejecutar(
      {
        actor,
        meta,
        tipo: 'PLAN_LINEA_QUITAR',
        opId: dto.opId,
        entidadId: planId,
        versionEsperada: dto.versionEsperada,
        datos: { lineaId, motivo: dto.motivo },
      },
      async (tx) => {
        const plan = await this.planActual(
          tx,
          actor.clinicaId,
          planId,
          dto.versionEsperada,
        );
        const l = await this.lineaDelPlan(tx, actor.clinicaId, planId, lineaId);
        if (!planEditable(plan.estado)) throw noEditable();
        if (l.estado !== 'PENDIENTE') throw lineaNoEditable();
        await tx.planLinea.updateMany({
          where: { id: lineaId, clinicaId: actor.clinicaId, planId },
          data: {
            estado: 'QUITADA',
            quitadaMotivo: dto.motivo,
            version: { increment: 1 },
          },
        });
        const resto = await tx.planLinea.findMany({
          where: { planId, clinicaId: actor.clinicaId, borradoEn: null },
          select: { estado: true },
        });
        const completa = todasRealizadas(resto);
        await this.guardarVersion(
          tx,
          actor,
          plan,
          completa ? { estado: 'COMPLETADO' } : {},
        );
        await this.audit(tx, actor, meta, 'PLAN_EDITADO', planId, {
          operacion: 'LINEA_QUITADA',
          lineaId,
          completado: completa,
        });
        return planId;
      },
    );
  }

  // ------------------------------------------------------------------ estados

  aceptar(
    actor: UsuarioAutenticado,
    planId: string,
    dto: AceptarPlanDto,
    meta: MetaComando,
  ) {
    return this.ejecutar(
      {
        actor,
        meta,
        tipo: 'PLAN_ACEPTAR',
        opId: dto.opId,
        entidadId: planId,
        versionEsperada: dto.versionEsperada,
        datos: { medio: dto.medio },
      },
      async (tx) => {
        const plan = await this.planActual(
          tx,
          actor.clinicaId,
          planId,
          dto.versionEsperada,
        );
        exigirTransicion(plan.estado, 'aceptar');
        const n = await tx.planLinea.count({
          where: {
            planId,
            clinicaId: actor.clinicaId,
            borradoEn: null,
            estado: { not: 'QUITADA' },
          },
        });
        if (n === 0) {
          throw errorAgenda(422, 'PLAN_SIN_LINEAS', 'El plan no tiene líneas');
        }
        await this.guardarVersion(tx, actor, plan, {
          estado: 'ACEPTADO',
          aceptadoEn: new Date(),
          aceptadoPorId: actor.id,
          aceptadoMedio: dto.medio,
        });
        await this.audit(tx, actor, meta, 'PLAN_ACEPTADO', planId, {
          medio: dto.medio,
        });
        return planId;
      },
    );
  }

  rechazar(
    actor: UsuarioAutenticado,
    planId: string,
    dto: RechazarPlanDto,
    meta: MetaComando,
  ) {
    return this.ejecutar(
      {
        actor,
        meta,
        tipo: 'PLAN_RECHAZAR',
        opId: dto.opId,
        entidadId: planId,
        versionEsperada: dto.versionEsperada,
        datos: { motivoId: dto.motivoId, motivoTexto: dto.motivoTexto },
      },
      async (tx) => {
        const plan = await this.planActual(
          tx,
          actor.clinicaId,
          planId,
          dto.versionEsperada,
        );
        exigirTransicion(plan.estado, 'rechazar');
        const m = await tx.catalogoEntrada.findFirst({
          where: { id: dto.motivoId, clinicaId: actor.clinicaId },
        });
        if (!m) throw noEncontrado();
        if (m.borradoEn || !m.activo || m.catalogo !== 'MOTIVO_RECHAZO_PLAN') {
          throw errorAgenda(422, 'CATALOGO_NO_VALIDO', 'Opción no disponible');
        }
        if (m.pideTexto && !dto.motivoTexto) {
          throw errorAgenda(
            422,
            'TEXTO_REQUERIDO',
            'Falta el texto de la opción elegida',
          );
        }
        await this.guardarVersion(tx, actor, plan, {
          estado: 'RECHAZADO',
          rechazoMotivoId: m.id,
          rechazoMotivoTexto: m.pideTexto ? dto.motivoTexto : null,
        });
        await this.audit(tx, actor, meta, 'PLAN_RECHAZADO', planId, {
          motivoId: m.id,
          motivoClave: m.codigo,
        });
        return planId;
      },
    );
  }

  reactivar(
    actor: UsuarioAutenticado,
    planId: string,
    dto: VersionOpDto,
    meta: MetaComando,
  ) {
    return this.ejecutar(
      {
        actor,
        meta,
        tipo: 'PLAN_REACTIVAR',
        opId: dto.opId,
        entidadId: planId,
        versionEsperada: dto.versionEsperada,
        datos: {},
      },
      async (tx) => {
        const plan = await this.planActual(
          tx,
          actor.clinicaId,
          planId,
          dto.versionEsperada,
        );
        exigirTransicion(plan.estado, 'reactivar');
        await this.guardarVersion(tx, actor, plan, {
          estado: 'PROPUESTO',
          reactivadoEn: new Date(),
          reactivadoPorId: actor.id,
        });
        await this.audit(tx, actor, meta, 'PLAN_REACTIVADO', planId, {});
        return planId;
      },
    );
  }

  // ------------------------------------------------------------------ realizar / corregir

  private maximoCargo() {
    return this.config.getOrThrow<number>('CARGO_TRATAMIENTO_MAXIMO') * 100;
  }

  /** Rango válido de `realizadaEn`: desde la creación del plan hasta hoy (zona de la clínica). */
  private async rangoFecha(tx: Tx, clinicaId: string, creadoEn: Date) {
    const c = await tx.clinica.findUniqueOrThrow({
      where: { id: clinicaId },
      select: { zonaHoraria: true },
    });
    return {
      hoy: fechaLocal(Date.now(), c.zonaHoraria),
      desde: fechaLocal(creadoEn.getTime(), c.zonaHoraria),
    };
  }

  private exigirFecha(f: string, r: { hoy: string; desde: string }) {
    if (!esFechaValida(f) || f > r.hoy || f < r.desde) {
      throw errorAgenda(422, 'FECHA_INVALIDA', 'Fecha no válida');
    }
    return new Date(`${f}T00:00:00.000Z`);
  }

  realizar(
    actor: UsuarioAutenticado,
    planId: string,
    lineaId: string,
    dto: RealizarLineaDto,
    meta: MetaComando,
  ) {
    return this.ejecutar(
      {
        actor,
        meta,
        tipo: 'PLAN_LINEA_REALIZAR',
        opId: dto.opId,
        entidadId: planId,
        versionEsperada: dto.versionEsperada,
        datos: {
          lineaId,
          realizadaEn: dto.realizadaEn,
          realizadaPorId: dto.realizadaPorId,
        },
      },
      async (tx) => {
        const plan = await this.planActual(
          tx,
          actor.clinicaId,
          planId,
          dto.versionEsperada,
        );
        exigirTransicion(plan.estado, 'realizar');
        const l = await this.lineaDelPlan(tx, actor.clinicaId, planId, lineaId);
        if (l.estado !== 'PENDIENTE') {
          throw errorAgenda(
            409,
            'LINEA_NO_PENDIENTE',
            'La línea no está pendiente',
          );
        }
        const fecha = this.exigirFecha(
          dto.realizadaEn,
          await this.rangoFecha(tx, actor.clinicaId, plan.creadoEn),
        );
        const quien = dto.realizadaPorId ?? plan.doctorTratanteId;
        await exigirDoctor(tx, actor.clinicaId, quien);
        const monto = decimalACentavos(l.montoCobrar);
        if (monto > this.maximoCargo()) {
          throw errorAgenda(422, 'MONTO_INVALIDO', 'Monto no válido');
        }
        const cargoId = cargoIdDeOp(dto.opId);
        await tx.cargo.create({
          data: {
            id: cargoId,
            clinicaId: actor.clinicaId,
            pacienteId: plan.pacienteId,
            tipo: 'TRATAMIENTO',
            origen: 'PLAN_TRATAMIENTO',
            montoSugerido: l.montoCobrar,
            monto: l.montoCobrar,
            generadoPorId: actor.id,
            planLineaId: l.id,
          },
        });
        await tx.planLinea.updateMany({
          where: { id: lineaId, clinicaId: actor.clinicaId, planId },
          data: {
            estado: 'REALIZADA',
            realizadaEn: fecha,
            realizadaPorId: quien,
            version: { increment: 1 },
          },
        });
        const todas = await tx.planLinea.findMany({
          where: { planId, clinicaId: actor.clinicaId, borradoEn: null },
          select: { estado: true },
        });
        const completa = todasRealizadas(todas);
        await this.guardarVersion(
          tx,
          actor,
          plan,
          completa ? { estado: 'COMPLETADO' } : {},
        );
        await this.auditar.registrar(
          tx,
          actor,
          meta,
          'CARGO_GENERADO',
          'Cargo',
          cargoId,
          {
            tipo: 'TRATAMIENTO',
            origen: 'PLAN_TRATAMIENTO',
            monto: centavosATexto(monto),
          },
        );
        await this.audit(tx, actor, meta, 'PLAN_LINEA_REALIZADA', planId, {
          lineaId,
          cargoId,
          monto: centavosATexto(monto),
          completado: completa,
        });
        return planId;
      },
    );
  }

  corregir(
    actor: UsuarioAutenticado,
    planId: string,
    lineaId: string,
    dto: CorregirLineaDto,
    meta: MetaComando,
  ) {
    return this.ejecutar(
      {
        actor,
        meta,
        tipo: 'PLAN_LINEA_CORREGIR',
        opId: dto.opId,
        entidadId: planId,
        versionEsperada: dto.versionEsperada,
        datos: {
          lineaId,
          motivo: dto.motivo,
          realizadaEn: dto.realizadaEn,
          montoCobrar: dto.montoCobrar,
        },
      },
      async (tx) => {
        const plan = await this.planActual(
          tx,
          actor.clinicaId,
          planId,
          dto.versionEsperada,
        );
        exigirTransicion(plan.estado, 'corregir');
        const l = await this.lineaDelPlan(tx, actor.clinicaId, planId, lineaId);
        if (l.estado !== 'REALIZADA') {
          throw errorAgenda(
            409,
            'LINEA_NO_REALIZADA',
            'La línea no está realizada',
          );
        }
        const fecha = dto.realizadaEn
          ? this.exigirFecha(
              dto.realizadaEn,
              await this.rangoFecha(tx, actor.clinicaId, plan.creadoEn),
            )
          : null;
        const cambiaFecha =
          fecha !== null && fecha.getTime() !== l.realizadaEn?.getTime();
        const nuevoMonto =
          dto.montoCobrar !== undefined
            ? montoACentavos(dto.montoCobrar)
            : decimalACentavos(l.montoCobrar);
        const cambiaMonto = nuevoMonto !== decimalACentavos(l.montoCobrar);
        if (!cambiaFecha && !cambiaMonto) {
          throw errorAgenda(422, 'SIN_CAMBIOS', 'No hay nada que corregir');
        }
        const datos: Prisma.PlanLineaUpdateManyMutationInput = {
          version: { increment: 1 },
        };
        let cargoNuevoId: string | null = null;
        let cargoAnteriorId: string | null = null;
        if (cambiaFecha) datos.realizadaEn = fecha;
        if (cambiaMonto) {
          if (nuevoMonto > this.maximoCargo()) {
            throw errorAgenda(422, 'MONTO_INVALIDO', 'Monto no válido');
          }
          const cargo = await tx.cargo.findFirst({
            where: {
              clinicaId: actor.clinicaId,
              planLineaId: l.id,
              estado: { not: 'ANULADO' },
              borradoEn: null,
            },
            include: {
              pagos: {
                where: { anuladoEn: null, borradoEn: null },
                select: { id: true },
              },
            },
          });
          if (!cargo) throw noEncontrado();
          if (cargo.pagos.length > 0) {
            throw errorAgenda(
              409,
              'CARGO_CON_PAGOS',
              'El cargo ya tiene pagos',
              {
                cargoId: cargo.id,
              },
            );
          }
          if (cargo.estado !== 'PENDIENTE') {
            throw errorAgenda(
              409,
              'CARGO_NO_CORREGIBLE',
              'El cargo no se puede corregir',
            );
          }
          cargoAnteriorId = cargo.id;
          await tx.cargo.updateMany({
            where: { id: cargo.id, clinicaId: actor.clinicaId },
            data: {
              estado: 'ANULADO',
              anuladoMotivo: dto.motivo,
              anuladoEn: new Date(),
              version: { increment: 1 },
            },
          });
          cargoNuevoId = cargoIdDeOp(dto.opId);
          await tx.cargo.create({
            data: {
              id: cargoNuevoId,
              clinicaId: actor.clinicaId,
              pacienteId: plan.pacienteId,
              tipo: 'TRATAMIENTO',
              origen: 'PLAN_TRATAMIENTO',
              montoSugerido: this.centavosDec(nuevoMonto),
              monto: this.centavosDec(nuevoMonto),
              generadoPorId: actor.id,
              planLineaId: l.id,
            },
          });
          const precio = decimalACentavos(l.precio);
          const [p2, d2] =
            nuevoMonto <= precio
              ? [precio, precio - nuevoMonto]
              : [nuevoMonto, 0];
          datos.precio = this.centavosDec(p2);
          datos.descuento = this.centavosDec(d2);
          datos.montoCobrar = this.centavosDec(nuevoMonto);
          if (d2 > 0 || p2 !== precio)
            datos.precioMotivo = l.precioMotivo ?? dto.motivo;
        }
        await tx.planLinea.updateMany({
          where: { id: lineaId, clinicaId: actor.clinicaId, planId },
          data: datos,
        });
        await this.guardarVersion(tx, actor, plan);
        await this.audit(tx, actor, meta, 'PLAN_LINEA_CORREGIDA', planId, {
          lineaId,
          cargoAnteriorId,
          cargoNuevoId,
          monto: centavosATexto(nuevoMonto),
          cambiaFecha,
        });
        return planId;
      },
    );
  }
}
