import { Injectable } from '@nestjs/common';
import { HttpException } from '@nestjs/common';

/**
 * Límite de peticiones por usuario (ventana fija en memoria; un solo proceso). Es posterior a
 * JwtAuthGuard porque el throttler global corre antes de conocer al usuario (H-06, H-12).
 */
@Injectable()
export class LimiteUsuarioService {
  private readonly ventanas = new Map<
    string,
    { inicio: number; usado: number }
  >();

  consumir(
    clave: string,
    usuarioId: string,
    cantidad: number,
    max: number,
    ventanaMs: number,
  ): void {
    const ahora = Date.now();
    const k = `${clave}:${usuarioId}`;
    let v = this.ventanas.get(k);
    if (!v || ahora - v.inicio >= ventanaMs) {
      v = { inicio: ahora, usado: 0 };
      this.ventanas.set(k, v);
      if (this.ventanas.size > 5000) this.limpiar(ahora, ventanaMs);
    }
    if (v.usado + cantidad > max) {
      throw new HttpException(
        {
          statusCode: 429,
          codigo: 'DEMASIADOS_INTENTOS',
          mensaje:
            'Demasiados intentos. Espera un momento e inténtalo de nuevo',
        },
        429,
        { cause: Math.ceil((v.inicio + ventanaMs - ahora) / 1000) },
      );
    }
    v.usado += cantidad;
  }

  private limpiar(ahora: number, ventanaMs: number) {
    for (const [k, v] of this.ventanas)
      if (ahora - v.inicio >= ventanaMs) this.ventanas.delete(k);
  }
}
