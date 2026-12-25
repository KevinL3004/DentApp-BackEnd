import { Module } from '@nestjs/common';
import { AgendaBaseModule } from '../agenda/agenda-base.module';
import { ArchivosModule } from '../archivos/archivos.module';
import { PlanTratamientoModule } from '../plan-tratamiento/plan-tratamiento.module';
import { ReportesController } from './reportes.controller';
import { ReportesService } from './reportes.service';

@Module({
  imports: [AgendaBaseModule, ArchivosModule, PlanTratamientoModule],
  controllers: [ReportesController],
  providers: [ReportesService],
})
export class ReportesModule {}
