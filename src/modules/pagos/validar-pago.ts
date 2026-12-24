import { Prisma } from '../../generated/prisma/client';
import { MedioPago } from '../../generated/prisma/enums';
import { montoACentavos } from '../../common/dinero';
import { errorAgenda } from '../agenda/errores';

const MS_DIA = 86_400_000;

/** Validaciones comunes de un pago o abono: monto, fecha y referencia (normalizada). 422 con códigos de agenda. */
export function validarDatosPago(
  dto: {
    monto: string;
    pagadoEn: string;
    medio: MedioPago;
    referencia?: string;
  },
  maximoCentavos: number,
): { centavos: number; pagadoEn: Date; referencia: string | null } {
  const centavos = montoACentavos(dto.monto, maximoCentavos);
  if (centavos <= 0)
    throw errorAgenda(
      422,
      'MONTO_INVALIDO',
      'El monto debe ser mayor que cero',
    );
  const pagadoEn = new Date(dto.pagadoEn);
  const ahora = Date.now();
  if (
    pagadoEn.getTime() < ahora - 60 * MS_DIA ||
    pagadoEn.getTime() > ahora + 5 * 60_000
  ) {
    throw errorAgenda(
      422,
      'FECHA_PAGO_INVALIDA',
      'Fecha de pago fuera de rango',
    );
  }
  if (dto.medio !== 'EFECTIVO' && !dto.referencia) {
    throw errorAgenda(
      422,
      'REFERENCIA_REQUERIDA',
      'Falta la referencia o boleta',
    );
  }
  const referencia = dto.referencia
    ? dto.referencia.replace(/\s+/g, '').toUpperCase()
    : null;
  return { centavos, pagadoEn, referencia };
}

/** 409 si otro pago vigente de la clínica ya usa esa referencia con ese medio (la BD lo respalda). */
export async function exigirReferenciaLibre(
  tx: Prisma.TransactionClient,
  clinicaId: string,
  medio: MedioPago,
  referencia: string | null,
): Promise<void> {
  if (medio === 'EFECTIVO' || !referencia) return;
  const dup = await tx.pago.findFirst({
    where: {
      clinicaId,
      medio,
      referencia,
      anuladoEn: null,
      borradoEn: null,
    },
    select: { id: true },
  });
  if (dup)
    throw errorAgenda(
      409,
      'REFERENCIA_DUPLICADA',
      'Esa referencia ya está registrada',
    );
}

/** Tope por pago en centavos (`PAGO_MONTO_MAXIMO` en quetzales): única definición. */
export const maximoPagoCentavos = (config: {
  getOrThrow<T>(clave: string): T;
}) => config.getOrThrow<number>('PAGO_MONTO_MAXIMO') * 100;
