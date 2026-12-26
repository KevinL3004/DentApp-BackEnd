import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsInt,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { normalizarCelular } from '../../../common/identificadores';

/** Texto recortado; vacío = null (el campo sigue siendo obligatorio en el cuerpo: `null` explícito). */
const textoONulo = ({ value }: { value: unknown }): unknown => {
  if (typeof value !== 'string') return value;
  const t = value.trim();
  return t === '' ? null : t;
};

/** Enlace/QR `/p/<slug>`: minúsculas, dígitos y guiones; 3–40, sin guion al inicio ni al final. */
export const REGEX_SLUG = /^[a-z0-9](?:[a-z0-9-]{1,38})[a-z0-9]$/;
/**
 * Sin HTML (`<`, `>`), caracteres de control (`Cc`), de formato invisibles (`Cf`: U+200B, U+202E…)
 * ni separadores U+2028/U+2029; se admiten saltos de línea y tabuladores.
 */
const REGEX_TEXTO_PLANO = /^(?:[^<>\p{Cc}\p{Cf}\u2028\u2029]|[\n\r\t])*$/u;

/**
 * `PUT /admin-portal/configuracion` (PP-43). Reemplazo completo: todos los campos van en el cuerpo
 * (`null` para vaciar slug, medios de pago o teléfono). Activar el portal exige slug.
 */
export class ConfiguracionPortalDto {
  @IsInt()
  @Min(1)
  versionEsperada!: number;

  @IsBoolean()
  portalActivo!: boolean;

  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @ValidateIf(
    (o: ConfiguracionPortalDto) =>
      o.portalActivo === true || o.portalSlug !== null,
  )
  @IsString()
  @Matches(REGEX_SLUG)
  portalSlug!: string | null;

  @Transform(textoONulo)
  @ValidateIf((o: ConfiguracionPortalDto) => o.portalMediosPago !== null)
  @IsString()
  @MaxLength(500)
  @Matches(REGEX_TEXTO_PLANO)
  portalMediosPago!: string | null;

  /** `+502XXXXXXXX` u 8 dígitos (con espacios o guiones); se guarda normalizado. */
  @Transform(({ value }: { value: unknown }) => {
    const v = textoONulo({ value });
    return typeof v === 'string' ? (normalizarCelular(v) ?? v) : v;
  })
  @ValidateIf((o: ConfiguracionPortalDto) => o.portalTelefono !== null)
  @IsString()
  @Matches(/^\+502\d{8}$/)
  portalTelefono!: string | null;

  /** Texto con 2 decimales, ≥ 0; se valida en el servicio (422 MONTO_INVALIDO, tope `PAGO_MONTO_MAXIMO`). */
  @IsString()
  @MaxLength(20)
  montoReserva!: string;

  @IsInt()
  @Min(0)
  @Max(168)
  portalAnticipacionMinHoras!: number;
}
