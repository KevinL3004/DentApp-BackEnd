import { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Rol } from '../../generated/prisma/enums';
import {
  CLAVE_PASSWORD_TEMPORAL,
  CLAVE_PORTAL,
  CLAVE_PUBLICO,
  CLAVE_ROLES,
} from './decoradores';
import { RolesGuard } from './roles.guard';
import { estadoDeError } from '../../../test/helpers/llamadas';

function contexto(
  meta: Record<string, unknown>,
  usuario?: { rol: Rol; debeCambiarPassword: boolean },
  cuenta?: { debeCambiarPassword: boolean },
): ExecutionContext {
  const handler = () => undefined;
  const clase = class {};
  const reflector = {
    getAllAndOverride: (clave: string) => meta[clave],
  };
  return {
    getHandler: () => handler,
    getClass: () => clase,
    switchToHttp: () => ({ getRequest: () => ({ usuario, cuenta }) }),
    reflector,
  } as unknown as ExecutionContext;
}

function guardPara(meta: Record<string, unknown>) {
  const reflector = {
    get: (clave: string) => meta[clave],
    getAllAndOverride: (clave: string) => meta[clave],
  } as unknown as Reflector;
  return new RolesGuard(reflector);
}

const doctor = { rol: Rol.DOCTOR, debeCambiarPassword: false };

describe('RolesGuard', () => {
  it('@Public pasa sin usuario (AU-34)', () => {
    const guard = guardPara({ [CLAVE_PUBLICO]: true });
    expect(guard.canActivate(contexto({ [CLAVE_PUBLICO]: true }))).toBe(true);
  });

  it('ruta sin @Roles responde 403 (denegar por defecto)', () => {
    const guard = guardPara({});
    expect(estadoDeError(() => guard.canActivate(contexto({}, doctor)))).toBe(
      403,
    );
  });

  it('lista de roles vacía también responde 403', () => {
    const meta = { [CLAVE_ROLES]: [] };
    expect(
      estadoDeError(() => guardPara(meta).canActivate(contexto(meta, doctor))),
    ).toBe(403);
  });

  it('rol fuera de la lista responde 403', () => {
    const meta = { [CLAVE_ROLES]: [Rol.ASISTENTE] };
    expect(
      estadoDeError(() => guardPara(meta).canActivate(contexto(meta, doctor))),
    ).toBe(403);
  });

  it('rol dentro de la lista pasa', () => {
    const meta = { [CLAVE_ROLES]: [Rol.DOCTOR, Rol.ASISTENTE] };
    expect(guardPara(meta).canActivate(contexto(meta, doctor))).toBe(true);
  });

  it('contraseña temporal pendiente bloquea con CAMBIO_PASSWORD_REQUERIDO (AU-27)', () => {
    const meta = { [CLAVE_ROLES]: [Rol.DOCTOR] };
    const temporal = { ...doctor, debeCambiarPassword: true };
    try {
      guardPara(meta).canActivate(contexto(meta, temporal));
      throw new Error('debía lanzar');
    } catch (e) {
      const err = e as { status: number; response: { codigo: string } };
      expect(err.status).toBe(403);
      expect(err.response.codigo).toBe('CAMBIO_PASSWORD_REQUERIDO');
    }
  });

  it('con @PermitidoConPasswordTemporal la ruta pasa aun con contraseña temporal', () => {
    const meta = {
      [CLAVE_ROLES]: [Rol.DOCTOR],
      [CLAVE_PASSWORD_TEMPORAL]: true,
    };
    const temporal = { ...doctor, debeCambiarPassword: true };
    expect(guardPara(meta).canActivate(contexto(meta, temporal))).toBe(true);
  });

  it('sin usuario en una ruta protegida deniega (fail secure)', () => {
    const meta = { [CLAVE_ROLES]: [Rol.DOCTOR] };
    expect(
      estadoDeError(() => guardPara(meta).canActivate(contexto(meta))),
    ).toBe(401);
  });

  it('@Portal con cuenta pasa; sin cuenta 401; usuario del personal no cuenta como cuenta', () => {
    const meta = { [CLAVE_PORTAL]: true };
    const cuenta = { debeCambiarPassword: false };
    expect(guardPara(meta).canActivate(contexto(meta, undefined, cuenta))).toBe(
      true,
    );
    expect(
      estadoDeError(() => guardPara(meta).canActivate(contexto(meta))),
    ).toBe(401);
    expect(
      estadoDeError(() => guardPara(meta).canActivate(contexto(meta, doctor))),
    ).toBe(401);
  });

  it('@Portal con contraseña temporal: 403 CAMBIO_PASSWORD_REQUERIDO salvo rutas permitidas', () => {
    const meta = { [CLAVE_PORTAL]: true };
    const temporal = { debeCambiarPassword: true };
    expect(
      estadoDeError(() =>
        guardPara(meta).canActivate(contexto(meta, undefined, temporal)),
      ),
    ).toBe(403);
    const permitido = { ...meta, [CLAVE_PASSWORD_TEMPORAL]: true };
    expect(
      guardPara(permitido).canActivate(
        contexto(permitido, undefined, temporal),
      ),
    ).toBe(true);
  });

  it('dos marcas (@Roles y @Portal) o ninguna → 403 (fail secure)', () => {
    const doble = { [CLAVE_PORTAL]: true, [CLAVE_ROLES]: [Rol.DOCTOR] };
    expect(
      estadoDeError(() =>
        guardPara(doble).canActivate(
          contexto(doble, doctor, { debeCambiarPassword: false }),
        ),
      ),
    ).toBe(403);
    const publicoYPortal = { [CLAVE_PORTAL]: true, [CLAVE_PUBLICO]: true };
    expect(
      estadoDeError(() =>
        guardPara(publicoYPortal).canActivate(contexto(publicoYPortal)),
      ),
    ).toBe(403);
  });
});
