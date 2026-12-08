import { Module } from '@nestjs/common';
import { AgendaBaseModule } from '../agenda/agenda-base.module';
import { CargosController } from './cargos.controller';
import { CargosService } from './cargos.service';

@Module({
  imports: [AgendaBaseModule],
  controllers: [CargosController],
  providers: [CargosService],
  exports: [CargosService],
})
export class PagosModule {}
