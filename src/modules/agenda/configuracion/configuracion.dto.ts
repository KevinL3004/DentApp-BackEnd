import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { Transform } from 'class-transformer';
import { TextoOpcional, TextoRequerido } from '../dto-comunes';

export class DiaHorarioDto {
  @IsInt() dia!: number;
  @IsBoolean() abierto!: boolean;
  @IsOptional() @IsInt() apertura?: number;
  @IsOptional() @IsInt() cierre?: number;
  @IsOptional() @IsInt() pausaInicio?: number;
  @IsOptional() @IsInt() pausaFin?: number;
}

export class GuardarHorarioClinicaDto {
  @IsArray()
  @ArrayMinSize(7)
  @ArrayMaxSize(7)
  @ValidateNested({ each: true })
  @Type(() => DiaHorarioDto)
  dias!: DiaHorarioDto[];
  @IsInt() @Min(1) versionEsperada!: number;
}

export class GuardarHorarioDoctorDto {
  @IsArray()
  @ArrayMinSize(7)
  @ArrayMaxSize(7)
  @ValidateNested({ each: true })
  @Type(() => DiaHorarioDto)
  dias!: DiaHorarioDto[];
  @IsOptional() @IsInt() @Min(1) versionEsperada?: number;
}

export class QuitarHorarioDoctorDto {
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? Number(value) : value,
  )
  @IsInt()
  @Min(1)
  versionEsperada!: number;
}

export class CrearSillonDto {
  @TextoRequerido(40) @IsNotEmpty() nombre!: string;
}
export class EditarSillonDto {
  @IsInt() @Min(1) versionEsperada!: number;
  @TextoOpcional(40) nombre?: string;
  @IsOptional() @IsBoolean() activo?: boolean;
}

export class MontosDto {
  /** Texto con 2 decimales; se valida en el servicio (422 MONTO_INVALIDO). */
  @IsString() @MaxLength(20) montoAnticipo!: string;
  @IsString() @MaxLength(20) montoCancelacion!: string;
  @IsInt() @Min(1) versionEsperada!: number;
}

export class CrearEntradaDto {
  @TextoRequerido(60) @IsNotEmpty() nombre!: string;
}
export class EditarEntradaDto {
  @IsInt() @Min(1) versionEsperada!: number;
  @TextoOpcional(60) nombre?: string;
  @IsOptional() @IsBoolean() activo?: boolean;
}

export class ItemOrdenDto {
  @IsUUID() id!: string;
  @IsInt() @Min(1) versionEsperada!: number;
}
export class OrdenCatalogoDto {
  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => ItemOrdenDto)
  orden!: ItemOrdenDto[];
}
