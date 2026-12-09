import { errorAgenda } from '../errores';

export interface DiaEntrada {
  dia: number;
  abierto: boolean;
  apertura?: number;
  cierre?: number;
  pausaInicio?: number;
  pausaFin?: number;
}

const invalido = () =>
  errorAgenda(422, 'HORARIO_INVALIDO', 'El horario no es válido');
const minutoValido = (n: unknown): n is number =>
  Number.isInteger(n) &&
  (n as number) >= 0 &&
  (n as number) <= 1440 &&
  (n as number) % 15 === 0;

/** Valida y normaliza `dias` (7 días ISO en orden). Un día cerrado solo lleva `dia` y `abierto`. */
export function validarDias(dias: DiaEntrada[]): DiaEntrada[] {
  if (!Array.isArray(dias) || dias.length !== 7) throw invalido();
  return dias.map((d, i) => {
    if (d.dia !== i + 1 || typeof d.abierto !== 'boolean') throw invalido();
    if (!d.abierto) {
      if (
        d.apertura !== undefined ||
        d.cierre !== undefined ||
        d.pausaInicio !== undefined ||
        d.pausaFin !== undefined
      )
        throw invalido();
      return { dia: d.dia, abierto: false };
    }
    if (
      !minutoValido(d.apertura) ||
      !minutoValido(d.cierre) ||
      d.apertura >= d.cierre
    )
      throw invalido();
    const salida: DiaEntrada = {
      dia: d.dia,
      abierto: true,
      apertura: d.apertura,
      cierre: d.cierre,
    };
    const hayPausa = d.pausaInicio !== undefined || d.pausaFin !== undefined;
    if (hayPausa) {
      if (
        !minutoValido(d.pausaInicio) ||
        !minutoValido(d.pausaFin) ||
        !(
          d.apertura < d.pausaInicio &&
          d.pausaInicio < d.pausaFin &&
          d.pausaFin < d.cierre
        )
      )
        throw invalido();
      salida.pausaInicio = d.pausaInicio;
      salida.pausaFin = d.pausaFin;
    }
    return salida;
  });
}
