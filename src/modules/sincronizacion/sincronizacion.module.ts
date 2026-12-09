import { Module } from '@nestjs/common';
import { AgendaBaseModule } from '../agenda/agenda-base.module';
import { AgendaModule } from '../agenda/agenda.module';
import { PacientesModule } from '../pacientes/pacientes.module';
import { PagosModule } from '../pagos/pagos.module';
import { DispositivosService } from './dispositivos.service';
import { PullService } from './pull.service';
import { PushService } from './push.service';
import { SincronizacionController } from './sincronizacion.controller';

@Module({
  imports: [AgendaBaseModule, AgendaModule, PacientesModule, PagosModule],
  controllers: [SincronizacionController],
  providers: [DispositivosService, PullService, PushService],
})
export class SincronizacionModule {}
