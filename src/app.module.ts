import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { validateEnv } from './config/env.validation';
import { HealthModule } from './health/health.module';
import { PrismaModule } from './prisma/prisma.module';
import { AuthModule } from './modules/auth/auth.module';
import { AgendaModule } from './modules/agenda/agenda.module';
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
    HealthModule,
    AuthModule,
    AgendaModule,
    PacientesModule,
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
  providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
})
export class AppModule {}
