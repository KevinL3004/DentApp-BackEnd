import { HttpException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PasswordService } from '../../auth/password.service';

const ESPERA_MAX_MS = 2000;

/**
 * Semáforo global de cálculos Argon2 (login, registro, cambio de contraseña): como máximo
 * `ARGON2_MAX_CONCURRENTES` a la vez; si no hay hueco en 2 s → 429 `DEMASIADOS_INTENTOS` (§2.7 M3).
 * Protege la CPU/memoria de la instancia frente a ráfagas de peticiones públicas.
 */
@Injectable()
export class ArgonLimitadoService {
  private activos = 0;
  private readonly cola: Array<() => void> = [];
  private readonly max: number;

  constructor(
    private readonly passwords: PasswordService,
    config: ConfigService,
  ) {
    this.max = config.getOrThrow<number>('ARGON2_MAX_CONCURRENTES');
  }

  hash(password: string): Promise<string> {
    return this.conHueco(() => this.passwords.hash(password));
  }

  /** Con `hashAlmacenado` nulo verifica contra el hash de relleno (tiempo igualado). */
  verificar(
    hashAlmacenado: string | null | undefined,
    password: string,
  ): Promise<boolean> {
    return this.conHueco(() =>
      this.passwords.verificar(hashAlmacenado, password),
    );
  }

  async conHueco<T>(fn: () => Promise<T>): Promise<T> {
    await this.adquirir();
    try {
      return await fn();
    } finally {
      this.liberar();
    }
  }

  private adquirir(): Promise<void> {
    if (this.activos < this.max) {
      this.activos++;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const turno = () => {
        clearTimeout(temporizador);
        resolve();
      };
      const temporizador = setTimeout(() => {
        const i = this.cola.indexOf(turno);
        if (i >= 0) this.cola.splice(i, 1);
        reject(
          new HttpException(
            {
              statusCode: 429,
              codigo: 'DEMASIADOS_INTENTOS',
              mensaje:
                'Demasiados intentos. Espera un momento e inténtalo de nuevo',
            },
            429,
            { cause: 2 },
          ),
        );
      }, ESPERA_MAX_MS);
      this.cola.push(turno);
    });
  }

  private liberar() {
    const siguiente = this.cola.shift();
    if (siguiente)
      siguiente(); // el hueco pasa directamente al siguiente (activos no cambia)
    else this.activos--;
  }
}
