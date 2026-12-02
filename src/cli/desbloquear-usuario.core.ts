import { PrismaService } from '../prisma/prisma.service';
import { AuditoriaService } from '../modules/auditoria/auditoria.service';
import { generarPasswordTemporal } from '../modules/auth/cripto';
import { PasswordService } from '../modules/auth/password.service';
import { SesionesService } from '../modules/auth/sesiones.service';

export interface ResultadoDesbloqueo {
  /** Solo con `reasignarPassword`: se muestra una vez y nunca se audita. */
  passwordTemporal?: string;
  venceEn?: Date;
}

/**
 * Procedimiento de emergencia (CLI). Desbloquea al usuario y, con `reasignarPassword`,
 * emite una contraseña temporal nueva (misma generación y vigencia que el alta), obliga a
 * cambiarla y revoca sus sesiones. Todo queda auditado con origen CLI, sin la contraseña.
 */
export async function desbloquearUsuario(
  deps: {
    prisma: PrismaService;
    passwords: PasswordService;
    sesiones: SesionesService;
    auditoria: AuditoriaService;
  },
  opciones: { correo: string; reasignarPassword: boolean },
): Promise<ResultadoDesbloqueo> {
  const { prisma, passwords, sesiones, auditoria } = deps;
  const usuario = await prisma.usuario.findUnique({
    where: { correo: opciones.correo },
  });
  if (!usuario) throw new Error('No existe un usuario con ese correo');

  let passwordTemporal: string | undefined;
  let passwordHash: string | undefined;
  if (opciones.reasignarPassword) {
    passwordTemporal = generarPasswordTemporal();
    passwordHash = await passwords.hash(passwordTemporal);
  }
  const venceEn = passwordHash ? passwords.vencimientoTemporal() : undefined;

  await prisma.$transaction(async (tx) => {
    const r = await tx.usuario.updateMany({
      where: { id: usuario.id, clinicaId: usuario.clinicaId },
      data: {
        intentosFallidos: 0,
        bloqueadoHasta: null,
        ...(passwordHash
          ? {
              passwordHash,
              debeCambiarPassword: true,
              passwordTemporalExpiraEn: venceEn,
            }
          : {}),
      },
    });
    if (r.count !== 1) throw new Error('No se pudo actualizar al usuario');
    await auditoria.registrar(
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
    if (passwordHash) {
      await sesiones.revocarDeUsuario(
        usuario.clinicaId,
        usuario.id,
        'PASSWORD_TEMPORAL',
        undefined,
        tx,
      );
      await auditoria.registrar(
        {
          clinicaId: usuario.clinicaId,
          usuarioId: null,
          accion: 'PASSWORD_TEMPORAL_ASIGNADA',
          entidad: 'Usuario',
          entidadId: usuario.id,
          cambio: { origen: 'CLI' },
        },
        tx,
      );
    }
  });
  return { passwordTemporal, venceEn };
}
