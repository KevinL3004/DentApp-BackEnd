import { NestFactory } from '@nestjs/core';
import { isUUID } from 'class-validator';
import { parseArgs } from 'node:util';
import { AppModule } from '../app.module';
import { mensajeDeError, UsoError } from './errores-cli';
import { AuditoriaService } from '../modules/auditoria/auditoria.service';
import { PrismaService } from '../prisma/prisma.service';
import { renovarEpoca } from './nueva-epoca-sync.core';

const USO =
  'Uso: npm run sync:nueva-epoca -- --clinica <uuid>   (o --todas para todas las clínicas)';

/** Renueva la época del cursor de sync tras restaurar un respaldo (ver docs/runbook-agenda.md). */
async function main() {
  const { values } = parseArgs({
    options: { clinica: { type: 'string' }, todas: { type: 'boolean' } },
  });
  if (!values.todas && !(values.clinica && isUUID(values.clinica))) {
    throw new UsoError(`Falta --clinica <uuid> o --todas. ${USO}`);
  }
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error'],
  });
  try {
    const n = await renovarEpoca(
      app.get(PrismaService),
      app.get(AuditoriaService),
      values.todas ? undefined : values.clinica,
    );
    console.log(
      `Época renovada en ${n} clínica(s). Los teléfonos harán la carga inicial.`,
    );
  } finally {
    await app.close();
  }
}

main().catch((e: unknown) => {
  console.error(mensajeDeError(e));
  process.exit(1);
});
