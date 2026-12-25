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

/**
 * Comandos SOLO REST (B4): el personal valida o resuelve lo que pidió el portal. No van al push de
 * sincronización, por eso no están en `ROLES_POR_OPERACION` ni en `TIPOS_OPERACION`.
 */
const ROLES_SOLO_REST = {
  CITA_ACEPTAR_SIN_PAGO: PERSONAL,
  CITA_RECHAZAR_SOLICITUD: PERSONAL,
  COMPROBANTE_VALIDAR: PERSONAL,
} as const satisfies Record<string, Rol[]>;

export type TipoOperacionSync = keyof typeof ROLES_POR_OPERACION;
export type TipoOperacion = TipoOperacionSync | keyof typeof ROLES_SOLO_REST;
export const TIPOS_OPERACION = Object.keys(
  ROLES_POR_OPERACION,
) as TipoOperacionSync[];

const ROLES_TODAS: Record<TipoOperacion, readonly Rol[]> = {
  ...ROLES_POR_OPERACION,
  ...ROLES_SOLO_REST,
};

/** Operaciones de configuración y consulta de gestores (no son comandos de sincronización). */
export function exigirGestor(rol: Rol): void {
  if (!esGestor(rol)) throw accionNoPermitida();
}

export function exigirOperacion(rol: Rol, tipo: TipoOperacion): void {
  if (!ROLES_TODAS[tipo].includes(rol)) {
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
