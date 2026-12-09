import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { TextoOpcional, TextoRequerido } from '../agenda/dto-comunes';

const FECHA = /^\d{4}-\d{2}-\d{2}$/;

export class CrearPacienteDto {
  @IsUUID('4') opId!: string;
  /** UUID v4 del cliente; se valida en el servicio (422 ID_INVALIDO). */
  @IsString() id!: string;
  @TextoRequerido(80) @MinLength(1) nombres!: string;
  @TextoRequerido(80) @MinLength(1) apellidos!: string;
  /** Formato +502 + 8 dígitos: se valida en el servicio (422 TELEFONO_INVALIDO). */
  @IsString() @MaxLength(20) telefono!: string;
  @IsUUID() origenId!: string;
  @TextoOpcional(80) origenTexto?: string;
  @IsOptional() @Matches(FECHA) fechaNacimiento?: string;
  @TextoOpcional(80) campanaOrigen?: string;
  @IsOptional() @IsBoolean() aceptaWhatsapp?: boolean;
  @TextoOpcional(200) nota?: string;
  @IsOptional() @IsBoolean() confirmarNoDuplicado?: boolean;
}

export class EditarPacienteDto {
  @IsUUID('4') opId!: string;
  @IsInt() @Min(1) versionEsperada!: number;
  @TextoOpcional(80) nombres?: string;
  @TextoOpcional(80) apellidos?: string;
  @IsOptional() @IsString() @MaxLength(20) telefono?: string;
  @IsOptional() @IsUUID() origenId?: string;
  @TextoOpcional(80) origenTexto?: string;
  @IsOptional() @Matches(FECHA) fechaNacimiento?: string;
  @TextoOpcional(80) campanaOrigen?: string;
  @IsOptional() @IsBoolean() aceptaWhatsapp?: boolean;
  @TextoOpcional(200) nota?: string;
}

export class BuscarPacientesDto {
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MinLength(2)
  @MaxLength(50)
  q!: string;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) => Number(value))
  @IsInt()
  @Min(1)
  @Max(20)
  limite?: number;
}
