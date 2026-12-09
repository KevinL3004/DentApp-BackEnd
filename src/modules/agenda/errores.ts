import { HttpException } from '@nestjs/common';

/** Error de agenda con la forma `{statusCode, codigo, mensaje, detalle?}` (detalle solo ids y horas). */
export function errorAgenda(
  statusCode: number,
  codigo: string,
  mensaje: string,
  detalle?: Record<string, unknown>,
): HttpException {
  return new HttpException(
    { statusCode, codigo, mensaje, ...(detalle ? { detalle } : {}) },
    statusCode,
  );
}

export const noEncontrado = () =>
  errorAgenda(404, 'NO_ENCONTRADO', 'Recurso no encontrado');
export const accionNoPermitida = () =>
  errorAgenda(403, 'ACCION_NO_PERMITIDA', 'Acción no permitida para tu rol');
export const idInvalido = () => errorAgenda(422, 'ID_INVALIDO', 'Id no válido');
export const versionDesactualizada = (actual: unknown) =>
  errorAgenda(409, 'VERSION_DESACTUALIZADA', 'La versión cambió', { actual });

/** Código de negocio de una HttpException de agenda, o undefined. */
export function codigoDe(e: unknown): string | undefined {
  if (e instanceof HttpException) {
    const r = e.getResponse() as { codigo?: string };
    return r?.codigo;
  }
  return undefined;
}
