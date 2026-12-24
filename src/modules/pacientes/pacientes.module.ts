import { Module } from '@nestjs/common';
import { AgendaBaseModule } from '../agenda/agenda-base.module';
import { ArchivosModule } from '../archivos/archivos.module';
import { PagosModule } from '../pagos/pagos.module';
import { CatalogosController } from './catalogos.controller';
import { PacientesController } from './pacientes.controller';
import { PacientesService } from './pacientes.service';

@Module({
  imports: [AgendaBaseModule, ArchivosModule, PagosModule],
  controllers: [PacientesController, CatalogosController],
  providers: [PacientesService],
  exports: [PacientesService],
})
export class PacientesModule {}
