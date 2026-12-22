import { Transform, Type } from 'class-transformer';
import {
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';

const recortar = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

const FECHA = /^\d{4}-\d{2}-\d{2}$/;

export class RegistroPortalDto {
  @Transform(recortar)
  @IsString()
  @Matches(/^[a-z0-9-]{1,40}$/)
  clinicaSlug!: string;

  @Transform(recortar)
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  nombres!: string;

  @Transform(recortar)
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  apellidos!: string;

  @Matches(FECHA)
  fechaNacimiento!: string;

  @IsOptional()
  @Transform(recortar)
  @IsString()
  @MaxLength(20)
  celular?: string;

  @IsOptional()
  @Transform(recortar)
  @IsString()
  @MaxLength(254)
  correo?: string;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.replace(/[\s-]/g, '') : value,
  )
  @Matches(/^\d{13}$/)
  dpi?: string;

  @IsString()
  @MaxLength(256)
  password!: string;

  @IsString()
  @MaxLength(20)
  terminosVersion!: string;

  @IsString()
  @MaxLength(20)
  privacidadVersion!: string;
}

export class SolicitarBorradoDto {
  @Transform(recortar)
  @IsString()
  @Matches(/^[a-z0-9-]{1,40}$/)
  clinicaSlug!: string;

  @Transform(recortar)
  @IsString()
  @IsNotEmpty()
  @MaxLength(254)
  identificador!: string;
}

export class MenorDto {
  @Transform(recortar)
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  nombres!: string;

  @Transform(recortar)
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  apellidos!: string;

  @Matches(FECHA)
  fechaNacimiento!: string;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.replace(/[\s-]/g, '') : value,
  )
  @Matches(/^\d{13}$/)
  dpi?: string;
}

export class SolicitudAccesoDto {
  @Transform(recortar)
  @IsString()
  @Matches(/^[a-z0-9-]{1,40}$/)
  clinicaSlug!: string;

  @IsIn(['TITULAR', 'TUTOR'])
  tipo!: 'TITULAR' | 'TUTOR';

  @IsOptional()
  @ValidateNested()
  @Type(() => MenorDto)
  menor?: MenorDto;

  /** Solo TITULAR: DPI propio opcional (ayuda al personal a ubicar la ficha). */
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.replace(/[\s-]/g, '') : value,
  )
  @Matches(/^\d{13}$/)
  dpi?: string;
}
