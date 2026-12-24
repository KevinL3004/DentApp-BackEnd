import { Module } from '@nestjs/common';
import { AgendaBaseModule } from '../agenda/agenda-base.module';
import { ArchivosModule } from '../archivos/archivos.module';
import { CargosController } from './cargos.controller';
import { CargosService } from './cargos.service';
import { CuentaController } from './cuenta.controller';
import { CuentaService } from './cuenta.service';

@Module({
  imports: [AgendaBaseModule, ArchivosModule],
  controllers: [CargosController, CuentaController],
  providers: [CargosService, CuentaService],
  exports: [CargosService, CuentaService],
})
export class PagosModule {}
