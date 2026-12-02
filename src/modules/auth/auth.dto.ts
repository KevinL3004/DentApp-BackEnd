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
}

export class MfaVerificacionDto extends MfaTokenDto {
  @IsOptional()
  @Matches(/^\d{6}$/)
  codigo?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  codigoRecuperacion?: string;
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

export class CambioPasswordDto {
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  actual!: string;

  @IsString()
  @MaxLength(128)
  nueva!: string;
}
