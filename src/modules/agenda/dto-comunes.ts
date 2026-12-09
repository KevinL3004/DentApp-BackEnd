import { applyDecorators } from '@nestjs/common';
import { Transform } from 'class-transformer';
import { IsOptional, IsString, MaxLength } from 'class-validator';

const recortar = ({ value }: { value: unknown }): unknown => {
  if (typeof value !== 'string') return value;
  const t = value.trim();
  return t === '' ? undefined : t;
};

/** Texto libre opcional: recortado; vacío = ausente. */
export const TextoOpcional = (max: number) =>
  applyDecorators(
    Transform(recortar),
    IsOptional(),
    IsString(),
    MaxLength(max),
  );

/** Texto libre obligatorio (no vacío tras recortar). */
export const TextoRequerido = (max: number) =>
  applyDecorators(Transform(recortar), IsString(), MaxLength(max));
