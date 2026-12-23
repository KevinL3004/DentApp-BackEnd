import { Module } from '@nestjs/common';
import { LimiteUsuarioService } from '../../common/limite-usuario.service';
import { AuthModule } from '../auth/auth.module';
import { AdminPortalController } from './admin/admin-portal.controller';
import { AdminPortalService } from './admin/admin-portal.service';
import { ArgonLimitadoService } from './auth/argon-limitado.service';
import { CuentaService } from './auth/cuenta.service';
import { PortalAuthController } from './auth/portal-auth.controller';
import { PortalAuthService } from './auth/portal-auth.service';
import { PortalComunService } from './auth/portal-comun.service';
import { PortalCuentaController } from './auth/portal-cuenta.controller';
import { RegistroService } from './auth/registro.service';
import { SesionesPortalService } from './auth/sesiones-portal.service';
import { ContextoPortalService } from './contexto-portal.service';

@Module({
  imports: [AuthModule],
  controllers: [
    PortalAuthController,
    PortalCuentaController,
    AdminPortalController,
  ],
  providers: [
    LimiteUsuarioService,
    ArgonLimitadoService,
    SesionesPortalService,
    PortalAuthService,
    PortalComunService,
    RegistroService,
    CuentaService,
    AdminPortalService,
    ContextoPortalService,
  ],
  exports: [SesionesPortalService, ContextoPortalService, ArgonLimitadoService],
})
export class PortalModule {}
