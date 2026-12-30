import { plainToInstance, Transform } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
  validateSync,
  registerDecorator,
  ValidationOptions,
} from 'class-validator';
import { parsearRemitente } from '../common/remitente';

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
export class EnvironmentVariables {
  @IsIn(['development', 'test', 'production'])
  NODE_ENV: string = 'development';

  @IsInt()
  @Min(1)
  @Max(65535)
  PORT: number = 3001;

  @IsString()
  @IsNotEmpty()
  @Matches(/^postgres(ql)?:\/\/\S+$/)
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

  /** Tope global de enlaces de «olvidé mi contraseña» por hora (todas las cuentas, contado en la BD). */
  @IsInt()
  @Min(1)
  @Max(1000)
  RESTABLECIMIENTO_MAX_POR_HORA: number = 30;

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

  // --- Google Calendar (solo importación única). Opcionales: si falta GOOGLE_CLIENT_ID la función
  // queda deshabilitada (503 GOOGLE_NO_CONFIGURADO) sin romper el arranque; si está, el resto es obligatorio. ---
  @IsOptional()
  @IsString()
  GOOGLE_CLIENT_ID?: string;

  @IsOptional()
  @IsString()
  GOOGLE_CLIENT_SECRET?: string;

  /** Callback del backend registrado en Google (https, o http://localhost fuera de producción). */
  @IsOptional()
  @IsString()
  GOOGLE_REDIRECT_URI?: string;

  /** URL exacta de la web a la que vuelve el callback; su origen debe estar en CORS_ORIGINS. */
  @IsOptional()
  @IsString()
  GOOGLE_RETORNO_WEB?: string;

  /** Llave AES-256-GCM de los tokens de Google: base64 de exactamente 32 bytes. */
  @IsOptional()
  @EsBase64DeBytes(32, true)
  GOOGLE_TOKEN_KEY?: string;

  @IsInt()
  @Min(1)
  GOOGLE_TOKEN_KEY_VERSION: number = 1;

  /** Llave anterior (solo durante una rotación): 32 bytes en base64. */
  @IsOptional()
  @EsBase64DeBytes(32, true)
  GOOGLE_TOKEN_KEY_ANTERIOR?: string;

  /** false desactiva el proceso en segundo plano de la importación (los e2e lo llaman a mano). */
  @Transform(aBooleano)
  @IsBoolean()
  GOOGLE_WORKER_ACTIVO: boolean = true;

  @IsInt()
  @Min(2000)
  GOOGLE_WORKER_INTERVALO_MS: number = 10000;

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

  // --- Lanzamiento: portal de pacientes, perfil, archivos ---
  /** Clave HMAC del portal (access token del paciente): base64 de al menos 32 bytes y DISTINTA de JWT_SECRET. */
  @EsBase64DeBytes(32, false)
  JWT_PORTAL_SECRET!: string;

  /** Clave HMAC del índice ciego del DPI (y de los identificadores de borrado): base64 de al menos 32 bytes. */
  @EsBase64DeBytes(32, false)
  DPI_HMAC_KEY!: string;

  /** Clave AES-256-GCM de datos personales (DPI cifrado): base64 de exactamente 32 bytes. */
  @EsBase64DeBytes(32, true)
  DATOS_PERSONALES_KEY!: string;

  /** Tope en quetzales de un cargo TRATAMIENTO (los pagos siguen con PAGO_MONTO_MAXIMO). */
  @IsInt()
  @Min(1)
  CARGO_TRATAMIENTO_MAXIMO: number = 150000;

  @IsString()
  @IsNotEmpty()
  PORTAL_TERMINOS_VERSION: string = '1';

  @IsString()
  @IsNotEmpty()
  PORTAL_PRIVACIDAD_VERSION: string = '1';

  /** Inactividad del portal web, comprobada en el servidor (minutos). */
  @IsInt()
  @Min(1)
  PORTAL_WEB_INACTIVIDAD_MIN: number = 30;

  /** Inactividad del portal móvil, comprobada en el servidor (minutos); el latido es GET /portal/cuenta. */
  @IsInt()
  @Min(1)
  PORTAL_MOVIL_INACTIVIDAD_MIN: number = 30;

  @IsInt()
  @Min(1)
  PORTAL_WEB_SESION_MAX_H: number = 12;

  @IsInt()
  @Min(1)
  PORTAL_MOVIL_REFRESH_DIAS: number = 30;

  /** Tope absoluto de una sesión móvil del paciente (días), aunque se use cada día. */
  @IsInt()
  @Min(1)
  PORTAL_MOVIL_TOPE_DIAS: number = 90;

  /** Cálculos Argon2 simultáneos permitidos (login, registro, cambio de contraseña del portal). */
  @IsInt()
  @Min(1)
  @Max(16)
  ARGON2_MAX_CONCURRENTES: number = 3;

  // Cloudflare R2 (opcionales: sin ellas la API arranca pero los endpoints de archivos responden 503).
  // Si se define una, deben definirse las cuatro.
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  R2_ACCOUNT_ID?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  R2_ACCESS_KEY_ID?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  R2_SECRET_ACCESS_KEY?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  R2_BUCKET?: string;

  /** Vigencia de las URL prefirmadas de archivos (segundos). */
  @IsInt()
  @Min(30)
  @Max(900)
  ARCHIVOS_URL_TTL_S: number = 300;

  /**
   * Correo transaccional por la API HTTPS de Brevo (Render free bloquea los puertos SMTP). Secreta.
   * Con `CORREO_REMITENTE`: las dos o ninguna; sin ellas no se envía ningún correo.
   */
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  BREVO_API_KEY?: string;

  /** «DentApp <no-responder@estratok11.com>» (o solo el correo); dominio verificado en Brevo. */
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  CORREO_REMITENTE?: string;

  /**
   * Origen de la web del personal (`https://host[:puerto]`, sin barra final): base de los enlaces de los
   * correos (restablecer contraseña). No es secreto. En producción es obligatoria y https.
   */
  @IsString()
  @IsNotEmpty()
  URL_WEB: string = 'http://localhost:8080';

  /** Worker de tareas (vencimientos, avisos, purga de archivos). Desactivable en pruebas. */
  @Transform(aBooleano)
  @IsBoolean()
  TAREAS_WORKER_ACTIVO: boolean = true;

  @IsInt()
  @Min(1000)
  TAREAS_INTERVALO_MS: number = 300000;
}

/**
 * Variables OPCIONALES (las que llevan `@IsOptional()` arriba). Un valor vacío o solo de espacios
 * (p. ej. una variable de Render creada sin valor) equivale a no definirla: se descarta de la copia
 * validada y de `process.env` (`ConfigService.get` cae a `process.env`, y un "  " allí haría creer
 * que la función está configurada). Las obligatorias no están aquí: vacías siguen fallando (fail
 * secure). Una prueba exige que esta lista coincida con los campos `@IsOptional()` de la clase.
 */
export const OPCIONALES = [
  'R2_ACCOUNT_ID',
  'R2_ACCESS_KEY_ID',
  'R2_SECRET_ACCESS_KEY',
  'R2_BUCKET',
  'BREVO_API_KEY',
  'CORREO_REMITENTE',
  'GOOGLE_CLIENT_ID',
  'GOOGLE_CLIENT_SECRET',
  'GOOGLE_REDIRECT_URI',
  'GOOGLE_RETORNO_WEB',
  'GOOGLE_TOKEN_KEY',
  'GOOGLE_TOKEN_KEY_ANTERIOR',
] as const;

/** `https://host[:puerto]` exacto: la URL analizada debe coincidir con su propio `origin`. */
function esOrigenHttps(valor: string): boolean {
  try {
    const url = new URL(valor);
    return url.protocol === 'https:' && url.origin === valor;
  } catch {
    return false;
  }
}

/** `http(s)://host[:puerto]` exacto (fuera de producción se admite http para la web local). */
function esOrigenHttp(valor: string): boolean {
  try {
    const url = new URL(valor);
    return (
      (url.protocol === 'https:' || url.protocol === 'http:') &&
      url.origin === valor
    );
  } catch {
    return false;
  }
}

export function validateEnv(entrada: Record<string, unknown>) {
  const config = { ...entrada };
  for (const clave of OPCIONALES) {
    const valor = config[clave];
    if (typeof valor === 'string' && valor.trim() === '') {
      delete config[clave];
      // Solo si en process.env también está en blanco: nunca se borra un valor real.
      const delEntorno = process.env[clave];
      if (delEntorno !== undefined && delEntorno.trim() === '') {
        delete process.env[clave];
      }
    }
  }
  const validated = plainToInstance(EnvironmentVariables, config, {
    enableImplicitConversion: true,
  });
  const errors = validateSync(validated, { skipMissingProperties: false });
  const propiedades = errors.map((e) => e.property);
  if (validated.NODE_ENV === 'production' && validated.COOKIE_SECURE !== true) {
    propiedades.push('COOKIE_SECURE (debe ser true en producción)');
  }
  if (validated.NODE_ENV === 'production') {
    // Sin valor explícito, `req.ip` (límites por IP y bitácora) depende de un 0 por defecto que detrás de
    // Cloudflare + Render sería la IP del proxy: en producción no se arranca sin definirlo.
    const trustProxy = config.TRUST_PROXY;
    if (
      trustProxy === undefined ||
      trustProxy === null ||
      (typeof trustProxy === 'string' && trustProxy.trim() === '')
    ) {
      propiedades.push(
        'TRUST_PROXY (obligatorio y explícito en producción: saltos de proxy de confianza)',
      );
    }
    // Sin orígenes la web quedaría bloqueada por CORS sin aviso: en producción es obligatorio y cada
    // origen debe ser https:// (el comodín ya se rechaza más abajo).
    const origenes = validated.CORS_ORIGINS.split(',')
      .map((o) => o.trim())
      .filter(Boolean);
    if (origenes.length === 0 || origenes.some((o) => !esOrigenHttps(o))) {
      propiedades.push(
        'CORS_ORIGINS (obligatorio en producción; cada origen https://host[:puerto], sin barra final ni ruta)',
      );
    }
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
  // Claves criptográficas: todas distintas entre sí, comparadas por los BYTES decodificados (dos textos base64
  // distintos pueden decodificar a lo mismo). Una clave reutilizada rompe el aislamiento de dominios
  // (p. ej. un token del portal no debe validar con la clave del personal). Cubre también las claves de
  // integraciones (GOOGLE_TOKEN_KEY), solo cuando está presente.
  const claves: Record<string, string | undefined> = {
    JWT_SECRET: validated.JWT_SECRET,
    JWT_PORTAL_SECRET: validated.JWT_PORTAL_SECRET,
    MFA_ENCRYPTION_KEY: validated.MFA_ENCRYPTION_KEY,
    SYNC_TOKEN_SECRET: validated.SYNC_TOKEN_SECRET,
    DPI_HMAC_KEY: validated.DPI_HMAC_KEY,
    DATOS_PERSONALES_KEY: validated.DATOS_PERSONALES_KEY,
    GOOGLE_TOKEN_KEY: validated.GOOGLE_TOKEN_KEY,
  };
  const vistas = new Map<string, string>();
  for (const [nombre, valor] of Object.entries(claves)) {
    if (!valor || !/^[A-Za-z0-9+/]+={0,2}$/.test(valor)) continue;
    const bytes = Buffer.from(valor, 'base64').toString('hex');
    const otra = vistas.get(bytes);
    if (otra) propiedades.push(`${nombre} (debe ser distinta de ${otra})`);
    else vistas.set(bytes, nombre);
  }
  // URL_WEB: origen exacto (sin ruta). En producción, explícita y https (un enlace http en un correo
  // de restablecimiento expondría el token).
  if (validated.NODE_ENV === 'production') {
    const urlWeb = config.URL_WEB;
    if (typeof urlWeb !== 'string' || !esOrigenHttps(urlWeb.trim())) {
      propiedades.push(
        'URL_WEB (obligatoria en producción; https://host[:puerto], sin barra final ni ruta)',
      );
    }
  } else if (!esOrigenHttp(validated.URL_WEB)) {
    propiedades.push(
      'URL_WEB (http(s)://host[:puerto], sin barra final ni ruta)',
    );
  }
  // Correo: las dos o ninguna (sin ellas no se envía nada y la API funciona igual).
  if (
    Boolean(validated.BREVO_API_KEY) !== Boolean(validated.CORREO_REMITENTE)
  ) {
    propiedades.push(
      'BREVO_API_KEY y CORREO_REMITENTE (definir las dos o ninguna)',
    );
  }
  if (
    validated.CORREO_REMITENTE &&
    !parsearRemitente(validated.CORREO_REMITENTE)
  ) {
    propiedades.push(
      'CORREO_REMITENTE («Nombre <correo@dominio>» o «correo@dominio»)',
    );
  }
  const r2 = [
    validated.R2_ACCOUNT_ID,
    validated.R2_ACCESS_KEY_ID,
    validated.R2_SECRET_ACCESS_KEY,
    validated.R2_BUCKET,
  ];
  if (r2.some(Boolean) && !r2.every(Boolean)) {
    propiedades.push('R2_* (definir las cuatro o ninguna)');
  }
  // Google: todo o nada (si hay GOOGLE_CLIENT_ID, el resto es obligatorio y se valida su forma).
  if (validated.GOOGLE_CLIENT_ID) {
    for (const c of [
      'GOOGLE_CLIENT_SECRET',
      'GOOGLE_REDIRECT_URI',
      'GOOGLE_RETORNO_WEB',
      'GOOGLE_TOKEN_KEY',
    ] as const) {
      if (!validated[c])
        propiedades.push(`${c} (obligatoria con GOOGLE_CLIENT_ID)`);
    }
    if (!validated.GOOGLE_CLIENT_ID.endsWith('.apps.googleusercontent.com')) {
      propiedades.push(
        'GOOGLE_CLIENT_ID (debe terminar en .apps.googleusercontent.com)',
      );
    }
    const redirect = validated.GOOGLE_REDIRECT_URI;
    if (redirect) {
      const ok =
        redirect.startsWith('https://') ||
        (validated.NODE_ENV !== 'production' &&
          /^http:\/\/localhost(:\d+)?\//.test(redirect));
      if (!ok)
        propiedades.push(
          'GOOGLE_REDIRECT_URI (https, o http://localhost fuera de producción)',
        );
    }
    if (validated.GOOGLE_RETORNO_WEB) {
      let origen = '';
      try {
        origen = new URL(validated.GOOGLE_RETORNO_WEB).origin;
      } catch {
        /* se informa abajo */
      }
      const permitidos = validated.CORS_ORIGINS.split(',').map((o) => o.trim());
      if (!origen || !permitidos.includes(origen)) {
        propiedades.push(
          'GOOGLE_RETORNO_WEB (URL cuyo origen esté en CORS_ORIGINS)',
        );
      }
    }
  }
  if (propiedades.length > 0) {
    // Solo nombres de variables: nunca se imprimen los valores (pueden ser secretos).
    throw new Error(`Configuración inválida: ${propiedades.join(', ')}`);
  }
  return validated;
}
