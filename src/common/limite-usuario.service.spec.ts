import { estadoDeError } from '../../test/helpers/llamadas';
import { LimiteUsuarioService } from './limite-usuario.service';

describe('LimiteUsuarioService', () => {
  it('consume por usuario y clave; rechaza al pasar el máximo; otro usuario no se ve afectado', () => {
    const l = new LimiteUsuarioService();
    l.consumir('x', 'u1', 5, 10, 60_000);
    l.consumir('x', 'u1', 5, 10, 60_000);
    expect(estadoDeError(() => l.consumir('x', 'u1', 1, 10, 60_000))).toBe(429);
    expect(() => l.consumir('x', 'u2', 1, 10, 60_000)).not.toThrow();
    expect(() => l.consumir('y', 'u1', 1, 10, 60_000)).not.toThrow();
  });
  it('la ventana se reinicia', () => {
    jest.useFakeTimers();
    const l = new LimiteUsuarioService();
    l.consumir('x', 'u', 10, 10, 1000);
    jest.advanceTimersByTime(1001);
    expect(() => l.consumir('x', 'u', 10, 10, 1000)).not.toThrow();
    jest.useRealTimers();
  });
});
