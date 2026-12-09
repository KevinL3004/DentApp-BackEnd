import { Rol } from '../../generated/prisma/enums';
import { accionNoPermitida } from './errores';

export const PERSONAL: Rol[] = [
  Rol.DOCTOR,
  Rol.ASISTENTE_ENCARGADA,
  Rol.ASISTENTE,
];
export const GESTORES: Rol[] = [Rol.DOCTOR, Rol.ASISTENTE_ENCARGADA];
export const esGestor = (rol: Rol) => GESTORES.includes(rol);

/** Tabla única tipo de operación → roles (H-01). La evalúan REST, el despachador del push y cada servicio. */
export const ROLES_POR_OPERACION = {
  PACIENTE_CREAR: PERSONAL,
  PACIENTE_EDITAR: PERSONAL,
  CITA_CREAR: PERSONAL,
  CITA_EDITAR: PERSONAL,
  CITA_REPROGRAMAR: PERSONAL,
  CITA_CONFIRMAR: PERSONAL,
  CITA_ATENDER: PERSONAL,
  CITA_NO_ASISTIO: PERSONAL,
  CITA_CANCELAR: PERSONAL,
  CITA_CORREGIR_ESTADO: GESTORES,
  CITA_AVISO: PERSONAL,
  CITA_REVALIDAR: PERSONAL,
  CARGO_AJUSTAR: GESTORES,
  CARGO_EXONERAR: GESTORES,
  PAGO_REGISTRAR: PERSONAL,
  PAGO_ANULAR: GESTORES,
  BLOQUEO_CREAR: GESTORES,
  BLOQUEO_EDITAR: GESTORES,
  BLOQUEO_ELIMINAR: GESTORES,
  BLOQUEO_REVALIDAR: GESTORES,
} as const satisfies Record<string, Rol[]>;

export type TipoOperacion = keyof typeof ROLES_POR_OPERACION;
export const TIPOS_OPERACION = Object.keys(
  ROLES_POR_OPERACION,
) as TipoOperacion[];

/** Operaciones de configuración y consulta de gestores (no son comandos de sincronización). */
export function exigirGestor(rol: Rol): void {
  if (!esGestor(rol)) throw accionNoPermitida();
}

export function exigirOperacion(rol: Rol, tipo: TipoOperacion): void {
  if (!(ROLES_POR_OPERACION[tipo] as readonly Rol[]).includes(rol)) {
    throw accionNoPermitida();
  }
}

/** Banderas por campo que solo pueden enviar DOCTOR y ENCARGADA (H-01). */
export function exigirBanderas(rol: Rol, datos: Record<string, unknown>): void {
  if (esGestor(rol)) return;
  if (
    (datos.sobrecupo !== undefined && datos.sobrecupo !== null) ||
    datos.confirmarFueraDeHorario === true ||
    datos.registroTardio === true ||
    datos.canceladaPor === 'CLINICA' ||
    (datos.sinCobro !== undefined && datos.sinCobro !== null)
  ) {
    throw accionNoPermitida();
  }
}

export function exigirPermiso(
  rol: Rol,
  tipo: TipoOperacion,
  datos: Record<string, unknown>,
) {
  exigirOperacion(rol, tipo);
  exigirBanderas(rol, datos);
}
