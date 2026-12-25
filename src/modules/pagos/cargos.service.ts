import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '../../generated/prisma/client';
import { centavosATexto, montoACentavos } from '../../common/dinero';
import { esUuidV4, cargoIdDeOp } from '../../common/uuid';
import type { UsuarioAutenticado } from '../auth/auth.tipos';
import { AuditarAgenda } from '../agenda/auditar';
import { ComandosService, MetaComando } from '../agenda/comando';
import {
  errorAgenda,
  idInvalido,
  noEncontrado,
  versionDesactualizada,
} from '../agenda/errores';
import {
  CausaPerdida,
  decidirCobroPorPerdida,
} from '../agenda/cobros-cancelacion';
import { cargoDto, pagoDto } from '../agenda/mapeo';
import { datosDe } from '../agenda/meta';
import { esGestor } from '../agenda/permisos';
import {
  AjustarMontoDto,
  AnularPagoDto,
  ExonerarCargoDto,
  RegistrarPagoDto,
} from './pagos.dto';
import {
  limpiarAplicadoComoAbono,
  marcarAplicadoComoAbono,
} from './abono-anticipo';
import { pagadoVigente, saldoCargo } from './saldo';
import {
  exigirReferenciaLibre,
  maximoPagoCentavos,
  validarDatosPago,
} from './validar-pago';

type Tx = Prisma.TransactionClient;
type Ctx = { actor: UsuarioAutenticado; meta: MetaComando };

/** Motivo visible de la anulación al perderse la cita. La corrección se guía por `anuladoPorCita`, no por este texto. */
const MOTIVO_CITA_CANCELADA = 'Cita cancelada';

const ORIGEN_CANCELACION = {
  PACIENTE: 'CANCELACION_PACIENTE',
  NO_ASISTIO: 'NO_ASISTIO',
  REPROGRAMACION_COMO_CANCELACION: 'REPROGRAMACION_COMO_CANCELACION',
} as const;

@Injectable()
export class CargosService {
  constructor(
    private readonly comandos: ComandosService,
    private readonly auditar: AuditarAgenda,
    private readonly config: ConfigService,
  ) {}

  private maximoCentavos() {
    return maximoPagoCentavos(this.config);
  }

  // ---------- Generación de cargos (la llama CitasService dentro de su transacción) ----------

  /** Anticipo de paciente nuevo (RN-AG-16/17). Devuelve los ids de cargo tocados y avisos. */
  async generarAnticipo(
    tx: Tx,
    c: Ctx,
    p: { opId: string; citaId: string; pacienteId: string },
  ): Promise<{ cargos: string[]; avisos: string[] }> {
    const clinica = await tx.clinica.findUniqueOrThrow({
      where: { id: c.actor.clinicaId },
    });
    if (
      clinica.montoAnticipo.toString() === '0' ||
      Number(clinica.montoAnticipo) === 0
    ) {
      return { cargos: [], avisos: [] };
    }
    const vigente = await tx.cargo.findFirst({
      where: {
        clinicaId: c.actor.clinicaId,
        pacienteId: p.pacienteId,
        tipo: 'ANTICIPO',
        estado: { notIn: ['ANULADO', 'RETENIDO'] },
        borradoEn: null,
      },
    });
    if (vigente)
      return {
        cargos: [],
        avisos: c.meta.esSync ? ['ANTICIPO_YA_EXISTENTE'] : [],
      };
    const id = cargoIdDeOp(p.opId);
    await tx.cargo.create({
      data: {
        id,
        clinicaId: c.actor.clinicaId,
        pacienteId: p.pacienteId,
        citaId: p.citaId,
        tipo: 'ANTICIPO',
        origen: 'PACIENTE_NUEVO',
        montoSugerido: clinica.montoAnticipo,
        monto: clinica.montoAnticipo,
        generadoPorId: c.actor.id,
      },
    });
    await this.auditar.registrar(
      tx,
      c.actor,
      c.meta,
      'CARGO_GENERADO',
      'Cargo',
      id,
      {
        tipo: 'ANTICIPO',
        origen: 'PACIENTE_NUEVO',
        monto: clinica.montoAnticipo.toString(),
      },
    );
    return { cargos: [id], avisos: [] };
  }

  /** Cobro por cancelación (P5). `sinCobro` (solo G, ya validado) lo deja EXONERADO. */
  async generarCancelacion(
    tx: Tx,
    c: Ctx,
    p: {
      opId: string;
      citaId: string;
      pacienteId: string;
      origen:
        | 'CANCELACION_PACIENTE'
        | 'NO_ASISTIO'
        | 'REPROGRAMACION_COMO_CANCELACION';
      sinCobroMotivo?: string;
    },
  ): Promise<string[]> {
    const clinica = await tx.clinica.findUniqueOrThrow({
      where: { id: c.actor.clinicaId },
    });
    if (Number(clinica.montoCancelacion) === 0) return [];
    const id = cargoIdDeOp(p.opId);
    const exonerado = p.sinCobroMotivo !== undefined;
    await tx.cargo.create({
      data: {
        id,
        clinicaId: c.actor.clinicaId,
        pacienteId: p.pacienteId,
        citaId: p.citaId,
        tipo: 'CANCELACION',
        origen: p.origen,
        montoSugerido: clinica.montoCancelacion,
        monto: clinica.montoCancelacion,
        estado: exonerado ? 'EXONERADO' : 'PENDIENTE',
        exoneradoMotivo: exonerado ? p.sinCobroMotivo : null,
        exoneradoPorId: exonerado ? c.actor.id : null,
        exoneradoEn: exonerado ? new Date() : null,
        generadoPorId: c.actor.id,
      },
    });
    await this.auditar.registrar(
      tx,
      c.actor,
      c.meta,
      'CARGO_GENERADO',
      'Cargo',
      id,
      {
        tipo: 'CANCELACION',
        origen: p.origen,
        monto: clinica.montoCancelacion.toString(),
        sinCobro: exonerado,
      },
    );
    if (exonerado) {
      await this.auditar.registrar(
        tx,
        c.actor,
        c.meta,
        'CARGO_EXONERADO',
        'Cargo',
        id,
        { sinCobro: true },
      );
    }
    return [id];
  }

  /**
   * Regla única de cobro al perderse una cita (contrato lanzamiento §6; `decidirCobroPorPerdida`):
   * el ANTICIPO/RESERVA vivo de la cita se anula, se retiene, pasa a saldo a favor o no cambia, y el
   * cobro `CANCELACION` se genera salvo que cancele la clínica o que una RESERVA pagada quede retenida
   * (el ANTICIPO retenido sí lo genera). Lo usan REST y push.
   * Devuelve los ids de cargo tocados (primero la cancelación, luego la reserva).
   */
  async cobroPorPerdida(
    tx: Tx,
    c: Ctx,
    p: {
      opId: string;
      citaId: string;
      pacienteId: string;
      causa: CausaPerdida;
      sinCobroMotivo?: string;
    },
  ): Promise<string[]> {
    const reserva = await tx.cargo.findFirst({
      where: {
        clinicaId: c.actor.clinicaId,
        citaId: p.citaId,
        tipo: { in: ['ANTICIPO', 'RESERVA'] },
        estado: { in: ['PENDIENTE', 'PAGADO'] },
        borradoEn: null,
      },
      include: { pagos: { where: { borradoEn: null } } },
    });
    const conPagoVigente =
      !!reserva &&
      (reserva.estado === 'PAGADO' || pagadoVigente(reserva.pagos) > 0);
    const d = decidirCobroPorPerdida(
      p.causa,
      reserva
        ? {
            tipo: reserva.tipo as 'ANTICIPO' | 'RESERVA',
            estado: reserva.estado as 'PENDIENTE' | 'PAGADO',
            conPagoVigente,
          }
        : null,
    );
    const ids: string[] = [];
    if (d.generaCancelacion && p.causa !== 'CLINICA') {
      ids.push(
        ...(await this.generarCancelacion(tx, c, {
          opId: p.opId,
          citaId: p.citaId,
          pacienteId: p.pacienteId,
          origen: ORIGEN_CANCELACION[p.causa],
          sinCobroMotivo: p.sinCobroMotivo,
        })),
      );
    }
    if (!reserva || d.reserva === 'NINGUNA') return ids;
    if (d.reserva === 'APLICAR_COMO_ABONO') {
      ids.push(...(await this.aplicarComoAbono(tx, c, p.citaId)));
      return ids;
    }
    const retener = d.reserva === 'RETENER';
    await tx.cargo.update({
      where: { id: reserva.id, clinicaId: c.actor.clinicaId },
      data: retener
        ? { estado: 'RETENIDO', version: { increment: 1 } }
        : {
            estado: 'ANULADO',
            anuladoEn: new Date(),
            anuladoMotivo: MOTIVO_CITA_CANCELADA,
            anuladoPorCita: true,
            version: { increment: 1 },
          },
    });
    await this.auditar.registrar(
      tx,
      c.actor,
      c.meta,
      retener ? 'CARGO_RETENIDO' : 'CARGO_ANULADO',
      'Cargo',
      reserva.id,
      { citaId: p.citaId, monto: reserva.monto.toString() },
    );
    ids.push(reserva.id);
    return ids;
  }

  /** ATENDER o cancelación de la clínica: los pagos del ANTICIPO/RESERVA pasan a contar como abono (audita cada cargo). */
  async aplicarComoAbono(tx: Tx, c: Ctx, citaId: string): Promise<string[]> {
    const ids = await marcarAplicadoComoAbono(
      tx,
      c.actor.clinicaId,
      citaId,
      new Date(),
    );
    for (const id of ids) {
      await this.auditar.registrar(
        tx,
        c.actor,
        c.meta,
        'CARGO_APLICADO_COMO_ABONO',
        'Cargo',
        id,
        { citaId },
      );
    }
    return ids;
  }

  /** `corregir-estado` saca la cita de ATENDIDA o de «cancelada por la clínica»: el abono vuelve a ser un cargo normal. */
  async limpiarAbonoAplicado(
    tx: Tx,
    c: Ctx,
    citaId: string,
  ): Promise<string[]> {
    const ids = await limpiarAplicadoComoAbono(tx, c.actor.clinicaId, citaId);
    for (const id of ids) {
      await this.auditar.registrar(
        tx,
        c.actor,
        c.meta,
        'CARGO_RESTAURADO',
        'Cargo',
        id,
        { citaId, via: 'ABONO_LIMPIADO' },
      );
    }
    return ids;
  }

  /** Corrección que saca la cita de NO_ASISTIO/CANCELADA: anula el cobro pendiente de esa cita (S8). */
  async anularCancelacionPendiente(
    tx: Tx,
    c: Ctx,
    citaId: string,
    motivo: string,
  ): Promise<{ cargos: string[]; avisos: string[] }> {
    const cargos = await tx.cargo.findMany({
      where: {
        clinicaId: c.actor.clinicaId,
        citaId,
        tipo: 'CANCELACION',
        estado: { in: ['PENDIENTE', 'PAGADO'] },
        borradoEn: null,
      },
      include: { pagos: { where: { borradoEn: null } } },
    });
    const ids: string[] = [];
    const avisos: string[] = [];
    for (const cg of cargos) {
      if (cg.estado === 'PAGADO' || pagadoVigente(cg.pagos) > 0) {
        avisos.push('CARGO_PAGADO_NO_ANULADO');
        continue;
      }
      await tx.cargo.update({
        where: { id: cg.id, clinicaId: c.actor.clinicaId },
        data: {
          estado: 'ANULADO',
          anuladoEn: new Date(),
          anuladoMotivo: motivo,
          version: { increment: 1 },
        },
      });
      await this.auditar.registrar(
        tx,
        c.actor,
        c.meta,
        'CARGO_ANULADO',
        'Cargo',
        cg.id,
        { citaId },
      );
      ids.push(cg.id);
    }
    return { cargos: ids, avisos };
  }

  /**
   * La cita vuelve a activa o ATENDIDA: el ANTICIPO/RESERVA RETENIDO (o anulado al perderse la cita) se
   * restaura si no hay otro vigente.
   */
  async restaurarAnticipoRetenido(
    tx: Tx,
    c: Ctx,
    citaId: string,
  ): Promise<string[]> {
    const r = await tx.cargo.findFirst({
      where: {
        clinicaId: c.actor.clinicaId,
        citaId,
        tipo: { in: ['ANTICIPO', 'RESERVA'] },
        borradoEn: null,
        OR: [
          { estado: 'RETENIDO' },
          { estado: 'ANULADO', anuladoPorCita: true },
        ],
      },
      include: { pagos: { where: { borradoEn: null } } },
    });
    if (!r) return [];
    const otro = await tx.cargo.findFirst({
      where: {
        clinicaId: c.actor.clinicaId,
        tipo: r.tipo,
        estado: { notIn: ['ANULADO', 'RETENIDO'] },
        borradoEn: null,
        ...(r.tipo === 'ANTICIPO' ? { pacienteId: r.pacienteId } : { citaId }),
      },
    });
    if (otro) return [];
    await tx.cargo.update({
      where: { id: r.id, clinicaId: c.actor.clinicaId },
      data: {
        estado: saldoCargo(r.monto, r.pagos) <= 0 ? 'PAGADO' : 'PENDIENTE',
        anuladoEn: null,
        anuladoMotivo: null,
        anuladoPorCita: false,
        version: { increment: 1 },
      },
    });
    await this.auditar.registrar(
      tx,
      c.actor,
      c.meta,
      'CARGO_RESTAURADO',
      'Cargo',
      r.id,
      { citaId },
    );
    return [r.id];
  }

  // ---------- Comandos ----------

  ajustarMonto(
    actor: UsuarioAutenticado,
    id: string,
    dto: AjustarMontoDto,
    meta: MetaComando,
  ) {
    const m = { ...meta, opId: dto.opId };
    return this.comandos.ejecutar(
      {
        actor,
        meta,
        tipo: 'CARGO_AJUSTAR',
        opId: dto.opId,
        entidadId: id,
        versionEsperada: dto.versionEsperada,
        datos: datosDe(dto),
      },
      async (tx) => {
        const cg = await this.cargar(tx, actor, id);
        if (cg.version !== dto.versionEsperada)
          throw versionDesactualizada(cargoDto(cg, actor.rol));
        if (cg.estado !== 'PENDIENTE')
          throw errorAgenda(
            409,
            'CARGO_NO_EDITABLE',
            'El cobro ya no se puede cambiar',
          );
        const centavos = montoACentavos(dto.monto, this.maximoCentavos());
        const pagado = pagadoVigente(cg.pagos);
        if (centavos < pagado)
          throw errorAgenda(
            422,
            'MONTO_INVALIDO',
            'Monto menor a lo ya pagado',
          );
        await tx.cargo.update({
          where: { id, clinicaId: actor.clinicaId },
          data: {
            monto: centavosATexto(centavos),
            ajusteMotivo: dto.motivo,
            estado: pagado >= centavos && centavos > 0 ? 'PAGADO' : 'PENDIENTE',
            version: { increment: 1 },
          },
        });
        await this.auditar.registrar(
          tx,
          actor,
          m,
          'CARGO_MONTO_AJUSTADO',
          'Cargo',
          id,
          {
            anterior: cg.monto.toString(),
            nuevo: centavosATexto(centavos),
          },
        );
        return {
          resultado: 'APLICADA' as const,
          avisos: [],
          ids: { cargos: [id] },
        };
      },
    );
  }

  exonerar(
    actor: UsuarioAutenticado,
    id: string,
    dto: ExonerarCargoDto,
    meta: MetaComando,
  ) {
    const m = { ...meta, opId: dto.opId };
    return this.comandos.ejecutar(
      {
        actor,
        meta,
        tipo: 'CARGO_EXONERAR',
        opId: dto.opId,
        entidadId: id,
        versionEsperada: dto.versionEsperada,
        datos: datosDe(dto),
      },
      async (tx) => {
        const cg = await this.cargar(tx, actor, id);
        if (cg.version !== dto.versionEsperada)
          throw versionDesactualizada(cargoDto(cg, actor.rol));
        if (cg.aplicadoComoAbonoEn) {
          // Sus pagos ya son crédito del paciente: exonerarlo los sacaría del saldo.
          throw errorAgenda(
            409,
            'CARGO_CON_PAGOS',
            'El cobro tiene pagos aplicados como abono',
          );
        }
        if (cg.estado !== 'PENDIENTE' || pagadoVigente(cg.pagos) > 0) {
          throw errorAgenda(
            409,
            'CARGO_NO_EDITABLE',
            'El cobro ya no se puede cambiar',
          );
        }
        await tx.cargo.update({
          where: { id, clinicaId: actor.clinicaId },
          data: {
            estado: 'EXONERADO',
            exoneradoMotivo: dto.motivo,
            exoneradoPorId: actor.id,
            exoneradoEn: new Date(),
            version: { increment: 1 },
          },
        });
        await this.auditar.registrar(
          tx,
          actor,
          m,
          'CARGO_EXONERADO',
          'Cargo',
          id,
          { monto: cg.monto.toString() },
        );
        return {
          resultado: 'APLICADA' as const,
          avisos: [],
          ids: { cargos: [id] },
        };
      },
    );
  }

  registrarPago(
    actor: UsuarioAutenticado,
    cargoId: string,
    dto: RegistrarPagoDto,
    meta: MetaComando,
  ) {
    const m = { ...meta, opId: dto.opId };
    return this.comandos.ejecutar(
      {
        actor,
        meta,
        tipo: 'PAGO_REGISTRAR',
        opId: dto.opId,
        entidadId: dto.id,
        datos: { ...datosDe(dto), cargoId },
      },
      async (tx) => {
        if (!esUuidV4(dto.id)) throw idInvalido();
        if (
          await tx.pago.findUnique({
            where: { id: dto.id },
            select: { id: true },
          })
        )
          throw idInvalido();
        const cg = await this.cargar(tx, actor, cargoId);
        if (cg.estado !== 'PENDIENTE' && cg.estado !== 'PAGADO') {
          throw errorAgenda(
            409,
            'CARGO_NO_EDITABLE',
            'El cobro ya no admite pagos',
          );
        }
        const { centavos, pagadoEn, referencia } = validarDatosPago(
          dto,
          this.maximoCentavos(),
        );
        const saldo = saldoCargo(cg.monto, cg.pagos);
        if (centavos > saldo && !esGestor(actor.rol)) {
          throw errorAgenda(
            422,
            'MONTO_EXCEDE_SALDO',
            'El monto excede el saldo del cobro',
          );
        }
        await exigirReferenciaLibre(tx, actor.clinicaId, dto.medio, referencia);
        await tx.pago.create({
          data: {
            id: dto.id,
            clinicaId: actor.clinicaId,
            cargoId,
            pacienteId: cg.pacienteId,
            monto: centavosATexto(centavos),
            pagadoEn,
            medio: dto.medio,
            referencia,
            registradoPorId: actor.id,
          },
        });
        await tx.cargo.update({
          where: { id: cargoId, clinicaId: actor.clinicaId },
          data: {
            estado:
              cg.estado === 'PENDIENTE' && saldo - centavos <= 0
                ? 'PAGADO'
                : cg.estado,
            version: { increment: 1 },
          },
        });
        await this.auditar.registrar(
          tx,
          actor,
          m,
          'PAGO_REGISTRADO',
          'Pago',
          dto.id,
          {
            cargoId,
            monto: centavosATexto(centavos),
            medio: dto.medio,
          },
        );
        return {
          resultado: 'APLICADA' as const,
          avisos: [],
          ids: { pagos: [dto.id], cargos: [cargoId] },
        };
      },
    );
  }

  anularPago(
    actor: UsuarioAutenticado,
    id: string,
    dto: AnularPagoDto,
    meta: MetaComando,
  ) {
    const m = { ...meta, opId: dto.opId };
    return this.comandos.ejecutar(
      {
        actor,
        meta,
        tipo: 'PAGO_ANULAR',
        opId: dto.opId,
        entidadId: id,
        versionEsperada: dto.versionEsperada,
        datos: datosDe(dto),
      },
      async (tx) => {
        const pago = await tx.pago.findFirst({
          where: { id, clinicaId: actor.clinicaId, borradoEn: null },
        });
        if (!pago) throw noEncontrado();
        if (pago.version !== dto.versionEsperada)
          throw versionDesactualizada(pagoDto(pago, actor.rol));
        if (pago.anuladoEn)
          throw errorAgenda(
            409,
            'PAGO_YA_ANULADO',
            'Ese pago ya estaba anulado',
          );
        await tx.pago.update({
          where: { id, clinicaId: actor.clinicaId },
          data: {
            anuladoEn: new Date(),
            anuladoMotivo: dto.motivo,
            anuladoPorId: actor.id,
            version: { increment: 1 },
          },
        });
        // Un abono a cuenta (cargoId NULL) no tiene cargo que recalcular.
        if (pago.cargoId) {
          const cg = await this.cargar(tx, actor, pago.cargoId);
          if (cg.estado === 'PAGADO' && saldoCargo(cg.monto, cg.pagos) > 0) {
            await tx.cargo.update({
              where: { id: cg.id, clinicaId: actor.clinicaId },
              data: { estado: 'PENDIENTE', version: { increment: 1 } },
            });
          } else {
            await tx.cargo.update({
              where: { id: cg.id, clinicaId: actor.clinicaId },
              data: { version: { increment: 1 } },
            });
          }
        }
        await this.auditar.registrar(tx, actor, m, 'PAGO_ANULADO', 'Pago', id, {
          cargoId: pago.cargoId,
          monto: pago.monto.toString(),
        });
        return {
          resultado: 'APLICADA' as const,
          avisos: [],
          ids: { pagos: [id], cargos: pago.cargoId ? [pago.cargoId] : [] },
        };
      },
    );
  }

  private async cargar(tx: Tx, actor: UsuarioAutenticado, id: string) {
    const cg = await tx.cargo.findFirst({
      where: { id, clinicaId: actor.clinicaId, borradoEn: null },
      include: { pagos: { where: { borradoEn: null } } },
    });
    if (!cg) throw noEncontrado();
    return cg;
  }
}
