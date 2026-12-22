import sharp from 'sharp';
import { errorAgenda } from '../agenda/errores';

export const MAX_BYTES = 5 * 1024 * 1024;
export const MAX_PIXELES = 16_000_000; // 16 MP
export type MimeImagen = 'image/jpeg' | 'image/png';

sharp.concurrency(1);
sharp.cache(false);

const JPEG = Buffer.from([0xff, 0xd8, 0xff]);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Tipo por bytes mágicos: nunca por extensión ni `Content-Type` (solo JPEG y PNG; sin PDF). */
export function detectarMime(buf: Buffer): MimeImagen | null {
  if (buf.subarray(0, 3).equals(JPEG)) return 'image/jpeg';
  if (buf.subarray(0, 8).equals(PNG)) return 'image/png';
  return null;
}

/** Re-codifica siempre: aplica la rotación EXIF y descarta los metadatos (GPS incluido). */
export async function recodificar(
  buf: Buffer,
  mime: MimeImagen,
): Promise<Buffer> {
  try {
    const img = sharp(buf, {
      limitInputPixels: MAX_PIXELES,
      failOn: 'error',
    }).rotate(); // sin withMetadata(): sharp elimina EXIF/ICC/XMP
    return await (
      mime === 'image/jpeg' ? img.jpeg({ quality: 85 }) : img.png()
    ).toBuffer();
  } catch {
    throw errorAgenda(
      422,
      'ARCHIVO_INVALIDO',
      'La imagen no se pudo procesar o es demasiado grande',
    );
  }
}

/**
 * Cola de trabajos de imagen: uno a la vez y, contando el que corre, a lo sumo `maxPendientes`
 * en el sistema; el siguiente se rechaza con 429 (protege la CPU y la memoria del servidor).
 */
export class ColaImagenes {
  private pendientes = 0;
  private cola: Promise<unknown> = Promise.resolve();

  constructor(private readonly maxPendientes = 2) {}

  async ejecutar<T>(trabajo: () => Promise<T>): Promise<T> {
    if (this.pendientes >= this.maxPendientes) {
      throw errorAgenda(
        429,
        'COLA_IMAGENES_LLENA',
        'Hay demasiadas imágenes en proceso; reintenta en unos segundos',
      );
    }
    this.pendientes++;
    const turno = this.cola.then(trabajo, trabajo);
    this.cola = turno.catch(() => undefined);
    try {
      return await turno;
    } finally {
      this.pendientes--;
    }
  }
}
