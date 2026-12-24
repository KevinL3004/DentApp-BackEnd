import { Injectable } from '@nestjs/common';
import { RelacionPortal } from '../../generated/prisma/enums';
import { errorApi } from '../../common/error-api';
import { partesLocales } from '../../common/zona';
import { PrismaService } from '../../prisma/prisma.service';
import type { CuentaAutenticada } from '../auth/auth.tipos';

export interface ContextoPortal {
  enlaceId: string;
  clinicaId: string;
  pacienteId: string;
  relacion: RelacionPortal;
}

const noEncontrado = () => errorApi(404, 'NO_ENCONTRADO', 'No encontrado');

/** `true` si la persona nacida en `nacimiento` (fecha de calendario, UTC) tiene ≥ 18 años en `zona`. */
export function esMayorDeEdad(
  nacimiento: Date,
  zona: string,
  ahoraMs = Date.now(),
): boolean {
  const hoy = partesLocales(ahoraMs, zona);
  const y = nacimiento.getUTCFullYear();
  const m = nacimiento.getUTCMonth() + 1;
  const d = nacimiento.getUTCDate();
  const cumple = hoy.m > m || (hoy.m === m && hoy.d >= d);
  return hoy.y - y - (cumple ? 0 : 1) >= 18;
}

/**
 * ÚNICO punto de resolución del acceso a un paciente desde el portal (§2.4.4). Carga el enlace con
 * `id = :enlaceId AND cuenta = :cuenta AND revocadoEn IS NULL`, exige clínica con portal activo y,
 * para TUTOR, que el menor siga siendo menor en la zona de la clínica. Cualquier fallo es el mismo
 * 404 uniforme (no revela si el enlace existe, es de otra cuenta, está revocado o suspendido).
 * Los servicios del portal reciben SOLO este contexto, nunca ids de paciente o clínica del cliente.
 */
@Injectable()
export class ContextoPortalService {
  constructor(private readonly prisma: PrismaService) {}

  async contextoPortal(
    cuenta: Pick<CuentaAutenticada, 'id'>,
    enlaceId: string,
  ): Promise<ContextoPortal> {
    const enlace = await this.prisma.enlacePortal.findFirst({
      where: {
        id: enlaceId,
        cuentaPacienteId: cuenta.id,
        revocadoEn: null,
        borradoEn: null,
      },
      include: {
        paciente: { select: { fechaNacimiento: true, borradoEn: true } },
      },
    });
    if (!enlace || enlace.paciente.borradoEn) throw noEncontrado();
    const clinica = await this.prisma.clinica.findFirst({
      where: { id: enlace.clinicaId, portalActivo: true, borradoEn: null },
      select: { zonaHoraria: true },
    });
    if (!clinica) throw noEncontrado();
    if (enlace.relacion === 'TUTOR') {
      // Fail secure: sin fecha de nacimiento no se puede comprobar la minoría de edad.
      const nacimiento = enlace.paciente.fechaNacimiento;
      if (!nacimiento || esMayorDeEdad(nacimiento, clinica.zonaHoraria)) {
        throw noEncontrado();
      }
    }
    return {
      enlaceId: enlace.id,
      clinicaId: enlace.clinicaId,
      pacienteId: enlace.pacienteId,
      relacion: enlace.relacion,
    };
  }
}
