import { Controller, Get } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { Public } from '../modules/auth/decoradores';

/** SHA del commit desplegado (Render lo define en RENDER_GIT_COMMIT); solo si es un SHA hexadecimal. */
export function commitDesplegado(valor: string | undefined): string | null {
  return valor && /^[0-9a-f]{7,40}$/i.test(valor) ? valor.toLowerCase() : null;
}

@Controller('health')
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  @Public()
  @Get()
  async check() {
    await this.prisma.$queryRaw`SELECT 1`;
    // Solo el SHA del commit (sin versiones ni rutas): el workflow de despliegue lo usa para
    // confirmar que la versión nueva ya está sirviendo.
    return {
      status: 'ok',
      commit: commitDesplegado(this.config.get<string>('RENDER_GIT_COMMIT')),
    };
  }
}
