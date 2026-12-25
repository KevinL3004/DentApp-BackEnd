import { Injectable } from '@nestjs/common';
import { dpiParcial } from '../../../common/cripto-datos';
import { centavosATexto } from '../../../common/dinero';
import { errorApi } from '../../../common/error-api';
import { PrismaService } from '../../../prisma/prisma.service';
import { ArchivosService } from '../../archivos/archivos.service';
import { AuditoriaService } from '../../auditoria/auditoria.service';
import type { AccionAuditoria } from '../../auditoria/acciones';
import type { CuentaAutenticada } from '../../auth/auth.tipos';
import { HistoriaClinicaService } from '../../historia-clinica/historia-clinica.service';
import { NotasService } from '../../historia-clinica/notas.service';
import { armarMovimientos } from '../../pagos/estado-cuenta';
import { PlanesService } from '../../plan-tratamiento/planes.service';
import type { PlanDto } from '../../plan-tratamiento/plan-mapeo';
import { CuentaService as CuentaPagosService } from '../../pagos/cuenta.service';
import type { MetaPortal } from '../citas/citas-portal.service';
import {
  ContextoPortal,
  ContextoPortalService,
} from '../contexto-portal.service';

/** Bloques de la historia que el paciente puede ver (PP-31); el resto del formulario nunca sale. */
const BLOQUES_HISTORIA = [
  'antecedentesMedicos',
  'alergias',
  'medicamentos',
] as const;

const noEncontrado = () => errorApi(404, 'NO_ENCONTRADO', 'No encontrado');

/**
 * Lecturas del paciente (HU-PP-6/7). Todo pasa por `contextoPortal` (enlace de la sesión, 404 uniforme)
 * y se audita con `cuentaPacienteId`; nunca se registra texto clínico en la bitácora.
 */
@Injectable()
export class LecturasPortalService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly contexto: ContextoPortalService,
    private readonly auditoria: AuditoriaService,
    private readonly historia: HistoriaClinicaService,
    private readonly notas: NotasService,
    private readonly cuentaPagos: CuentaPagosService,
    private readonly archivos: ArchivosService,
    private readonly planes: PlanesService,
  ) {}

  private async auditar(
    c: ContextoPortal,
    cuenta: CuentaAutenticada,
    accion: AccionAuditoria,
    entidad: string,
    entidadId: string,
    meta: MetaPortal,
  ) {
    await this.auditoria.registrar({
      clinicaId: c.clinicaId,
      cuentaPacienteId: cuenta.id,
      accion,
      entidad,
      entidadId,
      ...meta,
    });
  }

  async perfil(cuenta: CuentaAutenticada, enlaceId: string, meta: MetaPortal) {
    const c = await this.contexto.contextoPortal(cuenta, enlaceId);
    const p = await this.prisma.paciente.findFirst({
      where: { id: c.pacienteId, clinicaId: c.clinicaId, borradoEn: null },
      select: {
        id: true,
        nombres: true,
        apellidos: true,
        telefono: true,
        correo: true,
        fechaNacimiento: true,
        ocupacion: true,
        estadoCivil: true,
        municipioCodigo: true,
        dpiFinal: true,
        fotoArchivoId: true,
      },
    });
    if (!p) throw noEncontrado();
    await this.auditar(
      c,
      cuenta,
      'PACIENTE_PERFIL_LEIDO',
      'Paciente',
      p.id,
      meta,
    );
    return {
      id: p.id,
      nombres: p.nombres,
      apellidos: p.apellidos,
      telefono: p.telefono,
      correo: p.correo,
      fechaNacimiento: p.fechaNacimiento
        ? p.fechaNacimiento.toISOString().slice(0, 10)
        : null,
      ocupacion: p.ocupacion,
      estadoCivil: p.estadoCivil,
      municipioCodigo: p.municipioCodigo,
      dpiParcial: dpiParcial(p.dpiFinal),
      fotoArchivoId: p.fotoArchivoId,
      relacion: c.relacion,
    };
  }

  async historiaClinica(
    cuenta: CuentaAutenticada,
    enlaceId: string,
    meta: MetaPortal,
  ) {
    const c = await this.contexto.contextoPortal(cuenta, enlaceId);
    const h = await this.prisma.historiaClinica.findFirst({
      where: {
        pacienteId: c.pacienteId,
        clinicaId: c.clinicaId,
        borradoEn: null,
      },
      select: { datos: true, actualizadoEn: true },
    });
    const alertas = await this.historia.alertasVisiblesParaPortal(
      c.clinicaId,
      c.pacienteId,
    );
    const datos = (h?.datos ?? {}) as Record<string, unknown>;
    const bloques: Record<string, unknown> = {};
    for (const k of BLOQUES_HISTORIA)
      if (datos[k] !== undefined) bloques[k] = datos[k];
    await this.auditar(
      c,
      cuenta,
      'HISTORIA_LEIDA',
      'Paciente',
      c.pacienteId,
      meta,
    );
    return {
      existe: !!h,
      ...bloques,
      alertas,
      actualizadoEn: h ? h.actualizadoEn.toISOString() : null,
    };
  }

  async notasCompartidas(
    cuenta: CuentaAutenticada,
    enlaceId: string,
    cursor: string | undefined,
    meta: MetaPortal,
  ) {
    const c = await this.contexto.contextoPortal(cuenta, enlaceId);
    const r = await this.notas.notasCompartidasParaPortal(
      c.clinicaId,
      c.pacienteId,
      cursor,
    );
    await this.auditar(
      c,
      cuenta,
      'NOTAS_LEIDAS',
      'Paciente',
      c.pacienteId,
      meta,
    );
    return r;
  }

  async estadoCuenta(
    cuenta: CuentaAutenticada,
    enlaceId: string,
    meta: MetaPortal,
  ) {
    const c = await this.contexto.contextoPortal(cuenta, enlaceId);
    const {
      cargos,
      abonos,
      cuenta: calculo,
    } = await this.cuentaPagos.instantanea(c.clinicaId, c.pacienteId);
    await this.auditar(
      c,
      cuenta,
      'ESTADO_CUENTA_LEIDO',
      'Paciente',
      c.pacienteId,
      meta,
    );
    return {
      movimientos: armarMovimientos(
        cargos,
        abonos,
        calculo.cubiertoPorAbono,
        false,
      ),
      saldo: centavosATexto(calculo.saldoCentavos),
    };
  }

  /**
   * URL prefirmada (5 min) de un archivo del propio paciente: su foto o un comprobante subido por
   * esta cuenta. Cualquier otro id (otro paciente, otra clínica, radiografías…) es 404 uniforme.
   */
  async urlArchivo(
    cuenta: CuentaAutenticada,
    enlaceId: string,
    archivoId: string,
    meta: MetaPortal,
  ) {
    const c = await this.contexto.contextoPortal(cuenta, enlaceId);
    return this.archivos.emitirUrl(
      c.clinicaId,
      archivoId,
      { cuentaId: cuenta.id },
      meta,
      {
        pacienteId: c.pacienteId,
        OR: [
          { proposito: 'COMPROBANTE', subidoPorCuentaId: cuenta.id },
          { proposito: 'FOTO_PACIENTE' },
        ],
      },
    );
  }

  /** Lista blanca del plan para el paciente: sin motivos de precio/rechazo/quitada, ids internos ni medio de aceptación (§6.5, M6). */
  private planPortal(p: PlanDto) {
    return {
      id: p.id,
      estado: p.estado,
      doctorTratante: { nombre: p.doctorTratante.nombre },
      creadoEn: p.creadoEn,
      aceptadoEn: p.aceptadoEn,
      venceEn: p.venceEn,
      lineas: p.lineas
        .filter((l) => l.estado !== 'QUITADA')
        .map((l) => ({
          id: l.id,
          nombre: l.nombre,
          piezas: l.piezas,
          fechaProgramada: l.fechaProgramada,
          precio: l.precio,
          descuento: l.descuento,
          montoCobrar: l.montoCobrar,
          estado: l.estado,
          realizadaEn: l.realizadaEn,
          orden: l.orden,
        })),
      totales: p.totales,
    };
  }

  async listarPlanes(
    cuenta: CuentaAutenticada,
    enlaceId: string,
    meta: MetaPortal,
  ) {
    const c = await this.contexto.contextoPortal(cuenta, enlaceId);
    const planes = await this.planes.cargarPlanes(this.prisma, c.clinicaId, {
      pacienteId: c.pacienteId,
    });
    await this.auditoria.registrar({
      clinicaId: c.clinicaId,
      cuentaPacienteId: cuenta.id,
      accion: 'PLAN_LEIDO',
      entidad: 'Paciente',
      entidadId: c.pacienteId,
      cambio: { via: 'LISTA' },
      ...meta,
    });
    return planes.map((p) => this.planPortal(p));
  }

  async leerPlan(
    cuenta: CuentaAutenticada,
    enlaceId: string,
    planId: string,
    meta: MetaPortal,
  ) {
    const c = await this.contexto.contextoPortal(cuenta, enlaceId);
    // El plan debe ser del paciente del enlace: otro paciente de la misma clínica es 404 uniforme.
    const [plan] = await this.planes.cargarPlanes(this.prisma, c.clinicaId, {
      id: planId,
      pacienteId: c.pacienteId,
    });
    if (!plan) throw noEncontrado();
    await this.auditoria.registrar({
      clinicaId: c.clinicaId,
      cuentaPacienteId: cuenta.id,
      accion: 'PLAN_LEIDO',
      entidad: 'PlanTratamiento',
      entidadId: planId,
      cambio: { via: 'API' },
      ...meta,
    });
    return this.planPortal(plan);
  }
}
