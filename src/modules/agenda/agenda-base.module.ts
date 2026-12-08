import { Module } from '@nestjs/common';
import { LimiteUsuarioService } from '../../common/limite-usuario.service';
import { AuditarAgenda } from './auditar';
import { ComandosService } from './comando';

/** Piezas compartidas por agenda, pacientes, pagos y sincronización. */
@Module({
  providers: [ComandosService, AuditarAgenda, LimiteUsuarioService],
  exports: [ComandosService, AuditarAgenda, LimiteUsuarioService],
})
export class AgendaBaseModule {}
