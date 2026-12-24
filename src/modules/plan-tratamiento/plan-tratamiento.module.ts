import { Module } from '@nestjs/common';
import { AgendaBaseModule } from '../agenda/agenda-base.module';
import { PagosModule } from '../pagos/pagos.module';
import { PlanesController } from './planes.controller';
import { PlanesService } from './planes.service';
import { TratamientosController } from './tratamientos.controller';
import { TratamientosService } from './tratamientos.service';

@Module({
  imports: [AgendaBaseModule, PagosModule],
  controllers: [TratamientosController, PlanesController],
  providers: [TratamientosService, PlanesService],
  exports: [PlanesService],
})
export class PlanTratamientoModule {}
