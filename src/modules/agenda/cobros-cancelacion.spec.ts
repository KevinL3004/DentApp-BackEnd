import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  CausaPerdida,
  decidirCobroPorPerdida,
  ReservaViva,
} from './cobros-cancelacion';

const casos = JSON.parse(
  readFileSync(
    join(__dirname, '../../../docs/agenda/cobros-casos.json'),
    'utf8',
  ),
) as {
  casos: {
    nombre: string;
    causa: CausaPerdida;
    reserva: ReservaViva | null;
    esperado: { reserva: string; generaCancelacion: boolean };
  }[];
};

describe('cobro al perderse una cita (casos compartidos)', () => {
  it.each(casos.casos.map((c) => [c.nombre, c]))('%s', (_n, c) => {
    const r = decidirCobroPorPerdida(c.causa, c.reserva);
    expect({
      reserva: r.reserva,
      generaCancelacion: r.generaCancelacion,
    }).toEqual(c.esperado);
  });

  it('la clínica nunca genera cobro de cancelación', () => {
    for (const reserva of [
      null,
      { tipo: 'RESERVA', estado: 'PAGADO', conPagoVigente: true },
      { tipo: 'ANTICIPO', estado: 'PENDIENTE', conPagoVigente: false },
    ] as (ReservaViva | null)[]) {
      expect(decidirCobroPorPerdida('CLINICA', reserva).generaCancelacion).toBe(
        false,
      );
    }
  });
});
