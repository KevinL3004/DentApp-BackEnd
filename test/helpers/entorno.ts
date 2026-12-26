import { randomBytes } from 'node:crypto';
// Debe importarse ANTES que AppModule: ConfigModule lee el entorno al cargarse.
process.env.NODE_ENV = 'test';
process.env.COOKIE_SECURE = 'true';
process.env.TRUST_PROXY = '1';
process.env.CORS_ORIGINS = 'http://localhost:8080';
process.env.LOGIN_MAX_INTENTOS = '5';
process.env.AGENDA_MAX_CONFLICTOS = '3';
process.env.SYNC_TOKEN_SECRET ??= randomBytes(32).toString('base64');
// Google (importación): habilitado con valores de prueba; el proceso en segundo plano va apagado y los e2e
// lo avanzan a mano. Las pruebas inyectan una Google falsa: nunca hay llamadas reales.
process.env.GOOGLE_CLIENT_ID ??= 'prueba.apps.googleusercontent.com';
process.env.GOOGLE_CLIENT_SECRET ??= 'secreto-de-prueba';
process.env.GOOGLE_REDIRECT_URI ??=
  'http://localhost:3001/api/v1/agenda/google/callback';
process.env.GOOGLE_RETORNO_WEB ??=
  'http://localhost:8080/administracion/agenda/google';
process.env.GOOGLE_TOKEN_KEY ??= randomBytes(32).toString('base64');
process.env.GOOGLE_WORKER_ACTIVO = 'false';
// Worker de tareas (B5): apagado en las pruebas; los e2e llaman a `tick` a mano.
process.env.TAREAS_WORKER_ACTIVO = 'false';
