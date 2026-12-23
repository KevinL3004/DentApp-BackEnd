import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  Equals,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { TextoRequerido } from '../agenda/dto-comunes';

const FECHA = /^\d{4}-\d{2}-\d{2}$/;

export class AlertaManualDto {
  @IsString() @MaxLength(60) clave!: string;
  @IsOptional() @IsBoolean() visiblePaciente?: boolean;
}

export class AlertasManualesDto {
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(40)
  @ValidateNested({ each: true })
  @Type(() => AlertaManualDto)
  agregar?: AlertaManualDto[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(40)
  @IsString({ each: true })
  @MaxLength(60, { each: true })
  quitar?: string[];
}

export class GuardarHistoriaDto {
  /** 0 si la historia aún no existe. */
  @IsInt() @Min(0) versionEsperada!: number;
  @IsInt() formularioVersion!: number;
  /** La lista blanca estricta la aplica `validarHistoriaV1` (422 FORMULARIO_INVALIDO). */
  @IsObject() datos!: Record<string, unknown>;
  @IsOptional()
  @ValidateNested()
  @Type(() => AlertasManualesDto)
  alertasManuales?: AlertasManualesDto;
}

const VISIBILIDADES_ESCRIBIBLES = ['EQUIPO', 'SOLO_DOCTORES', 'COMPARTIDA'];

class PresionDto {
  @IsInt() @Min(1) @Max(400) sistolica!: number;
  @IsInt() @Min(1) @Max(300) diastolica!: number;
}

export class CrearNotaDto {
  @IsUUID('4') id!: string;
  @IsOptional() @Matches(FECHA) fechaAtencion?: string;
  @IsOptional() @IsUUID() citaId?: string;
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(40)
  @IsInt({ each: true })
  piezas?: number[];
  @IsOptional() @ValidateNested() @Type(() => PresionDto) presion?: PresionDto;
  @IsOptional() @IsInt() @Min(1) @Max(400) pulso?: number;
  @TextoRequerido(4000) comentario!: string;
  /** `COMPARTIDA` se acepta aquí solo para responder 422 VISIBILIDAD_INVALIDA (compartir es un comando aparte). */
  @IsOptional() @IsIn(VISIBILIDADES_ESCRIBIBLES) visibilidad?: string;
}

export class EditarNotaDto {
  @IsInt() @Min(1) versionEsperada!: number;
  @IsOptional() @TextoRequerido(4000) comentario?: string;
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(40)
  @IsInt({ each: true })
  piezas?: number[];
  @IsOptional() @IsIn(VISIBILIDADES_ESCRIBIBLES) visibilidad?: string;
}

export class CompartirDto {
  @IsInt() @Min(1) versionEsperada!: number;
  /** La UI muestra la advertencia «El paciente verá este texto tal como está escrito». */
  @Equals(true) confirmado!: boolean;
}

export class CrearAdendaDto {
  @IsOptional() @IsUUID('4') id?: string;
  @TextoRequerido(2000) texto!: string;
  @IsOptional() @IsIn(VISIBILIDADES_ESCRIBIBLES) visibilidad?: string;
}

export class ConfirmarDto {
  /** Las adendas no llevan versión; se acepta por simetría con las notas y se ignora. */
  @IsOptional() @IsInt() @Min(1) versionEsperada?: number;
  @Equals(true) confirmado!: boolean;
}

export class ListarNotasDto {
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => Number(value))
  @IsInt()
  pieza?: number;
  @IsOptional() @IsUUID() doctorId?: string;
  @IsOptional() @IsString() @MaxLength(200) cursor?: string;
}
