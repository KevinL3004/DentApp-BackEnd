import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { contextoPeticion as ctx } from '../../common/contexto';
import type { UsuarioAutenticado } from '../auth/auth.tipos';
import { ROLES_GESTORES, ROLES_PERSONAL } from '../auth/auth.constants';
import {
  PermitidoConPasswordTemporal,
  Roles,
  UsuarioActual,
} from '../auth/decoradores';
import {
  ActualizarMeDto,
  CrearUsuarioDto,
  EditarUsuarioDto,
  ListarUsuariosDto,
} from './usuarios.dto';
import { UsuariosService } from './usuarios.service';

@Controller('usuarios')
export class UsuariosController {
  constructor(private readonly usuarios: UsuariosService) {}

  @Roles(...ROLES_PERSONAL)
  @PermitidoConPasswordTemporal()
  @Get('me')
  me(@UsuarioActual() actor: UsuarioAutenticado) {
    return this.usuarios.me(actor);
  }

  @Roles(...ROLES_PERSONAL)
  @Patch('me')
  actualizarMe(
    @UsuarioActual() actor: UsuarioAutenticado,
    @Body() dto: ActualizarMeDto,
    @Req() req: Request,
  ) {
    return this.usuarios.actualizarMe(actor, dto, ctx(req));
  }

  @Roles(...ROLES_GESTORES)
  @Get()
  listar(
    @UsuarioActual() actor: UsuarioAutenticado,
    @Query() q: ListarUsuariosDto,
  ) {
    return this.usuarios.listar(actor, q);
  }

  @Roles(...ROLES_GESTORES)
  @Get(':id')
  obtener(
    @UsuarioActual() actor: UsuarioAutenticado,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.usuarios.obtener(actor, id);
  }

  @Roles(...ROLES_GESTORES)
  @Post()
  crear(
    @UsuarioActual() actor: UsuarioAutenticado,
    @Body() dto: CrearUsuarioDto,
    @Req() req: Request,
  ) {
    return this.usuarios.crear(actor, dto, ctx(req));
  }

  @Roles(...ROLES_GESTORES)
  @Patch(':id')
  editar(
    @UsuarioActual() actor: UsuarioAutenticado,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: EditarUsuarioDto,
    @Req() req: Request,
  ) {
    return this.usuarios.editar(actor, id, dto, ctx(req));
  }

  @Roles(...ROLES_GESTORES)
  @HttpCode(200)
  @Post(':id/desactivacion')
  desactivar(
    @UsuarioActual() actor: UsuarioAutenticado,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request,
  ) {
    return this.usuarios.desactivar(actor, id, ctx(req));
  }

  @Roles(...ROLES_GESTORES)
  @HttpCode(200)
  @Post(':id/reactivacion')
  reactivar(
    @UsuarioActual() actor: UsuarioAutenticado,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request,
  ) {
    return this.usuarios.reactivar(actor, id, ctx(req));
  }

  @Roles(...ROLES_GESTORES)
  @HttpCode(200)
  @Post(':id/password-temporal')
  passwordTemporal(
    @UsuarioActual() actor: UsuarioAutenticado,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request,
  ) {
    return this.usuarios.asignarPasswordTemporal(actor, id, ctx(req));
  }

  @Roles(...ROLES_GESTORES)
  @HttpCode(204)
  @Post(':id/desbloqueo')
  async desbloquear(
    @UsuarioActual() actor: UsuarioAutenticado,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request,
  ) {
    await this.usuarios.desbloquear(actor, id, ctx(req));
  }

  @Roles(...ROLES_GESTORES)
  @HttpCode(204)
  @Post(':id/mfa/restablecimiento')
  async restablecerMfa(
    @UsuarioActual() actor: UsuarioAutenticado,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request,
  ) {
    await this.usuarios.restablecerMfa(actor, id, ctx(req));
  }
}
