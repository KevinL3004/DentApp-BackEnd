import { Transform } from 'class-transformer';
import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

const recortar = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

export class ActualizarCuentaDto {
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  passwordActual!: string;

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

export class EliminarCuentaDto {
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  password!: string;
}
