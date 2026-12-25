import {
  IsEnum,
  IsIn,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
} from 'class-validator';
import {
  EstadoComprobante,
  MedioPago,
  MotivoRechazoComprobante,
} from '../../../generated/prisma/enums';
import { TextoRequerido } from '../../agenda/dto-comunes';

/** El comprobante es un depósito o transferencia: nunca efectivo (CHECK en la base). */
const MEDIOS_COMPROBANTE = Object.values(MedioPago).filter(
  (m) => m !== 'EFECTIVO',
);

/** Campos de texto del multipart (el archivo viaja aparte). El monto y la fecha se validan en el servicio. */
export class SubirComprobanteDto {
  @IsString() @MaxLength(20) monto!: string;
  @IsISO8601() pagadoEn!: string;
  @IsIn(MEDIOS_COMPROBANTE) medio!: MedioPago;
  @TextoRequerido(60) @IsNotEmpty() referencia!: string;
}

export class ListarComprobantesQuery {
  @IsOptional() @IsEnum(EstadoComprobante) estado?: EstadoComprobante;
}

export class ValidarComprobanteDto {
  @IsUUID('4') opId!: string;
  @IsInt() @Min(1) versionEsperada!: number;
  @IsString() @MaxLength(20) monto!: string;
  @IsISO8601() pagadoEn!: string;
  @IsIn(MEDIOS_COMPROBANTE) medio!: MedioPago;
  @TextoRequerido(60) @IsNotEmpty() referencia!: string;
}

export class RechazarComprobanteDto {
  @IsInt() @Min(1) versionEsperada!: number;
  @IsEnum(MotivoRechazoComprobante) motivo!: MotivoRechazoComprobante;
}
