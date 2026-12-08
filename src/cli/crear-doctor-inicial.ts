import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { isEmail } from 'class-validator';
import { parseArgs } from 'node:util';
import { AppModule } from '../app.module';
import { inicializarAgendaClinica } from '../modules/agenda/inicializar-clinica';
import { AuditoriaService } from '../modules/auditoria/auditoria.service';
import { generarPasswordTemporal } from '../modules/auth/cripto';
import { PasswordService } from '../modules/auth/password.service';
import { PrismaService } from '../prisma/prisma.service';

const USO =
  'Uso: npm run init:doctor -- --clinica "Nombre" --nombre "Dr. X" --correo x@y.com --colegiado 1234';

/**
 * Inicializa una clínica nueva con su primer DOCTOR (RN-12). No hay endpoint ni pantalla.
 * Imprime la contraseña temporal una sola vez por stdout; nunca se registra en logs.
 */
async function main() {
  const { values } = parseArgs({
    options: {
      clinica: { type: 'string' },
      nombre: { type: 'string' },
      correo: { type: 'string' },
      colegiado: { type: 'string' },
    },
  });
  const clinica = values.clinica?.trim();
  const nombre = values.nombre?.trim();
  const correo = values.correo?.trim().toLowerCase();
  const colegiado = values.colegiado?.trim();
  if (!clinica || !nombre || !correo || !colegiado) {
    throw new Error(`Faltan argumentos. ${USO}`);
  }
  if (!isEmail(correo) || correo.length > 254) {
    throw new Error('El correo no es válido');
  }

  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error'],
  });
  try {
    const prisma = app.get(PrismaService);
    if (await prisma.usuario.findUnique({ where: { correo } })) {
      throw new Error('Ya existe un usuario con ese correo; no se creó nada');
    }
    const passwordTemporal = generarPasswordTemporal();
    const passwords = app.get(PasswordService);
    const passwordHash = await passwords.hash(passwordTemporal);
    const auditoria = app.get(AuditoriaService);

    const usuario = await prisma.$transaction(async (tx) => {
      const c = await tx.clinica.create({ data: { nombre: clinica } });
      await inicializarAgendaClinica(tx, c.id);
      const u = await tx.usuario.create({
        data: {
          clinicaId: c.id,
          nombre,
          correo,
          colegiado,
          rol: 'DOCTOR',
          passwordHash,
          debeCambiarPassword: true,
          passwordTemporalExpiraEn: passwords.vencimientoTemporal(),
          mfaActivo: false,
        },
      });
      await auditoria.registrar(
        {
          clinicaId: c.id,
          usuarioId: null,
          accion: 'USUARIO_CREADO',
          entidad: 'Usuario',
          entidadId: u.id,
          cambio: { origen: 'CLI', rol: 'DOCTOR' },
        },
        tx,
      );
      return u;
    });

    const horas = app
      .get(ConfigService)
      .getOrThrow<number>('PASSWORD_TEMPORAL_HORAS');
    process.stdout.write(
      `Clínica y DOCTOR creados.\n` +
        `  Usuario (correo): ${usuario.correo}\n` +
        `  Contraseña temporal (se muestra una sola vez): ${passwordTemporal}\n` +
        `  En el primer ingreso deberá configurar MFA y cambiar la contraseña (vence en ${horas} h).\n`,
    );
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
