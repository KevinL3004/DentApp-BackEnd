import { Module } from '@nestjs/common';
import { HistoriaClinicaController } from './historia-clinica.controller';
import { HistoriaClinicaService } from './historia-clinica.service';
import { NotasService } from './notas.service';

@Module({
  controllers: [HistoriaClinicaController],
  providers: [HistoriaClinicaService, NotasService],
  exports: [HistoriaClinicaService, NotasService],
})
export class HistoriaClinicaModule {}
