import { Prisma } from '../../generated/prisma/client';
import { Rol } from '../../generated/prisma/enums';
import { errorAgenda, noEncontrado } from './errores';

/** Referencias de la clínica del actor. Inexistente o de otra clínica → 404; existente pero no válida → 422. */
export async function exigirPaciente(
  tx: Prisma.TransactionClient,
  clinicaId: string,
  id: string,
) {
  const p = await tx.paciente.findFirst({
    where: { id, clinicaId, borradoEn: null },
  });
  if (!p) throw noEncontrado();
  return p;
}

export async function exigirDoctor(
  tx: Prisma.TransactionClient,
  clinicaId: string,
  id: string,
) {
  const u = await tx.usuario.findFirst({
    where: { id, clinicaId },
    select: { id: true, rol: true, borradoEn: true },
  });
  if (!u) throw noEncontrado();
  if (u.borradoEn || u.rol !== Rol.DOCTOR) {
    throw errorAgenda(422, 'DOCTOR_NO_VALIDO', 'Doctor no disponible');
  }
  return u;
}

export async function exigirSillon(
  tx: Prisma.TransactionClient,
  clinicaId: string,
  id: string,
) {
  const s = await tx.sillon.findFirst({ where: { id, clinicaId } });
  if (!s) throw noEncontrado();
  if (s.borradoEn || !s.activo)
    throw errorAgenda(422, 'SILLON_NO_VALIDO', 'Sillón no disponible');
  return s;
}

export async function exigirEntradaCatalogo(
  tx: Prisma.TransactionClient,
  clinicaId: string,
  id: string,
  catalogo: 'ORIGEN_PACIENTE' | 'MOTIVO_CANCELACION',
) {
  const e = await tx.catalogoEntrada.findFirst({ where: { id, clinicaId } });
  if (!e) throw noEncontrado();
  if (e.borradoEn || !e.activo || e.catalogo !== catalogo) {
    throw errorAgenda(422, 'CATALOGO_NO_VALIDO', 'Opción no disponible');
  }
  return e;
}

export async function exigirCita(
  tx: Prisma.TransactionClient,
  clinicaId: string,
  id: string,
) {
  const c = await tx.cita.findFirst({
    where: { id, clinicaId, borradoEn: null },
  });
  if (!c) throw noEncontrado();
  return c;
}
