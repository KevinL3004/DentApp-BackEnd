import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { Rol } from '../../generated/prisma/enums';
import { PERSONAL } from '../agenda/permisos';
import { metaArchivo } from '../archivos/archivos.controller';
import type { RequestAutenticada } from '../auth/auth.tipos';
import { Roles } from '../auth/decoradores';
import {
  CompartirDto,
  ConfirmarDto,
  CrearAdendaDto,
  CrearNotaDto,
  EditarNotaDto,
  GuardarHistoriaDto,
  ListarNotasDto,
} from './historia-clinica.dto';
import { HistoriaClinicaService } from './historia-clinica.service';
import { NotasService } from './notas.service';

const uuid = new ParseUUIDPipe();

/** Lecturas: todo el personal (las notas se filtran por rol en el servicio). Escrituras: solo DOCTOR. */
@Controller()
export class HistoriaClinicaController {
  constructor(
    private readonly historia: HistoriaClinicaService,
    private readonly notas: NotasService,
  ) {}

  @Get('pacientes/:id/historia')
  @Roles(...PERSONAL)
  async leer(
    @Req() req: RequestAutenticada,
    @Res() res: Response,
    @Param('id', uuid) id: string,
  ) {
    // Sin historia la respuesta es el JSON `null` (Nest enviaría un cuerpo vacío).
    const h = await this.historia.leer(req.usuario, id, metaArchivo(req));
    res.status(200).json(h);
  }

  @Put('pacientes/:id/historia')
  @Roles(Rol.DOCTOR)
  guardar(
    @Req() req: RequestAutenticada,
    @Param('id', uuid) id: string,
    @Body() dto: GuardarHistoriaDto,
  ) {
    return this.historia.guardar(req.usuario, id, dto, metaArchivo(req));
  }

  @Get('pacientes/:id/historia/versiones')
  @Roles(Rol.DOCTOR)
  versiones(@Req() req: RequestAutenticada, @Param('id', uuid) id: string) {
    return this.historia.versiones(req.usuario, id);
  }

  @Get('pacientes/:id/historia/versiones/:v')
  @Roles(Rol.DOCTOR)
  version(
    @Req() req: RequestAutenticada,
    @Param('id', uuid) id: string,
    @Param('v', ParseIntPipe) v: number,
  ) {
    return this.historia.version(req.usuario, id, v, metaArchivo(req));
  }

  @Get('pacientes/:id/notas')
  @Roles(...PERSONAL)
  listar(
    @Req() req: RequestAutenticada,
    @Param('id', uuid) id: string,
    @Query() q: ListarNotasDto,
  ) {
    return this.notas.listar(req.usuario, id, q, metaArchivo(req));
  }

  @Post('pacientes/:id/notas')
  @Roles(Rol.DOCTOR)
  crear(
    @Req() req: RequestAutenticada,
    @Param('id', uuid) id: string,
    @Body() dto: CrearNotaDto,
  ) {
    return this.notas.crear(req.usuario, id, dto, metaArchivo(req));
  }

  @Patch('notas/:id')
  @Roles(Rol.DOCTOR)
  editar(
    @Req() req: RequestAutenticada,
    @Param('id', uuid) id: string,
    @Body() dto: EditarNotaDto,
  ) {
    return this.notas.editar(req.usuario, id, dto, metaArchivo(req));
  }

  @Post('notas/:id/compartir')
  @Roles(Rol.DOCTOR)
  @HttpCode(200)
  compartir(
    @Req() req: RequestAutenticada,
    @Param('id', uuid) id: string,
    @Body() dto: CompartirDto,
  ) {
    return this.notas.compartir(req.usuario, id, dto, metaArchivo(req));
  }

  @Post('notas/:id/dejar-de-compartir')
  @Roles(Rol.DOCTOR)
  @HttpCode(200)
  dejar(
    @Req() req: RequestAutenticada,
    @Param('id', uuid) id: string,
    @Body() dto: CompartirDto,
  ) {
    return this.notas.dejarDeCompartir(req.usuario, id, dto, metaArchivo(req));
  }

  @Post('notas/:id/adendas')
  @Roles(Rol.DOCTOR)
  adenda(
    @Req() req: RequestAutenticada,
    @Param('id', uuid) id: string,
    @Body() dto: CrearAdendaDto,
  ) {
    return this.notas.crearAdenda(req.usuario, id, dto, metaArchivo(req));
  }

  @Post('adendas/:id/compartir')
  @Roles(Rol.DOCTOR)
  @HttpCode(200)
  compartirAdenda(
    @Req() req: RequestAutenticada,
    @Param('id', uuid) id: string,
    @Body() dto: ConfirmarDto,
  ) {
    return this.notas.compartirAdenda(
      req.usuario,
      id,
      true,
      dto,
      metaArchivo(req),
    );
  }

  @Post('adendas/:id/dejar-de-compartir')
  @Roles(Rol.DOCTOR)
  @HttpCode(200)
  dejarAdenda(
    @Req() req: RequestAutenticada,
    @Param('id', uuid) id: string,
    @Body() dto: ConfirmarDto,
  ) {
    return this.notas.compartirAdenda(
      req.usuario,
      id,
      false,
      dto,
      metaArchivo(req),
    );
  }
}
