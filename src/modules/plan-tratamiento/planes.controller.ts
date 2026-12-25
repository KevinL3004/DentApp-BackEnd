import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
} from '@nestjs/common';
import { metaDeRequest } from '../agenda/meta';
import { GESTORES, PERSONAL } from '../agenda/permisos';
import type { RequestAutenticada } from '../auth/auth.tipos';
import { Roles } from '../auth/decoradores';
import {
  AceptarPlanDto,
  AgregarLineaDto,
  CorregirLineaDto,
  CrearPlanDto,
  EditarLineaDto,
  QuitarLineaDto,
  RealizarLineaDto,
  RechazarPlanDto,
  VersionOpDto,
} from './plan.dto';
import { PlanesService } from './planes.service';

const uuid = new ParseUUIDPipe();

@Controller()
export class PlanesController {
  constructor(private readonly planes: PlanesService) {}

  /** Declarada antes de `planes/:id` para que `opciones` no se tome como id. */
  @Get('planes/opciones')
  @Roles(...PERSONAL)
  @Header('Cache-Control', 'no-store')
  opciones(@Req() req: RequestAutenticada) {
    return this.planes.opciones(req.usuario);
  }

  @Get('pacientes/:id/planes')
  @Roles(...PERSONAL)
  @Header('Cache-Control', 'no-store')
  listar(@Req() req: RequestAutenticada, @Param('id', uuid) id: string) {
    return this.planes.listar(req.usuario, id, metaDeRequest(req));
  }

  @Get('planes/:id')
  @Roles(...PERSONAL)
  @Header('Cache-Control', 'no-store')
  leer(@Req() req: RequestAutenticada, @Param('id', uuid) id: string) {
    return this.planes.leer(req.usuario, id, metaDeRequest(req));
  }

  @Post('pacientes/:id/planes')
  @Roles(...PERSONAL)
  crear(
    @Req() req: RequestAutenticada,
    @Param('id', uuid) id: string,
    @Body() dto: CrearPlanDto,
  ) {
    return this.planes.crear(req.usuario, id, dto, metaDeRequest(req));
  }

  @Post('planes/:id/lineas')
  @Roles(...PERSONAL)
  agregarLinea(
    @Req() req: RequestAutenticada,
    @Param('id', uuid) id: string,
    @Body() dto: AgregarLineaDto,
  ) {
    return this.planes.agregarLinea(req.usuario, id, dto, metaDeRequest(req));
  }

  @Patch('planes/:id/lineas/:lineaId')
  @Roles(...PERSONAL)
  editarLinea(
    @Req() req: RequestAutenticada,
    @Param('id', uuid) id: string,
    @Param('lineaId', uuid) lineaId: string,
    @Body() dto: EditarLineaDto,
  ) {
    return this.planes.editarLinea(
      req.usuario,
      id,
      lineaId,
      dto,
      metaDeRequest(req),
    );
  }

  @Post('planes/:id/lineas/:lineaId/quitar')
  @HttpCode(200)
  @Roles(...PERSONAL)
  quitar(
    @Req() req: RequestAutenticada,
    @Param('id', uuid) id: string,
    @Param('lineaId', uuid) lineaId: string,
    @Body() dto: QuitarLineaDto,
  ) {
    return this.planes.quitarLinea(
      req.usuario,
      id,
      lineaId,
      dto,
      metaDeRequest(req),
    );
  }

  @Post('planes/:id/aceptar')
  @HttpCode(200)
  @Roles(...PERSONAL)
  aceptar(
    @Req() req: RequestAutenticada,
    @Param('id', uuid) id: string,
    @Body() dto: AceptarPlanDto,
  ) {
    return this.planes.aceptar(req.usuario, id, dto, metaDeRequest(req));
  }

  @Post('planes/:id/rechazar')
  @HttpCode(200)
  @Roles(...PERSONAL)
  rechazar(
    @Req() req: RequestAutenticada,
    @Param('id', uuid) id: string,
    @Body() dto: RechazarPlanDto,
  ) {
    return this.planes.rechazar(req.usuario, id, dto, metaDeRequest(req));
  }

  @Post('planes/:id/reactivar')
  @HttpCode(200)
  @Roles(...GESTORES)
  reactivar(
    @Req() req: RequestAutenticada,
    @Param('id', uuid) id: string,
    @Body() dto: VersionOpDto,
  ) {
    return this.planes.reactivar(req.usuario, id, dto, metaDeRequest(req));
  }

  @Post('planes/:id/lineas/:lineaId/realizar')
  @HttpCode(200)
  @Roles(...PERSONAL)
  realizar(
    @Req() req: RequestAutenticada,
    @Param('id', uuid) id: string,
    @Param('lineaId', uuid) lineaId: string,
    @Body() dto: RealizarLineaDto,
  ) {
    return this.planes.realizar(
      req.usuario,
      id,
      lineaId,
      dto,
      metaDeRequest(req),
    );
  }

  @Post('planes/:id/lineas/:lineaId/corregir')
  @HttpCode(200)
  @Roles(...GESTORES)
  corregir(
    @Req() req: RequestAutenticada,
    @Param('id', uuid) id: string,
    @Param('lineaId', uuid) lineaId: string,
    @Body() dto: CorregirLineaDto,
  ) {
    return this.planes.corregir(
      req.usuario,
      id,
      lineaId,
      dto,
      metaDeRequest(req),
    );
  }
}
