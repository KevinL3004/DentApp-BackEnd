import { Controller, Get, Query } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { Rol } from '../../generated/prisma/enums';
import { PrismaService } from '../../prisma/prisma.service';
import { ACCIONES_AUDITORIA } from '../auditoria/acciones';
import type { UsuarioAutenticado } from '../auth/auth.tipos';
import { Roles, UsuarioActual } from '../auth/decoradores';
import { ConsultaAuditoriaDto } from './usuarios.dto';

/** AU-33: solo lectura y solo DOCTOR (S3). Siempre filtrada por la clínica del actor. */
@Controller('auditoria')
export class AuditoriaController {
  constructor(private readonly prisma: PrismaService) {}

  /** Lista cerrada de acciones (para el filtro de la bitácora). */
  @Roles(Rol.DOCTOR)
  @Get('acciones')
  acciones(): readonly string[] {
    return ACCIONES_AUDITORIA;
  }

  @Roles(Rol.DOCTOR)
  @Get()
  async listar(
    @UsuarioActual() actor: UsuarioAutenticado,
    @Query() q: ConsultaAuditoriaDto,
  ) {
    const where: Prisma.AuditoriaWhereInput = {
      clinicaId: actor.clinicaId,
      ...(q.usuarioId ? { usuarioId: q.usuarioId } : {}),
      ...(q.accion ? { accion: q.accion } : {}),
      ...(q.desde || q.hasta
        ? { creadoEn: { gte: q.desde, lte: q.hasta } }
        : {}),
    };
    const [filas, total] = await Promise.all([
      this.prisma.auditoria.findMany({
        where,
        orderBy: [{ creadoEn: 'desc' }, { id: 'desc' }],
        skip: (q.pagina - 1) * q.tamano,
        take: q.tamano,
      }),
      this.prisma.auditoria.count({ where }),
    ]);
    const ids = [
      ...new Set(
        filas.map((f) => f.usuarioId).filter((id): id is string => !!id),
      ),
    ];
    const usuarios = await this.prisma.usuario.findMany({
      where: { id: { in: ids }, clinicaId: actor.clinicaId },
      select: { id: true, nombre: true },
    });
    const nombres = new Map(usuarios.map((u) => [u.id, u.nombre]));
    return {
      items: filas.map((f) => ({
        id: f.id,
        creadoEn: f.creadoEn,
        usuarioId: f.usuarioId,
        usuarioNombre: f.usuarioId ? (nombres.get(f.usuarioId) ?? null) : null,
        accion: f.accion,
        entidad: f.entidad,
        entidadId: f.entidadId,
        cambio: f.cambio,
        ip: f.ip,
        cliente: f.cliente,
      })),
      total,
    };
  }
}
