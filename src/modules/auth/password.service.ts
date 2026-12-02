import { Injectable, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { argon2id, hash, verify } from 'argon2';

/** Parámetros mínimos recomendados por OWASP para Argon2id. */
const OPCIONES = {
  type: argon2id,
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
} as const;

@Injectable()
export class PasswordService implements OnModuleInit {
  private hashFicticio = '';

  constructor(private readonly config: ConfigService) {}

  /** Fecha en que caduca una contraseña temporal emitida ahora. */
  vencimientoTemporal(): Date {
    const horas = this.config.getOrThrow<number>('PASSWORD_TEMPORAL_HORAS');
    return new Date(Date.now() + horas * 3_600_000);
  }

  /** Hash de relleno para igualar el tiempo de respuesta cuando el correo no existe (AU-02). */
  async onModuleInit() {
    this.hashFicticio = await hash('relleno-para-igualar-tiempos', OPCIONES);
  }

  hash(password: string): Promise<string> {
    return hash(password, OPCIONES);
  }

  /** Siempre ejecuta la verificación: con `hashAlmacenado` nulo usa el hash de relleno. */
  async verificar(
    hashAlmacenado: string | null | undefined,
    password: string,
  ): Promise<boolean> {
    try {
      const correcto = await verify(
        hashAlmacenado ?? this.hashFicticio,
        password,
      );
      return correcto && hashAlmacenado != null;
    } catch {
      return false;
    }
  }
}
