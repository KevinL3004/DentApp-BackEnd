import { NestFactory } from '@nestjs/core';
import { isUUID } from 'class-validator';
import { parseArgs } from 'node:util';
import { AppModule } from '../app.module';
import { mensajeDeError, UsoError } from './errores-cli';
import { AuditoriaService } from '../modules/auditoria/auditoria.service';
import { PrismaService } from '../prisma/prisma.service';
import { liberarDispositivos } from './dispositivos-liberar.core';

const USO =
  'Uso: npm run dispositivos:liberar -- --usuario <uuid> [--dispositivo <uuid>]';

/** Libera cupo de dispositivos de sync de un usuario (ver docs/runbook-agenda.md). */
async function main() {
  const { values } = parseArgs({
    options: { usuario: { type: 'string' }, dispositivo: { type: 'string' } },
  });
  if (!values.usuario || !isUUID(values.usuario)) {
    throw new UsoError(`Falta --usuario <uuid>. ${USO}`);
  }
  if (values.dispositivo !== undefined && !isUUID(values.dispositivo)) {
    throw new UsoError(`--dispositivo debe ser un uuid. ${USO}`);
  }
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error'],
  });
  try {
    const n = await liberarDispositivos(
      app.get(PrismaService),
      app.get(AuditoriaService),
      values.usuario,
      values.dispositivo,
    );
    console.log(`Dispositivos liberados: ${n}.`);
  } finally {
    await app.close();
  }
}

main().catch((e: unknown) => {
  console.error(mensajeDeError(e));
  process.exit(1);
});
