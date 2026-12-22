import {
  createParamDecorator,
  ExecutionContext,
  SetMetadata,
} from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import { Rol } from '../../generated/prisma/enums';
import { RequestAutenticada, RequestPortal } from './auth.tipos';

export const CLAVE_PUBLICO = 'esPublico';
export const CLAVE_PORTAL = 'esPortal';
export const CLAVE_ROLES = 'roles';
export const CLAVE_PASSWORD_TEMPORAL = 'permitidoConPasswordTemporal';

/** Ruta sin sesión (health, login, refresh...). Todo lo demás exige sesión. */
export const Public = () => SetMetadata(CLAVE_PUBLICO, true);

/** Ruta del portal de pacientes: solo cuentas de paciente (token con audiencia del portal). */
export const Portal = () => SetMetadata(CLAVE_PORTAL, true);

/** Roles autorizados. Sin `@Roles` una ruta no pública responde 403 (denegar por defecto). */
export const Roles = (...roles: Rol[]) => SetMetadata(CLAVE_ROLES, roles);

/** Ruta que puede usarse aunque haya una contraseña temporal pendiente (personal o paciente). */
export const PermitidoConPasswordTemporal = () =>
  SetMetadata(CLAVE_PASSWORD_TEMPORAL, true);

export const UsuarioActual = createParamDecorator(
  (_: unknown, ctx: ExecutionContext) =>
    ctx.switchToHttp().getRequest<RequestAutenticada>().usuario,
);

export const CuentaActual = createParamDecorator(
  (_: unknown, ctx: ExecutionContext) =>
    ctx.switchToHttp().getRequest<RequestPortal>().cuenta,
);

type Objetivo = Parameters<Reflector['get']>[1];

export interface MarcasRuta {
  publico: boolean;
  portal: boolean;
  roles: Rol[] | null;
  /** Cuántas marcas distintas tiene la ruta (debe ser exactamente 1). */
  cantidad: number;
}

/**
 * Marcas EFECTIVAS de una ruta: las del método si las hay; si no, las de la clase. Así una clase
 * `@Portal()` puede tener métodos `@Public()` sin que cuente como doble marca. `@Roles()` vacío
 * no cuenta (equivale a no marcar: denegar por defecto).
 */
export function marcasDeRuta(
  reflector: Reflector,
  handler: Objetivo,
  clase: Objetivo,
): MarcasRuta {
  const leer = (objetivo: Objetivo) => {
    const publico = reflector.get<boolean>(CLAVE_PUBLICO, objetivo) === true;
    const portal = reflector.get<boolean>(CLAVE_PORTAL, objetivo) === true;
    const r = reflector.get<Rol[] | undefined>(CLAVE_ROLES, objetivo);
    const roles = Array.isArray(r) && r.length > 0 ? r : null;
    return { publico, portal, roles };
  };
  const cuenta = (m: { publico: boolean; portal: boolean; roles: unknown }) =>
    Number(m.publico) + Number(m.portal) + Number(m.roles !== null);
  const delMetodo = leer(handler);
  const efectivas = cuenta(delMetodo) > 0 ? delMetodo : leer(clase);
  return { ...efectivas, cantidad: cuenta(efectivas) };
}

export const permitidoConPasswordTemporal = (
  reflector: Reflector,
  handler: Objetivo,
  clase: Objetivo,
): boolean =>
  reflector.getAllAndOverride<boolean>(CLAVE_PASSWORD_TEMPORAL, [
    handler,
    clase,
  ]) === true;
