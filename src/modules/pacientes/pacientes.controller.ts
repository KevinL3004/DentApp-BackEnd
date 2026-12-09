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
import { LimiteUsuarioService } from '../../common/limite-usuario.service';
import { metaDeRequest } from '../agenda/meta';
import { PERSONAL } from '../agenda/permisos';
import { Roles, UsuarioActual } from '../auth/decoradores';
import type {
  RequestAutenticada,
  UsuarioAutenticado,
} from '../auth/auth.tipos';
import {
  BuscarPacientesDto,
  CrearPacienteDto,
  EditarPacienteDto,
} from './pacientes.dto';
import { PacientesService } from './pacientes.service';

@Controller('pacientes')
@Roles(...PERSONAL)
export class PacientesController {
  constructor(
    private readonly servicio: PacientesService,
    private readonly limite: LimiteUsuarioService,
  ) {}

  @Get()
  buscar(
    @UsuarioActual() u: UsuarioAutenticado,
    @Query() q: BuscarPacientesDto,
  ) {
    this.limite.consumir('busqueda', u.id, 1, 60, 60_000);
    return this.servicio.buscar(u, q.q, q.limite ?? 20);
  }

  @Get(':id/ficha')
  ficha(
    @UsuarioActual() u: UsuarioAutenticado,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.servicio.ficha(u, id);
  }

  @Post()
  crear(@Req() req: RequestAutenticada, @Body() dto: CrearPacienteDto) {
    return this.servicio.crear(req.usuario, dto, metaDeRequest(req));
  }

  @Patch(':id')
  @HttpCode(200)
  editar(
    @Req() req: RequestAutenticada,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: EditarPacienteDto,
  ) {
    return this.servicio.editar(req.usuario, id, dto, metaDeRequest(req));
  }
}
