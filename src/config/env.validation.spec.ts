import 'reflect-metadata';
import { randomBytes } from 'node:crypto';
import { Test } from '@nestjs/testing';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { getMetadataStorage } from 'class-validator';
import {
  EnvironmentVariables,
  OPCIONALES,
  validateEnv,
} from './env.validation';

const b64 = (n: number) => randomBytes(n).toString('base64');
const base = () => ({
  DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
  JWT_SECRET: b64(32),
  MFA_ENCRYPTION_KEY: b64(32),
  SYNC_TOKEN_SECRET: b64(32),
  JWT_PORTAL_SECRET: b64(32),
  DPI_HMAC_KEY: b64(32),
  DATOS_PERSONALES_KEY: b64(32),
});

describe('validateEnv: URL_WEB y correo', () => {
  const prod = {
    NODE_ENV: 'production',
    COOKIE_SECURE: 'true',
    TRUST_PROXY: '3',
    ORIGEN_SECRETO: b64(32),
    CORS_ORIGINS: 'https://web.dentapp.gt',
  };

  it('URL_WEB: en desarrollo vale por defecto la web local', () => {
    expect(validateEnv(base()).URL_WEB).toBe('http://localhost:8080');
  });

  it('URL_WEB: en producción es obligatoria y https://host exacto', () => {
    expect(() => validateEnv({ ...base(), ...prod })).toThrow('URL_WEB');
    for (const malo of [
      'http://web.dentapp.gt',
      'https://web.dentapp.gt/',
      'https://web.dentapp.gt/ruta',
      'no-es-url',
    ]) {
      expect(() => validateEnv({ ...base(), ...prod, URL_WEB: malo })).toThrow(
        'URL_WEB',
      );
    }
    expect(
      validateEnv({ ...base(), ...prod, URL_WEB: 'https://web.dentapp.gt' })
        .URL_WEB,
    ).toBe('https://web.dentapp.gt');
  });

  it('URL_WEB: fuera de producción se admite http, pero sin ruta', () => {
    expect(() =>
      validateEnv({ ...base(), URL_WEB: 'http://localhost:8080/x' }),
    ).toThrow('URL_WEB');
  });

  it('BREVO_API_KEY y CORREO_REMITENTE: las dos o ninguna, y el remitente con forma de correo', () => {
    expect(() =>
      validateEnv({ ...base(), BREVO_API_KEY: 'xkeysib-abc' }),
    ).toThrow('BREVO_API_KEY y CORREO_REMITENTE');
    expect(() =>
      validateEnv({ ...base(), CORREO_REMITENTE: 'DentApp <a@b.gt>' }),
    ).toThrow('BREVO_API_KEY y CORREO_REMITENTE');
    for (const malo of ['DentApp', 'DentApp <no-es-correo>', '<a@b.gt>']) {
      expect(() =>
        validateEnv({
          ...base(),
          BREVO_API_KEY: 'xkeysib-abc',
          CORREO_REMITENTE: malo,
        }),
      ).toThrow('CORREO_REMITENTE (');
    }
    const env = validateEnv({
      ...base(),
      BREVO_API_KEY: 'xkeysib-abc',
      CORREO_REMITENTE: 'DentApp <no-responder@estratok11.com>',
    });
    expect(env.CORREO_REMITENTE).toBe('DentApp <no-responder@estratok11.com>');
  });

  it('el mensaje de error nunca incluye el valor (la URL SMTP lleva la clave)', () => {
    let mensaje = '';
    try {
      validateEnv({ ...base(), BREVO_API_KEY: 'xkeysib-clave-secreta' });
    } catch (e) {
      mensaje = (e as Error).message;
    }
    expect(mensaje).toContain('BREVO_API_KEY');
    expect(mensaje).not.toContain('clave-secreta');
  });
});

describe('validateEnv', () => {
  it('rechaza configuración sin DATABASE_URL', () => {
    expect(() => validateEnv({})).toThrow('DATABASE_URL');
  });

  it('acepta configuración mínima, convierte números y aplica valores por defecto', () => {
    const env = validateEnv({ ...base(), PORT: '4000' });
    expect(env.PORT).toBe(4000);
    expect(env.LOGIN_MAX_INTENTOS).toBe(5);
    expect(env.LOGIN_BLOQUEO_MIN).toBe(15);
    expect(env.JWT_ACCESS_TTL_S).toBe(900);
    expect(env.COOKIE_SECURE).toBe(true);
    expect(env.TRUST_PROXY).toBe(0);
    expect(env.PASSWORD_TEMPORAL_HORAS).toBe(72);
    expect(env.REFRESH_GRACIA_S).toBe(30);
  });

  it('CORS: por defecto lista métodos y cabeceras; el comodín no se admite con credenciales', () => {
    const env = validateEnv(base());
    expect(env.CORS_METHODS).toContain('DELETE');
    expect(env.CORS_HEADERS).toContain('X-Dispositivo-Id');
    for (const c of ['CORS_ORIGINS', 'CORS_METHODS', 'CORS_HEADERS']) {
      expect(() => validateEnv({ ...base(), [c]: '*' })).toThrow('comodín');
    }
  });

  it('exige JWT_SECRET y MFA_ENCRYPTION_KEY', () => {
    expect(() =>
      validateEnv({ DATABASE_URL: 'postgresql://u:p@h/db' }),
    ).toThrow(/JWT_SECRET/);
    expect(() =>
      validateEnv({ DATABASE_URL: 'postgresql://u:p@h/db' }),
    ).toThrow(/MFA_ENCRYPTION_KEY/);
  });

  it('rechaza un JWT_SECRET de menos de 32 bytes', () => {
    expect(() => validateEnv({ ...base(), JWT_SECRET: b64(16) })).toThrow(
      /JWT_SECRET/,
    );
  });

  it('exige que MFA_ENCRYPTION_KEY sean exactamente 32 bytes', () => {
    expect(() =>
      validateEnv({ ...base(), MFA_ENCRYPTION_KEY: b64(31) }),
    ).toThrow(/MFA_ENCRYPTION_KEY/);
    expect(() =>
      validateEnv({ ...base(), MFA_ENCRYPTION_KEY: b64(33) }),
    ).toThrow(/MFA_ENCRYPTION_KEY/);
  });

  it('no filtra los valores secretos en el mensaje de error', () => {
    const malo = 'no-es-base64!!';
    try {
      validateEnv({ ...base(), JWT_SECRET: malo });
      throw new Error('debía fallar');
    } catch (e) {
      expect((e as Error).message).not.toContain(malo);
    }
  });

  it('interpreta COOKIE_SECURE="false" como false fuera de producción', () => {
    const env = validateEnv({ ...base(), COOKIE_SECURE: 'false' });
    expect(env.COOKIE_SECURE).toBe(false);
  });

  it('rechaza COOKIE_SECURE=false en producción', () => {
    expect(() =>
      validateEnv({
        ...base(),
        NODE_ENV: 'production',
        URL_WEB: 'https://web.dentapp.gt',
        COOKIE_SECURE: 'false',
      }),
    ).toThrow(/COOKIE_SECURE/);
  });

  it('acepta COOKIE_SECURE=true en producción', () => {
    const env = validateEnv({
      ...base(),
      NODE_ENV: 'production',
      URL_WEB: 'https://web.dentapp.gt',
      ORIGEN_SECRETO: b64(32),
      TRUST_PROXY: '2',
      CORS_ORIGINS: 'https://app.dentapp.gt',
    });
    expect(env.COOKIE_SECURE).toBe(true);
  });

  it('TRUST_PROXY: en producción debe estar definido de forma explícita (0 incluido); fuera, 0 por defecto', () => {
    const prod = {
      ...base(),
      NODE_ENV: 'production',
      URL_WEB: 'https://web.dentapp.gt',
      ORIGEN_SECRETO: b64(32),
      CORS_ORIGINS: 'https://app.dentapp.gt',
    };
    expect(() => validateEnv(prod)).toThrow('TRUST_PROXY');
    expect(() => validateEnv({ ...prod, TRUST_PROXY: '' })).toThrow(
      'TRUST_PROXY',
    );
    expect(() => validateEnv({ ...prod, TRUST_PROXY: '  ' })).toThrow(
      'TRUST_PROXY',
    );
    expect(() => validateEnv({ ...prod, TRUST_PROXY: '-1' })).toThrow(
      'TRUST_PROXY',
    );
    expect(validateEnv({ ...prod, TRUST_PROXY: '2' }).TRUST_PROXY).toBe(2);
    expect(validateEnv({ ...prod, TRUST_PROXY: '0' }).TRUST_PROXY).toBe(0);
    expect(validateEnv(base()).TRUST_PROXY).toBe(0);
  });

  it('REFRESH_GRACIA_S acepta 0 (desactivada) y hasta 120; rechaza negativos y mayores', () => {
    expect(
      validateEnv({ ...base(), REFRESH_GRACIA_S: '0' }).REFRESH_GRACIA_S,
    ).toBe(0);
    expect(() => validateEnv({ ...base(), REFRESH_GRACIA_S: '121' })).toThrow(
      /REFRESH_GRACIA_S/,
    );
    expect(
      validateEnv({ ...base(), REFRESH_GRACIA_S: '120' }).REFRESH_GRACIA_S,
    ).toBe(120);
    expect(() => validateEnv({ ...base(), REFRESH_GRACIA_S: '-1' })).toThrow(
      /REFRESH_GRACIA_S/,
    );
  });
});

describe('validateEnv: SYNC_TOKEN_SECRET', () => {
  it('es obligatoria y exige al menos 32 bytes en base64', () => {
    const { SYNC_TOKEN_SECRET: _omitida, ...sin } = {
      DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
      JWT_SECRET: b64(32),
      MFA_ENCRYPTION_KEY: b64(32),
      SYNC_TOKEN_SECRET: '',
      JWT_PORTAL_SECRET: b64(32),
      DPI_HMAC_KEY: b64(32),
      DATOS_PERSONALES_KEY: b64(32),
    };
    void _omitida;
    expect(() => validateEnv(sin)).toThrow('SYNC_TOKEN_SECRET');
    expect(() => validateEnv({ ...sin, SYNC_TOKEN_SECRET: b64(16) })).toThrow(
      'SYNC_TOKEN_SECRET',
    );
    expect(
      validateEnv({ ...sin, SYNC_TOKEN_SECRET: b64(32) }).SYNC_TOKEN_SECRET,
    ).toBeDefined();
  });

  it('lanzamiento: JWT_PORTAL_SECRET es obligatoria y distinta de JWT_SECRET', () => {
    const { JWT_PORTAL_SECRET: _omitida, ...sin } = base();
    void _omitida;
    expect(() => validateEnv(sin)).toThrow('JWT_PORTAL_SECRET');
    const b = base();
    expect(() =>
      validateEnv({ ...b, JWT_PORTAL_SECRET: b.JWT_SECRET }),
    ).toThrow('distinta de JWT_SECRET');
  });

  it('lanzamiento: todas las claves criptográficas son distintas entre sí (por bytes decodificados)', () => {
    const claves = [
      'JWT_SECRET',
      'JWT_PORTAL_SECRET',
      'MFA_ENCRYPTION_KEY',
      'SYNC_TOKEN_SECRET',
      'DPI_HMAC_KEY',
      'DATOS_PERSONALES_KEY',
    ] as const;
    for (const a of claves) {
      for (const b of claves) {
        if (a >= b) continue;
        const e = base();
        e[a] = e[b];
        expect(() => validateEnv(e)).toThrow('debe ser distinta');
      }
    }
    // mismos bytes con otro texto base64 (relleno distinto de 32 bytes + 0 bytes extra): también se detecta
    const e = base();
    const bytes = Buffer.from(e.JWT_SECRET, 'base64');
    e.JWT_PORTAL_SECRET =
      Buffer.concat([bytes]).toString('base64').replace(/=+$/, '') + '=';
    expect(() => validateEnv(e)).toThrow('debe ser distinta');
  });

  it('lanzamiento: DPI_HMAC_KEY y DATOS_PERSONALES_KEY son obligatorias; los topes y el worker tienen valor por defecto', () => {
    const { DPI_HMAC_KEY: _a, ...sinHmac } = base();
    void _a;
    expect(() => validateEnv(sinHmac)).toThrow('DPI_HMAC_KEY');
    const { DATOS_PERSONALES_KEY: _b, ...sinAes } = base();
    void _b;
    expect(() => validateEnv(sinAes)).toThrow('DATOS_PERSONALES_KEY');
    const env = validateEnv(base());
    expect(env.CARGO_TRATAMIENTO_MAXIMO).toBe(150000);
    expect(env.PORTAL_MOVIL_TOPE_DIAS).toBe(90);
    expect(env.TAREAS_WORKER_ACTIVO).toBe(true);
    expect(env.ARCHIVOS_URL_TTL_S).toBe(300);
  });

  it('portal: PORTAL_MOVIL_INACTIVIDAD_MIN vale 30 por defecto y exige un entero ≥ 1', () => {
    expect(validateEnv(base()).PORTAL_MOVIL_INACTIVIDAD_MIN).toBe(30);
    expect(
      validateEnv({ ...base(), PORTAL_MOVIL_INACTIVIDAD_MIN: '45' })
        .PORTAL_MOVIL_INACTIVIDAD_MIN,
    ).toBe(45);
    for (const malo of ['0', '-5', 'abc', '1.5']) {
      expect(() =>
        validateEnv({ ...base(), PORTAL_MOVIL_INACTIVIDAD_MIN: malo }),
      ).toThrow('PORTAL_MOVIL_INACTIVIDAD_MIN');
    }
  });

  it('lanzamiento: R2 y correo son opcionales; R2 es todo o nada', () => {
    const env = validateEnv(base());
    expect(env.R2_BUCKET).toBeUndefined();
    expect(env.BREVO_API_KEY).toBeUndefined();
    expect(() => validateEnv({ ...base(), R2_BUCKET: 'dentapp' })).toThrow(
      'R2_*',
    );
    expect(() =>
      validateEnv({
        ...base(),
        R2_ACCOUNT_ID: 'a',
        R2_ACCESS_KEY_ID: 'b',
        R2_SECRET_ACCESS_KEY: 'c',
        R2_BUCKET: 'd',
      }),
    ).not.toThrow();
  });

  it('ORIGEN_SECRETO: obligatorio (mín. 32 caracteres) solo en producción; admite varios para rotar', () => {
    const prod = {
      ...base(),
      NODE_ENV: 'production',
      URL_WEB: 'https://web.dentapp.gt',
      TRUST_PROXY: '2',
      CORS_ORIGINS: 'https://app.dentapp.gt',
    };
    expect(() => validateEnv(prod)).toThrow('ORIGEN_SECRETO');
    expect(() => validateEnv({ ...prod, ORIGEN_SECRETO: 'corto' })).toThrow(
      'ORIGEN_SECRETO',
    );
    const largo = b64(32);
    expect(() => validateEnv({ ...prod, ORIGEN_SECRETO: largo })).not.toThrow();
    expect(() =>
      validateEnv({ ...prod, ORIGEN_SECRETO: `${largo},${b64(32)}` }),
    ).not.toThrow();
    expect(() => validateEnv(base())).not.toThrow();
  });

  it('ORIGEN_SECRETO: ignora vacíos y exige que TODOS los valores tengan ≥ 32 caracteres', () => {
    const prod = {
      ...base(),
      NODE_ENV: 'production',
      URL_WEB: 'https://web.dentapp.gt',
      TRUST_PROXY: '2',
      CORS_ORIGINS: 'https://app.dentapp.gt',
    };
    const largo = b64(32);
    expect(() =>
      validateEnv({ ...prod, ORIGEN_SECRETO: `${largo},corto` }),
    ).toThrow('ORIGEN_SECRETO');
    expect(() =>
      validateEnv({ ...prod, ORIGEN_SECRETO: `${largo},,` }),
    ).not.toThrow();
    expect(() => validateEnv({ ...prod, ORIGEN_SECRETO: ' , ' })).toThrow(
      'ORIGEN_SECRETO',
    );
  });

  it('opcionales vacías o solo espacios = ausentes (R2_*, CORREO_*, GOOGLE_*); las obligatorias vacías siguen fallando', () => {
    const vacias = {
      R2_ACCOUNT_ID: '',
      R2_ACCESS_KEY_ID: '  ',
      R2_SECRET_ACCESS_KEY: '',
      R2_BUCKET: ' ',
      BREVO_API_KEY: '',
      CORREO_REMITENTE: '   ',
      GOOGLE_CLIENT_ID: '',
      GOOGLE_CLIENT_SECRET: '',
      GOOGLE_REDIRECT_URI: '',
      GOOGLE_RETORNO_WEB: '',
      GOOGLE_TOKEN_KEY: '',
      GOOGLE_TOKEN_KEY_ANTERIOR: ' ',
    };
    const env = validateEnv({ ...base(), ...vacias });
    expect(env.R2_BUCKET).toBeUndefined();
    expect(env.BREVO_API_KEY).toBeUndefined();
    expect(env.GOOGLE_TOKEN_KEY).toBeUndefined();
    expect(env.GOOGLE_TOKEN_KEY_ANTERIOR).toBeUndefined();
    // No se muta el objeto de entrada.
    expect(vacias.R2_ACCOUNT_ID).toBe('');
    // Obligatorias vacías: fail secure.
    for (const c of [
      'DATABASE_URL',
      'JWT_SECRET',
      'MFA_ENCRYPTION_KEY',
      'SYNC_TOKEN_SECRET',
      'JWT_PORTAL_SECRET',
      'DPI_HMAC_KEY',
      'DATOS_PERSONALES_KEY',
    ]) {
      expect(() => validateEnv({ ...base(), [c]: '' })).toThrow(c);
    }
    expect(() => validateEnv({ ...base(), CORS_METHODS: '' })).toThrow(
      'CORS_METHODS',
    );
  });

  it('grupos con opcionales vacías: R2 parcial sigue fallando; Google con ID y el resto vacío falla; un valor real se respeta', () => {
    expect(() =>
      validateEnv({
        ...base(),
        R2_ACCOUNT_ID: 'a',
        R2_ACCESS_KEY_ID: '',
        R2_SECRET_ACCESS_KEY: '',
        R2_BUCKET: '',
      }),
    ).toThrow('R2_*');
    expect(
      validateEnv({
        ...base(),
        R2_ACCOUNT_ID: 'a',
        R2_ACCESS_KEY_ID: 'b',
        R2_SECRET_ACCESS_KEY: 'c',
        R2_BUCKET: 'd',
      }).R2_BUCKET,
    ).toBe('d');
    expect(() =>
      validateEnv({
        ...base(),
        GOOGLE_CLIENT_ID: 'x.apps.googleusercontent.com',
        GOOGLE_CLIENT_SECRET: '',
        GOOGLE_REDIRECT_URI: '',
        GOOGLE_RETORNO_WEB: '',
        GOOGLE_TOKEN_KEY: '',
      }),
    ).toThrow('GOOGLE_CLIENT_SECRET');
  });

  it('OPCIONALES coincide con los campos @IsOptional de la clase (si añades una opcional, inclúyela)', () => {
    const conIsOptional = getMetadataStorage()
      .getTargetValidationMetadatas(EnvironmentVariables, '', false, false)
      .filter((m) => m.type === 'conditionalValidation')
      .map((m) => m.propertyName)
      .sort();
    expect([...OPCIONALES].sort()).toEqual(conIsOptional);
  });

  it('una opcional en blanco también desaparece de process.env: ConfigService.get no la ve', async () => {
    const guardado = { ...process.env };
    try {
      Object.assign(process.env, base(), {
        R2_ACCOUNT_ID: '  ',
        GOOGLE_CLIENT_ID: ' ',
        CORREO_REMITENTE: '',
      });
      const modulo = await Test.createTestingModule({
        imports: [
          ConfigModule.forRoot({ ignoreEnvFile: true, validate: validateEnv }),
        ],
      }).compile();
      const config = modulo.get(ConfigService);
      expect(config.get('R2_ACCOUNT_ID')).toBeUndefined();
      expect(config.get('GOOGLE_CLIENT_ID')).toBeUndefined();
      expect(config.get('CORREO_REMITENTE')).toBeUndefined();
      expect(process.env.R2_ACCOUNT_ID).toBeUndefined();
    } finally {
      for (const k of Object.keys(process.env)) {
        if (!(k in guardado)) delete process.env[k];
      }
      Object.assign(process.env, guardado);
    }
  });

  it('una opcional con valor real en process.env no se borra aunque el objeto validado venga en blanco', () => {
    const guardado = process.env.R2_BUCKET;
    try {
      process.env.R2_BUCKET = 'real';
      validateEnv({ ...base(), R2_BUCKET: '' });
      expect(process.env.R2_BUCKET).toBe('real');
    } finally {
      if (guardado === undefined) delete process.env.R2_BUCKET;
      else process.env.R2_BUCKET = guardado;
    }
  });

  it('CORS_ORIGINS en producción: cada origen debe ser exactamente su origin (sin barra final, ruta ni vacío)', () => {
    const prod = {
      ...base(),
      NODE_ENV: 'production',
      URL_WEB: 'https://web.dentapp.gt',
      ORIGEN_SECRETO: b64(32),
      TRUST_PROXY: '2',
    };
    for (const malo of [
      'https://app.dentapp.gt/',
      'https://app.dentapp.gt/portal',
      'https://',
      'https://app.dentapp.gt?x=1',
      'https://app.dentapp.gt,https://',
      'https://app.dentapp.gt/,https://otro.dentapp.gt',
    ]) {
      expect(() => validateEnv({ ...prod, CORS_ORIGINS: malo })).toThrow(
        'CORS_ORIGINS',
      );
    }
    expect(() =>
      validateEnv({
        ...prod,
        CORS_ORIGINS: 'https://app.dentapp.gt,https://admin.dentapp.gt:8443',
      }),
    ).not.toThrow();
  });

  it('DATABASE_URL debe empezar por postgres:// o postgresql://', () => {
    for (const malo of [
      'mysql://u:p@h/db',
      'u:p@h/db',
      'postgresql://',
      'postgresql:// x',
    ]) {
      expect(() => validateEnv({ ...base(), DATABASE_URL: malo })).toThrow(
        'DATABASE_URL',
      );
    }
    for (const bueno of [
      'postgres://u:p@h/db',
      'postgresql://u:p@h:5433/db?schema=public&sslmode=verify-full',
    ]) {
      expect(() =>
        validateEnv({ ...base(), DATABASE_URL: bueno }),
      ).not.toThrow();
    }
  });

  it('CORS_ORIGINS en producción: obligatorio, cada origen con https:// y sin comodín; en desarrollo sigue igual', () => {
    const prod = {
      ...base(),
      NODE_ENV: 'production',
      URL_WEB: 'https://web.dentapp.gt',
      ORIGEN_SECRETO: b64(32),
      TRUST_PROXY: '2',
    };
    expect(() => validateEnv(prod)).toThrow('CORS_ORIGINS');
    expect(() => validateEnv({ ...prod, CORS_ORIGINS: ' , ' })).toThrow(
      'CORS_ORIGINS',
    );
    expect(() =>
      validateEnv({ ...prod, CORS_ORIGINS: 'http://app.dentapp.gt' }),
    ).toThrow('CORS_ORIGINS');
    expect(() =>
      validateEnv({
        ...prod,
        CORS_ORIGINS: 'https://app.dentapp.gt,http://otro.dentapp.gt',
      }),
    ).toThrow('CORS_ORIGINS');
    expect(() => validateEnv({ ...prod, CORS_ORIGINS: '*' })).toThrow(
      'CORS_ORIGINS',
    );
    expect(
      validateEnv({ ...prod, CORS_ORIGINS: 'https://app.dentapp.gt' })
        .CORS_ORIGINS,
    ).toBe('https://app.dentapp.gt');
    expect(() =>
      validateEnv({
        ...prod,
        CORS_ORIGINS: 'https://app.dentapp.gt, https://admin.dentapp.gt',
      }),
    ).not.toThrow();
    // Fuera de producción no cambia: vacío y http://localhost siguen siendo válidos.
    expect(() => validateEnv(base())).not.toThrow();
    expect(() =>
      validateEnv({ ...base(), CORS_ORIGINS: 'http://localhost:8080' }),
    ).not.toThrow();
  });
});

describe('validateEnv: Google (importación)', () => {
  const base = () => ({
    DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
    JWT_SECRET: b64(32),
    MFA_ENCRYPTION_KEY: b64(32),
    SYNC_TOKEN_SECRET: b64(32),
    JWT_PORTAL_SECRET: b64(32),
    DPI_HMAC_KEY: b64(32),
    DATOS_PERSONALES_KEY: b64(32),
    CORS_ORIGINS: 'http://localhost:8080',
  });
  const google = () => ({
    GOOGLE_CLIENT_ID: 'x.apps.googleusercontent.com',
    GOOGLE_CLIENT_SECRET: 's',
    GOOGLE_REDIRECT_URI: 'http://localhost:3001/api/v1/agenda/google/callback',
    GOOGLE_RETORNO_WEB: 'http://localhost:8080/administracion/agenda/google',
    GOOGLE_TOKEN_KEY: b64(32),
  });

  it('es opcional: sin GOOGLE_CLIENT_ID arranca (función deshabilitada)', () => {
    const env = validateEnv(base());
    expect(env.GOOGLE_CLIENT_ID).toBeUndefined();
    expect(env.GOOGLE_WORKER_ACTIVO).toBe(true);
    expect(env.GOOGLE_WORKER_INTERVALO_MS).toBe(10000);
    expect(env.GOOGLE_TOKEN_KEY_VERSION).toBe(1);
  });

  it('con GOOGLE_CLIENT_ID todo lo demás es obligatorio', () => {
    expect(
      validateEnv({ ...base(), ...google() }).GOOGLE_CLIENT_ID,
    ).toBeDefined();
    for (const k of [
      'GOOGLE_CLIENT_SECRET',
      'GOOGLE_REDIRECT_URI',
      'GOOGLE_RETORNO_WEB',
      'GOOGLE_TOKEN_KEY',
    ]) {
      const g: Record<string, string> = google();
      delete g[k];
      expect(() => validateEnv({ ...base(), ...g })).toThrow(k);
    }
  });

  it('GOOGLE_TOKEN_KEY debe ser distinta de las demás llaves de la app', () => {
    for (const otra of [
      'JWT_SECRET',
      'MFA_ENCRYPTION_KEY',
      'SYNC_TOKEN_SECRET',
      'JWT_PORTAL_SECRET',
      'DPI_HMAC_KEY',
      'DATOS_PERSONALES_KEY',
    ]) {
      const b: Record<string, string> = base();
      expect(() =>
        validateEnv({ ...b, ...google(), GOOGLE_TOKEN_KEY: b[otra] }),
      ).toThrow('GOOGLE_TOKEN_KEY');
    }
  });

  it('valida la forma: ID de Google, https en producción, retorno dentro de CORS_ORIGINS y llave de 32 bytes', () => {
    expect(() =>
      validateEnv({ ...base(), ...google(), GOOGLE_CLIENT_ID: 'x' }),
    ).toThrow('GOOGLE_CLIENT_ID');
    expect(() =>
      validateEnv({
        ...base(),
        ...google(),
        GOOGLE_REDIRECT_URI: 'http://api.dentapp.gt/cb',
      }),
    ).toThrow('GOOGLE_REDIRECT_URI');
    expect(() =>
      validateEnv({
        ...base(),
        ...google(),
        NODE_ENV: 'production',
        URL_WEB: 'https://web.dentapp.gt',
        COOKIE_SECURE: 'true',
        GOOGLE_REDIRECT_URI: 'http://localhost:3001/cb',
      }),
    ).toThrow('GOOGLE_REDIRECT_URI');
    expect(
      validateEnv({
        ...base(),
        ...google(),
        GOOGLE_REDIRECT_URI: 'https://api.dentapp.gt/cb',
      }),
    ).toBeDefined();
    expect(() =>
      validateEnv({
        ...base(),
        ...google(),
        GOOGLE_RETORNO_WEB: 'https://otro.example/google',
      }),
    ).toThrow('GOOGLE_RETORNO_WEB');
    expect(() =>
      validateEnv({ ...base(), ...google(), GOOGLE_RETORNO_WEB: 'no es url' }),
    ).toThrow('GOOGLE_RETORNO_WEB');
    expect(() =>
      validateEnv({ ...base(), ...google(), GOOGLE_TOKEN_KEY: b64(16) }),
    ).toThrow('GOOGLE_TOKEN_KEY');
    expect(() =>
      validateEnv({
        ...base(),
        ...google(),
        GOOGLE_WORKER_INTERVALO_MS: '500',
      }),
    ).toThrow('GOOGLE_WORKER_INTERVALO_MS');
  });
});
