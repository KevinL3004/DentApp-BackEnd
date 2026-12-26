import { Body, Controller, Get, Header, HttpCode, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { LimiteUsuarioService } from '../../common/limite-usuario.service';
import type { CuentaAutenticada, UsuarioAutenticado } from '../auth/auth.tipos';
import { ROLES_PERSONAL } from '../auth/auth.constants';
import {
  CuentaActual,
  Portal,
  Roles,
  UsuarioActual,
} from '../auth/decoradores';
import { MarcarLeidasDto } from './avisos.dto';
import { AvisosService } from './avisos.service';
import { NotificacionesPortalService } from './notificaciones.service';

/**
 * Campana del personal (§4): la web y el móvil sondean cada 2 min. 30/min por usuario y 120/min por IP
 * (la clínica comparte red). `no-store`: lleva nombres de pacientes.
 */
@Controller('avisos')
export class AvisosController {
  constructor(
    private readonly avisos: AvisosService,
    private readonly limite: LimiteUsuarioService,
  ) {}

  @Roles(...ROLES_PERSONAL)
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  @Header('Cache-Control', 'no-store')
  @Get()
  listar(@UsuarioActual() actor: UsuarioAutenticado) {
    this.limite.consumir('avisos', actor.id, 1, 30, 60_000);
    return this.avisos.calcular(actor);
  }
}

/**
 * Notificaciones del paciente (§1.7, §6.5). `no-store` lo pone `app.setup` para todo `/portal/*`. Con
 * contraseña temporal responden 403 (no llevan `@PermitidoConPasswordTemporal`).
 */
@Portal()
@Controller('portal/notificaciones')
export class NotificacionesPortalController {
  constructor(
    private readonly notificaciones: NotificacionesPortalService,
    private readonly limite: LimiteUsuarioService,
  ) {}

  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  @Get()
  listar(@CuentaActual() cuenta: CuentaAutenticada) {
    this.limite.consumir('portal-notificaciones', cuenta.id, 1, 30, 60_000);
    return this.notificaciones.listar(cuenta.id);
  }

  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  @HttpCode(204)
  @Post('leidas')
  async leidas(
    @CuentaActual() cuenta: CuentaAutenticada,
    @Body() dto: MarcarLeidasDto,
  ) {
    this.limite.consumir(
      'portal-notificaciones-leidas',
      cuenta.id,
      1,
      30,
      60_000,
    );
    await this.notificaciones.marcarLeidas(cuenta.id, dto.ids);
  }
}
