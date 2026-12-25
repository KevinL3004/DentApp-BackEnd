import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { noEncontrado } from '../agenda/errores';
import type { MetaComando } from '../agenda/comando';
import { ArchivosService } from '../archivos/archivos.service';
import type { UsuarioAutenticado } from '../auth/auth.tipos';
import { PlanesService } from '../plan-tratamiento/planes.service';
import { generarPdfPlan } from './plan-pdf';

@Injectable()
export class ReportesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly planes: PlanesService,
    private readonly archivos: ArchivosService,
  ) {}

  /** Imagen opcional (logo o firma) de ESTA clínica; si no existe o el almacén no está, el PDF sale sin ella. */
  private async imagen(
    actor: UsuarioAutenticado,
    id: string | null,
    meta: MetaComando,
  ): Promise<Buffer | undefined> {
    if (!id) return undefined;
    try {
      const r = await this.archivos.abrirContenido(
        actor.clinicaId,
        id,
        { usuarioId: actor.id },
        {
          ip: meta.ip ?? null,
          userAgent: meta.userAgent ?? null,
          cliente: meta.cliente,
        },
      );
      return r.cuerpo;
    } catch {
      return undefined;
    }
  }

  /** PDF del plan (PT-17/18). Audita la lectura como `PLAN_LEIDO` (vía PDF); nada se guarda en disco. */
  async planPdf(
    actor: UsuarioAutenticado,
    planId: string,
    meta: MetaComando,
  ): Promise<Buffer> {
    const plan = await this.planes.leer(actor, planId, meta, 'PDF');
    const [clinica, paciente, emisor] = await Promise.all([
      this.prisma.clinica.findUniqueOrThrow({
        where: { id: actor.clinicaId },
        select: {
          nombre: true,
          direccion: true,
          telefono: true,
          zonaHoraria: true,
          logoArchivoId: true,
        },
      }),
      this.prisma.paciente.findFirst({
        where: { id: plan.pacienteId, clinicaId: actor.clinicaId },
        select: { nombres: true, apellidos: true },
      }),
      this.prisma.usuario.findFirst({
        where: { id: actor.id, clinicaId: actor.clinicaId },
        select: { nombre: true, firmaArchivoId: true },
      }),
    ]);
    if (!paciente || !emisor) throw noEncontrado();
    const [logo, firma] = await Promise.all([
      this.imagen(actor, clinica.logoArchivoId, meta),
      this.imagen(actor, emisor.firmaArchivoId, meta),
    ]);
    const emitidoEn = new Intl.DateTimeFormat('es-GT', {
      timeZone: clinica.zonaHoraria,
      dateStyle: 'long',
    }).format(new Date());
    return generarPdfPlan({
      clinica,
      logo,
      firma,
      paciente: `${paciente.nombres} ${paciente.apellidos}`,
      emisor: emisor.nombre,
      emitidoEn,
      plan,
    });
  }
}
