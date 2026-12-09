import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { Transform } from 'class-transformer';
import { TIPOS_OPERACION } from '../agenda/permisos';

const aEntero = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? Number(value) : value;
const CURSOR = /^[0-9a-fA-F-]{36}:\d{1,10}$/;

export class OperacionDto {
  @IsUUID('4') opId!: string;
  @IsIn(TIPOS_OPERACION) tipo!: string;
  /** UUID v4 de la entidad principal; se valida en el despachador (RECHAZADA ID_INVALIDO). */
  @IsString() entidadId!: string;
  @IsOptional() @IsInt() @Min(1) versionEsperada?: number;
  @IsOptional() @IsISO8601() realizadaEn?: string;
  @IsOptional() @IsBoolean() sinRed?: boolean;
  @IsOptional() @Matches(CURSOR) cursorBase?: string;
  @IsObject() datos!: Record<string, unknown>;
}

export class LoteOperacionesDto {
  @IsUUID('4') dispositivoId!: string;
  @Matches(CURSOR) cursorBase!: string;
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => OperacionDto)
  operaciones!: OperacionDto[];
}

export class IncidenteDto {
  @IsIn(['DATOS_LOCALES_DESCARTADOS']) tipo!: 'DATOS_LOCALES_DESCARTADOS';
  @IsIn(['LLAVE_PERDIDA', 'CANARIO_INVALIDO']) motivo!:
    'LLAVE_PERDIDA' | 'CANARIO_INVALIDO';
  @Transform(aEntero)
  @IsInt()
  @Min(0)
  @Max(100000)
  operacionesPerdidas!: number;
}

export class PullDto {
  @Matches(CURSOR) desde!: string;
  @IsOptional() @Transform(aEntero) @IsInt() @Min(1) @Max(500) limite?: number;
  @IsOptional()
  @IsIn(['DOCTOR', 'ASISTENTE_ENCARGADA', 'ASISTENTE'])
  rolDatos?: string;
}

export class InicialDto {
  @IsOptional() @IsString() @Matches(/^[A-Za-z0-9_-]{1,400}$/) pagina?: string;
}
