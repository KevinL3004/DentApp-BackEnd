import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Req,
  Res,
  StreamableFile,
} from '@nestjs/common';
import type { Response } from 'express';
import { PERSONAL } from '../agenda/permisos';
import type { RequestAutenticada } from '../auth/auth.tipos';
import { Roles } from '../auth/decoradores';
import { ArchivosService, MetaAuditoria } from './archivos.service';

export const metaArchivo = (req: RequestAutenticada): MetaAuditoria => ({
  ip: req.ip ?? null,
  userAgent: req.headers['user-agent'] ?? null,
  cliente: req.usuario.cliente,
});

@Controller('archivos')
@Roles(...PERSONAL)
export class ArchivosController {
  constructor(private readonly archivos: ArchivosService) {}

  @Get(':id/url')
  async url(
    @Req() req: RequestAutenticada,
    @Res({ passthrough: true }) res: Response,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    res.setHeader('Cache-Control', 'no-store');
    return this.archivos.emitirUrl(
      req.usuario.clinicaId,
      id,
      { usuarioId: req.usuario.id },
      metaArchivo(req),
    );
  }

  /** Descarga por la API (respaldo): `no-store`, sin referrer. */
  @Get(':id/contenido')
  async contenido(
    @Req() req: RequestAutenticada,
    @Res({ passthrough: true }) res: Response,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    const { cuerpo, mime } = await this.archivos.abrirContenido(
      req.usuario.clinicaId,
      id,
      { usuarioId: req.usuario.id },
      metaArchivo(req),
    );
    res.set({
      'Content-Type': mime,
      'Content-Length': String(cuerpo.length),
      'Content-Disposition': 'inline',
      'Cache-Control': 'private, no-store',
      'Referrer-Policy': 'no-referrer',
    });
    return new StreamableFile(cuerpo);
  }
}
