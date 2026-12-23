import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { ConfigService } from '@nestjs/config';
import type { Readable } from 'node:stream';

export const ALMACEN_OBJETOS = Symbol('ALMACEN_OBJETOS');

/** Almacenamiento privado de objetos (Cloudflare R2). Sin credenciales queda `habilitado = false`. */
export interface AlmacenObjetos {
  readonly habilitado: boolean;
  poner(clave: string, cuerpo: Buffer, mime: string): Promise<void>;
  /** URL prefirmada de lectura que vence en `ttlS` segundos. */
  urlFirmada(clave: string, ttlS: number): Promise<string>;
  leer(clave: string): Promise<Readable>;
  borrar(clave: string): Promise<void>;
}

/** Cabeceras HTTP que R2 guarda con el objeto y devuelve al descargarlo (§2.7 M7). */
export const CACHE_CONTROL_OBJETO = 'private, no-store';
export const CONTENT_DISPOSITION_OBJETO = 'inline';

class AlmacenR2 implements AlmacenObjetos {
  readonly habilitado = true;
  constructor(
    private readonly s3: S3Client,
    private readonly bucket: string,
  ) {}

  async poner(clave: string, cuerpo: Buffer, mime: string): Promise<void> {
    await this.s3.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: clave,
        Body: cuerpo,
        ContentType: mime,
        CacheControl: CACHE_CONTROL_OBJETO,
        ContentDisposition: CONTENT_DISPOSITION_OBJETO,
      }),
    );
  }

  urlFirmada(clave: string, ttlS: number): Promise<string> {
    return getSignedUrl(
      this.s3,
      new GetObjectCommand({ Bucket: this.bucket, Key: clave }),
      { expiresIn: ttlS },
    );
  }

  async leer(clave: string): Promise<Readable> {
    const r = await this.s3.send(
      new GetObjectCommand({ Bucket: this.bucket, Key: clave }),
    );
    return r.Body as Readable;
  }

  async borrar(clave: string): Promise<void> {
    await this.s3.send(
      new DeleteObjectCommand({ Bucket: this.bucket, Key: clave }),
    );
  }
}

class AlmacenDeshabilitado implements AlmacenObjetos {
  readonly habilitado = false;
  private falla(): never {
    throw new Error('R2 no configurado');
  }
  poner = (): Promise<void> => this.falla();
  urlFirmada = (): Promise<string> => this.falla();
  leer = (): Promise<Readable> => this.falla();
  borrar = (): Promise<void> => this.falla();
}

/** Con las cuatro variables R2_* crea el cliente; sin ellas la función queda deshabilitada (la API arranca igual). */
export function crearAlmacen(config: ConfigService): AlmacenObjetos {
  const cuenta = config.get<string>('R2_ACCOUNT_ID');
  const id = config.get<string>('R2_ACCESS_KEY_ID');
  const secreto = config.get<string>('R2_SECRET_ACCESS_KEY');
  const bucket = config.get<string>('R2_BUCKET');
  if (!cuenta || !id || !secreto || !bucket) return new AlmacenDeshabilitado();
  return new AlmacenR2(
    new S3Client({
      region: 'auto',
      endpoint: `https://${cuenta}.r2.cloudflarestorage.com`,
      credentials: { accessKeyId: id, secretAccessKey: secreto },
      // R2 no admite los checksums opcionales que el SDK añade por defecto.
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
    }),
    bucket,
  );
}
