import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { metaDeRequest } from '../agenda/meta';
import { GESTORES, PERSONAL } from '../agenda/permisos';
import type { RequestAutenticada } from '../auth/auth.tipos';
import { Roles } from '../auth/decoradores';
import {
  CrearTratamientoDto,
  EditarTratamientoDto,
  ListarTratamientosDto,
} from './plan.dto';
import { TratamientosService } from './tratamientos.service';

@Controller('tratamientos')
export class TratamientosController {
  constructor(private readonly servicio: TratamientosService) {}

  @Get()
  @Roles(...PERSONAL)
  @Header('Cache-Control', 'no-store') // lleva precios
  listar(@Req() req: RequestAutenticada, @Query() q: ListarTratamientosDto) {
    return this.servicio.listar(req.usuario, q);
  }

  @Post()
  @Roles(...GESTORES)
  crear(@Req() req: RequestAutenticada, @Body() dto: CrearTratamientoDto) {
    return this.servicio.crear(req.usuario, dto, metaDeRequest(req));
  }

  @Patch(':id')
  @Roles(...GESTORES)
  editar(
    @Req() req: RequestAutenticada,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: EditarTratamientoDto,
  ) {
    return this.servicio.editar(req.usuario, id, dto, metaDeRequest(req));
  }
}
