import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { errorApi, noAutorizado } from '../../common/error-api';
import { RequestAutenticada, RequestPortal } from './auth.tipos';
import { marcasDeRuta, permitidoConPasswordTemporal } from './decoradores';

const accesoDenegado = () =>
  errorApi(403, 'ACCESO_DENEGADO', 'Acceso denegado');
const cambioRequerido = () =>
  errorApi(
    403,
    'CAMBIO_PASSWORD_REQUERIDO',
    'Debes cambiar tu contraseña temporal antes de continuar',
  );

/**
 * Autorización con "denegar por defecto" (AU-34): una ruta sin marca responde 403. `@Roles` exige
 * el rol del personal; `@Portal` exige una cuenta de paciente. Aplica la regla de contraseña
 * temporal (AU-27, §2.7 A2) a ambas superficies.
 */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const handler = context.getHandler();
    const clase = context.getClass();
    const marcas = marcasDeRuta(this.reflector, handler, clase);
    if (marcas.cantidad !== 1) throw accesoDenegado();
    if (marcas.publico) return true;

    const req = context.switchToHttp().getRequest<RequestAutenticada>();
    const permitido = permitidoConPasswordTemporal(
      this.reflector,
      handler,
      clase,
    );

    if (marcas.portal) {
      const { cuenta } = req as unknown as RequestPortal;
      if (!cuenta) throw noAutorizado();
      if (cuenta.debeCambiarPassword && !permitido) throw cambioRequerido();
      return true;
    }

    const { usuario } = req;
    if (!usuario) throw noAutorizado();
    if (!marcas.roles?.includes(usuario.rol)) throw accesoDenegado();
    if (usuario.debeCambiarPassword && !permitido) throw cambioRequerido();
    return true;
  }
}
