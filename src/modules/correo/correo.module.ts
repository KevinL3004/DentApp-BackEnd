import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { BrevoTransporte } from './brevo.transporte';
import { CorreoService, TRANSPORTE_CORREO } from './correo.service';

@Module({
  providers: [
    {
      provide: TRANSPORTE_CORREO,
      inject: [ConfigService],
      // validateEnv exige las dos o ninguna; sin ellas no se envía nada.
      useFactory: (config: ConfigService) => {
        const apiKey = config.get<string>('BREVO_API_KEY');
        const remitente = config.get<string>('CORREO_REMITENTE');
        return apiKey && remitente
          ? new BrevoTransporte(apiKey, remitente)
          : null;
      },
    },
    CorreoService,
  ],
  exports: [CorreoService],
})
export class CorreoModule {}
