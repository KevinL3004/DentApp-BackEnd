import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '../../generated/prisma/client';
import type { CatalogoTratamiento } from '../../generated/prisma/client';
import { codigoPg, nombreRestriccion } from '../../common/bloquear-clinica';
import {
  decimalATexto,
  montoACentavos,
  centavosATexto,
} from '../../common/dinero';
import { escaparLike } from '../../common/texto';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditarAgenda } from '../agenda/auditar';
import type { MetaComando } from '../agenda/comando';
import {
  errorAgenda,
  noEncontrado,
  versionDesactualizada,
} from '../agenda/errores';
import type { UsuarioAutenticado } from '../auth/auth.tipos';
import type {
  CrearTratamientoDto,
  EditarTratamientoDto,
  ListarTratamientosDto,
} from './plan.dto';

export const tratamientoDto = (t: CatalogoTratamiento) => ({
  id: t.id,
  nombre: t.nombre,
  precioSugerido: decimalATexto(t.precioSugerido),
  activo: t.activo,
  version: t.version,
  creadoEn: t.creadoEn.toISOString(),
  actualizadoEn: t.actualizadoEn.toISOString(),
});

const duplicado = () =>
  errorAgenda(
    409,
    'NOMBRE_DUPLICADO',
    'Ya existe un tratamiento con ese nombre',
  );

/** Catálogo de tratamientos (PT-01). Nunca se borra: se desactiva. */
@Injectable()
export class TratamientosService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditar: AuditarAgenda,
    private readonly config: ConfigService,
  ) {}

  /** PT-01: precio ≥ 0 con 2 decimales y sin pasar el tope de un cargo de tratamiento no se valida aquí (lo valida realizar). */
  private precio(texto: string): string {
    return centavosATexto(
      montoACentavos(
        texto,
        this.config.getOrThrow<number>('CARGO_TRATAMIENTO_MAXIMO') * 100,
      ),
    );
  }

  async listar(actor: UsuarioAutenticado, q: ListarTratamientosDto) {
    const filas = await this.prisma.catalogoTratamiento.findMany({
      where: {
        clinicaId: actor.clinicaId,
        borradoEn: null,
        ...(q.activo !== undefined ? { activo: q.activo } : {}),
        ...(q.q
          ? { nombre: { contains: escaparLike(q.q), mode: 'insensitive' } }
          : {}),
      },
      orderBy: { nombre: 'asc' },
      take: 500,
    });
    return filas.map(tratamientoDto);
  }

  async crear(
    actor: UsuarioAutenticado,
    dto: CrearTratamientoDto,
    meta: MetaComando,
  ) {
    const precio = this.precio(dto.precioSugerido);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const t = await tx.catalogoTratamiento.create({
          data: {
            clinicaId: actor.clinicaId,
            nombre: dto.nombre,
            precioSugerido: precio,
            activo: dto.activo ?? true,
          },
        });
        await this.auditar.registrar(
          tx,
          actor,
          meta,
          'TRATAMIENTO_CREADO',
          'CatalogoTratamiento',
          t.id,
          { precioSugerido: precio, activo: t.activo },
        );
        return tratamientoDto(t);
      });
    } catch (e) {
      throw this.traducir(e);
    }
  }

  async editar(
    actor: UsuarioAutenticado,
    id: string,
    dto: EditarTratamientoDto,
    meta: MetaComando,
  ) {
    const datos: Prisma.CatalogoTratamientoUpdateManyMutationInput = {};
    if (dto.nombre !== undefined) datos.nombre = dto.nombre;
    if (dto.precioSugerido !== undefined)
      datos.precioSugerido = this.precio(dto.precioSugerido);
    if (dto.activo !== undefined) datos.activo = dto.activo;
    try {
      return await this.prisma.$transaction(async (tx) => {
        const actual = await tx.catalogoTratamiento.findFirst({
          where: { id, clinicaId: actor.clinicaId, borradoEn: null },
        });
        if (!actual) throw noEncontrado();
        if (actual.version !== dto.versionEsperada) {
          throw versionDesactualizada(tratamientoDto(actual));
        }
        const r = await tx.catalogoTratamiento.updateMany({
          where: { id, clinicaId: actor.clinicaId, version: actual.version },
          data: { ...datos, version: { increment: 1 } },
        });
        if (r.count === 0) throw versionDesactualizada(tratamientoDto(actual));
        const n = await tx.catalogoTratamiento.findUniqueOrThrow({
          where: { id },
        });
        await this.auditar.registrar(
          tx,
          actor,
          meta,
          'TRATAMIENTO_EDITADO',
          'CatalogoTratamiento',
          id,
          { precioSugerido: decimalATexto(n.precioSugerido), activo: n.activo },
        );
        return tratamientoDto(n);
      });
    } catch (e) {
      throw this.traducir(e);
    }
  }

  private traducir(e: unknown): unknown {
    if (
      (codigoPg(e) === '23505' || (e as { code?: string })?.code === 'P2002') &&
      nombreRestriccion(e).includes('catalogo_tratamientos_nombre_unico')
    ) {
      return duplicado();
    }
    return e;
  }
}
