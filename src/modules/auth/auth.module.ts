import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { AuthController } from './auth.controller';
import { CorreoModule } from '../correo/correo.module';
import { AuthService } from './auth.service';
import { DispositivosConfianzaService } from './dispositivos-confianza.service';
import { PasswordService } from './password.service';
import { RecuperacionPasswordService } from './recuperacion-password.service';
import { SesionesService } from './sesiones.service';
import { VerificadorRutas } from './verificador-rutas';

@Module({
  imports: [
    CorreoModule,
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        // JWT_SECRET va en base64: se usan sus bytes como clave HMAC.
        secret: Buffer.from(config.getOrThrow<string>('JWT_SECRET'), 'base64'),
        signOptions: { algorithm: 'HS256' },
        verifyOptions: { algorithms: ['HS256'] },
      }),
    }),
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    SesionesService,
    PasswordService,
    VerificadorRutas,
    DispositivosConfianzaService,
    RecuperacionPasswordService,
  ],
  exports: [JwtModule, SesionesService, PasswordService, VerificadorRutas],
})
export class AuthModule {}
