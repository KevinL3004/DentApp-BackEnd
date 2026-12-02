import {
  createParamDecorator,
  ExecutionContext,
  SetMetadata,
} from '@nestjs/common';
import { Rol } from '../../generated/prisma/enums';
import { RequestAutenticada } from './auth.tipos';

export const CLAVE_PUBLICO = 'esPublico';
export const CLAVE_ROLES = 'roles';
export const CLAVE_PASSWORD_TEMPORAL = 'permitidoConPasswordTemporal';

/** Ruta sin sesión (health, login, refresh...). Todo lo demás exige sesión. */
export const Public = () => SetMetadata(CLAVE_PUBLICO, true);

/** Roles autorizados. Sin `@Roles` una ruta no pública responde 403 (denegar por defecto). */
export const Roles = (...roles: Rol[]) => SetMetadata(CLAVE_ROLES, roles);

/** Ruta que puede usarse aunque el usuario tenga una contraseña temporal pendiente. */
export const PermitidoConPasswordTemporal = () =>
  SetMetadata(CLAVE_PASSWORD_TEMPORAL, true);

export const UsuarioActual = createParamDecorator(
  (_: unknown, ctx: ExecutionContext) =>
    ctx.switchToHttp().getRequest<RequestAutenticada>().usuario,
);
