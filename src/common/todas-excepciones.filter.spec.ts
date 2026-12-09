import { HttpException, Logger } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import { TodasExcepcionesFilter } from './todas-excepciones.filter';

function anfitrion() {
  const json = jest.fn();
  const res = { status: jest.fn().mockReturnThis(), json };
  const host = {
    switchToHttp: () => ({ getResponse: () => res, getRequest: () => ({}) }),
  };
  return { host, res, json };
}

describe('TodasExcepcionesFilter (B-2)', () => {
  let error: jest.SpyInstance;
  beforeEach(() => {
    error = jest.spyOn(Logger.prototype, 'error').mockImplementation();
  });
  afterEach(() => error.mockRestore());

  it('un error inesperado responde 500 genérico y solo registra clase y código, nunca el mensaje', () => {
    const filtro = new TodasExcepcionesFilter({} as never);
    class PrismaClientKnownRequestError extends Error {
      code = 'P2002';
      meta = { target: ['telefono'], valor: '+50255551234' };
    }
    const e = new PrismaClientKnownRequestError(
      'Unique constraint failed: Juan Pérez +50255551234',
    );
    const { host, res, json } = anfitrion();
    filtro.catch(e, host as never);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(json).toHaveBeenCalledWith({
      statusCode: 500,
      codigo: 'ERROR_INTERNO',
      mensaje: 'Error interno',
    });
    const registrado = JSON.stringify(error.mock.calls);
    expect(registrado).toContain('PrismaClientKnownRequestError');
    expect(registrado).toContain('P2002');
    expect(registrado).not.toMatch(/Juan|50255551234|telefono/);
  });

  it('un valor lanzado que no es Error tampoco filtra contenido', () => {
    const filtro = new TodasExcepcionesFilter({} as never);
    const { host, json } = anfitrion();
    filtro.catch({ secreto: 'dato' }, host as never);
    expect(json).toHaveBeenCalledWith({
      statusCode: 500,
      codigo: 'ERROR_INTERNO',
      mensaje: 'Error interno',
    });
    expect(JSON.stringify(error.mock.calls)).not.toContain('dato');
  });

  it('las excepciones HTTP conservan su respuesta (no se tocan)', () => {
    const base = jest
      .spyOn(BaseExceptionFilter.prototype, 'catch')
      .mockImplementation();
    const filtro = new TodasExcepcionesFilter({} as never);
    const e = new HttpException(
      { statusCode: 404, codigo: 'NO_ENCONTRADO', mensaje: 'x' },
      404,
    );
    const { host } = anfitrion();
    filtro.catch(e, host as never);
    expect(base).toHaveBeenCalledWith(e, host);
    expect(error).not.toHaveBeenCalled();
    base.mockRestore();
  });
});
