import { Body, Controller, Get, Param, Post, Query, Req } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { LimiteUsuarioService } from '../../../common/limite-usuario.service';
import type { CuentaAutenticada, RequestPortal } from '../../auth/auth.tipos';
import { CuentaActual, Portal } from '../../auth/decoradores';
import { idRuta } from '../uuid-ruta';
import { CrearCitaPortalDto, EspaciosPortalDto } from './citas-portal.dto';
import { CitasPortalService, MetaPortal } from './citas-portal.service';

export const metaPortal = (req: RequestPortal): MetaPortal => ({
  ip: req.ip ?? null,
  userAgent: req.headers['user-agent'] ?? null,
  cliente: req.cuenta.cliente,
});

/** Lecturas del portal: 120/min por cuenta (§2.5). */
export const limitarLectura = (
  limite: LimiteUsuarioService,
  cuenta: CuentaAutenticada,
) => limite.consumir('portal-lectura', cuenta.id, 1, 120, 60_000);

/** Citas del paciente (HU-PP-4). `:e` = enlace; el servidor lo revalida en cada petición. */
@Portal()
@Controller('portal/enlaces/:e')
export class CitasPortalController {
  constructor(
    private readonly citas: CitasPortalService,
    private readonly limite: LimiteUsuarioService,
  ) {}

  @Get('configuracion')
  configuracion(
    @CuentaActual() cuenta: CuentaAutenticada,
    @Param('e') e: string,
  ) {
    limitarLectura(this.limite, cuenta);
    return this.citas.configuracion(cuenta, idRuta(e));
  }

  @Get('doctores')
  doctores(@CuentaActual() cuenta: CuentaAutenticada, @Param('e') e: string) {
    limitarLectura(this.limite, cuenta);
    return this.citas.doctores(cuenta, idRuta(e));
  }

  @Get('espacios')
  espacios(
    @CuentaActual() cuenta: CuentaAutenticada,
    @Param('e') e: string,
    @Query() q: EspaciosPortalDto,
  ) {
    limitarLectura(this.limite, cuenta);
    return this.citas.espacios(cuenta, idRuta(e), q);
  }

  @Get('citas')
  listar(@CuentaActual() cuenta: CuentaAutenticada, @Param('e') e: string) {
    limitarLectura(this.limite, cuenta);
    return this.citas.listar(cuenta, idRuta(e));
  }

  /** Apartar una cita: 5/h por cuenta (`LimiteUsuarioService`, en el servicio) y 30/h por IP (`@Throttle`). */
  @Throttle({ default: { limit: 30, ttl: 3_600_000 } })
  @Post('citas')
  apartar(
    @CuentaActual() cuenta: CuentaAutenticada,
    @Param('e') e: string,
    @Body() dto: CrearCitaPortalDto,
    @Req() req: RequestPortal,
  ) {
    return this.citas.apartar(cuenta, idRuta(e), dto, metaPortal(req));
  }
}
