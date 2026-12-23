import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { GoogleImportacionService } from './importacion.service';

/**
 * Proceso en segundo plano, dentro de la API, que avanza la importación (sin colas externas). Se
 * desactiva si Google no está configurado o con `GOOGLE_WORKER_ACTIVO=false` (los e2e llaman a `tick`).
 */
@Injectable()
export class GoogleWorker implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger('GoogleWorker');
  private temporizador?: NodeJS.Timeout;
  private enCurso = false;

  constructor(
    private readonly config: ConfigService,
    private readonly importacion: GoogleImportacionService,
  ) {}

  onApplicationBootstrap() {
    if (
      !this.config.get<string>('GOOGLE_CLIENT_ID') ||
      this.config.get<boolean>('GOOGLE_WORKER_ACTIVO') === false
    )
      return;
    const cada = this.config.getOrThrow<number>('GOOGLE_WORKER_INTERVALO_MS');
    this.temporizador = setInterval(() => void this.tick(), cada);
    this.temporizador.unref();
  }

  onModuleDestroy() {
    if (this.temporizador) clearInterval(this.temporizador);
  }

  /** Avanza hasta 20 páginas por tick; dos ticks nunca se solapan. */
  async tick(): Promise<number> {
    if (this.enCurso) return 0;
    this.enCurso = true;
    let n = 0;
    try {
      while (n < 20 && (await this.importacion.paso())) n++;
    } catch (e) {
      this.log.error(`tick: ${(e as Error)?.constructor?.name ?? 'error'}`);
    } finally {
      this.enCurso = false;
    }
    return n;
  }
}
