import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Req,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { contextoPeticion } from '../../../common/contexto';
import type { CuentaAutenticada } from '../../auth/auth.tipos';
import { CuentaActual, Portal, Public } from '../../auth/decoradores';
import {
  LIMITE_CLINICA_PUBLICA,
  LIMITE_PASSWORD_ACTUAL,
  LIMITE_REGISTRO_PORTAL,
  LIMITE_SOLICITAR_BORRADO,
} from './portal.constants';
import { ActualizarCuentaDto, EliminarCuentaDto } from './cuenta.dto';
import { CuentaService } from './cuenta.service';
import {
  RegistroPortalDto,
  SolicitarBorradoDto,
  SolicitudAccesoDto,
} from './registro.dto';
import { RegistroService } from './registro.service';

@Portal()
@Controller('portal')
export class PortalCuentaController {
  constructor(
    private readonly cuentas: CuentaService,
    private readonly registro: RegistroService,
  ) {}

  @Public()
  @Throttle(LIMITE_CLINICA_PUBLICA)
  @Get('clinicas/:slug')
  clinica(@Param('slug') slug: string) {
    return this.registro.clinicaPublica(slug);
  }

  @Public()
  @Throttle(LIMITE_REGISTRO_PORTAL)
  @HttpCode(202)
  @Post('registro')
  registrar(@Body() dto: RegistroPortalDto, @Req() req: Request) {
    return this.registro.registrar(dto, contextoPeticion(req));
  }

  @Public()
  @Throttle(LIMITE_SOLICITAR_BORRADO)
  @HttpCode(202)
  @Post('solicitar-borrado')
  solicitarBorrado(@Body() dto: SolicitarBorradoDto, @Req() req: Request) {
    return this.registro.solicitarBorrado(dto, contextoPeticion(req));
  }

  @Get('cuenta')
  obtener(@CuentaActual() cuenta: CuentaAutenticada) {
    return this.cuentas.obtener(cuenta.id);
  }

  @Throttle(LIMITE_PASSWORD_ACTUAL)
  @Patch('cuenta')
  actualizar(
    @Body() dto: ActualizarCuentaDto,
    @CuentaActual() cuenta: CuentaAutenticada,
    @Req() req: Request,
  ) {
    return this.cuentas.actualizar(cuenta, dto, contextoPeticion(req));
  }

  @Throttle(LIMITE_PASSWORD_ACTUAL)
  @HttpCode(204)
  @Delete('cuenta')
  async eliminar(
    @Body() dto: EliminarCuentaDto,
    @CuentaActual() cuenta: CuentaAutenticada,
    @Req() req: Request,
  ) {
    await this.cuentas.eliminar(cuenta, dto.password, contextoPeticion(req));
  }

  @HttpCode(202)
  @Post('solicitudes')
  solicitar(
    @Body() dto: SolicitudAccesoDto,
    @CuentaActual() cuenta: CuentaAutenticada,
    @Req() req: Request,
  ) {
    return this.registro.solicitarAcceso(cuenta.id, dto, contextoPeticion(req));
  }
}
