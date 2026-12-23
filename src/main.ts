import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { configurarApp } from './app.setup';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  configurarApp(app);
  app.enableShutdownHooks();

  const port = app.get(ConfigService).get<number>('PORT', 3001);
  const servidor = await app.listen(port);
  // Detrás de Cloudflare y del balanceador de Render, un keep-alive de Node (5 s) menor que el
  // suyo provoca 502 intermitentes: se mantiene la conexión más tiempo que los proxies (>60 s).
  servidor.keepAliveTimeout = 65_000;
  servidor.headersTimeout = 66_000;
  Logger.log(`DentApp API escuchando en el puerto ${port}`, 'Bootstrap');
}
void bootstrap();
