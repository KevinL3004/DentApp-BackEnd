import { Module } from '@nestjs/common';
import { LimiteUsuarioService } from '../../common/limite-usuario.service';
import { InicioController } from './inicio.controller';
import { InicioService } from './inicio.service';

/** Pantalla de inicio del personal: bienvenida y resumen del día (`GET /inicio/resumen`). */
@Module({
  controllers: [InicioController],
  providers: [LimiteUsuarioService, InicioService],
})
export class InicioModule {}
