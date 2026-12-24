import { Logger, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import { json } from 'express';
import type { NextFunction, Request, Response } from 'express';
import helmet from 'helmet';
import { exigirOrigenVerificado } from './common/origen-verificado.middleware';

/** Configuración HTTP común a la API real y a las pruebas e2e. */
export function configurarApp(app: NestExpressApplication) {
  const config = app.get(ConfigService);

  // Producción: solo peticiones que pasaron por Cloudflare (cabecera secreta de origen)
  if (config.get<string>('NODE_ENV') === 'production') {
    app.use(
      exigirOrigenVerificado(
        config
          .getOrThrow<string>('ORIGEN_SECRETO')
          .split(',')
          .map((v) => v.trim())
          .filter(Boolean),
      ),
    );
  }

  // IP real detrás de un proxy (límite de peticiones y auditoría)
  app.set('trust proxy', config.get<number>('TRUST_PROXY', 0));
  app.use(cookieParser());

  // Aviso (no bloquea): detrás de un proxy, con TRUST_PROXY=0 `req.ip` sería la IP del proxy
  // y el límite de peticiones y la auditoría perderían su sentido.
  if (
    config.get<string>('NODE_ENV') === 'production' &&
    config.get<number>('TRUST_PROXY', 0) === 0
  ) {
    new Logger('Bootstrap').warn(
      'TRUST_PROXY=0 en producción: si hay un proxy o balanceador delante, req.ip será el del proxy. ' +
        'Define TRUST_PROXY con el número de saltos de proxy de confianza.',
    );
  }

  // Cuerpos: 64 KB global; 128 KB solo en el push de sincronización (H-06). El parser de la ruta
  // va primero y marca el cuerpo como leído para que el global no lo repita.
  app.use('/api/v1/sync/operaciones', json({ limit: '128kb' }));
  app.useBodyParser('json', { limit: '64kb' });

  // Respuestas con credenciales o tokens: nunca se guardan en cachés (auth/*, contraseñas temporales).
  app.use((req: Request, res: Response, next: NextFunction) => {
    const ruta = req.path;
    if (
      ruta.startsWith('/api/v1/auth') ||
      // Portal de pacientes y su gestión: nunca se cachea nada, tampoco errores ni PDF (§2.7 B2).
      /^\/api\/v1\/(portal|admin-portal)(\/|$)/.test(ruta) ||
      ruta.endsWith('/password-temporal') ||
      (req.method === 'POST' && /^\/api\/v1\/usuarios\/?$/.test(ruta))
    ) {
      res.setHeader('Cache-Control', 'no-store');
    }
    next();
  });

  // OWASP A05: cabeceras seguras. La API solo devuelve JSON: CSP sin recursos ni marcos y HSTS de
  // 1 año (Cloudflare/Render sirven HTTPS; el navegador ignora HSTS sobre HTTP en local).
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] },
      },
      strictTransportSecurity: {
        maxAge: 31_536_000,
        includeSubDomains: true,
      },
      referrerPolicy: { policy: 'no-referrer' },
      // La web (app.<dominio>) llama a la API por CORS; same-site permite sus recursos
      crossOriginResourcePolicy: { policy: 'same-site' },
    }),
  );

  // Solo los orígenes declarados en CORS_ORIGINS pueden llamar a la API
  const origins = config
    .get<string>('CORS_ORIGINS', '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  // Retry-After (429) debe poder leerlo la web cross-origin.
  // Orígenes, métodos y cabeceras explícitos (nunca comodín con credenciales): la web usa PUT/DELETE
  // y la cabecera X-Dispositivo-Id; se configuran con CORS_METHODS y CORS_HEADERS.
  const lista = (clave: string) =>
    config
      .getOrThrow<string>(clave)
      .split(',')
      .map((v) => v.trim())
      .filter(Boolean);
  app.enableCors({
    origin: origins,
    credentials: true,
    methods: lista('CORS_METHODS'),
    allowedHeaders: lista('CORS_HEADERS'),
    exposedHeaders: ['Retry-After'],
    maxAge: 600,
  });

  // OWASP A03: validación estricta de toda entrada
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  app.setGlobalPrefix('api/v1');
}
