import { estadoPortal } from './estado-portal';

describe('estadoPortal', () => {
  it('SOLICITADA sin comprobante: pago pendiente', () => {
    expect(estadoPortal('SOLICITADA', false)).toBe('APARTADA_PAGO_PENDIENTE');
  });
  it('SOLICITADA con comprobante pendiente: en revisión', () => {
    expect(estadoPortal('SOLICITADA', true)).toBe('APARTADA_EN_REVISION');
  });
  it.each(['AGENDADA', 'CONFIRMADA', 'ATENDIDA', 'NO_ASISTIO', 'CANCELADA'])(
    '%s se muestra igual (el comprobante no cambia otros estados)',
    (e) => {
      expect(estadoPortal(e, true)).toBe(e);
      expect(estadoPortal(e, false)).toBe(e);
    },
  );
  it('un estado desconocido no filtra ni inventa nada', () => {
    expect(estadoPortal('OTRO', false)).toBe('AGENDADA');
  });
});
