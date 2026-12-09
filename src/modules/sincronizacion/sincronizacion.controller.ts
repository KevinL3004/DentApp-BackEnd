import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { LimiteUsuarioService } from '../../common/limite-usuario.service';
import { esUuidV4 } from '../../common/uuid';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { idInvalido } from '../agenda/errores';
import { PERSONAL } from '../agenda/permisos';
import type { RequestAutenticada } from '../auth/auth.tipos';
import { Roles } from '../auth/decoradores';
import { PullService } from './pull.service';
import { PushService } from './push.service';
import {
  IncidenteDto,
  InicialDto,
  LoteOperacionesDto,
  PullDto,
} from './sincronizacion.dto';

const dispositivo = (h?: string) => {
  if (h === undefined) return undefined;
  if (!esUuidV4(h)) throw idInvalido();
  return h.toLowerCase();
};

@Controller('sync')
@Roles(...PERSONAL)
export class SincronizacionController {
  constructor(
    private readonly pull: PullService,
    private readonly push: PushService,
    private readonly auditoria: AuditoriaService,
    private readonly limite: LimiteUsuarioService,
  ) {}

  @Get('inicial')
  inicial(
    @Req() req: RequestAutenticada,
    @Query() q: InicialDto,
    @Headers('x-dispositivo-id') d?: string,
  ) {
    return this.pull.inicial(req.usuario, q.pagina, dispositivo(d));
  }

  @Get('cambios')
  cambios(
    @Req() req: RequestAutenticada,
    @Query() q: PullDto,
    @Headers('x-dispositivo-id') d?: string,
  ) {
    return this.pull.cambios(req.usuario, q, dispositivo(d));
  }

  @Post('operaciones')
  @HttpCode(200)
  async operaciones(
    @Req() req: RequestAutenticada,
    @Body() lote: LoteOperacionesDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const r = await this.push.procesar(req.usuario, lote, {
      ip: req.ip ?? null,
      userAgent: req.headers['user-agent'] ?? null,
    });
    if (r.reintentarEn) res.setHeader('Retry-After', String(r.reintentarEn));
    return { resultados: r.resultados, servidorAhora: r.servidorAhora };
  }

  @Post('incidentes')
  @HttpCode(204)
  async incidentes(@Req() req: RequestAutenticada, @Body() dto: IncidenteDto) {
    // B-3: es un endpoint de auditoría; sin tope se podría inundar la bitácora.
    this.limite.consumir('incidentes', req.usuario.id, 1, 5, 3_600_000);
    await this.auditoria.registrar({
      clinicaId: req.usuario.clinicaId,
      usuarioId: req.usuario.id,
      accion: 'SYNC_DATOS_LOCALES_DESCARTADOS',
      entidad: 'Sync',
      cambio: {
        motivo: dto.motivo,
        operacionesPerdidas: dto.operacionesPerdidas,
      },
      ip: req.ip ?? null,
      cliente: req.usuario.cliente,
      userAgent: req.headers['user-agent'] ?? null,
    });
  }
}
