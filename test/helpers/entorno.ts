import { randomBytes } from 'node:crypto';
// Debe importarse ANTES que AppModule: ConfigModule lee el entorno al cargarse.
process.env.NODE_ENV = 'test';
process.env.COOKIE_SECURE = 'true';
process.env.TRUST_PROXY = '1';
process.env.CORS_ORIGINS = 'http://localhost:8080';
process.env.LOGIN_MAX_INTENTOS = '5';
process.env.AGENDA_MAX_CONFLICTOS = '3';
process.env.SYNC_TOKEN_SECRET ??= randomBytes(32).toString('base64');
