import { Transform, Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

const recortar = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;
const soloDigitos = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.replace(/[\s-]/g, '') : value;

export const METODOS = ['LLAMADA_NUMERO_FICHA', 'PRESENCIAL_DPI'] as const;
export type MetodoVerificacionDto = (typeof METODOS)[number];

export class ListarSolicitudesQuery {
  @IsOptional()
  @IsIn(['PENDIENTE', 'APROBADA', 'DENEGADA', 'VENCIDA'])
  estado?: 'PENDIENTE' | 'APROBADA' | 'DENEGADA' | 'VENCIDA';
}

export class CrearPacienteDesdeSolicitudDto {
  @IsOptional()
  @IsUUID()
  id?: string;

  @IsUUID()
  origenId!: string;

  /** Si la solicitud no trae celular (solo correo) o se quiere otro. */
  @IsOptional()
  @Transform(recortar)
  @Matches(/^\+502\d{8}$/)
  telefono?: string;

  /** Solo solicitudes TUTOR: parentesco del solicitante (se registra como tutor del menor nuevo). */
  @IsOptional()
  @IsIn(['MADRE', 'PADRE', 'TUTOR_LEGAL', 'OTRO'])
  parentesco?: 'MADRE' | 'PADRE' | 'TUTOR_LEGAL' | 'OTRO';
}

export class AprobarSolicitudDto {
  @IsInt()
  @Min(1)
  versionEsperada!: number;

  @IsOptional()
  @IsUUID()
  pacienteId?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => CrearPacienteDesdeSolicitudDto)
  crearPaciente?: CrearPacienteDesdeSolicitudDto;

  @IsIn(METODOS)
  metodoVerificacion!: MetodoVerificacionDto;

  /** DPI que el personal registra en la ficha cuando esta no lo tenía (solo con PRESENCIAL_DPI). */
  @IsOptional()
  @Transform(soloDigitos)
  @Matches(/^\d{13}$/)
  dpiFicha?: string;
}

export class DenegarSolicitudDto {
  @IsInt()
  @Min(1)
  versionEsperada!: number;

  @Transform(recortar)
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  motivo!: string;
}

export class RevocarEnlaceDto {
  @IsIn(['PERSONAL', 'TUTOR_REVOCADO'])
  motivo!: 'PERSONAL' | 'TUTOR_REVOCADO';
}

export class ReactivarEnlaceDto {
  @IsIn(METODOS)
  metodoVerificacion!: MetodoVerificacionDto;
}

export class PasswordTemporalDto {
  @IsIn(METODOS)
  metodoVerificacion!: MetodoVerificacionDto;

  @IsOptional()
  @Transform(recortar)
  @IsString()
  @MaxLength(20)
  celular?: string;

  @IsOptional()
  @Transform(recortar)
  @IsString()
  @MaxLength(254)
  correo?: string;
}

export class EjecutarBorradoDto {
  @IsUUID()
  cuentaId!: string;

  @IsIn(METODOS)
  metodoVerificacion!: MetodoVerificacionDto;
}
