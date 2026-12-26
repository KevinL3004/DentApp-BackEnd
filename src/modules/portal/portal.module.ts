import { Module } from '@nestjs/common';
import { LimiteUsuarioService } from '../../common/limite-usuario.service';
import { AgendaBaseModule } from '../agenda/agenda-base.module';
import { ArchivosModule } from '../archivos/archivos.module';
import { AuthModule } from '../auth/auth.module';
import { HistoriaClinicaModule } from '../historia-clinica/historia-clinica.module';
import { PlanTratamientoModule } from '../plan-tratamiento/plan-tratamiento.module';
import { PagosModule } from '../pagos/pagos.module';
import { AdminPortalController } from './admin/admin-portal.controller';
import { AdminPortalService } from './admin/admin-portal.service';
import { ConfiguracionPortalController } from './admin/configuracion-portal.controller';
import { ConfiguracionPortalService } from './admin/configuracion-portal.service';
import { ArgonLimitadoService } from './auth/argon-limitado.service';
import { CuentaService } from './auth/cuenta.service';
import { PortalAuthController } from './auth/portal-auth.controller';
import { PortalAuthService } from './auth/portal-auth.service';
import { PortalComunService } from './auth/portal-comun.service';
import { PortalCuentaController } from './auth/portal-cuenta.controller';
import { RegistroService } from './auth/registro.service';
import { SesionesPortalService } from './auth/sesiones-portal.service';
import { CitasPortalController } from './citas/citas-portal.controller';
import { CitasPortalService } from './citas/citas-portal.service';
import { ComandoPortalService } from './citas/comando-portal.service';
import { ComprobantesAdminService } from './comprobantes/comprobantes-admin.service';
import {
  ComprobantesAdminController,
  ComprobantesPortalController,
} from './comprobantes/comprobantes.controller';
import { ComprobantesPortalService } from './comprobantes/comprobantes-portal.service';
import { ContextoPortalService } from './contexto-portal.service';
import { LecturasPortalController } from './lecturas/lecturas-portal.controller';
import { LecturasPortalService } from './lecturas/lecturas-portal.service';

@Module({
  imports: [
    AuthModule,
    AgendaBaseModule,
    PagosModule,
    ArchivosModule,
    HistoriaClinicaModule,
    PlanTratamientoModule,
  ],
  controllers: [
    PortalAuthController,
    PortalCuentaController,
    AdminPortalController,
    ConfiguracionPortalController,
    CitasPortalController,
    ComprobantesPortalController,
    ComprobantesAdminController,
    LecturasPortalController,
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
    ConfiguracionPortalService,
    ContextoPortalService,
    ComandoPortalService,
    CitasPortalService,
    ComprobantesPortalService,
    ComprobantesAdminService,
    LecturasPortalService,
  ],
  exports: [SesionesPortalService, ContextoPortalService, ArgonLimitadoService],
})
export class PortalModule {}
