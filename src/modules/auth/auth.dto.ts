import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

/** El correo siempre se guarda y compara recortado y en minúsculas. */
export const normalizarCorreo = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim().toLowerCase() : value;

export class LoginDto {
  @Transform(normalizarCorreo)
  @IsEmail()
  @MaxLength(254)
  correo!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(128)
  password!: string;

  @IsIn(['WEB', 'MOVIL'])
  cliente!: 'WEB' | 'MOVIL';

  @IsUUID()
  dispositivoId!: string;

  /** Solo MOVIL: token de dispositivo de confianza (la web lo manda en la cookie `dentapp_dc`). */
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{43}$/)
  dispositivoConfianza?: string;
}

export class MfaTokenDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  mfaToken!: string;
}

export class MfaActivacionDto extends MfaTokenDto {
  @Matches(/^\d{6}$/)
  codigo!: string;

  /** «Confiar en este dispositivo 90 días» (por defecto sí; la web lo desmarca en equipos compartidos). */
  @IsOptional()
  @IsBoolean()
  recordarDispositivo?: boolean;
}

export class MfaVerificacionDto extends MfaTokenDto {
  @IsOptional()
  @Matches(/^\d{6}$/)
  codigo?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  codigoRecuperacion?: string;

  /** «Confiar en este dispositivo 90 días» (por defecto sí). */
  @IsOptional()
  @IsBoolean()
  recordarDispositivo?: boolean;
}

export class RefreshDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  refreshToken?: string;
}

export class LogoutDto {
  @IsOptional()
  @IsBoolean()
  todas?: boolean;
}

export class OlvidoPasswordDto {
  @Transform(normalizarCorreo)
  @IsEmail()
  @MaxLength(254)
  correo!: string;
}

export class RestablecerPasswordDto {
  /** Su forma (43 caracteres base64url) la comprueba el servicio con el error genérico. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  token!: string;

  @IsString()
  @MaxLength(128)
  nuevaPassword!: string;
}

export class CambioPasswordDto {
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  actual!: string;

  @IsString()
  @MaxLength(128)
  nueva!: string;
}
