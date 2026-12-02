import { NestFactory } from '@nestjs/core';
import { parseArgs } from 'node:util';
import { AppModule } from '../app.module';
import { AuditoriaService } from '../modules/auditoria/auditoria.service';
import { PasswordService } from '../modules/auth/password.service';
import { SesionesService } from '../modules/auth/sesiones.service';
import { PrismaService } from '../prisma/prisma.service';
import { desbloquearUsuario } from './desbloquear-usuario.core';

const USO =
  'Uso: npm run desbloquear:usuario -- --correo usuario@clinica.gt [--reasignar-password]';

/**
 * Procedimiento de emergencia: desbloquea a un usuario (bloqueo por intentos) y, con
 * --reasignar-password, le emite una contraseña temporal nueva (p. ej. el único doctor
 * dejó vencer la suya). Auditado con origen CLI; no cambia la política de bloqueo.
 */
async function main() {
  const { values } = parseArgs({
    options: {
      correo: { type: 'string' },
      'reasignar-password': { type: 'boolean', default: false },
    },
  });
  const correo = values.correo?.trim().toLowerCase();
  if (!correo) throw new Error(`Falta --correo. ${USO}`);

  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error'],
  });
  try {
    const r = await desbloquearUsuario(
      {
        prisma: app.get(PrismaService),
        passwords: app.get(PasswordService),
        sesiones: app.get(SesionesService),
        auditoria: app.get(AuditoriaService),
      },
      { correo, reasignarPassword: values['reasignar-password'] === true },
    );
    process.stdout.write('Usuario desbloqueado.\n');
    if (r.passwordTemporal && r.venceEn) {
      process.stdout.write(
        `  Contraseña temporal (se muestra una sola vez): ${r.passwordTemporal}\n` +
          `  Vence: ${r.venceEn.toISOString()}\n` +
          `  Sus sesiones fueron cerradas; deberá cambiarla en el siguiente ingreso.\n`,
      );
    }
  } finally {
    await app.close();
  }
}

main().catch((e: unknown) => {
  process.stderr.write(
    `Error: ${e instanceof Error ? e.message : 'desconocido'}\n`,
  );
  process.exit(1);
});
