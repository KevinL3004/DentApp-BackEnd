import { Transform } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Min,
} from 'class-validator';
import { TextoOpcional } from '../dto-comunes';

export const TIPOS_BLOQUEO_CLIENTE = [
  'FERIADO',
  'VACACIONES',
  'CURSO',
  'PERSONAL',
  'OTRO',
] as const;
export type TipoBloqueoCliente = (typeof TIPOS_BLOQUEO_CLIENTE)[number];
const aEntero = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? Number(value) : value;

export class CrearBloqueoDto {
  @IsUUID('4') opId!: string;
  /** UUID v4 del cliente; se valida en el servicio (422 ID_INVALIDO). */
  @IsString() id!: string;
  @IsOptional() @IsUUID() doctorId?: string;
  @IsISO8601() inicio!: string;
  @IsISO8601() fin!: string;
  @IsIn(TIPOS_BLOQUEO_CLIENTE) tipo!: TipoBloqueoCliente;
  @TextoOpcional(120) motivoTexto?: string;
}

export class EditarBloqueoDto {
  @IsUUID('4') opId!: string;
  @IsInt() @Min(1) versionEsperada!: number;
  /** null = toda la clínica. */
  @IsOptional() @IsUUID() doctorId?: string | null;
  @IsOptional() @IsISO8601() inicio?: string;
  @IsOptional() @IsISO8601() fin?: string;
  @IsOptional() @IsIn(TIPOS_BLOQUEO_CLIENTE) tipo?: TipoBloqueoCliente;
  /** `null` borra el motivo guardado; ausente o vacío lo deja igual. */
  @TextoOpcional(120) motivoTexto?: string | null;
}

export class EliminarBloqueoDto {
  @IsUUID('4') opId!: string;
  @Transform(aEntero) @IsInt() @Min(1) versionEsperada!: number;
}

export class RevalidarBloqueoDto {
  @IsUUID('4') opId!: string;
  @IsInt() @Min(1) versionEsperada!: number;
}

export class ListarBloqueosDto {
  /** Instantes ISO-8601; se validan en el servicio (422 RANGO_INVALIDO). */
  @IsString() desde!: string;
  @IsString() hasta!: string;
  @IsOptional() @IsUUID() doctorId?: string;
}
