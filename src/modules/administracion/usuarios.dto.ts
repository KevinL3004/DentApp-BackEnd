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
import { ACCIONES_AUDITORIA } from '../auditoria/acciones';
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
  @Max(10000)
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

/**
 * Fecha de filtro. Un valor solo de día (YYYY-MM-DD) se interpreta en la zona de la
 * clínica (America/Guatemala, UTC-6 sin horario de verano): `desde` al inicio del día y
 * `hasta` al final, de modo que `hasta` incluye el día completo. Con hora, se respeta tal cual.
 */
const fechaFiltro =
  (finDeDia: boolean) =>
  ({ value }: { value: unknown }): unknown => {
    if (typeof value !== 'string') return value;
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      return new Date(
        `${value}T${finDeDia ? '23:59:59.999' : '00:00:00.000'}-06:00`,
      );
    }
    return new Date(value);
  };

export class ConsultaAuditoriaDto extends PaginacionDto {
  @IsOptional()
  @Transform(fechaFiltro(false))
  @IsDate()
  desde?: Date;

  @IsOptional()
  @Transform(fechaFiltro(true))
  @IsDate()
  hasta?: Date;

  @IsOptional()
  @IsUUID()
  usuarioId?: string;

  @IsOptional()
  @IsIn(ACCIONES_AUDITORIA)
  accion?: string;
}
