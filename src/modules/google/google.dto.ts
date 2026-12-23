import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { ModoCalendarioGoogle } from '../../generated/prisma/enums';

export class CalendarioDoctorDto {
  @IsUUID() doctorId!: string;
  /** null = ese doctor no tiene calendario (no se importa nada para él). */
  @IsOptional() @IsString() @MaxLength(1024) calendarioId?: string | null;
}

export class GuardarCalendariosDto {
  @IsInt() @Min(1) versionEsperada!: number;
  @IsEnum(ModoCalendarioGoogle) modo!: ModoCalendarioGoogle;
  @IsOptional() @IsString() @MaxLength(1024) calendarioClinicaId?:
    string | null;
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => CalendarioDoctorDto)
  doctores!: CalendarioDoctorDto[];
}
