import { Rol } from '../../generated/prisma/enums';

/** Roles que cada rol puede gestionar (RN-06). PACIENTE y ADMIN_TECNICO nunca. */
const GESTIONA: Readonly<Partial<Record<Rol, readonly Rol[]>>> = {
  [Rol.DOCTOR]: [Rol.DOCTOR, Rol.ASISTENTE_ENCARGADA, Rol.ASISTENTE],
  [Rol.ASISTENTE_ENCARGADA]: [Rol.ASISTENTE],
};

export function puedeGestionar(actor: Rol, objetivo: Rol): boolean {
  return GESTIONA[actor]?.includes(objetivo) ?? false;
}

/** En un cambio de rol el actor debe poder gestionar el rol anterior y el nuevo. */
export function puedeCambiarRol(
  actor: Rol,
  anterior: Rol,
  nuevo: Rol,
): boolean {
  return puedeGestionar(actor, anterior) && puedeGestionar(actor, nuevo);
}
