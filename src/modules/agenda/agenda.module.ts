import { Module } from '@nestjs/common';
import { PagosModule } from '../pagos/pagos.module';
import { AgendaBaseModule } from './agenda-base.module';
import { AgendaController } from './agenda.controller';
import { BloqueosService } from './bloqueos/bloqueos.service';
import { CitasService } from './citas/citas.service';
import { ConfiguracionService } from './configuracion/configuracion.service';
import { ConsultaService } from './consulta.service';

@Module({
  imports: [AgendaBaseModule, PagosModule],
  controllers: [AgendaController],
  providers: [
    ConfiguracionService,
    BloqueosService,
    CitasService,
    ConsultaService,
  ],
  exports: [CitasService, BloqueosService, ConsultaService],
})
export class AgendaModule {}
