import type { Prisma } from '../../generated/prisma/client';
import {
  limpiarAplicadoComoAbono,
  marcarAplicadoComoAbono,
} from './abono-anticipo';

function txFalsa(encontrados: string[]) {
  const findMany = jest
    .fn()
    .mockResolvedValue(encontrados.map((id) => ({ id })));
  const updateMany = jest.fn().mockResolvedValue({ count: encontrados.length });
  const tx = {
    cargo: { findMany, updateMany },
  } as unknown as Prisma.TransactionClient;
  return { tx, findMany, updateMany };
}

describe('anticipo aplicado como abono', () => {
  const ahora = new Date('2026-12-23T10:00:00Z');
  it('marca solo ANTICIPO/RESERVA vigentes con pagos vigentes, de la clínica', async () => {
    const { tx, findMany, updateMany } = txFalsa(['c1', 'c2']);
    expect(await marcarAplicadoComoAbono(tx, 'cli', 'cita', ahora)).toEqual([
      'c1',
      'c2',
    ]);
    expect(findMany).toHaveBeenCalledWith({
      where: {
        clinicaId: 'cli',
        citaId: 'cita',
        tipo: { in: ['ANTICIPO', 'RESERVA'] },
        estado: { in: ['PENDIENTE', 'PAGADO'] },
        aplicadoComoAbonoEn: null,
        borradoEn: null,
        pagos: { some: { anuladoEn: null, borradoEn: null } },
      },
      select: { id: true },
    });
    expect(updateMany).toHaveBeenCalledWith({
      where: {
        id: { in: ['c1', 'c2'] },
        clinicaId: 'cli',
        aplicadoComoAbonoEn: null,
      },
      data: { aplicadoComoAbonoEn: ahora, version: { increment: 1 } },
    });
  });
  it('sin cargos no escribe (idempotente)', async () => {
    const { tx, updateMany } = txFalsa([]);
    expect(await marcarAplicadoComoAbono(tx, 'cli', 'cita', ahora)).toEqual([]);
    expect(updateMany).not.toHaveBeenCalled();
  });
  it('limpia solo los marcados y filtra por clínica', async () => {
    const { tx, findMany, updateMany } = txFalsa(['c1']);
    expect(await limpiarAplicadoComoAbono(tx, 'cli', 'cita')).toEqual(['c1']);
    expect(findMany).toHaveBeenCalledWith({
      where: {
        clinicaId: 'cli',
        citaId: 'cita',
        tipo: { in: ['ANTICIPO', 'RESERVA'] },
        aplicadoComoAbonoEn: { not: null },
        borradoEn: null,
      },
      select: { id: true },
    });
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['c1'] }, clinicaId: 'cli' },
      data: { aplicadoComoAbonoEn: null, version: { increment: 1 } },
    });
  });
  it('limpiar sin marcados no escribe', async () => {
    const { tx, updateMany } = txFalsa([]);
    expect(await limpiarAplicadoComoAbono(tx, 'cli', 'cita')).toEqual([]);
    expect(updateMany).not.toHaveBeenCalled();
  });
});
