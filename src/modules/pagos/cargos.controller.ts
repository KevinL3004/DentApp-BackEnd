import {
  Body,
  Controller,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
} from '@nestjs/common';
import { metaDeRequest } from '../agenda/meta';
import { GESTORES, PERSONAL } from '../agenda/permisos';
import type { RequestAutenticada } from '../auth/auth.tipos';
import { Roles } from '../auth/decoradores';
import { CargosService } from './cargos.service';
import {
  AjustarMontoDto,
  AnularPagoDto,
  ExonerarCargoDto,
  RegistrarPagoDto,
} from './pagos.dto';

@Controller()
export class CargosController {
  constructor(private readonly servicio: CargosService) {}

  @Post('cargos/:id/ajustar-monto')
  @HttpCode(200)
  @Roles(...GESTORES)
  ajustar(
    @Req() req: RequestAutenticada,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AjustarMontoDto,
  ) {
    return this.servicio.ajustarMonto(req.usuario, id, dto, metaDeRequest(req));
  }

  @Post('cargos/:id/exonerar')
  @HttpCode(200)
  @Roles(...GESTORES)
  exonerar(
    @Req() req: RequestAutenticada,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ExonerarCargoDto,
  ) {
    return this.servicio.exonerar(req.usuario, id, dto, metaDeRequest(req));
  }

  @Post('cargos/:id/pagos')
  @Roles(...PERSONAL)
  pagar(
    @Req() req: RequestAutenticada,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RegistrarPagoDto,
  ) {
    return this.servicio.registrarPago(
      req.usuario,
      id,
      dto,
      metaDeRequest(req),
    );
  }

  @Post('pagos/:id/anular')
  @HttpCode(200)
  @Roles(...GESTORES)
  anular(
    @Req() req: RequestAutenticada,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AnularPagoDto,
  ) {
    return this.servicio.anularPago(req.usuario, id, dto, metaDeRequest(req));
  }
}
