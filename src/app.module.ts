import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { TodasExcepcionesFilter } from './common/todas-excepciones.filter';
import { ReintentarFilter } from './common/reintentar.filter';
import { ThrottlerExceptionFilter } from './common/throttler-exception.filter';
import { validateEnv } from './config/env.validation';
import { HealthModule } from './health/health.module';
import { PrismaModule } from './prisma/prisma.module';
import { AuthModule } from './modules/auth/auth.module';
import { PortalModule } from './modules/portal/portal.module';
import { AvisosModule } from './modules/avisos/avisos.module';
import { InicioModule } from './modules/inicio/inicio.module';
import { AuditoriaModule } from './modules/auditoria/auditoria.module';
import { JwtAuthGuard } from './modules/auth/jwt-auth.guard';
import { RolesGuard } from './modules/auth/roles.guard';
import { GoogleModule } from './modules/google/google.module';
import { AgendaModule } from './modules/agenda/agenda.module';
import { SincronizacionModule } from './modules/sincronizacion/sincronizacion.module';
import { PacientesModule } from './modules/pacientes/pacientes.module';
import { HistoriaClinicaModule } from './modules/historia-clinica/historia-clinica.module';
import { PlanTratamientoModule } from './modules/plan-tratamiento/plan-tratamiento.module';
import { PresupuestosModule } from './modules/presupuestos/presupuestos.module';
import { ConsentimientosModule } from './modules/consentimientos/consentimientos.module';
import { ArchivosModule } from './modules/archivos/archivos.module';
import { LaboratorioModule } from './modules/laboratorio/laboratorio.module';
import { PagosModule } from './modules/pagos/pagos.module';
import { MensajeriaModule } from './modules/mensajeria/mensajeria.module';
import { ReportesModule } from './modules/reportes/reportes.module';
import { AdministracionModule } from './modules/administracion/administracion.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validate: validateEnv }),
    // OWASP A07: límite de peticiones por IP
    ThrottlerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => [
        {
          ttl: config.get<number>('THROTTLE_TTL_MS', 60000),
          limit: config.get<number>('THROTTLE_LIMIT', 100),
        },
      ],
    }),
    PrismaModule,
    AuditoriaModule,
    HealthModule,
    AuthModule,
    PortalModule,
    AvisosModule,
    InicioModule,
    AgendaModule,
    GoogleModule,
    PacientesModule,
    SincronizacionModule,
    HistoriaClinicaModule,
    PlanTratamientoModule,
    PresupuestosModule,
    ConsentimientosModule,
    ArchivosModule,
    LaboratorioModule,
    PagosModule,
    MensajeriaModule,
    ReportesModule,
    AdministracionModule,
  ],
  // El orden importa: primero límite de peticiones, luego sesión y por último rol.
  providers: [
    // El filtro general va primero para que los específicos (más abajo) tengan prioridad.
    { provide: APP_FILTER, useClass: TodasExcepcionesFilter },
    { provide: APP_FILTER, useClass: ThrottlerExceptionFilter },
    { provide: APP_FILTER, useClass: ReintentarFilter },
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
  ],
})
export class AppModule {}
