import { Global, Module } from '@nestjs/common';
import { AuditoriaService } from './auditoria.service';

/** Global: lo usan auth y administración sin importarse entre sí. */
@Global()
@Module({ providers: [AuditoriaService], exports: [AuditoriaService] })
export class AuditoriaModule {}
