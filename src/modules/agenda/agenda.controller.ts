import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseEnumPipe,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import { TipoCatalogo } from '../../generated/prisma/enums';
import type {
  RequestAutenticada,
  UsuarioAutenticado,
} from '../auth/auth.tipos';
import { Roles, UsuarioActual } from '../auth/decoradores';
import { BloqueosService } from './bloqueos/bloqueos.service';
import {
  CrearBloqueoDto,
  EditarBloqueoDto,
  EliminarBloqueoDto,
  ListarBloqueosDto,
  RevalidarBloqueoDto,
} from './bloqueos/bloqueos.dto';
import {
  AceptarSinPagoDto,
  AtenderCitaDto,
  AvisoCitaDto,
  CancelarCitaDto,
  ConfirmarCitaDto,
  CorregirEstadoDto,
  CrearCitaDto,
  EditarCitaDto,
  NoAsistioCitaDto,
  RechazarSolicitudDto,
  ReprogramarCitaDto,
  RevalidarCitaDto,
} from './citas/citas.dto';
import { CitasService } from './citas/citas.service';
import {
  CrearEntradaDto,
  CrearSillonDto,
  EditarEntradaDto,
  EditarSillonDto,
  GuardarHorarioClinicaDto,
  GuardarHorarioDoctorDto,
  MontosDto,
  OrdenCatalogoDto,
  QuitarHorarioDoctorDto,
} from './configuracion/configuracion.dto';
import { ConfiguracionService } from './configuracion/configuracion.service';
import {
  CitasRangoDto,
  ConsultaService,
  EspaciosDto,
  SugerenciasDto,
} from './consulta.service';
import { metaDeRequest } from './meta';
import { GESTORES, PERSONAL } from './permisos';

const G = () => Roles(...GESTORES);
const P = () => Roles(...PERSONAL);
const uuid = new ParseUUIDPipe();

@Controller('agenda')
export class AgendaController {
  constructor(
    private readonly cfg: ConfiguracionService,
    private readonly bloqueos: BloqueosService,
    private readonly citas: CitasService,
    private readonly consulta: ConsultaService,
  ) {}

  // ----- configuración (G) -----
  @Get('configuracion')
  @G()
  configuracion(@UsuarioActual() u: UsuarioAutenticado) {
    return this.cfg.obtener(u);
  }

  @Put('horarios/clinica')
  @G()
  horarioClinica(
    @Req() req: RequestAutenticada,
    @Body() dto: GuardarHorarioClinicaDto,
  ) {
    return this.cfg.guardarHorarioClinica(req.usuario, dto, metaDeRequest(req));
  }

  @Put('horarios/doctores/:doctorId')
  @G()
  horarioDoctor(
    @Req() req: RequestAutenticada,
    @Param('doctorId', ParseUUIDPipe) id: string,
    @Body() dto: GuardarHorarioDoctorDto,
  ) {
    return this.cfg.guardarHorarioDoctor(
      req.usuario,
      id,
      dto,
      metaDeRequest(req),
    );
  }

  @Delete('horarios/doctores/:doctorId')
  @G()
  quitarHorarioDoctor(
    @Req() req: RequestAutenticada,
    @Param('doctorId', ParseUUIDPipe) id: string,
    @Query() q: QuitarHorarioDoctorDto,
  ) {
    return this.cfg.quitarHorarioDoctor(
      req.usuario,
      id,
      q.versionEsperada,
      metaDeRequest(req),
    );
  }

  @Get('sillones')
  @G()
  sillones(@UsuarioActual() u: UsuarioAutenticado) {
    return this.cfg.listarSillones(u);
  }

  @Post('sillones')
  @G()
  crearSillon(@Req() req: RequestAutenticada, @Body() dto: CrearSillonDto) {
    return this.cfg.crearSillon(req.usuario, dto, metaDeRequest(req));
  }

  @Patch('sillones/:id')
  @G()
  editarSillon(
    @Req() req: RequestAutenticada,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: EditarSillonDto,
  ) {
    return this.cfg.editarSillon(req.usuario, id, dto, metaDeRequest(req));
  }

  @Put('montos')
  @G()
  montos(@Req() req: RequestAutenticada, @Body() dto: MontosDto) {
    return this.cfg.guardarMontos(req.usuario, dto, metaDeRequest(req));
  }

  @Patch('catalogos/entradas/:id')
  @G()
  editarEntrada(
    @Req() req: RequestAutenticada,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: EditarEntradaDto,
  ) {
    return this.cfg.editarEntrada(req.usuario, id, dto, metaDeRequest(req));
  }

  @Get('catalogos/:tipo')
  @G()
  catalogo(
    @UsuarioActual() u: UsuarioAutenticado,
    @Param('tipo', new ParseEnumPipe(TipoCatalogo)) tipo: TipoCatalogo,
  ) {
    return this.cfg.listarCatalogo(u, tipo);
  }

  @Post('catalogos/:tipo')
  @G()
  crearEntrada(
    @Req() req: RequestAutenticada,
    @Param('tipo', new ParseEnumPipe(TipoCatalogo)) tipo: TipoCatalogo,
    @Body() dto: CrearEntradaDto,
  ) {
    return this.cfg.crearEntrada(req.usuario, tipo, dto, metaDeRequest(req));
  }

  @Put('catalogos/:tipo/orden')
  @G()
  ordenCatalogo(
    @Req() req: RequestAutenticada,
    @Param('tipo', new ParseEnumPipe(TipoCatalogo)) tipo: TipoCatalogo,
    @Body() dto: OrdenCatalogoDto,
  ) {
    return this.cfg.ordenarCatalogo(req.usuario, tipo, dto, metaDeRequest(req));
  }

  // ----- bloqueos (G) -----
  @Get('bloqueos')
  @G()
  listarBloqueos(
    @UsuarioActual() u: UsuarioAutenticado,
    @Query() q: ListarBloqueosDto,
  ) {
    return this.bloqueos.listar(u, q);
  }

  @Post('bloqueos')
  @G()
  crearBloqueo(@Req() req: RequestAutenticada, @Body() dto: CrearBloqueoDto) {
    return this.bloqueos.crear(req.usuario, dto, metaDeRequest(req));
  }

  @Patch('bloqueos/:id')
  @G()
  editarBloqueo(
    @Req() req: RequestAutenticada,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: EditarBloqueoDto,
  ) {
    return this.bloqueos.editar(req.usuario, id, dto, metaDeRequest(req));
  }

  @Delete('bloqueos/:id')
  @G()
  eliminarBloqueo(
    @Req() req: RequestAutenticada,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() q: EliminarBloqueoDto,
  ) {
    return this.bloqueos.eliminar(req.usuario, id, q, metaDeRequest(req));
  }

  @Post('bloqueos/:id/revalidar')
  @HttpCode(200)
  @G()
  revalidarBloqueo(
    @Req() req: RequestAutenticada,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RevalidarBloqueoDto,
  ) {
    return this.bloqueos.revalidar(req.usuario, id, dto, metaDeRequest(req));
  }

  // ----- consulta (P) -----
  @Get('citas')
  @P()
  listarCitas(
    @UsuarioActual() u: UsuarioAutenticado,
    @Query() q: CitasRangoDto,
  ) {
    return this.consulta.citas(u, q);
  }

  @Get('citas/:id')
  @P()
  cita(
    @UsuarioActual() u: UsuarioAutenticado,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.consulta.cita(u, id);
  }

  @Get('espacios')
  @P()
  espacios(@UsuarioActual() u: UsuarioAutenticado, @Query() q: EspaciosDto) {
    return this.consulta.espacios(u, q);
  }

  @Get('espacios/sugerencias')
  @P()
  sugerencias(
    @UsuarioActual() u: UsuarioAutenticado,
    @Query() q: SugerenciasDto,
  ) {
    return this.consulta.sugerencias(u, q);
  }

  // ----- comandos de citas -----
  @Post('citas')
  @P()
  crearCita(@Req() req: RequestAutenticada, @Body() dto: CrearCitaDto) {
    return this.citas.crear(req.usuario, dto, metaDeRequest(req));
  }

  @Patch('citas/:id')
  @P()
  editarCita(
    @Req() req: RequestAutenticada,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: EditarCitaDto,
  ) {
    return this.citas.editar(req.usuario, id, dto, metaDeRequest(req));
  }

  @Post('citas/:id/reprogramar')
  @HttpCode(200)
  @P()
  reprogramar(
    @Req() req: RequestAutenticada,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReprogramarCitaDto,
  ) {
    return this.citas.reprogramar(req.usuario, id, dto, metaDeRequest(req));
  }

  @Post('citas/:id/confirmar')
  @HttpCode(200)
  @P()
  confirmar(
    @Req() req: RequestAutenticada,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ConfirmarCitaDto,
  ) {
    return this.citas.confirmar(req.usuario, id, dto, metaDeRequest(req));
  }

  @Post('citas/:id/atender')
  @HttpCode(200)
  @P()
  atender(
    @Req() req: RequestAutenticada,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AtenderCitaDto,
  ) {
    return this.citas.atender(req.usuario, id, dto, metaDeRequest(req));
  }

  @Post('citas/:id/no-asistio')
  @HttpCode(200)
  @P()
  noAsistio(
    @Req() req: RequestAutenticada,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: NoAsistioCitaDto,
  ) {
    return this.citas.noAsistio(req.usuario, id, dto, metaDeRequest(req));
  }

  @Post('citas/:id/cancelar')
  @HttpCode(200)
  @P()
  cancelar(
    @Req() req: RequestAutenticada,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CancelarCitaDto,
  ) {
    return this.citas.cancelar(req.usuario, id, dto, metaDeRequest(req));
  }

  @Post('citas/:id/aceptar-sin-pago')
  @HttpCode(200)
  @P()
  aceptarSinPago(
    @Req() req: RequestAutenticada,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AceptarSinPagoDto,
  ) {
    return this.citas.aceptarSinPago(req.usuario, id, dto, metaDeRequest(req));
  }

  @Post('citas/:id/rechazar-solicitud')
  @HttpCode(200)
  @P()
  rechazarSolicitud(
    @Req() req: RequestAutenticada,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RechazarSolicitudDto,
  ) {
    return this.citas.rechazarSolicitud(
      req.usuario,
      id,
      dto,
      metaDeRequest(req),
    );
  }

  @Post('citas/:id/corregir-estado')
  @HttpCode(200)
  @G()
  corregir(
    @Req() req: RequestAutenticada,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CorregirEstadoDto,
  ) {
    return this.citas.corregirEstado(req.usuario, id, dto, metaDeRequest(req));
  }

  @Post('citas/:id/aviso')
  @HttpCode(200)
  @P()
  aviso(
    @Req() req: RequestAutenticada,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AvisoCitaDto,
  ) {
    return this.citas.avisar(req.usuario, id, dto, metaDeRequest(req));
  }

  @Post('citas/:id/revalidar')
  @HttpCode(200)
  @P()
  revalidar(
    @Req() req: RequestAutenticada,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RevalidarCitaDto,
  ) {
    return this.citas.revalidar(req.usuario, id, dto, metaDeRequest(req));
  }
}
void uuid;
