import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuthModule } from '../auth/auth.module';
import { GOOGLE_API, GoogleApiHttp } from './google-api';
import { GoogleController } from './google.controller';
import { GoogleService } from './google.service';
import { GoogleWorker } from './google.worker';
import { GoogleImportacionService } from './importacion.service';
import { GoogleTokens } from './tokens.service';

/** Google Calendar: SOLO importación única (sin espejo DentApp → Google). */
@Module({
  imports: [AuthModule],
  controllers: [GoogleController],
  providers: [
    {
      provide: GOOGLE_API,
      useFactory: (c: ConfigService) => new GoogleApiHttp(c),
      inject: [ConfigService],
    },
    GoogleTokens,
    GoogleService,
    GoogleImportacionService,
    GoogleWorker,
  ],
  exports: [GoogleWorker, GoogleImportacionService],
})
export class GoogleModule {}
