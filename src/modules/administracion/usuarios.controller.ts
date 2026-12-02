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
import { Rol } from '../../generated/prisma/enums';
import type { UsuarioAutenticado } from '../auth/auth.tipos';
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

const PERSONAL = [Rol.DOCTOR, Rol.ASISTENTE_ENCARGADA, Rol.ASISTENTE];
const GESTORES = [Rol.DOCTOR, Rol.ASISTENTE_ENCARGADA];

const ctx = (req: Request) => ({
  ip: req.ip ?? null,
  userAgent: req.headers['user-agent'] ?? null,
});

@Controller('usuarios')
export class UsuariosController {
  constructor(private readonly usuarios: UsuariosService) {}

  @Roles(...PERSONAL)
  @PermitidoConPasswordTemporal()
  @Get('me')
  me(@UsuarioActual() actor: UsuarioAutenticado) {
    return this.usuarios.me(actor);
  }

  @Roles(...PERSONAL)
  @Patch('me')
  actualizarMe(
    @UsuarioActual() actor: UsuarioAutenticado,
    @Body() dto: ActualizarMeDto,
    @Req() req: Request,
  ) {
    return this.usuarios.actualizarMe(actor, dto, ctx(req));
  }

  @Roles(...GESTORES)
  @Get()
  listar(
    @UsuarioActual() actor: UsuarioAutenticado,
    @Query() q: ListarUsuariosDto,
  ) {
    return this.usuarios.listar(actor, q);
  }

  @Roles(...GESTORES)
  @Get(':id')
  obtener(
    @UsuarioActual() actor: UsuarioAutenticado,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.usuarios.obtener(actor, id);
  }

  @Roles(...GESTORES)
  @Post()
  crear(
    @UsuarioActual() actor: UsuarioAutenticado,
    @Body() dto: CrearUsuarioDto,
    @Req() req: Request,
  ) {
    return this.usuarios.crear(actor, dto, ctx(req));
  }

  @Roles(...GESTORES)
  @Patch(':id')
  editar(
    @UsuarioActual() actor: UsuarioAutenticado,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: EditarUsuarioDto,
    @Req() req: Request,
  ) {
    return this.usuarios.editar(actor, id, dto, ctx(req));
  }

  @Roles(...GESTORES)
  @HttpCode(200)
  @Post(':id/desactivacion')
  desactivar(
    @UsuarioActual() actor: UsuarioAutenticado,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request,
  ) {
    return this.usuarios.desactivar(actor, id, ctx(req));
  }

  @Roles(...GESTORES)
  @HttpCode(200)
  @Post(':id/reactivacion')
  reactivar(
    @UsuarioActual() actor: UsuarioAutenticado,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request,
  ) {
    return this.usuarios.reactivar(actor, id, ctx(req));
  }

  @Roles(...GESTORES)
  @HttpCode(200)
  @Post(':id/password-temporal')
  passwordTemporal(
    @UsuarioActual() actor: UsuarioAutenticado,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request,
  ) {
    return this.usuarios.asignarPasswordTemporal(actor, id, ctx(req));
  }

  @Roles(...GESTORES)
  @HttpCode(204)
  @Post(':id/desbloqueo')
  async desbloquear(
    @UsuarioActual() actor: UsuarioAutenticado,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request,
  ) {
    await this.usuarios.desbloquear(actor, id, ctx(req));
  }

  @Roles(...GESTORES)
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
