import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '../../generated/prisma/client';
import { bloquearClinica } from '../../common/bloquear-clinica';
import { centavosATexto } from '../../common/dinero';
import { esUuidV4 } from '../../common/uuid';
import { PrismaService } from '../../prisma/prisma.service';
import type { UsuarioAutenticado } from '../auth/auth.tipos';
import { AuditarAgenda } from '../agenda/auditar';
import { ComandosService, MetaComando } from '../agenda/comando';
import {
  accionNoPermitida,
  errorAgenda,
  idInvalido,
  noEncontrado,
} from '../agenda/errores';
import { datosDe } from '../agenda/meta';
import { esGestor } from '../agenda/permisos';
import { exigirPaciente } from '../agenda/referencias';
import { ArchivosService } from '../archivos/archivos.service';
import type { MetaAuditoria } from '../archivos/archivos.service';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { armarMovimientos } from './estado-cuenta';
import { RegistrarPagoDto } from './pagos.dto';
import { calcularCuenta, totalRetenido } from './saldo';
import {
  exigirReferenciaLibre,
  maximoPagoCentavos,
  validarDatosPago,
} from './validar-pago';

type Tx = Prisma.TransactionClient;

export interface ResumenCuentaPaciente {
  saldoCentavos: number;
  creditoLibreCentavos: number;
  /** Centavos del crédito que cubren cada cargo con saldo (FIFO, del más antiguo al más nuevo); solo > 0. */
  cubiertoPorAbono: Map<string, number>;
}

/** Cuenta del paciente: saldo único, abonos, estado de cuenta y comprobantes de pago. */
@Injectable()
export class CuentaService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly comandos: ComandosService,
    private readonly auditar: AuditarAgenda,
    private readonly auditoria: AuditoriaService,
    private readonly archivos: ArchivosService,
    private readonly config: ConfigService,
  ) {}

  private async leerCuenta(
    db: Tx | PrismaService,
    clinicaId: string,
    pacienteId: string,
  ) {
    const cargos = await db.cargo.findMany({
      where: { clinicaId, pacienteId, borradoEn: null },
      include: { pagos: { where: { borradoEn: null } } },
      orderBy: [{ creadoEn: 'asc' }, { id: 'asc' }],
    });
    const abonos = await db.pago.findMany({
      where: { clinicaId, pacienteId, cargoId: null, borradoEn: null },
      orderBy: [{ pagadoEn: 'asc' }, { id: 'asc' }],
    });
    return { cargos, abonos };
  }

  /** Cargos, abonos y cuenta calculada de UN snapshot (REPEATABLE READ si no se da `tx`): ficha, perfil y estado de cuenta no mezclan lecturas de momentos distintos. */
  async instantanea(clinicaId: string, pacienteId: string, tx?: Tx) {
    const leer = async (db: Tx) => {
      const { cargos, abonos } = await this.leerCuenta(
        db,
        clinicaId,
        pacienteId,
      );
      return { cargos, abonos, cuenta: calcularCuenta(cargos, abonos) };
    };
    return tx
      ? leer(tx)
      : this.prisma.$transaction(leer, {
          isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
        });
  }

  /** Saldo (positivo = debe), crédito libre y reparto FIFO del crédito. Fuente única para ficha, plan y estado de cuenta. */
  async resumen(
    clinicaId: string,
    pacienteId: string,
    tx?: Tx,
  ): Promise<ResumenCuentaPaciente> {
    return (await this.instantanea(clinicaId, pacienteId, tx)).cuenta;
  }

  /** `POST /pacientes/:id/abonos`: pago sin cargo (crédito del paciente). Mismas validaciones que un pago; sin tope por saldo. */
  registrarAbono(
    actor: UsuarioAutenticado,
    pacienteId: string,
    dto: RegistrarPagoDto,
    meta: MetaComando,
  ) {
    const m = { ...meta, opId: dto.opId };
    return this.comandos.ejecutar(
      {
        actor,
        meta,
        // Mismo permiso que un pago (PERSONAL); los abonos no viajan por el push (solo REST).
        tipo: 'PAGO_REGISTRAR',
        opId: dto.opId,
        entidadId: dto.id,
        datos: { ...datosDe(dto), pacienteId, abono: true },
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
        await exigirPaciente(tx, actor.clinicaId, pacienteId);
        const { centavos, pagadoEn, referencia } = validarDatosPago(
          dto,
          maximoPagoCentavos(this.config),
        );
        await exigirReferenciaLibre(tx, actor.clinicaId, dto.medio, referencia);
        await tx.pago.create({
          data: {
            id: dto.id,
            clinicaId: actor.clinicaId,
            cargoId: null,
            pacienteId,
            monto: centavosATexto(centavos),
            pagadoEn,
            medio: dto.medio,
            referencia,
            registradoPorId: actor.id,
          },
        });
        await this.auditar.registrar(
          tx,
          actor,
          m,
          'ABONO_REGISTRADO',
          'Pago',
          dto.id,
          { pacienteId, monto: centavosATexto(centavos), medio: dto.medio },
        );
        return {
          resultado: 'APLICADA' as const,
          avisos: [],
          ids: { pagos: [dto.id] },
        };
      },
    );
  }

  /** `GET /pacientes/:id/estado-cuenta` (auditado, una fila por petición). `motivos` y `retenido` solo para DOCTOR/ENCARGADA. */
  async estadoCuenta(
    actor: UsuarioAutenticado,
    pacienteId: string,
    meta: MetaAuditoria,
  ) {
    const { cargos, abonos, cuenta } = await this.prisma.$transaction(
      async (tx) => {
        await exigirPaciente(tx, actor.clinicaId, pacienteId);
        return this.instantanea(actor.clinicaId, pacienteId, tx);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
    const g = esGestor(actor.rol);
    await this.auditoria.registrar({
      clinicaId: actor.clinicaId,
      usuarioId: actor.id,
      accion: 'ESTADO_CUENTA_LEIDO',
      entidad: 'Paciente',
      entidadId: pacienteId,
      ...meta,
    });
    return {
      movimientos: armarMovimientos(
        cargos,
        abonos,
        cuenta.cubiertoPorAbono,
        g,
        { datosPago: true }, // solo el personal; el portal no recibe ids de pago ni de comprobante
      ),
      saldo: centavosATexto(cuenta.saldoCentavos),
      ...(g ? { retenido: centavosATexto(totalRetenido(cargos)) } : {}),
    };
  }

  /** `POST /pagos/:id/comprobante`: adjunta la imagen del comprobante de un pago de la clínica; al reemplazar se conserva el archivo anterior (evidencia) y la bitácora lo traza. */
  async adjuntarComprobante(
    actor: UsuarioAutenticado,
    pagoId: string,
    contenido: Buffer | undefined,
    meta: MetaAuditoria,
  ) {
    this.archivos.exigirHabilitado();
    const pago = await this.prisma.pago.findFirst({
      where: { id: pagoId, clinicaId: actor.clinicaId, borradoEn: null },
      select: {
        pacienteId: true,
        anuladoEn: true,
        comprobanteArchivoId: true,
      },
    });
    if (!pago) throw noEncontrado();
    if (pago.comprobanteArchivoId && !esGestor(actor.rol)) {
      throw accionNoPermitida();
    }
    if (pago.anuladoEn) {
      throw errorAgenda(
        409,
        'TRANSICION_INVALIDA',
        'El pago está anulado y no admite comprobante',
      );
    }
    const { archivo, resultado } = await this.archivos.subirImagen(
      {
        clinicaId: actor.clinicaId,
        proposito: 'COMPROBANTE',
        pacienteId: pago.pacienteId,
        usuarioId: actor.id,
        contenido,
      },
      meta,
      async (tx, a) => {
        await bloquearClinica(tx, actor.clinicaId);
        const actual = await tx.pago.findFirst({
          where: { id: pagoId, clinicaId: actor.clinicaId, borradoEn: null },
          select: { anuladoEn: true, comprobanteArchivoId: true },
        });
        if (!actual) throw noEncontrado();
        if (actual.anuladoEn) {
          throw errorAgenda(
            409,
            'TRANSICION_INVALIDA',
            'El pago está anulado y no admite comprobante',
          );
        }
        if (actual.comprobanteArchivoId && !esGestor(actor.rol)) {
          throw accionNoPermitida();
        }
        const p = await tx.pago.update({
          where: { id: pagoId, clinicaId: actor.clinicaId },
          data: { comprobanteArchivoId: a.id, version: { increment: 1 } },
        });
        await this.auditoria.registrar(
          {
            clinicaId: actor.clinicaId,
            usuarioId: actor.id,
            accion: 'PAGO_COMPROBANTE_ADJUNTADO',
            entidad: 'Pago',
            entidadId: pagoId,
            cambio: {
              archivoId: a.id,
              ...(actual.comprobanteArchivoId
                ? { archivoAnteriorId: actual.comprobanteArchivoId }
                : {}),
            },
            ...meta,
          },
          tx,
        );
        return p.version;
      },
    );
    return {
      pagoId,
      comprobanteArchivoId: archivo.id,
      version: resultado,
    };
  }
}
