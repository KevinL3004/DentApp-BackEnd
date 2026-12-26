import type { EstadoPlan, RelacionPortal } from '../../generated/prisma/enums';
import { esMayorDeEdad } from '../portal/contexto-portal.service';
import { calcularVencimiento } from '../plan-tratamiento/plan-reglas';

/** Reglas puras de los avisos del personal y del worker (B5). Sin BD: se prueban aparte. */

const H = 3_600_000;
const D = 24 * H;

/** PP-28: aviso a la clínica cuando falta ≤ 24 h para la cita (o de inmediato si ya falta menos). */
export const HORAS_AVISO_SIN_PAGO = 24;
/** Marca de la bandeja de solicitudes (§4). */
export const HORAS_SOLICITUD_ATRASADA = 72;
/** Worker: una solicitud PENDIENTE de más de 30 días pasa a VENCIDA (§4.2). */
export const DIAS_CADUCIDAD_SOLICITUD = 30;
/** PP-38: aviso al tutor 30 días antes de que el menor cumpla 18. */
export const DIAS_AVISO_TUTOR = 30;
/** Campana: planes vencidos en los últimos 7 días (§4). */
export const DIAS_PLANES_VENCIDOS = 7;
/** Campana: cambios de credenciales recientes (M8). */
export const DIAS_CAMBIOS_CREDENCIALES = 7;
/** MP-11: una cuenta bloqueada 3 veces en 24 h. */
export const BLOQUEOS_REPETIDOS = 3;

/** Instante límite de `citasSinPago`: toda SOLICITADA con `inicio ≤ ahora + 24 h` (incluidas las pasadas). */
export const limiteCitasSinPago = (ahora: Date) =>
  new Date(ahora.getTime() + HORAS_AVISO_SIN_PAGO * H);

export const citaSinPago = (inicio: Date, ahora: Date) =>
  inicio.getTime() <= limiteCitasSinPago(ahora).getTime();

export const solicitudVencida72h = (creadoEn: Date, ahora: Date) =>
  ahora.getTime() - creadoEn.getTime() >= HORAS_SOLICITUD_ATRASADA * H;

export const limiteCaducidadSolicitud = (ahora: Date) =>
  new Date(ahora.getTime() - DIAS_CADUCIDAD_SOLICITUD * D);

export const solicitudCaducada = (creadoEn: Date, ahora: Date) =>
  creadoEn.getTime() < limiteCaducidadSolicitud(ahora).getTime();

export type EstadoTutor = 'MENOR' | 'POR_CUMPLIR' | 'MAYOR' | 'SIN_FECHA';

/** Edad del menor de un enlace TUTOR en la zona de la clínica (misma regla que `contextoPortal`). */
export function estadoTutor(
  nacimiento: Date | null,
  zona: string,
  ahoraMs: number,
): EstadoTutor {
  if (!nacimiento) return 'SIN_FECHA';
  if (esMayorDeEdad(nacimiento, zona, ahoraMs)) return 'MAYOR';
  if (esMayorDeEdad(nacimiento, zona, ahoraMs + DIAS_AVISO_TUTOR * D)) {
    return 'POR_CUMPLIR';
  }
  return 'MENOR';
}

/** Clave única de la notificación de PP-38: una sola por enlace, por muchas pasadas que haga el worker. */
export const claveAvisoTutor = (enlaceId: string) => `TUTOR18:${enlaceId}`;

/** PT-10: PROPUESTO/ACEPTADO con líneas pendientes y `calcularVencimiento` ya alcanzado. */
export function planDebeVencer(
  plan: {
    estado: EstadoPlan;
    tienePendientes: boolean;
    creadoEn: Date;
    reactivadoEn: Date | null;
  },
  ultimaAtendida: Date | null,
  ahora: Date,
): boolean {
  if (plan.estado !== 'PROPUESTO' && plan.estado !== 'ACEPTADO') return false;
  if (!plan.tienePendientes) return false;
  const vence = calcularVencimiento({
    creadoEn: plan.creadoEn,
    reactivadoEn: plan.reactivadoEn,
    ultimaAtendida,
  });
  return vence.getTime() <= ahora.getTime();
}

/**
 * Cota inferior segura para preseleccionar planes en SQL: 6 meses de calendario nunca son menos de
 * 181 días, así que un plan cuya base es posterior a `ahora − 181 d` todavía no puede vencer.
 */
export const cotaPreseleccionPlanes = (ahora: Date) =>
  new Date(ahora.getTime() - 181 * D);

export interface EnlaceNotificacion {
  relacion: RelacionPortal;
  revocadoEn: Date | null;
  borradoEn: Date | null;
  paciente: {
    fechaNacimiento: Date | null;
    borradoEn: Date | null;
    clinica: { portalActivo: boolean; zonaHoraria: string };
  };
}

/**
 * Una notificación ligada a un enlace solo se muestra si ese enlace daría acceso hoy (mismas condiciones
 * que `contextoPortal`): el ex-tutor o la clínica revocada/suspendida no dejan rastro en la campana.
 * Las de cuenta (inicio de sesión, contraseña, solicitud denegada) no llevan enlace y siempre se ven.
 */
export function notificacionVisible(
  enlace: EnlaceNotificacion | null,
  ahoraMs: number,
): boolean {
  if (!enlace) return true;
  if (enlace.revocadoEn || enlace.borradoEn) return false;
  const p = enlace.paciente;
  if (p.borradoEn || !p.clinica.portalActivo) return false;
  if (enlace.relacion === 'TUTOR') {
    const e = estadoTutor(p.fechaNacimiento, p.clinica.zonaHoraria, ahoraMs);
    return e === 'MENOR' || e === 'POR_CUMPLIR';
  }
  return true;
}
