import { ArgumentsHost, Catch, ExceptionFilter } from '@nestjs/common';
import { ThrottlerException } from '@nestjs/throttler';
import type { Response } from 'express';

/** El 429 del límite de peticiones usa la forma estándar `{statusCode, codigo, mensaje}`. */
@Catch(ThrottlerException)
export class ThrottlerExceptionFilter implements ExceptionFilter {
  catch(_: ThrottlerException, host: ArgumentsHost) {
    // `Retry-After` ya lo fijó el guard antes de lanzar la excepción.
    host.switchToHttp().getResponse<Response>().status(429).json({
      statusCode: 429,
      codigo: 'DEMASIADOS_INTENTOS',
      mensaje: 'Demasiados intentos. Espera un momento e inténtalo de nuevo',
    });
  }
}
