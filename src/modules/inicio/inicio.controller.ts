import { Controller, Get } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { LimiteUsuarioService } from '../../common/limite-usuario.service';
import { ROLES_PERSONAL } from '../auth/auth.constants';
import type { UsuarioAutenticado } from '../auth/auth.tipos';
import { Roles, UsuarioActual } from '../auth/decoradores';
import { InicioService } from './inicio.service';

/**
 * Pantalla de inicio del personal (web y móvil). Solo PERSONAL (la cuenta de paciente y ADMIN_TECNICO
 * → 403). 30/min por usuario y 120/min por IP (la clínica comparte red). `no-store` lo pone el
 * middleware global de `app.setup.ts`.
 */
@Controller('inicio')
export class InicioController {
  constructor(
    private readonly inicio: InicioService,
    private readonly limite: LimiteUsuarioService,
  ) {}

  @Roles(...ROLES_PERSONAL)
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  @Get('resumen')
  resumen(@UsuarioActual() actor: UsuarioAutenticado) {
    this.limite.consumir('inicio', actor.id, 1, 30, 60_000);
    return this.inicio.resumen(actor);
  }
}
