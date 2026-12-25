import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '../../../generated/prisma/client';
import { bloquearClinica } from '../../../common/bloquear-clinica';
import { centavosATexto, decimalATexto } from '../../../common/dinero';
import { uuidv5 } from '../../../common/uuid';
import { PrismaService } from '../../../prisma/prisma.service';
import {
  ComandosService,
  conReintento,
  MetaComando,
  SalidaComando,
} from '../../agenda/comando';
import {
  errorAgenda,
  noEncontrado,
  versionDesactualizada,
} from '../../agenda/errores';
import { AuditarAgenda } from '../../agenda/auditar';
import { datosDe } from '../../agenda/meta';
import { esGestor } from '../../agenda/permisos';
import { AuditoriaService } from '../../auditoria/auditoria.service';
import type { UsuarioAutenticado } from '../../auth/auth.tipos';
import { saldoCargo } from '../../pagos/saldo';
import {
  exigirReferenciaLibre,
  maximoPagoCentavos,
  validarDatosPago,
} from '../../pagos/validar-pago';
import { notificarCitaAlPaciente } from '../citas/notificar-cita';
import {
  RechazarComprobanteDto,
  ValidarComprobanteDto,
} from './comprobantes.dto';
import type { EstadoComprobante } from '../../../generated/prisma/enums';

const yaResuelto = () =>
  errorAgenda(
    409,
    'TRANSICION_INVALIDA',
    'El comprobante ya fue revisado o la cita no lo admite',
  );

/** Bandeja «Pagos por validar» (PP-25..27): el personal valida o rechaza comprobantes del portal. */
@Injectable()
export class ComprobantesAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly comandos: ComandosService,
    private readonly auditar: AuditarAgenda,
    private readonly auditoria: AuditoriaService,
    private readonly config: ConfigService,
  ) {}

  /** `GET /admin-portal/comprobantes?estado=` (defecto PENDIENTE), los más antiguos primero. */
  async listar(
    actor: UsuarioAutenticado,
    estado: EstadoComprobante = 'PENDIENTE',
  ) {
    const filas = await this.prisma.comprobantePortal.findMany({
      where: { clinicaId: actor.clinicaId, estado, borradoEn: null },
      orderBy: [{ creadoEn: 'asc' }, { id: 'asc' }],
      take: 200,
      include: {
        cita: { select: { id: true, inicio: true, doctorId: true } },
        paciente: { select: { id: true, nombres: true, apellidos: true } },
      },
    });
    return filas.map((f) => ({
      id: f.id,
      version: f.version,
      estado: f.estado,
      cita: {
        id: f.cita.id,
        inicio: f.cita.inicio.toISOString(),
        doctorId: f.cita.doctorId,
      },
      paciente: {
        id: f.paciente.id,
        nombres: f.paciente.nombres,
        apellidos: f.paciente.apellidos,
      },
      monto: decimalATexto(f.monto),
      pagadoEn: f.pagadoEn.toISOString(),
      medio: f.medio,
      referencia: f.referencia,
      archivoId: f.archivoId,
      rechazoMotivo: f.rechazoMotivo,
      creadoEn: f.creadoEn.toISOString(),
    }));
  }

  /**
   * `POST .../validar`: registra el pago contra la reserva (con el comprobante adjunto), marca el
   * comprobante VALIDADO y confirma la cita (SOLICITADA → CONFIRMADA) avisando al paciente.
   */
  validar(
    actor: UsuarioAutenticado,
    id: string,
    dto: ValidarComprobanteDto,
    meta: MetaComando,
  ) {
    const m = { ...meta, opId: dto.opId };
    return this.comandos.ejecutar(
      {
        actor,
        meta,
        tipo: 'COMPROBANTE_VALIDAR',
        opId: dto.opId,
        entidadId: id,
        versionEsperada: dto.versionEsperada,
        datos: datosDe(dto),
      },
      async (tx): Promise<SalidaComando> => {
        const comp = await this.cargarPendiente(
          tx,
          actor.clinicaId,
          id,
          dto.versionEsperada,
        );
        const cita = await tx.cita.findFirst({
          where: {
            id: comp.citaId,
            clinicaId: actor.clinicaId,
            borradoEn: null,
          },
        });
        // Una cita ya resuelta (cancelada, atendida…) no se confirma ni se cobra por este comprobante.
        if (!cita || !['SOLICITADA', 'CONFIRMADA'].includes(cita.estado)) {
          throw yaResuelto();
        }
        const cargo = await tx.cargo.findFirst({
          where: {
            id: comp.cargoId,
            clinicaId: actor.clinicaId,
            borradoEn: null,
          },
          include: { pagos: { where: { borradoEn: null } } },
        });
        if (
          !cargo ||
          (cargo.estado !== 'PENDIENTE' && cargo.estado !== 'PAGADO')
        ) {
          throw errorAgenda(
            409,
            'CARGO_NO_EDITABLE',
            'El cobro ya no admite pagos',
          );
        }
        const { centavos, pagadoEn, referencia } = validarDatosPago(
          dto,
          maximoPagoCentavos(this.config),
        );
        const saldo = saldoCargo(cargo.monto, cargo.pagos);
        if (centavos > saldo && !esGestor(actor.rol)) {
          throw errorAgenda(
            422,
            'MONTO_EXCEDE_SALDO',
            'El monto excede el saldo del cobro',
          );
        }
        await exigirReferenciaLibre(tx, actor.clinicaId, dto.medio, referencia);
        const pagoId = uuidv5(dto.opId, 'pago');
        await tx.pago.create({
          data: {
            id: pagoId,
            clinicaId: actor.clinicaId,
            cargoId: cargo.id,
            pacienteId: cargo.pacienteId,
            monto: centavosATexto(centavos),
            pagadoEn,
            medio: dto.medio,
            referencia,
            comprobanteArchivoId: comp.archivoId,
            registradoPorId: actor.id,
          },
        });
        await tx.cargo.update({
          where: { id: cargo.id, clinicaId: actor.clinicaId },
          data: {
            estado:
              cargo.estado === 'PENDIENTE' && saldo - centavos <= 0
                ? 'PAGADO'
                : cargo.estado,
            version: { increment: 1 },
          },
        });
        const ahora = new Date();
        await tx.comprobantePortal.update({
          where: { id, clinicaId: actor.clinicaId },
          data: {
            estado: 'VALIDADO',
            pagoId,
            revisadoPorId: actor.id,
            revisadoEn: ahora,
            version: { increment: 1 },
          },
        });
        const confirma = cita.estado === 'SOLICITADA';
        if (confirma) {
          await tx.cita.update({
            where: { id: cita.id, clinicaId: actor.clinicaId },
            data: {
              estado: 'CONFIRMADA',
              estadoCambiadoEn: ahora,
              estadoCambiadoPorId: actor.id,
              version: { increment: 1 },
            },
          });
          await notificarCitaAlPaciente(tx, {
            clinicaId: actor.clinicaId,
            pacienteId: cita.pacienteId,
            citaId: cita.id,
            tipo: 'CITA_CONFIRMADA',
            version: cita.version + 1,
          });
        }
        await this.auditar.registrar(
          tx,
          actor,
          m,
          'PORTAL_COMPROBANTE_VALIDADO',
          'ComprobantePortal',
          id,
          { citaId: cita.id, pagoId, monto: centavosATexto(centavos) },
        );
        await this.auditar.registrar(
          tx,
          actor,
          m,
          'PAGO_REGISTRADO',
          'Pago',
          pagoId,
          {
            cargoId: cargo.id,
            monto: centavosATexto(centavos),
            medio: dto.medio,
          },
        );
        if (confirma) {
          await this.auditar.registrar(
            tx,
            actor,
            m,
            'CITA_CONFIRMADA',
            'Cita',
            cita.id,
            { via: 'COMPROBANTE' },
          );
        }
        return {
          resultado: 'APLICADA',
          avisos: [],
          ids: { citas: [cita.id], cargos: [cargo.id], pagos: [pagoId] },
        };
      },
    );
  }

  /** `POST .../rechazar`: la cita sigue SOLICITADA y el paciente puede subir otro comprobante (PP-27). */
  rechazar(
    actor: UsuarioAutenticado,
    id: string,
    dto: RechazarComprobanteDto,
    meta: Pick<MetaComando, 'ip' | 'userAgent' | 'cliente'>,
  ) {
    return conReintento(() =>
      this.prisma.$transaction(
        async (tx) => {
          await bloquearClinica(tx, actor.clinicaId);
          const comp = await this.cargarPendiente(
            tx,
            actor.clinicaId,
            id,
            dto.versionEsperada,
          );
          const ahora = new Date();
          const actualizado = await tx.comprobantePortal.update({
            where: { id, clinicaId: actor.clinicaId },
            data: {
              estado: 'RECHAZADO',
              rechazoMotivo: dto.motivo,
              revisadoPorId: actor.id,
              revisadoEn: ahora,
              version: { increment: 1 },
            },
          });
          await tx.notificacionPaciente.createMany({
            data: await this.destinatarios(tx, actor.clinicaId, comp, id),
            skipDuplicates: true,
          });
          await this.auditoria.registrar(
            {
              clinicaId: actor.clinicaId,
              usuarioId: actor.id,
              accion: 'PORTAL_COMPROBANTE_RECHAZADO',
              entidad: 'ComprobantePortal',
              entidadId: id,
              cambio: { citaId: comp.citaId, motivo: dto.motivo },
              ip: meta.ip,
              userAgent: meta.userAgent,
              cliente: meta.cliente,
            },
            tx,
          );
          return {
            id: actualizado.id,
            version: actualizado.version,
            estado: actualizado.estado,
            rechazoMotivo: actualizado.rechazoMotivo,
            citaId: actualizado.citaId,
          };
        },
        { maxWait: 5000, timeout: 20000 },
      ),
    );
  }

  private async destinatarios(
    tx: Prisma.TransactionClient,
    clinicaId: string,
    comp: { pacienteId: string; citaId: string },
    comprobanteId: string,
  ) {
    const enlaces = await tx.enlacePortal.findMany({
      where: {
        clinicaId,
        pacienteId: comp.pacienteId,
        revocadoEn: null,
        borradoEn: null,
      },
      select: { id: true, cuentaPacienteId: true },
    });
    return enlaces.map((e) => ({
      cuentaPacienteId: e.cuentaPacienteId,
      clinicaId,
      enlaceId: e.id,
      citaId: comp.citaId,
      tipo: 'COMPROBANTE_RECHAZADO' as const,
      claveDedupe: `COMPROBANTE_RECHAZADO:${comprobanteId}:${e.id}`.slice(
        0,
        120,
      ),
    }));
  }

  private async cargarPendiente(
    tx: Prisma.TransactionClient,
    clinicaId: string,
    id: string,
    versionEsperada: number,
  ) {
    const comp = await tx.comprobantePortal.findFirst({
      where: { id, clinicaId, borradoEn: null },
    });
    if (!comp) throw noEncontrado();
    if (comp.version !== versionEsperada) {
      throw versionDesactualizada({ version: comp.version });
    }
    if (comp.estado !== 'PENDIENTE') throw yaResuelto();
    return comp;
  }
}
