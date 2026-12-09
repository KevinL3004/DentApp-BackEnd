import { ArgumentsHost, Catch, HttpException, Logger } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import type { Response } from 'express';

/**
 * Filtro global (B-2): cualquier error que no sea una `HttpException` responde 500 genérico y solo
 * se registra la clase y el código del error, nunca `message` ni `meta`/argumentos (los errores de
 * Prisma pueden incluir valores de la consulta: nombres, teléfonos…). Las `HttpException` siguen
 * el camino normal de Nest.
 */
@Catch()
export class TodasExcepcionesFilter extends BaseExceptionFilter {
  private readonly log = new Logger('Excepciones');

  catch(exception: unknown, host: ArgumentsHost) {
    if (exception instanceof HttpException) {
      super.catch(exception, host);
      return;
    }
    const clase =
      (exception as { constructor?: { name?: string } } | null)?.constructor
        ?.name ?? 'desconocido';
    const codigo = (exception as { code?: unknown } | null)?.code;
    this.log.error(`${clase}${typeof codigo === 'string' ? ` ${codigo}` : ''}`);
    host.switchToHttp().getResponse<Response>().status(500).json({
      statusCode: 500,
      codigo: 'ERROR_INTERNO',
      mensaje: 'Error interno',
    });
  }
}
