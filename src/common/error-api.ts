import { HttpException } from '@nestjs/common';

/** Error con la forma `{statusCode, codigo, mensaje}` acordada en el contrato. */
export function errorApi(
  statusCode: number,
  codigo: string,
  mensaje: string,
): HttpException {
  return new HttpException({ statusCode, codigo, mensaje }, statusCode);
}

export const noAutorizado = (codigo = 'SESION_INVALIDA') =>
  errorApi(401, codigo, 'Sesión no válida');
