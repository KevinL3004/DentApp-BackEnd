import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { TextoOpcional, TextoRequerido } from '../agenda/dto-comunes';

const FECHA = /^\d{4}-\d{2}-\d{2}$/;
export const MAX_LINEAS = 100;

// ---------- Catálogo ----------
export class CrearTratamientoDto {
  @TextoRequerido(80) nombre!: string;
  /** Texto con 2 decimales; se valida en el servicio (422 MONTO_INVALIDO). */
  @IsString() @MaxLength(20) precioSugerido!: string;
  @IsOptional() @IsBoolean() activo?: boolean;
}

export class EditarTratamientoDto {
  @IsInt() @Min(1) versionEsperada!: number;
  @TextoOpcional(80) nombre?: string;
  @IsOptional() @IsString() @MaxLength(20) precioSugerido?: string;
  @IsOptional() @IsBoolean() activo?: boolean;
}

export class ListarTratamientosDto {
  @TextoOpcional(80) q?: string;
  @IsOptional()
  @Transform(({ value }: { value: unknown }): unknown =>
    value === 'true' ? true : value === 'false' ? false : value,
  )
  @IsBoolean()
  activo?: boolean;
}

// ---------- Líneas ----------
export class LineaInDto {
  /** UUID v4 opcional; si falta se deriva del opId (idempotente). */
  @IsOptional() @IsUUID('4') id?: string;
  @IsUUID() catalogoId!: string;
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(52)
  @IsInt({ each: true })
  piezas?: number[];
  @IsOptional() @Matches(FECHA) fechaProgramada?: string;
  @IsOptional() @IsString() @MaxLength(20) precio?: string;
  @IsOptional() @IsString() @MaxLength(20) descuento?: string;
  @IsOptional() @IsString() @MaxLength(20) montoCobrar?: string;
  @TextoOpcional(200) precioMotivo?: string;
}

export class CrearPlanDto {
  @IsUUID('4') opId!: string;
  /** UUID v4 del cliente; se valida en el servicio (422 ID_INVALIDO). */
  @IsString() id!: string;
  @IsUUID() doctorTratanteId!: string;
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_LINEAS)
  @ValidateNested({ each: true })
  @Type(() => LineaInDto)
  lineas!: LineaInDto[];
}

export class AgregarLineaDto extends LineaInDto {
  @IsUUID('4') opId!: string;
  @IsInt() @Min(1) versionEsperada!: number;
}

export class EditarLineaDto {
  @IsUUID('4') opId!: string;
  @IsInt() @Min(1) versionEsperada!: number;
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(52)
  @IsInt({ each: true })
  piezas?: number[];
  @IsOptional() @Matches(FECHA) fechaProgramada?: string;
  @IsOptional() @IsString() @MaxLength(20) precio?: string;
  @IsOptional() @IsString() @MaxLength(20) descuento?: string;
  @IsOptional() @IsString() @MaxLength(20) montoCobrar?: string;
  @TextoOpcional(200) precioMotivo?: string;
}

export class QuitarLineaDto {
  @IsUUID('4') opId!: string;
  @IsInt() @Min(1) versionEsperada!: number;
  @TextoRequerido(200) motivo!: string;
}

// ---------- Estados ----------
export class VersionOpDto {
  @IsUUID('4') opId!: string;
  @IsInt() @Min(1) versionEsperada!: number;
}

export class AceptarPlanDto extends VersionOpDto {
  @IsIn(['EN_PERSONA', 'LLAMADA']) medio!: 'EN_PERSONA' | 'LLAMADA';
}

export class RechazarPlanDto extends VersionOpDto {
  @IsUUID() motivoId!: string;
  @TextoOpcional(200) motivoTexto?: string;
}

export class RealizarLineaDto extends VersionOpDto {
  @Matches(FECHA) realizadaEn!: string;
  @IsOptional() @IsUUID() realizadaPorId?: string;
}

export class CorregirLineaDto extends VersionOpDto {
  @TextoRequerido(200) motivo!: string;
  @IsOptional() @Matches(FECHA) realizadaEn?: string;
  @IsOptional() @IsString() @MaxLength(20) montoCobrar?: string;
}
