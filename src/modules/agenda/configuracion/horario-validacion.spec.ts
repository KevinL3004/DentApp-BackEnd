import { DiaEntrada, validarDias } from './horario-validacion';

const semana = (f?: (d: DiaEntrada[]) => void) => {
  const d: DiaEntrada[] = [1, 2, 3, 4, 5].map((n) => ({
    dia: n,
    abierto: true,
    apertura: 480,
    cierre: 1020,
    pausaInicio: 720,
    pausaFin: 780,
  }));
  d.push({ dia: 6, abierto: false }, { dia: 7, abierto: false });
  f?.(d);
  return d;
};

describe('validarDias (HORARIO_INVALIDO)', () => {
  it('acepta una semana válida', () =>
    expect(validarDias(semana())).toHaveLength(7));
  it.each([
    ['menos de 7 días', (d: DiaEntrada[]) => d.pop()],
    [
      'días desordenados',
      (d: DiaEntrada[]) => {
        d[0].dia = 2;
      },
    ],
    [
      'apertura >= cierre',
      (d: DiaEntrada[]) => {
        d[0].apertura = 1020;
      },
    ],
    [
      'minutos no múltiplos de 15',
      (d: DiaEntrada[]) => {
        d[0].apertura = 481;
      },
    ],
    [
      'cierre mayor a 24 h',
      (d: DiaEntrada[]) => {
        d[0].cierre = 1455;
      },
    ],
    [
      'pausa fuera de la jornada',
      (d: DiaEntrada[]) => {
        d[0].pausaInicio = 480;
      },
    ],
    [
      'pausa a medias',
      (d: DiaEntrada[]) => {
        delete d[0].pausaFin;
      },
    ],
    [
      'pausa invertida',
      (d: DiaEntrada[]) => {
        d[0].pausaInicio = 780;
        d[0].pausaFin = 720;
      },
    ],
    [
      'día cerrado con horas',
      (d: DiaEntrada[]) => {
        d[5].apertura = 480;
      },
    ],
    [
      'abierto sin horas',
      (d: DiaEntrada[]) => {
        delete d[0].apertura;
      },
    ],
  ])('rechaza: %s', (_n, f) => {
    expect(() => validarDias(semana(f))).toThrow();
  });
  it('un día sin pausa es válido', () => {
    expect(
      validarDias(
        semana((d) => {
          delete d[0].pausaInicio;
          delete d[0].pausaFin;
        }),
      )[0].pausaInicio,
    ).toBeUndefined();
  });
});
