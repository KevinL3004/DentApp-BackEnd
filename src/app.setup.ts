import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';

/** Configuración HTTP común a la API real y a las pruebas e2e. */
export function configurarApp(app: NestExpressApplication) {
  const config = app.get(ConfigService);

  // IP real detrás de un proxy (límite de peticiones y auditoría)
  app.set('trust proxy', config.get<number>('TRUST_PROXY', 0));
  app.use(cookieParser());

  // OWASP A05: cabeceras seguras (CSP, HSTS, etc.)
  app.use(helmet());

  // Solo los orígenes declarados en CORS_ORIGINS pueden llamar a la API
  const origins = config
    .get<string>('CORS_ORIGINS', '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  app.enableCors({ origin: origins, credentials: true });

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
