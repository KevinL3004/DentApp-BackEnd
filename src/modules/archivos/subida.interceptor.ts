import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { errorAgenda } from '../agenda/errores';
import { MAX_BYTES } from './imagen';

const Base = FileInterceptor('archivo', {
  storage: memoryStorage(),
  limits: { fileSize: MAX_BYTES, files: 1, fields: 10, parts: 12 },
}) as new () => NestInterceptor;

/** Subida multipart de UNA imagen (campo `archivo`, ≤ 5 MB, en memoria) con errores de negocio uniformes. */
@Injectable()
export class SubidaImagenInterceptor extends Base {
  async intercept(ctx: ExecutionContext, next: CallHandler) {
    try {
      return await super.intercept(ctx, next);
    } catch (e) {
      const codigo = (e as { code?: string })?.code;
      if (
        codigo === 'LIMIT_FILE_SIZE' ||
        (e as { status?: number })?.status === 413
      ) {
        throw errorAgenda(
          413,
          'ARCHIVO_MUY_GRANDE',
          'La imagen supera los 5 MB',
        );
      }
      if (typeof codigo === 'string' && codigo.startsWith('LIMIT_')) {
        throw errorAgenda(422, 'ARCHIVO_INVALIDO', 'Subida no válida');
      }
      throw e;
    }
  }
}
