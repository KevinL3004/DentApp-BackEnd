import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';

export class LoginPortalDto {
  /** Celular (+502… u 8 dígitos) o correo. */
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MinLength(1)
  @MaxLength(254)
  identificador!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(128)
  password!: string;

  @IsIn(['WEB', 'MOVIL'])
  cliente!: 'WEB' | 'MOVIL';

  @IsUUID()
  dispositivoId!: string;
}

export class RefreshPortalDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  refreshToken?: string;
}

export class LogoutPortalDto {
  @IsOptional()
  @IsBoolean()
  todas?: boolean;
}

export class CambioPasswordPortalDto {
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  passwordActual!: string;

  @IsString()
  @MaxLength(256)
  passwordNueva!: string;
}
