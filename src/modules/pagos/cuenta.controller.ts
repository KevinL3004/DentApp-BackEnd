import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { LimiteUsuarioService } from '../../common/limite-usuario.service';
import { metaDeRequest } from '../agenda/meta';
import { PERSONAL } from '../agenda/permisos';
import { metaArchivo } from '../archivos/archivos.controller';
import { SubidaImagenInterceptor } from '../archivos/subida.interceptor';
import type { RequestAutenticada } from '../auth/auth.tipos';
import { Roles } from '../auth/decoradores';
import { CuentaService } from './cuenta.service';
import { RegistrarPagoDto } from './pagos.dto';

@Controller()
export class CuentaController {
  constructor(
    private readonly servicio: CuentaService,
    private readonly limite: LimiteUsuarioService,
  ) {}

  @Post('pacientes/:id/abonos')
  @Roles(...PERSONAL)
  @Throttle({ default: { limit: 30, ttl: 60_000 } }) // por IP: la clínica comparte red; el tope por usuario es 10/min
  @Header('Cache-Control', 'no-store')
  abonar(
    @Req() req: RequestAutenticada,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RegistrarPagoDto,
  ) {
    this.limite.consumir('abono', req.usuario.id, 1, 10, 60_000);
    return this.servicio.registrarAbono(
      req.usuario,
      id,
      dto,
      metaDeRequest(req),
    );
  }

  @Get('pacientes/:id/estado-cuenta')
  @Roles(...PERSONAL)
  @Header('Cache-Control', 'no-store')
  estadoCuenta(
    @Req() req: RequestAutenticada,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    this.limite.consumir('estado-cuenta', req.usuario.id, 1, 60, 60_000);
    return this.servicio.estadoCuenta(req.usuario, id, metaArchivo(req));
  }

  @Post('pagos/:id/comprobante')
  @Roles(...PERSONAL)
  @Header('Cache-Control', 'no-store')
  @UseInterceptors(SubidaImagenInterceptor)
  comprobante(
    @Req() req: RequestAutenticada,
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile() archivo?: Express.Multer.File,
  ) {
    this.limite.consumir('comprobante', req.usuario.id, 1, 20, 60_000);
    return this.servicio.adjuntarComprobante(
      req.usuario,
      id,
      archivo?.buffer,
      metaArchivo(req),
    );
  }
}
