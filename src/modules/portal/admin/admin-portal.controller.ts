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
} from '@nestjs/common';
import type { Request } from 'express';
import { contextoPeticion } from '../../../common/contexto';
import type { UsuarioAutenticado } from '../../auth/auth.tipos';
import { ROLES_GESTORES, ROLES_PERSONAL } from '../../auth/auth.constants';
import { Roles, UsuarioActual } from '../../auth/decoradores';
import {
  AprobarSolicitudDto,
  DenegarSolicitudDto,
  EjecutarBorradoDto,
  ListarSolicitudesQuery,
  PasswordTemporalDto,
  ReactivarEnlaceDto,
  RevocarEnlaceDto,
} from './admin-portal.dto';
import { AdminPortalService } from './admin-portal.service';

/**
 * Gestión del portal por el personal. Prefijo `/admin-portal` (nunca `/portal`). Lectura: todo el
 * personal; aprobar, denegar, enlaces, contraseña temporal y borrado: solo DOCTOR o ENCARGADA (G).
 */
@Controller('admin-portal')
export class AdminPortalController {
  constructor(private readonly servicio: AdminPortalService) {}

  @Roles(...ROLES_PERSONAL)
  @Get('solicitudes')
  listar(
    @Query() q: ListarSolicitudesQuery,
    @UsuarioActual() actor: UsuarioAutenticado,
  ) {
    return this.servicio.listarSolicitudes(actor.clinicaId, q.estado);
  }

  @Roles(...ROLES_GESTORES)
  @HttpCode(200)
  @Post('solicitudes/:id/aprobar')
  aprobar(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AprobarSolicitudDto,
    @UsuarioActual() actor: UsuarioAutenticado,
    @Req() req: Request,
  ) {
    return this.servicio.aprobar(actor, id, dto, contextoPeticion(req));
  }

  @Roles(...ROLES_GESTORES)
  @HttpCode(204)
  @Post('solicitudes/:id/denegar')
  denegar(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: DenegarSolicitudDto,
    @UsuarioActual() actor: UsuarioAutenticado,
    @Req() req: Request,
  ) {
    return this.servicio.denegar(actor, id, dto, contextoPeticion(req));
  }

  @Roles(...ROLES_PERSONAL)
  @Get('pacientes/:id/accesos')
  accesos(
    @Param('id', ParseUUIDPipe) id: string,
    @UsuarioActual() actor: UsuarioAutenticado,
  ) {
    return this.servicio.accesosDePaciente(actor.clinicaId, id);
  }

  @Roles(...ROLES_GESTORES)
  @HttpCode(204)
  @Post('enlaces/:id/revocar')
  revocar(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RevocarEnlaceDto,
    @UsuarioActual() actor: UsuarioAutenticado,
    @Req() req: Request,
  ) {
    return this.servicio.revocar(actor, id, dto, contextoPeticion(req));
  }

  @Roles(...ROLES_GESTORES)
  @HttpCode(204)
  @Post('enlaces/:id/reactivar')
  reactivar(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReactivarEnlaceDto,
    @UsuarioActual() actor: UsuarioAutenticado,
    @Req() req: Request,
  ) {
    return this.servicio.reactivar(actor, id, dto, contextoPeticion(req));
  }

  @Roles(...ROLES_GESTORES)
  @HttpCode(200)
  @Post('cuentas/:cuentaId/password-temporal')
  passwordTemporal(
    @Param('cuentaId', ParseUUIDPipe) cuentaId: string,
    @Body() dto: PasswordTemporalDto,
    @UsuarioActual() actor: UsuarioAutenticado,
    @Req() req: Request,
  ) {
    return this.servicio.passwordTemporal(
      actor,
      cuentaId,
      dto,
      contextoPeticion(req),
    );
  }

  @Roles(...ROLES_GESTORES)
  @Get('solicitudes-borrado')
  borrados(@UsuarioActual() actor: UsuarioAutenticado) {
    return this.servicio.listarBorrados(actor.clinicaId);
  }

  @Roles(...ROLES_GESTORES)
  @HttpCode(204)
  @Post('solicitudes-borrado/:id/ejecutar')
  ejecutar(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: EjecutarBorradoDto,
    @UsuarioActual() actor: UsuarioAutenticado,
    @Req() req: Request,
  ) {
    return this.servicio.ejecutarBorrado(actor, id, dto, contextoPeticion(req));
  }

  @Roles(...ROLES_GESTORES)
  @HttpCode(204)
  @Post('solicitudes-borrado/:id/descartar')
  descartar(
    @Param('id', ParseUUIDPipe) id: string,
    @UsuarioActual() actor: UsuarioAutenticado,
    @Req() req: Request,
  ) {
    return this.servicio.descartarBorrado(actor, id, contextoPeticion(req));
  }
}
