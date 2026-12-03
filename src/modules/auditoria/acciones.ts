/**
 * Lista cerrada de acciones de la bitácora. Única fuente: `AuditoriaService.registrar`
 * solo acepta estos valores (lo comprueba el compilador) y `GET /auditoria/acciones`
 * devuelve esta misma lista, de modo que no puedan divergir.
 */
export const ACCIONES_AUDITORIA = [
  'ACCESO_DENEGADO',
  'CUENTA_BLOQUEADA',
  'LOGIN_EXITOSO',
  'LOGIN_FALLIDO',
  'LOGOUT',
  'LOGOUT_TODAS',
  'MFA_CODIGO_RECUPERACION_USADO',
  'MFA_CONFIGURADO',
  'MFA_RESTABLECIDO',
  'PASSWORD_CAMBIADO',
  'PASSWORD_CAMBIO_FALLIDO',
  'PASSWORD_TEMPORAL_ASIGNADA',
  'REFRESH_CONCURRENTE',
  'REFRESH_REUTILIZADO',
  'REFRESH_REUTILIZADO_EN_GRACIA',
  'SESION_CERRADA',
  'USUARIO_CREADO',
  'USUARIO_DESACTIVADO',
  'USUARIO_DESBLOQUEADO',
  'USUARIO_EDITADO',
  'USUARIO_REACTIVADO',
  'USUARIO_ROL_CAMBIADO',
] as const;

export type AccionAuditoria = (typeof ACCIONES_AUDITORIA)[number];
