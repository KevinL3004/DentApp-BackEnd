import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { JwtAuthGuard } from './jwt-auth.guard';
import { PasswordService } from './password.service';
import { RolesGuard } from './roles.guard';
import { SesionesService } from './sesiones.service';

@Module({
  imports: [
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
    JwtAuthGuard,
    RolesGuard,
  ],
  exports: [SesionesService, PasswordService, JwtAuthGuard, RolesGuard],
})
export class AuthModule {}
