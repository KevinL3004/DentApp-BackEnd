import { Module } from '@nestjs/common';
import { LimiteUsuarioService } from '../../common/limite-usuario.service';
import {
  AvisosController,
  NotificacionesPortalController,
} from './avisos.controller';
import { AvisosService } from './avisos.service';
import { NotificacionesPortalService } from './notificaciones.service';
import { TareasWorker } from './tareas.worker';

/** B5: campana del personal (`/avisos`), notificaciones del paciente y `TareasWorker`. */
@Module({
  controllers: [AvisosController, NotificacionesPortalController],
  providers: [
    LimiteUsuarioService,
    AvisosService,
    NotificacionesPortalService,
    TareasWorker,
  ],
  exports: [TareasWorker],
})
export class AvisosModule {}
