import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
} from '@nestjs/common';
import type { Response } from 'express';
import { ReintentarException } from '../modules/agenda/comando';

/** 503 REINTENTAR con `Retry-After: 2` (H-06). */
@Catch(ReintentarException)
export class ReintentarFilter implements ExceptionFilter {
  catch(e: HttpException, host: ArgumentsHost) {
    host
      .switchToHttp()
      .getResponse<Response>()
      .status(503)
      .setHeader('Retry-After', '2')
      .json(e.getResponse());
  }
}
