import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { metaDeRequest } from '../../agenda/meta';
import { PERSONAL } from '../../agenda/permisos';
import { SubidaImagenInterceptor } from '../../archivos/subida.interceptor';
import type {
  CuentaAutenticada,
  RequestAutenticada,
  RequestPortal,
} from '../../auth/auth.tipos';
import { CuentaActual, Portal, Roles } from '../../auth/decoradores';
import { metaPortal } from '../citas/citas-portal.controller';
import { idRuta } from '../uuid-ruta';
import { ComprobantesAdminService } from './comprobantes-admin.service';
import { ComprobantesPortalService } from './comprobantes-portal.service';
import {
  ListarComprobantesQuery,
  RechazarComprobanteDto,
  SubirComprobanteDto,
  ValidarComprobanteDto,
} from './comprobantes.dto';

/** Paciente: sube el comprobante de la reserva de su cita (solo JPEG/PNG por bytes mágicos, ≤ 5 MB). */
@Portal()
@Controller('portal/enlaces/:e/citas/:c/comprobantes')
export class ComprobantesPortalController {
  constructor(private readonly servicio: ComprobantesPortalService) {}

  @Throttle({ default: { limit: 30, ttl: 3_600_000 } })
  @Post()
  @UseInterceptors(SubidaImagenInterceptor)
  subir(
    @CuentaActual() cuenta: CuentaAutenticada,
    @Param('e') e: string,
    @Param('c') c: string,
    @Body() dto: SubirComprobanteDto,
    @Req() req: RequestPortal,
    @UploadedFile() archivo?: Express.Multer.File,
  ) {
    return this.servicio.subir(
      cuenta,
      idRuta(e),
      idRuta(c),
      dto,
      archivo?.buffer,
      metaPortal(req),
    );
  }
}

/** Personal: bandeja «Pagos por validar» (DOCTOR, ENCARGADA y ASISTENTE, matriz G). */
@Controller('admin-portal/comprobantes')
@Roles(...PERSONAL)
export class ComprobantesAdminController {
  constructor(private readonly servicio: ComprobantesAdminService) {}

  @Get()
  listar(@Req() req: RequestAutenticada, @Query() q: ListarComprobantesQuery) {
    return this.servicio.listar(req.usuario, q.estado);
  }

  @Post(':id/validar')
  @HttpCode(200)
  validar(
    @Req() req: RequestAutenticada,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ValidarComprobanteDto,
  ) {
    return this.servicio.validar(req.usuario, id, dto, metaDeRequest(req));
  }

  @Post(':id/rechazar')
  @HttpCode(200)
  rechazar(
    @Req() req: RequestAutenticada,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RechazarComprobanteDto,
  ) {
    const m = metaDeRequest(req);
    return this.servicio.rechazar(req.usuario, id, dto, m);
  }
}
