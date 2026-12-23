import { Readable } from 'node:stream';
import type { AlmacenObjetos } from '../../src/modules/archivos/almacen-objetos';

/** Almacén en memoria para las pruebas e2e (no se toca R2 real). */
export class AlmacenFalso implements AlmacenObjetos {
  readonly habilitado = true;
  readonly objetos = new Map<string, { cuerpo: Buffer; mime: string }>();
  ttlPedido: number | null = null;
  /** Simula fallos de lectura: error del almacén o `Body` indefinido. */
  fallo: 'error' | 'sin-cuerpo' | null = null;

  poner(clave: string, cuerpo: Buffer, mime: string): Promise<void> {
    this.objetos.set(clave, { cuerpo, mime });
    return Promise.resolve();
  }
  urlFirmada(clave: string, ttlS: number): Promise<string> {
    this.ttlPedido = ttlS;
    return Promise.resolve(
      `https://r2.invalido/${clave}?X-Amz-Expires=${ttlS}`,
    );
  }
  leer(clave: string): Promise<Readable> {
    if (this.fallo === 'error') return Promise.reject(new Error('r2 caído'));
    if (this.fallo === 'sin-cuerpo') return Promise.resolve(undefined as never);
    const o = this.objetos.get(clave);
    if (!o) return Promise.reject(new Error('no existe'));
    return Promise.resolve(Readable.from(o.cuerpo));
  }
  borrar(clave: string): Promise<void> {
    this.objetos.delete(clave);
    return Promise.resolve();
  }
}
