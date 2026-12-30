import { Rol } from '../../generated/prisma/enums';

export const COOKIE_REFRESH = 'dentapp_rt';
export const RUTA_COOKIE_REFRESH = '/api/v1/auth';
/**
 * Cookie del dispositivo de confianza (web). Solo la necesita el login: su Path se limita a esa
 * ruta para que no viaje en ninguna otra petición (mínimo privilegio).
 */
export const COOKIE_CONFIANZA = 'dentapp_dc';
export const RUTA_COOKIE_CONFIANZA = '/api/v1/auth/login';
export const AUDIENCIA_API = 'dentapp-api';
export const AUDIENCIA_MFA = 'dentapp-mfa';
export const EMISOR = 'dentapp-api';

/**
 * Límite de login por IP (AU-17). Es una constante porque `@Throttle` se evalúa al
 * decorar la clase y no puede leer la configuración.
 */
export const LIMITE_LOGIN = { default: { limit: 10, ttl: 60_000 } };

/** «Olvidé mi contraseña» por IP: 5 cada 15 min (además, 3/h por usuario contadas en la BD). */
export const LIMITE_OLVIDO = { default: { limit: 5, ttl: 15 * 60_000 } };
/** Restablecer por IP (cada intento con token válido cuesta un Argon2). */
export const LIMITE_RESTABLECER = { default: { limit: 10, ttl: 15 * 60_000 } };

/**
 * Límite de `POST /auth/refresh` por IP, propio y separado del login: la web hace un refresh en cada
 * carga completa, así que 10/min (el tope del login) la dejaba sin conexión tras ~10 recargas. Es
 * configurable con `REFRESH_LIMITE_POR_MIN` (30 por defecto, 1–600). `@Throttle` se evalúa al decorar
 * la clase, por eso el límite es una función que lee el entorno en cada petición. El refresh sigue
 * exigiendo un token opaco válido, así que no debilita la protección del login.
 */
export const limiteRefreshPorMin = (): number => {
  const n = Number(process.env.REFRESH_LIMITE_POR_MIN);
  return Number.isInteger(n) && n >= 1 && n <= 600 ? n : 30;
};
export const LIMITE_REFRESH = {
  default: { limit: () => limiteRefreshPorMin(), ttl: 60_000 },
};

/** Solo el personal inicia sesión en esta fase (AU-04, RN-13). */
export const ROLES_PERSONAL: readonly Rol[] = [
  Rol.DOCTOR,
  Rol.ASISTENTE_ENCARGADA,
  Rol.ASISTENTE,
];

/** Quienes pueden gestionar usuarios (RN-06). */
export const ROLES_GESTORES: readonly Rol[] = [
  Rol.DOCTOR,
  Rol.ASISTENTE_ENCARGADA,
];

/** La última actividad se actualiza como mucho una vez por minuto (limita escrituras). */
export const REFRESCO_ACTIVIDAD_MS = 60_000;
