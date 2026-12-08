import { Injectable } from '@nestjs/common';
import { Prisma, Usuario } from '../../generated/prisma/client';
import { Rol } from '../../generated/prisma/enums';
import { bloquearClinica } from '../../common/bloquear-clinica';
import { errorApi } from '../../common/error-api';
import { PrismaService } from '../../prisma/prisma.service';
import type { AccionAuditoria } from '../auditoria/acciones';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { ROLES_PERSONAL } from '../auth/auth.constants';
import type { UsuarioAutenticado } from '../auth/auth.tipos';
import { generarPasswordTemporal } from '../auth/cripto';
import { PasswordService } from '../auth/password.service';
import { ContextoPeticion, SesionesService } from '../auth/sesiones.service';
import { puedeCambiarRol, puedeGestionar } from './politica-usuarios';
import {
  ActualizarMeDto,
  CrearUsuarioDto,
  EditarUsuarioDto,
  ListarUsuariosDto,
} from './usuarios.dto';

export const aUsuarioDto = (u: Usuario) => ({
  id: u.id,
  nombre: u.nombre,
  correo: u.correo,
  rol: u.rol,
  colegiado: u.colegiado,
  mfaActivo: u.mfaActivo,
  activo: u.borradoEn === null,
  bloqueado: u.bloqueadoHasta !== null && u.bloqueadoHasta > new Date(),
  bloqueadoHasta:
    u.bloqueadoHasta !== null && u.bloqueadoHasta > new Date()
      ? u.bloqueadoHasta
      : null,
  debeCambiarPassword: u.debeCambiarPassword,
  // Solo mientras la contraseña temporal siga pendiente de cambiarse.
  passwordTemporalExpiraEn: u.debeCambiarPassword
    ? u.passwordTemporalExpiraEn
    : null,
  creadoEn: u.creadoEn,
  version: u.version,
});

const noEncontrado = () =>
  errorApi(404, 'NO_ENCONTRADO', 'Usuario no encontrado');
const rolNoPermitido = () =>
  errorApi(403, 'ROL_NO_PERMITIDO', 'No puedes gestionar ese rol');
const correoRegistrado = () =>
  errorApi(409, 'CORREO_REGISTRADO', 'El correo ya está registrado');

@Injectable()
export class UsuariosService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sesiones: SesionesService,
    private readonly passwords: PasswordService,
    private readonly auditoria: AuditoriaService,
  ) {}

  // ---------- Mis datos ----------

  async me(actor: UsuarioAutenticado) {
    const u = await this.prisma.usuario.findFirst({
      where: { id: actor.id, clinicaId: actor.clinicaId },
    });
    if (!u) throw noEncontrado();
    return aUsuarioDto(u);
  }

  /** AU-25: el propio usuario solo edita su nombre (la firma llegará con Archivos). */
  async actualizarMe(
    actor: UsuarioAutenticado,
    dto: ActualizarMeDto,
    ctx: ContextoPeticion,
  ) {
    await this.prisma.$transaction(async (tx) => {
        await bloquearClinica(tx, actor.clinicaId);
      const r = await tx.usuario.updateMany({
        where: {
          id: actor.id,
          clinicaId: actor.clinicaId,
          version: dto.version,
          borradoEn: null,
        },
        data: { nombre: dto.nombre, version: { increment: 1 } },
      });
      if (r.count === 0) {
        throw errorApi(
          409,
          'VERSION',
          'Los datos cambiaron; recarga e intenta de nuevo',
        );
      }
      await this.registrar(
        actor,
        ctx,
        'USUARIO_EDITADO',
        actor.id,
        { campos: ['nombre'] },
        tx,
      );
    });
    return this.me(actor);
  }

  // ---------- Consulta ----------

  /** S4: la encargada solo ve asistentes y su propio perfil; el doctor, todo el personal. */
  private filtroVisible(actor: UsuarioAutenticado): Prisma.UsuarioWhereInput {
    const gestionables = ROLES_PERSONAL.filter((r) =>
      puedeGestionar(actor.rol, r),
    );
    return {
      clinicaId: actor.clinicaId,
      OR: [{ rol: { in: gestionables } }, { id: actor.id }],
    };
  }

  async listar(actor: UsuarioAutenticado, q: ListarUsuariosDto) {
    const where: Prisma.UsuarioWhereInput = {
      AND: [
        this.filtroVisible(actor),
        q.incluirInactivos ? {} : { borradoEn: null },
      ],
    };
    const [items, total] = await Promise.all([
      this.prisma.usuario.findMany({
        where,
        orderBy: [{ nombre: 'asc' }, { id: 'asc' }],
        skip: (q.pagina - 1) * q.tamano,
        take: q.tamano,
      }),
      this.prisma.usuario.count({ where }),
    ]);
    return { items: items.map(aUsuarioDto), total };
  }

  async obtener(actor: UsuarioAutenticado, id: string) {
    const u = await this.prisma.usuario.findFirst({
      where: { AND: [{ id }, this.filtroVisible(actor)] },
    });
    if (!u) throw noEncontrado();
    return aUsuarioDto(u);
  }

  // ---------- Altas y cambios ----------

  async crear(
    actor: UsuarioAutenticado,
    dto: CrearUsuarioDto,
    ctx: ContextoPeticion,
  ) {
    if (!puedeGestionar(actor.rol, dto.rol)) {
      await this.registrar(actor, ctx, 'ACCESO_DENEGADO', null, {
        operacion: 'CREAR_USUARIO',
        rolSolicitado: dto.rol,
      });
      throw rolNoPermitido();
    }
    if (dto.rol === Rol.DOCTOR && !dto.colegiado) {
      throw errorApi(
        400,
        'COLEGIADO_REQUERIDO',
        'El colegiado es obligatorio para un doctor',
      );
    }
    if (
      await this.prisma.usuario.findUnique({ where: { correo: dto.correo } })
    ) {
      throw correoRegistrado();
    }
    const passwordTemporal = generarPasswordTemporal();
    const passwordHash = await this.passwords.hash(passwordTemporal);
    try {
      const usuario = await this.prisma.$transaction(async (tx) => {
        await bloquearClinica(tx, actor.clinicaId);
        const u = await tx.usuario.create({
          data: {
            clinicaId: actor.clinicaId,
            nombre: dto.nombre,
            correo: dto.correo,
            rol: dto.rol,
            colegiado: dto.rol === Rol.DOCTOR ? dto.colegiado : null,
            passwordHash,
            debeCambiarPassword: true,
            passwordTemporalExpiraEn: this.passwords.vencimientoTemporal(),
          },
        });
        await this.registrar(
          actor,
          ctx,
          'USUARIO_CREADO',
          u.id,
          { rol: u.rol },
          tx,
        );
        return u;
      });
      return {
        usuario: aUsuarioDto(usuario),
        passwordTemporal,
        passwordTemporalExpiraEn: usuario.passwordTemporalExpiraEn,
      };
    } catch (e) {
      if (this.esDuplicado(e)) throw correoRegistrado();
      throw e;
    }
  }

  async editar(
    actor: UsuarioAutenticado,
    id: string,
    dto: EditarUsuarioDto,
    ctx: ContextoPeticion,
  ) {
    const objetivo = await this.cargarGestionable(actor, id, ctx);
    const cambiaRol = dto.rol !== undefined && dto.rol !== objetivo.rol;
    if (cambiaRol) {
      if (id === actor.id) {
        await this.registrar(actor, ctx, 'ACCESO_DENEGADO', id, {
          operacion: 'CAMBIAR_ROL_PROPIO',
        });
        throw errorApi(403, 'ROL_PROPIO', 'No puedes cambiar tu propio rol');
      }
      if (!puedeCambiarRol(actor.rol, objetivo.rol, dto.rol!)) {
        await this.registrar(actor, ctx, 'ACCESO_DENEGADO', id, {
          operacion: 'CAMBIAR_ROL',
          rolSolicitado: dto.rol,
        });
        throw rolNoPermitido();
      }
    }
    const rolFinal = cambiaRol ? dto.rol! : objetivo.rol;
    const colegiado = dto.colegiado ?? objetivo.colegiado;
    if (rolFinal === Rol.DOCTOR && !colegiado) {
      throw errorApi(
        400,
        'COLEGIADO_REQUERIDO',
        'El colegiado es obligatorio para un doctor',
      );
    }

    const data: Prisma.UsuarioUpdateManyMutationInput = {
      version: { increment: 1 },
    };
    const campos: string[] = [];
    if (dto.nombre !== undefined) {
      data.nombre = dto.nombre;
      campos.push('nombre');
    }
    if (dto.correo !== undefined && dto.correo !== objetivo.correo) {
      data.correo = dto.correo;
      campos.push('correo');
    }
    if (dto.colegiado !== undefined) {
      data.colegiado = dto.colegiado;
      campos.push('colegiado');
    }
    if (cambiaRol) {
      data.rol = dto.rol;
      campos.push('rol');
    }
    if (rolFinal !== Rol.DOCTOR) {
      data.colegiado = null;
      const k = campos.indexOf('colegiado');
      if (k >= 0) campos.splice(k, 1);
    }

    try {
      await this.prisma.$transaction(async (tx) => {
        await bloquearClinica(tx, actor.clinicaId);
        // Quitar el rol DOCTOR a alguien exige que quede otro doctor activo.
        if (cambiaRol && objetivo.rol === Rol.DOCTOR) {
          await this.exigirOtroDoctor(tx, actor.clinicaId, objetivo.id);
        }
        const r = await tx.usuario.updateMany({
          where: { id, clinicaId: actor.clinicaId, version: dto.version },
          data,
        });
        if (r.count === 0) {
          throw errorApi(
            409,
            'VERSION',
            'Los datos cambiaron; recarga e intenta de nuevo',
          );
        }
        if (cambiaRol) {
          await this.sesiones.revocarDeUsuario(
            actor.clinicaId,
            id,
            'ROL',
            undefined,
            tx,
          );
          await this.registrar(
            actor,
            ctx,
            'USUARIO_ROL_CAMBIADO',
            id,
            { rol: { de: objetivo.rol, a: dto.rol } },
            tx,
          );
        }
        await this.registrar(actor, ctx, 'USUARIO_EDITADO', id, { campos }, tx);
      });
    } catch (e) {
      if (this.esDuplicado(e)) throw correoRegistrado();
      throw e;
    }
    return this.obtener(actor, id);
  }

  async desactivar(
    actor: UsuarioAutenticado,
    id: string,
    ctx: ContextoPeticion,
  ) {
    if (id === actor.id) {
      await this.registrar(actor, ctx, 'ACCESO_DENEGADO', id, {
        operacion: 'AUTODESACTIVACION',
      });
      throw errorApi(
        403,
        'AUTODESACTIVACION',
        'No puedes desactivarte a ti mismo',
      );
    }
    const objetivo = await this.cargarGestionable(actor, id, ctx);
    if (objetivo.borradoEn) return aUsuarioDto(objetivo);
    await this.prisma.$transaction(async (tx) => {
        await bloquearClinica(tx, actor.clinicaId);
      if (objetivo.rol === Rol.DOCTOR) {
        await this.exigirOtroDoctor(tx, actor.clinicaId, objetivo.id);
      }
      await this.actualizarEnClinica(tx, actor, id, {
        borradoEn: new Date(),
        version: { increment: 1 },
      });
      await this.sesiones.revocarDeUsuario(
        actor.clinicaId,
        id,
        'DESACTIVACION',
        undefined,
        tx,
      );
      await this.registrar(actor, ctx, 'USUARIO_DESACTIVADO', id, null, tx);
    });
    return this.obtener(actor, id);
  }

  async reactivar(
    actor: UsuarioAutenticado,
    id: string,
    ctx: ContextoPeticion,
  ) {
    const objetivo = await this.cargarGestionable(actor, id, ctx);
    if (!objetivo.borradoEn) return aUsuarioDto(objetivo);
    await this.prisma.$transaction(async (tx) => {
        await bloquearClinica(tx, actor.clinicaId);
      await this.actualizarEnClinica(tx, actor, id, {
        borradoEn: null,
        version: { increment: 1 },
      });
      await this.registrar(actor, ctx, 'USUARIO_REACTIVADO', id, null, tx);
    });
    return this.obtener(actor, id);
  }

  /** AU-29: la contraseña la genera el servidor, se devuelve una vez y nunca se audita. */
  async asignarPasswordTemporal(
    actor: UsuarioAutenticado,
    id: string,
    ctx: ContextoPeticion,
  ) {
    this.exigirNoSerYoMismo(actor, id);
    await this.cargarGestionable(actor, id, ctx);
    const passwordTemporal = generarPasswordTemporal();
    const passwordHash = await this.passwords.hash(passwordTemporal);
    const passwordTemporalExpiraEn = this.passwords.vencimientoTemporal();
    await this.prisma.$transaction(async (tx) => {
        await bloquearClinica(tx, actor.clinicaId);
      await this.actualizarEnClinica(tx, actor, id, {
        passwordHash,
        debeCambiarPassword: true,
        passwordTemporalExpiraEn,
        intentosFallidos: 0,
        bloqueadoHasta: null,
      });
      await this.sesiones.revocarDeUsuario(
        actor.clinicaId,
        id,
        'PASSWORD_TEMPORAL',
        undefined,
        tx,
      );
      await this.registrar(
        actor,
        ctx,
        'PASSWORD_TEMPORAL_ASIGNADA',
        id,
        null,
        tx,
      );
    });
    return { passwordTemporal, passwordTemporalExpiraEn };
  }

  async desbloquear(
    actor: UsuarioAutenticado,
    id: string,
    ctx: ContextoPeticion,
  ) {
    await this.cargarGestionable(actor, id, ctx);
    await this.prisma.$transaction(async (tx) => {
        await bloquearClinica(tx, actor.clinicaId);
      await this.actualizarEnClinica(tx, actor, id, {
        intentosFallidos: 0,
        bloqueadoHasta: null,
      });
      await this.registrar(actor, ctx, 'USUARIO_DESBLOQUEADO', id, null, tx);
    });
  }

  /** AU-10: el siguiente login irá a CONFIGURAR. */
  async restablecerMfa(
    actor: UsuarioAutenticado,
    id: string,
    ctx: ContextoPeticion,
  ) {
    this.exigirNoSerYoMismo(actor, id);
    await this.cargarGestionable(actor, id, ctx);
    await this.prisma.$transaction(async (tx) => {
        await bloquearClinica(tx, actor.clinicaId);
      await this.actualizarEnClinica(tx, actor, id, {
        mfaActivo: false,
        mfaSecretoCifrado: null,
        mfaUltimoPaso: null,
      });
      await tx.codigoRecuperacion.updateMany({
        where: { clinicaId: actor.clinicaId, usuarioId: id, borradoEn: null },
        data: { borradoEn: new Date() },
      });
      await this.sesiones.revocarDeUsuario(
        actor.clinicaId,
        id,
        'MFA_RESET',
        undefined,
        tx,
      );
      await this.registrar(actor, ctx, 'MFA_RESTABLECIDO', id, null, tx);
    });
  }

  // ---------- Internos ----------

  /** Toda escritura filtra por la clínica del actor; 0 filas = no existe en su clínica (404). */
  private async actualizarEnClinica(
    tx: Prisma.TransactionClient,
    actor: UsuarioAutenticado,
    id: string,
    data: Prisma.UsuarioUpdateManyMutationInput,
  ) {
    const r = await tx.usuario.updateMany({
      where: { id, clinicaId: actor.clinicaId },
      data,
    });
    if (r.count !== 1) throw noEncontrado();
  }

  private exigirNoSerYoMismo(actor: UsuarioAutenticado, id: string) {
    if (id === actor.id) {
      throw errorApi(
        403,
        'OPERACION_PROPIA',
        'No puedes hacerlo sobre ti mismo',
      );
    }
  }

  /**
   * Usuario de la clínica del actor que el actor puede gestionar.
   * Otra clínica o inexistente → 404 (no revela que existe); rol no gestionable → 403 auditado.
   */
  private async cargarGestionable(
    actor: UsuarioAutenticado,
    id: string,
    ctx: ContextoPeticion,
  ): Promise<Usuario> {
    const objetivo = await this.prisma.usuario.findFirst({
      where: { id, clinicaId: actor.clinicaId },
    });
    if (!objetivo) throw noEncontrado();
    if (!puedeGestionar(actor.rol, objetivo.rol)) {
      await this.registrar(actor, ctx, 'ACCESO_DENEGADO', id, {
        operacion: 'GESTIONAR_USUARIO',
        rolObjetivo: objetivo.rol,
      });
      throw rolNoPermitido();
    }
    return objetivo;
  }

  /** S1: bloquea la fila de la clínica para que dos doctores no se desactiven a la vez. */
  private async exigirOtroDoctor(
    tx: Prisma.TransactionClient,
    clinicaId: string,
    objetivoId: string,
  ) {
    await bloquearClinica(tx, clinicaId);
    const otros = await tx.usuario.count({
      where: {
        clinicaId,
        rol: Rol.DOCTOR,
        borradoEn: null,
        id: { not: objetivoId },
      },
    });
    if (otros === 0) {
      throw errorApi(
        409,
        'ULTIMO_GESTOR',
        'Debe quedar al menos un doctor activo en la clínica',
      );
    }
  }

  private esDuplicado(e: unknown): boolean {
    return (
      e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002'
    );
  }

  private registrar(
    actor: UsuarioAutenticado,
    ctx: ContextoPeticion,
    accion: AccionAuditoria,
    entidadId: string | null,
    cambio: Record<string, unknown> | null,
    tx?: Prisma.TransactionClient,
  ) {
    return this.auditoria.registrar(
      {
        clinicaId: actor.clinicaId,
        usuarioId: actor.id,
        accion,
        entidad: 'Usuario',
        entidadId,
        cambio: cambio ?? undefined,
        ip: ctx.ip,
        cliente: actor.cliente,
        userAgent: ctx.userAgent,
      },
      tx,
    );
  }
}
