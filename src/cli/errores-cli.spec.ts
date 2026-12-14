import { mensajeDeError, UsoError } from './errores-cli';

describe('mensajeDeError (CLI)', () => {
  it('un error de uso muestra su mensaje (es nuestro y útil)', () => {
    expect(mensajeDeError(new UsoError('Falta --usuario <uuid>'))).toBe(
      'Falta --usuario <uuid>',
    );
  });

  it('cualquier otro error muestra solo un texto genérico con clase y código, nunca el mensaje', () => {
    class PrismaClientKnownRequestError extends Error {
      code = 'P2002';
    }
    const e = new PrismaClientKnownRequestError(
      'Unique constraint failed on telefono +50255551234 de Juan',
    );
    const m = mensajeDeError(e);
    expect(m).toContain('PrismaClientKnownRequestError');
    expect(m).toContain('P2002');
    expect(m).not.toMatch(/Juan|50255551234|telefono/);
    expect(mensajeDeError({ secreto: 'dato' })).not.toContain('dato');
  });
});
