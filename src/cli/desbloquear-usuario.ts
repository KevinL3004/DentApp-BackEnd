import { NestFactory } from '@nestjs/core';
import { parseArgs } from 'node:util';
import { AppModule } from '../app.module';
import { AuditoriaService } from '../modules/auditoria/auditoria.service';
import { PrismaService } from '../prisma/prisma.service';

const USO = 'Uso: npm run desbloquear:usuario -- --correo usuario@clinica.gt';

/**
 * Procedimiento de emergencia: desbloquea a un usuario bloqueado por intentos fallidos
 * cuando nadie más puede hacerlo (p. ej. el único doctor de la clínica). Queda auditado
 * con origen CLI. No cambia la política de bloqueo ni imprime datos del usuario.
 */
async function main() {
  const { values } = parseArgs({ options: { correo: { type: 'string' } } });
  const correo = values.correo?.trim().toLowerCase();
  if (!correo) throw new Error(`Falta --correo. ${USO}`);

  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error'],
  });
  try {
    const prisma = app.get(PrismaService);
    const usuario = await prisma.usuario.findUnique({ where: { correo } });
    if (!usuario) throw new Error('No existe un usuario con ese correo');

    await prisma.$transaction(async (tx) => {
      await tx.usuario.updateMany({
        where: { id: usuario.id, clinicaId: usuario.clinicaId },
        data: { intentosFallidos: 0, bloqueadoHasta: null },
      });
      await app.get(AuditoriaService).registrar(
        {
          clinicaId: usuario.clinicaId,
          usuarioId: null,
          accion: 'USUARIO_DESBLOQUEADO',
          entidad: 'Usuario',
          entidadId: usuario.id,
          cambio: { origen: 'CLI' },
        },
        tx,
      );
    });
    process.stdout.write('Usuario desbloqueado.\n');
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
