import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { EstadoCivil, Parentesco } from '../../generated/prisma/enums';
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
  /** 13 dígitos; `null` lo quita. El formato se valida en el servicio (422 DPI_INVALIDO). */
  @IsOptional() @IsString() @MaxLength(20) dpi?: string | null;
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsEmail()
  @MaxLength(254)
  correo?: string | null;
  @TextoOpcional(80) ocupacion?: string | null;
  @IsOptional() @IsEnum(EstadoCivil) estadoCivil?: EstadoCivil | null;
  /** `DDMM` del catálogo; la pertenencia se valida en el servicio (422 MUNICIPIO_INVALIDO). */
  @IsOptional() @IsString() @Matches(/^\d{4}$/) municipioCodigo?: string | null;
}

export class TutorDto {
  @IsOptional() @IsUUID() id?: string;
  @TextoRequerido(120) @MinLength(1) nombre!: string;
  @IsEnum(Parentesco) parentesco!: Parentesco;
  @IsString() @MaxLength(20) celular!: string;
  /** Ausente conserva el DPI; `null` lo borra (solo DOCTOR/ENCARGADA); texto lo guarda. */
  @IsOptional() @IsString() @MaxLength(20) dpi?: string | null;
}

export class EditarTutoresDto {
  @IsInt() @Min(1) versionEsperada!: number;
  @IsArray()
  @ArrayMaxSize(3)
  @ValidateNested({ each: true })
  @Type(() => TutorDto)
  tutores!: TutorDto[];
}

export class BuscarPacientesDto {
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MinLength(3)
  @MaxLength(50)
  q!: string;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) => Number(value))
  @IsInt()
  @Min(1)
  @Max(20)
  limite?: number;
}
