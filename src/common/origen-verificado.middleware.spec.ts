import { exigirOrigenVerificado } from './origen-verificado.middleware';

function ejecutar(
  secretos: string[],
  req: { method?: string; path?: string; headers?: Record<string, unknown> },
) {
  const next = jest.fn();
  const json = jest.fn();
  const res = { status: jest.fn().mockReturnValue({ json }) };
  exigirOrigenVerificado(secretos)(
    {
      method: 'POST',
      path: '/api/v1/auth/login',
      headers: {},
      ...req,
    } as never,
    res as never,
    next,
  );
  return { next, res, json };
}

describe('exigirOrigenVerificado', () => {
  const secreto = 'a'.repeat(40);

  it('rechaza con 403 genérico sin la cabecera', () => {
    const { next, res, json } = ejecutar([secreto], {});
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
    expect(json).toHaveBeenCalledWith({
      statusCode: 403,
      codigo: 'ORIGEN_NO_VERIFICADO',
      mensaje: 'Prohibido',
    });
  });

  it('rechaza un secreto incorrecto o de otro largo', () => {
    expect(
      ejecutar([secreto], {
        headers: { 'x-origen-verificado': 'b'.repeat(40) },
      }).next,
    ).not.toHaveBeenCalled();
    expect(
      ejecutar([secreto], { headers: { 'x-origen-verificado': 'corto' } }).next,
    ).not.toHaveBeenCalled();
  });

  it('deja pasar con el secreto correcto, también con el anterior durante una rotación', () => {
    const nuevo = 'n'.repeat(40);
    expect(
      ejecutar([nuevo, secreto], {
        headers: { 'x-origen-verificado': secreto },
      }).next,
    ).toHaveBeenCalled();
    expect(
      ejecutar([nuevo, secreto], { headers: { 'x-origen-verificado': nuevo } })
        .next,
    ).toHaveBeenCalled();
  });

  it('exime solo GET /api/v1/health (health check de Render)', () => {
    expect(
      ejecutar([secreto], { method: 'GET', path: '/api/v1/health' }).next,
    ).toHaveBeenCalled();
    expect(
      ejecutar([secreto], { method: 'POST', path: '/api/v1/health' }).next,
    ).not.toHaveBeenCalled();
    expect(
      ejecutar([secreto], { method: 'GET', path: '/api/v1/agenda/citas' }).next,
    ).not.toHaveBeenCalled();
  });

  it('un secreto vacío no valida nada', () => {
    expect(
      ejecutar([''], { headers: { 'x-origen-verificado': '' } }).next,
    ).not.toHaveBeenCalled();
  });
});
