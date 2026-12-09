import {
  IsEnum,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsString,
  IsUUID,
  MaxLength,
  Min,
} from 'class-validator';
import { MedioPago } from '../../generated/prisma/enums';
import { TextoOpcional, TextoRequerido } from '../agenda/dto-comunes';

export class AjustarMontoDto {
  @IsUUID('4') opId!: string;
  @IsInt() @Min(1) versionEsperada!: number;
  /** Texto con 2 decimales; se valida en el servicio (422 MONTO_INVALIDO). */
  @IsString() @MaxLength(20) monto!: string;
  @TextoRequerido(200) @IsNotEmpty() motivo!: string;
}

export class ExonerarCargoDto {
  @IsUUID('4') opId!: string;
  @IsInt() @Min(1) versionEsperada!: number;
  @TextoRequerido(200) @IsNotEmpty() motivo!: string;
}

export class RegistrarPagoDto {
  @IsUUID('4') opId!: string;
  /** UUID v4 del cliente; se valida en el servicio (422 ID_INVALIDO). */
  @IsString() id!: string;
  @IsString() @MaxLength(20) monto!: string;
  @IsISO8601() pagadoEn!: string;
  @IsEnum(MedioPago) medio!: MedioPago;
  /** Obligatoria salvo EFECTIVO (422 REFERENCIA_REQUERIDA en el servicio). */
  @TextoOpcional(60) referencia?: string;
}

export class AnularPagoDto {
  @IsUUID('4') opId!: string;
  @IsInt() @Min(1) versionEsperada!: number;
  @TextoRequerido(200) @IsNotEmpty() motivo!: string;
}
