import { IsISO8601, IsOptional, IsString, IsUUID } from 'class-validator';
import { TextoOpcional } from '../../agenda/dto-comunes';

export class CrearCitaPortalDto {
  @IsUUID('4') opId!: string;
  /** UUID v4 del cliente; se valida en el servicio (422 ID_INVALIDO). */
  @IsString() id!: string;
  @IsISO8601() inicio!: string;
  /** null/ausente = «cualquiera»: el servidor elige el primer doctor libre del tramo. */
  @IsOptional() @IsUUID() doctorId?: string;
  /** Motivo corto NO clínico (PP-20). */
  @TextoOpcional(120) motivo?: string;
}

export class EspaciosPortalDto {
  /** Fechas YYYY-MM-DD; se validan en el servicio (422 RANGO_INVALIDO). */
  @IsString() desde!: string;
  @IsString() hasta!: string;
  @IsOptional() @IsUUID() doctorId?: string;
}
