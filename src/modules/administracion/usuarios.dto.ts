import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsDate,
  IsUUID,
  IsEmail,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { normalizarCorreo } from '../auth/auth.dto';

const ROLES_PERSONAL = ['DOCTOR', 'ASISTENTE_ENCARGADA', 'ASISTENTE'] as const;
type RolPersonal = (typeof ROLES_PERSONAL)[number];

const recortar = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

export class PaginacionDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  pagina: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  tamano: number = 20;
}

export class ListarUsuariosDto extends PaginacionDto {
  @IsOptional()
  @Transform(({ value }) => value === 'true' || value === true)
  @IsBoolean()
  incluirInactivos: boolean = false;
}

export class ActualizarMeDto {
  @Transform(recortar)
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  nombre!: string;

  @IsInt()
  @Min(1)
  version!: number;
}

export class CrearUsuarioDto {
  @Transform(recortar)
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  nombre!: string;

  @Transform(normalizarCorreo)
  @IsEmail()
  @MaxLength(254)
  correo!: string;

  @IsIn(ROLES_PERSONAL)
  rol!: RolPersonal;

  @IsOptional()
  @Transform(recortar)
  @IsString()
  @IsNotEmpty()
  @MaxLength(40)
  colegiado?: string;
}

export class EditarUsuarioDto {
  @IsOptional()
  @Transform(recortar)
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  nombre?: string;

  @IsOptional()
  @Transform(normalizarCorreo)
  @IsEmail()
  @MaxLength(254)
  correo?: string;

  @IsOptional()
  @Transform(recortar)
  @IsString()
  @IsNotEmpty()
  @MaxLength(40)
  colegiado?: string;

  @IsOptional()
  @IsIn(ROLES_PERSONAL)
  rol?: RolPersonal;

  @IsInt()
  @Min(1)
  version!: number;
}

export class ConsultaAuditoriaDto extends PaginacionDto {
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  desde?: Date;

  @IsOptional()
  @Type(() => Date)
  @IsDate()
  hasta?: Date;

  @IsOptional()
  @IsUUID()
  usuarioId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  accion?: string;
}
