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
import { idInvalido, noEncontrado, errorAgenda } from '../agenda/errores';
import { datosDe } from '../agenda/meta';
import { esGestor } from '../agenda/permisos';
import { exigirPaciente } from '../agenda/referencias';
import { ArchivosService } from '../archivos/archivos.service';
import type { MetaAuditoria } from '../archivos/archivos.service';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { armarMovimientos } from './estado-cuenta';
import { RegistrarPagoDto } from './pagos.dto';
import {
  calcularCuenta,
  ResumenCuenta,
  saldoPaciente,
  totalRetenido,
} from './saldo';
import { exigirReferenciaLibre, validarDatosPago } from './validar-pago';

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

  private async cargarCuenta(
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

  /** Saldo (positivo = debe), crédito libre y reparto FIFO del crédito. Fuente única para ficha, plan y estado de cuenta. */
  async resumen(
    clinicaId: string,
    pacienteId: string,
    tx?: Tx,
  ): Promise<ResumenCuentaPaciente> {
    const { cargos, abonos } = await this.cargarCuenta(
      tx ?? this.prisma,
      clinicaId,
      pacienteId,
    );
    return calcularCuenta(cargos, abonos);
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
          this.config.getOrThrow<number>('PAGO_MONTO_MAXIMO') * 100,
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
    await exigirPaciente(this.prisma, actor.clinicaId, pacienteId);
    const { cargos, abonos } = await this.cargarCuenta(
      this.prisma,
      actor.clinicaId,
      pacienteId,
    );
    const r: ResumenCuenta = calcularCuenta(cargos, abonos);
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
      movimientos: armarMovimientos(cargos, abonos, r.cubiertoPorAbono, g),
      saldo: centavosATexto(saldoPaciente(cargos, abonos)),
      ...(g ? { retenido: centavosATexto(totalRetenido(cargos)) } : {}),
    };
  }

  /** `POST /pagos/:id/comprobante`: adjunta (o reemplaza) la imagen del comprobante de un pago de la clínica. */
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
        comprobante: { select: { claveObjeto: true } },
      },
    });
    if (!pago) throw noEncontrado();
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
        const p = await tx.pago.update({
          where: { id: pagoId, clinicaId: actor.clinicaId },
          data: { comprobanteArchivoId: a.id, version: { increment: 1 } },
        });
        if (actual.comprobanteArchivoId) {
          await tx.archivo.update({
            where: { id: actual.comprobanteArchivoId },
            data: { borradoEn: new Date() },
          });
        }
        await this.auditoria.registrar(
          {
            clinicaId: actor.clinicaId,
            usuarioId: actor.id,
            accion: 'ARCHIVO_SUBIDO',
            entidad: 'Pago',
            entidadId: pagoId,
            cambio: { archivoId: a.id, proposito: 'COMPROBANTE' },
            ...meta,
          },
          tx,
        );
        return p.version;
      },
    );
    if (pago.comprobante)
      await this.archivos.borrarObjeto(pago.comprobante.claveObjeto);
    return {
      pagoId,
      comprobanteArchivoId: archivo.id,
      version: resultado,
    };
  }
}
