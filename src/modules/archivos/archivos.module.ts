import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ArchivosController } from './archivos.controller';
import { ArchivosService } from './archivos.service';
import { ALMACEN_OBJETOS, crearAlmacen } from './almacen-objetos';

@Module({
  controllers: [ArchivosController],
  providers: [
    ArchivosService,
    {
      provide: ALMACEN_OBJETOS,
      inject: [ConfigService],
      useFactory: crearAlmacen,
    },
  ],
  exports: [ArchivosService],
})
export class ArchivosModule {}
