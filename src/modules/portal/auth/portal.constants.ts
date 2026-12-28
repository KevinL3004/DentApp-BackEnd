/** Audiencia y emisor del access token del portal: distintos de los del personal (§2.4). */
export const AUDIENCIA_PORTAL = 'dentapp-portal';
export const EMISOR_PORTAL = 'dentapp-portal';

export const COOKIE_REFRESH_PORTAL = 'dentapp_prt';
export const RUTA_COOKIE_REFRESH_PORTAL = '/api/v1/portal/auth';

/** Login del portal: 10/min por IP (además, 10/15 min por identificador en el servicio). */
export const LIMITE_LOGIN_PORTAL = { default: { limit: 10, ttl: 60_000 } };

/** Rutas que comprueban la contraseña actual: 10/min por IP (además del bloqueo por fallos). */
export const LIMITE_PASSWORD_ACTUAL = { default: { limit: 10, ttl: 60_000 } };

/**
 * Rutas públicas del portal (auditoría final). Topes por IP del throttler (429), además de las
 * cuotas silenciosas del servicio (202 uniforme): registro 5/min (cuota 5/h por IP y 3/día por par),
 * solicitar borrado 10/h (cuota 5/h por IP, que así sigue respondiendo 202) y ficha pública de la
 * clínica 30/min.
 */
export const LIMITE_REGISTRO_PORTAL = { default: { limit: 5, ttl: 60_000 } };
export const LIMITE_SOLICITAR_BORRADO = {
  default: { limit: 10, ttl: 3_600_000 },
};
export const LIMITE_CLINICA_PUBLICA = { default: { limit: 30, ttl: 60_000 } };

export const MS_MIN = 60_000;
export const MS_HORA = 3_600_000;
export const MS_DIA = 86_400_000;

/** Bloqueo por fallos: 5 intentos → 15 min; progresivo desde el 3.er bloqueo en 24 h. */
export const FALLOS_PARA_BLOQUEO = 5;
export const BLOQUEO_BASE_MIN = 15;

/** Acciones sensibles del personal (aprobar + contraseña temporal + reactivar) por actor y hora. */
export const ACCIONES_SENSIBLES_POR_HORA = 5;

/** Máximos de contraseña temporal: 14 caracteres CSPRNG. */
export const LONGITUD_PASSWORD_TEMPORAL = 14;

/** Cambios de celular/correo por día y cuenta (M3). */
export const CAMBIOS_IDENTIFICADOR_POR_DIA = 3;
