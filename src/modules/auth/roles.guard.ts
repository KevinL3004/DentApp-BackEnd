import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Rol } from '../../generated/prisma/enums';
import { errorApi, noAutorizado } from '../../common/error-api';
import {
  CLAVE_PASSWORD_TEMPORAL,
  CLAVE_PUBLICO,
  CLAVE_ROLES,
} from './decoradores';
import { RequestAutenticada } from './auth.tipos';

/**
 * Autorización por rol con "denegar por defecto" (AU-34): una ruta no pública sin
 * `@Roles` responde 403. Aplica también la regla de contraseña temporal (AU-27).
 */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const objetivos = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(CLAVE_PUBLICO, objetivos)) {
      return true;
    }

    const roles = this.reflector.getAllAndOverride<Rol[]>(
      CLAVE_ROLES,
      objetivos,
    );
    if (!roles || roles.length === 0) {
      throw errorApi(403, 'ACCESO_DENEGADO', 'Acceso denegado');
    }

    const { usuario } = context.switchToHttp().getRequest<RequestAutenticada>();
    if (!usuario) throw noAutorizado();
    if (!roles.includes(usuario.rol)) {
      throw errorApi(403, 'ACCESO_DENEGADO', 'Acceso denegado');
    }

    const permitido = this.reflector.getAllAndOverride<boolean>(
      CLAVE_PASSWORD_TEMPORAL,
      objetivos,
    );
    if (usuario.debeCambiarPassword && !permitido) {
      throw errorApi(
        403,
        'CAMBIO_PASSWORD_REQUERIDO',
        'Debes cambiar tu contraseña temporal antes de continuar',
      );
    }
    return true;
  }
}
