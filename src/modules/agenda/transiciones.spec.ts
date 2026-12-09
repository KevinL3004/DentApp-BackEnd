import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  AccionCita,
  correccionValida,
  desdeCuando,
  EstadoCita,
  resultadoAccion,
} from './transiciones';

const casos = JSON.parse(
  readFileSync(
    join(__dirname, '../../../docs/agenda/transiciones-casos.json'),
    'utf8',
  ),
) as {
  toleranciaNoAsistioMin: number;
  acciones: { estado: EstadoCita; accion: AccionCita; resultado: string }[];
  tiempo: {
    accion: 'ATENDER' | 'NO_ASISTIO' | 'CANCELAR';
    inicio: string;
    ahora: string;
    resultado: string;
  }[];
  correccion: { desde: EstadoCita; hacia: EstadoCita; resultado: string }[];
};

describe('transiciones (casos compartidos)', () => {
  it.each(casos.acciones.map((c) => [`${c.estado} ${c.accion}`, c]))(
    '%s',
    (_n, c) => {
      expect(resultadoAccion(c.estado, c.accion) ?? 'OK').toBe(c.resultado);
    },
  );
  it.each(casos.correccion.map((c) => [`${c.desde} -> ${c.hacia}`, c]))(
    'corregir %s',
    (_n, c) => {
      expect(
        correccionValida(c.desde, c.hacia) ? 'OK' : 'TRANSICION_INVALIDA',
      ).toBe(c.resultado);
    },
  );
  it.each(casos.tiempo.map((c) => [`${c.accion} ${c.ahora}`, c]))(
    'tiempo %s',
    (_n, c) => {
      if (c.accion === 'CANCELAR') return;
      const inicio = Date.parse(c.inicio);
      const ok = Date.parse(c.ahora) >= desdeCuando(c.accion, inicio);
      expect(ok ? 'OK' : 'DEMASIADO_PRONTO').toBe(c.resultado);
    },
  );
});
