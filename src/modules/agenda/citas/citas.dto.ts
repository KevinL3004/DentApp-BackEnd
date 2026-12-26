import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Min,
  ValidateNested,
} from 'class-validator';
import { CanceladaPor, MedioContacto } from '../../../generated/prisma/enums';
import { TextoOpcional, TextoRequerido } from '../dto-comunes';

export const DURACIONES = Array.from({ length: 16 }, (_, i) => (i + 1) * 15);

export class SobrecupoDto {
  @TextoRequerido(200) @IsNotEmpty() motivo!: string;
}
export class SinCobroDto {
  @TextoRequerido(200) @IsNotEmpty() motivo!: string;
}

export class CrearCitaDto {
  @IsUUID('4') opId!: string;
  /** UUID v4 del cliente; se valida en el servicio (422 ID_INVALIDO). */
  @IsString() id!: string;
  @IsUUID() pacienteId!: string;
  @IsUUID() doctorId!: string;
  @IsOptional() @IsUUID() sillonId?: string;
  @IsISO8601() inicio!: string;
  @IsOptional() @IsIn(DURACIONES) duracionMin?: number;
  @TextoOpcional(120) motivo?: string;
  @IsOptional() @IsBoolean() confirmarFueraDeHorario?: boolean;
  @IsOptional()
  @ValidateNested()
  @Type(() => SobrecupoDto)
  sobrecupo?: SobrecupoDto;
  @IsOptional() @IsBoolean() registroTardio?: boolean;
  @IsOptional() @IsUUID() reprogramadaDesdeId?: string;
}

export class EditarCitaDto {
  @IsUUID('4') opId!: string;
  @IsInt() @Min(1) versionEsperada!: number;
  @IsOptional() @IsUUID() pacienteId?: string;
  @IsOptional() @IsUUID() doctorId?: string;
  /** null quita el sillón. */
  @IsOptional() @IsUUID() sillonId?: string | null;
  @TextoOpcional(120) motivo?: string;
  @IsOptional() @IsIn(DURACIONES) duracionMin?: number;
  @IsOptional() @IsBoolean() confirmarFueraDeHorario?: boolean;
  @IsOptional()
  @ValidateNested()
  @Type(() => SobrecupoDto)
  sobrecupo?: SobrecupoDto;
}

export class ReprogramarCitaDto {
  @IsUUID('4') opId!: string;
  @IsInt() @Min(1) versionEsperada!: number;
  @IsISO8601() inicio!: string;
  @IsOptional() @IsIn(DURACIONES) duracionMin?: number;
  @IsOptional() @IsUUID() doctorId?: string;
  @IsOptional() @IsUUID() sillonId?: string | null;
  @IsOptional() @IsBoolean() cuentaComoCancelacion?: boolean;
  @IsOptional() @IsBoolean() confirmarFueraDeHorario?: boolean;
  @IsOptional()
  @ValidateNested()
  @Type(() => SobrecupoDto)
  sobrecupo?: SobrecupoDto;
}

export class ConfirmarCitaDto {
  @IsUUID('4') opId!: string;
  @IsInt() @Min(1) versionEsperada!: number;
  @IsIn(['ASISTIRA', 'NO_ASISTIRA']) respuesta!: 'ASISTIRA' | 'NO_ASISTIRA';
  @IsEnum(MedioContacto) medio!: MedioContacto;
  @TextoOpcional(300) justificacion?: string;
}

export class AtenderCitaDto {
  @IsUUID('4') opId!: string;
  @IsInt() @Min(1) versionEsperada!: number;
}

export class NoAsistioCitaDto extends AtenderCitaDto {
  @TextoOpcional(300) justificacion?: string;
}

export class CancelarCitaDto {
  @IsUUID('4') opId!: string;
  @IsInt() @Min(1) versionEsperada!: number;
  @IsEnum(CanceladaPor) canceladaPor!: CanceladaPor;
  @IsUUID() motivoCancelacionId!: string;
  @TextoOpcional(200) motivoTexto?: string;
  @IsOptional()
  @ValidateNested()
  @Type(() => SinCobroDto)
  sinCobro?: SinCobroDto;
}

export class CorregirEstadoDto {
  @IsUUID('4') opId!: string;
  @IsInt() @Min(1) versionEsperada!: number;
  @IsIn(['AGENDADA', 'CONFIRMADA', 'ATENDIDA', 'NO_ASISTIO', 'CANCELADA'])
  estadoNuevo!:
    'AGENDADA' | 'CONFIRMADA' | 'ATENDIDA' | 'NO_ASISTIO' | 'CANCELADA';
  @TextoRequerido(200) @IsNotEmpty() motivo!: string;
  @IsOptional() @IsEnum(CanceladaPor) canceladaPor?: CanceladaPor;
  @IsOptional() @IsUUID() motivoCancelacionId?: string;
}

export class AvisoCitaDto {
  @IsUUID('4') opId!: string;
  @IsInt() @Min(1) versionEsperada!: number;
  @IsEnum(MedioContacto) medio!: MedioContacto;
  @IsOptional() @IsBoolean() sinConsentimientoWhatsapp?: boolean;
}

export class RevalidarCitaDto {
  @IsUUID('4') opId!: string;
  @IsInt() @Min(1) versionEsperada!: number;
  @IsOptional()
  @ValidateNested()
  @Type(() => SobrecupoDto)
  sobrecupo?: SobrecupoDto;
  @IsOptional() @IsBoolean() confirmarFueraDeHorario?: boolean;
}

/** Aceptar una cita apartada desde el portal sin pago (PP-29): SOLICITADA → CONFIRMADA. */
export class AceptarSinPagoDto {
  @IsUUID('4') opId!: string;
  @IsInt() @Min(1) versionEsperada!: number;
}

/** Rechazar una cita apartada desde el portal (PP-29): SOLICITADA → CANCELADA por la clínica, sin cobro. */
export class RechazarSolicitudDto {
  @IsUUID('4') opId!: string;
  @IsInt() @Min(1) versionEsperada!: number;
  @IsUUID() motivoCancelacionId!: string;
  @TextoOpcional(200) motivoTexto?: string;
}
