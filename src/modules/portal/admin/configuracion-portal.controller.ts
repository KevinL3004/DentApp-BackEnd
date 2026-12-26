import { Body, Controller, Get, Put, Req } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { contextoPeticion } from '../../../common/contexto';
import type { UsuarioAutenticado } from '../../auth/auth.tipos';
import { ROLES_GESTORES } from '../../auth/auth.constants';
import { Roles, UsuarioActual } from '../../auth/decoradores';
import { ConfiguracionPortalDto } from './configuracion-portal.dto';
import { ConfiguracionPortalService } from './configuracion-portal.service';

/** PP-43: solo DOCTOR y ENCARGADA. `no-store` lo pone `app.setup` para todo `/admin-portal/*`. */
@Roles(...ROLES_GESTORES)
@Controller('admin-portal/configuracion')
export class ConfiguracionPortalController {
  constructor(private readonly servicio: ConfiguracionPortalService) {}

  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Get()
  obtener(@UsuarioActual() actor: UsuarioAutenticado) {
    return this.servicio.obtener(actor.clinicaId);
  }

  /** 10/min por usuario (`LimiteUsuarioService`, en el servicio) y 30/min por IP. */
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Put()
  guardar(
    @Body() dto: ConfiguracionPortalDto,
    @UsuarioActual() actor: UsuarioAutenticado,
    @Req() req: Request,
  ) {
    return this.servicio.guardar(actor, dto, contextoPeticion(req));
  }
}
