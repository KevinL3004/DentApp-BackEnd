import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import {
  bloquearClinica,
  nombreRestriccion,
} from '../../../common/bloquear-clinica';
import { LimiteUsuarioService } from '../../../common/limite-usuario.service';
import { centavosATexto } from '../../../common/dinero';
import { PrismaService } from '../../../prisma/prisma.service';
import { errorAgenda, noEncontrado } from '../../agenda/errores';
import { ArchivosService } from '../../archivos/archivos.service';
import { AuditoriaService } from '../../auditoria/auditoria.service';
import type { CuentaAutenticada } from '../../auth/auth.tipos';
import { maximoPagoCentavos, validarDatosPago } from '../../pagos/validar-pago';
import type { MetaPortal } from '../citas/citas-portal.service';
import { ContextoPortalService } from '../contexto-portal.service';
import { SubirComprobanteDto } from './comprobantes.dto';

const enRevision = () =>
  errorAgenda(
    409,
    'COMPROBANTE_EN_REVISION',
    'Ya tienes un comprobante en revisión para esta cita',
  );
const noAdmite = () =>
  errorAgenda(
    409,
    'CITA_NO_ADMITE_COMPROBANTE',
    'Esta cita no admite un comprobante',
  );
/** Tope de comprobantes RECHAZADOS por cita: a partir de ahí el paciente debe hablar con la clínica. */
export const MAX_RECHAZADOS_POR_CITA = 5;
const rechazosAgotados = () =>
  errorAgenda(
    409,
    'COMPROBANTE_RECHAZOS_AGOTADOS',
    'Esta cita ya no admite más comprobantes: comunícate con la clínica',
  );

/** `POST /portal/enlaces/:e/citas/:id/comprobantes` (PP-23): el paciente sube el comprobante de su reserva. */
@Injectable()
export class ComprobantesPortalService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly contexto: ContextoPortalService,
    private readonly archivos: ArchivosService,
    private readonly auditoria: AuditoriaService,
    private readonly limite: LimiteUsuarioService,
    private readonly config: ConfigService,
  ) {}

  /**
   * Cita SOLICITADA del paciente del enlace, su reserva/anticipo PENDIENTE, sin comprobante en revisión y
   * con menos de `MAX_RECHAZADOS_POR_CITA` rechazados; si no, 404 o 409.
   */
  private async cargarObjetivo(
    db: Pick<PrismaService, 'cita' | 'cargo' | 'comprobantePortal'>,
    clinicaId: string,
    pacienteId: string,
    citaId: string,
  ) {
    const cita = await db.cita.findFirst({
      where: { id: citaId, clinicaId, pacienteId, borradoEn: null },
      select: { id: true, estado: true },
    });
    if (!cita) throw noEncontrado();
    if (cita.estado !== 'SOLICITADA') throw noAdmite();
    const cargo = await db.cargo.findFirst({
      where: {
        clinicaId,
        pacienteId,
        citaId,
        tipo: { in: ['ANTICIPO', 'RESERVA'] },
        estado: 'PENDIENTE',
        aplicadoComoAbonoEn: null,
        borradoEn: null,
      },
      select: { id: true },
    });
    if (!cargo) throw noAdmite();
    const pendiente = await db.comprobantePortal.findFirst({
      where: { citaId, clinicaId, estado: 'PENDIENTE', borradoEn: null },
      select: { id: true },
    });
    if (pendiente) throw enRevision();
    const rechazados = await db.comprobantePortal.count({
      where: { citaId, clinicaId, estado: 'RECHAZADO', borradoEn: null },
    });
    if (rechazados >= MAX_RECHAZADOS_POR_CITA) throw rechazosAgotados();
    return { cargoId: cargo.id };
  }

  async subir(
    cuenta: CuentaAutenticada,
    enlaceId: string,
    citaId: string,
    dto: SubirComprobanteDto,
    contenido: Buffer | undefined,
    meta: MetaPortal,
  ) {
    const c = await this.contexto.contextoPortal(cuenta, enlaceId);
    // 10 comprobantes por hora y cuenta (§2.5), tras validar el enlace.
    this.limite.consumir('portal-comprobantes', cuenta.id, 1, 10, 3_600_000);
    this.archivos.exigirHabilitado();
    await this.cargarObjetivo(this.prisma, c.clinicaId, c.pacienteId, citaId);
    const { centavos, pagadoEn, referencia } = validarDatosPago(
      dto,
      maximoPagoCentavos(this.config),
    );
    try {
      const { resultado } = await this.archivos.subirImagen(
        {
          clinicaId: c.clinicaId,
          proposito: 'COMPROBANTE',
          pacienteId: c.pacienteId,
          cuentaId: cuenta.id,
          contenido,
        },
        meta,
        async (tx, archivo) => {
          await bloquearClinica(tx, c.clinicaId);
          // Se repite bajo el candado: entre la lectura y aquí el personal pudo resolver la cita.
          const { cargoId } = await this.cargarObjetivo(
            tx,
            c.clinicaId,
            c.pacienteId,
            citaId,
          );
          const id = randomUUID();
          await tx.comprobantePortal.create({
            data: {
              id,
              clinicaId: c.clinicaId,
              pacienteId: c.pacienteId,
              citaId,
              cargoId,
              archivoId: archivo.id,
              cuentaPacienteId: cuenta.id,
              monto: centavosATexto(centavos),
              pagadoEn,
              medio: dto.medio,
              referencia: referencia!,
            },
          });
          await tx.notificacionPaciente.createMany({
            data: [
              {
                cuentaPacienteId: cuenta.id,
                clinicaId: c.clinicaId,
                enlaceId: c.enlaceId,
                citaId,
                tipo: 'COMPROBANTE_RECIBIDO',
                claveDedupe: `COMPROBANTE_RECIBIDO:${id}`,
              },
            ],
            skipDuplicates: true,
          });
          await this.auditoria.registrar(
            {
              clinicaId: c.clinicaId,
              cuentaPacienteId: cuenta.id,
              accion: 'PORTAL_COMPROBANTE_SUBIDO',
              entidad: 'ComprobantePortal',
              entidadId: id,
              // Solo ids y monto: ni referencia ni datos del paciente.
              cambio: {
                citaId,
                cargoId,
                archivoId: archivo.id,
                monto: centavosATexto(centavos),
                medio: dto.medio,
              },
              ...meta,
            },
            tx,
          );
          return id;
        },
      );
      return {
        id: resultado,
        citaId,
        estado: 'PENDIENTE' as const,
        estadoPortal: 'APARTADA_EN_REVISION' as const,
      };
    } catch (e) {
      // Dos subidas a la vez: la base solo admite un comprobante PENDIENTE por cita.
      if (nombreRestriccion(e).includes('comprobante_pendiente_por_cita')) {
        throw enRevision();
      }
      throw e;
    }
  }
}
