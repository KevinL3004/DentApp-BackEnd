import { plainToInstance, Transform } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsString,
  Max,
  Min,
  validateSync,
  registerDecorator,
  ValidationOptions,
} from 'class-validator';

/** Valida que el texto sea base64 y decodifique a, al menos (o exactamente), `bytes` bytes. */
function EsBase64DeBytes(
  bytes: number,
  exacto: boolean,
  opciones?: ValidationOptions,
) {
  return (objeto: object, propiedad: string) => {
    registerDecorator({
      name: 'esBase64DeBytes',
      target: objeto.constructor,
      propertyName: propiedad,
      options: opciones,
      validator: {
        validate(valor: unknown) {
          if (typeof valor !== 'string' || valor.length === 0) return false;
          if (!/^[A-Za-z0-9+/]+={0,2}$/.test(valor)) return false;
          const largo = Buffer.from(valor, 'base64').length;
          return exacto ? largo === bytes : largo >= bytes;
        },
        defaultMessage: () =>
          `${propiedad} debe ser base64 de ${exacto ? '' : 'al menos '}${bytes} bytes`,
      },
    });
  };
}

/** `enableImplicitConversion` convertiría "false" en true: se interpreta el texto a mano. */
const aBooleano = ({
  obj,
  key,
}: {
  obj: Record<string, unknown>;
  key: string;
}) => {
  const original = obj[key];
  return typeof original === 'string'
    ? original.trim().toLowerCase() === 'true'
    : original;
};

/** Variables de entorno obligatorias. La app no arranca si falta alguna. */
class EnvironmentVariables {
  @IsIn(['development', 'test', 'production'])
  NODE_ENV: string = 'development';

  @IsInt()
  @Min(1)
  @Max(65535)
  PORT: number = 3001;

  @IsString()
  @IsNotEmpty()
  DATABASE_URL!: string;

  @IsString()
  CORS_ORIGINS: string = '';

  /** Métodos que acepta CORS (lista separada por comas). */
  @IsString()
  @IsNotEmpty()
  CORS_METHODS: string = 'GET,POST,PUT,PATCH,DELETE,OPTIONS';

  /** Cabeceras de petición que acepta CORS (lista separada por comas). */
  @IsString()
  @IsNotEmpty()
  CORS_HEADERS: string = 'Content-Type,Authorization,X-Dispositivo-Id';

  @IsInt()
  @Min(1)
  THROTTLE_TTL_MS: number = 60000;

  @IsInt()
  @Min(1)
  THROTTLE_LIMIT: number = 100;

  // --- Auth ---
  /** Clave HMAC del JWT: base64 de al menos 32 bytes (`openssl rand -base64 32`). */
  @EsBase64DeBytes(32, false)
  JWT_SECRET!: string;

  /** Clave HMAC del token de página de /sync/inicial: base64 de al menos 32 bytes. */
  @EsBase64DeBytes(32, false)
  SYNC_TOKEN_SECRET!: string;

  @IsInt()
  @Min(60)
  JWT_ACCESS_TTL_S: number = 900;

  @IsInt()
  @Min(30)
  MFA_TOKEN_TTL_S: number = 300;

  /** Clave AES-256-GCM del secreto TOTP: base64 de exactamente 32 bytes. */
  @EsBase64DeBytes(32, true)
  MFA_ENCRYPTION_KEY!: string;

  @IsString()
  @IsNotEmpty()
  TOTP_ISSUER: string = 'DentApp';

  @IsInt()
  @Min(1)
  WEB_INACTIVIDAD_MIN: number = 30;

  @IsInt()
  @Min(1)
  WEB_SESION_MAX_H: number = 12;

  @IsInt()
  @Min(1)
  MOVIL_REFRESH_DIAS: number = 30;

  @IsInt()
  @Min(1)
  LOGIN_MAX_INTENTOS: number = 5;

  @IsInt()
  @Min(1)
  LOGIN_BLOQUEO_MIN: number = 15;

  /** Peticiones por minuto y por IP a POST /auth/refresh (separado del límite del login). */
  @IsInt()
  @Min(1)
  @Max(600)
  REFRESH_LIMITE_POR_MIN: number = 30;

  /** Segundos de gracia para reenviar un refresh ya usado (respuesta perdida); 0 lo desactiva. */
  @IsInt()
  @Min(0)
  @Max(120)
  REFRESH_GRACIA_S: number = 30;

  /** Horas de vigencia de una contraseña temporal (alta, asistida o CLI). */
  @IsInt()
  @Min(1)
  PASSWORD_TEMPORAL_HORAS: number = 72;

  /** En producción debe ser true (la cookie del refresh solo viaja por HTTPS). */
  @Transform(aBooleano)
  @IsBoolean()
  COOKIE_SECURE: boolean = true;

  /** Tope en quetzales por pago y por monto de cargo (S14). */
  @IsInt()
  @Min(1)
  PAGO_MONTO_MAXIMO: number = 20000;

  /** Citas o bloqueos en conflicto pendientes por usuario (S15). */
  @IsInt()
  @Min(1)
  AGENDA_MAX_CONFLICTOS: number = 20;

  /**
   * Secreto que Cloudflare añade en `X-Origen-Verificado`; la API rechaza con 403 lo que no lo
   * traiga. Obligatorio en producción (mínimo 32 caracteres), opcional en desarrollo. Admite varios
   * valores separados por coma (rotación sin corte).
   */
  @IsString()
  ORIGEN_SECRETO: string = '';

  /** Número de saltos de proxy de confianza (para `req.ip`). */
  @IsInt()
  @Min(0)
  TRUST_PROXY: number = 0;
}

export function validateEnv(config: Record<string, unknown>) {
  const validated = plainToInstance(EnvironmentVariables, config, {
    enableImplicitConversion: true,
  });
  const errors = validateSync(validated, { skipMissingProperties: false });
  const propiedades = errors.map((e) => e.property);
  if (validated.NODE_ENV === 'production' && validated.COOKIE_SECURE !== true) {
    propiedades.push('COOKIE_SECURE (debe ser true en producción)');
  }
  if (validated.NODE_ENV === 'production') {
    // Se descartan los vacíos (p. ej. "a,,b" o "a,") y TODOS los valores deben tener ≥ 32 caracteres.
    const secretos = validated.ORIGEN_SECRETO.split(',')
      .map((v) => v.trim())
      .filter(Boolean);
    if (secretos.length === 0 || secretos.some((v) => v.length < 32)) {
      propiedades.push(
        'ORIGEN_SECRETO (obligatorio en producción; cada valor, mín. 32 caracteres)',
      );
    }
  }
  // Con credenciales el comodín no vale (y el navegador lo rechaza): se exige lista explícita.
  for (const clave of [
    'CORS_ORIGINS',
    'CORS_METHODS',
    'CORS_HEADERS',
  ] as const) {
    if (validated[clave].split(',').some((v) => v.trim() === '*')) {
      propiedades.push(`${clave} (no admite comodín)`);
    }
  }
  if (propiedades.length > 0) {
    // Solo nombres de variables: nunca se imprimen los valores (pueden ser secretos).
    throw new Error(`Configuración inválida: ${propiedades.join(', ')}`);
  }
  return validated;
}
