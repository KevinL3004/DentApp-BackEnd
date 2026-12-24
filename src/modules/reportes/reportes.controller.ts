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
import { metaDeRequest } from '../agenda/meta';
import { PERSONAL } from '../agenda/permisos';
import type { RequestAutenticada } from '../auth/auth.tipos';
import { Roles } from '../auth/decoradores';
import { ReportesService } from './reportes.service';

@Controller()
export class ReportesController {
  constructor(private readonly reportes: ReportesService) {}

  /** PDF generado al vuelo; nunca se guarda ni se cachea. El nombre del archivo no lleva datos del paciente. */
  @Get('planes/:id/pdf')
  @Roles(...PERSONAL)
  async planPdf(
    @Req() req: RequestAutenticada,
    @Res({ passthrough: true }) res: Response,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    const pdf = await this.reportes.planPdf(
      req.usuario,
      id,
      metaDeRequest(req),
    );
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename="plan-${id.slice(0, 8)}.pdf"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    return new StreamableFile(pdf);
  }
}
