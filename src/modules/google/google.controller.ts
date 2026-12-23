import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Post,
  Put,
  Req,
  Res,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { GESTORES } from '../agenda/permisos';
import type {
  RequestAutenticada,
  UsuarioAutenticado,
} from '../auth/auth.tipos';
import { Public, Roles, UsuarioActual } from '../auth/decoradores';
import { GuardarCalendariosDto } from './google.dto';
import { GoogleService } from './google.service';
import { COOKIE_GOAUTH, RUTA_COOKIE_GOAUTH, VIGENCIA_ESTADO_MS } from './oauth';

const contexto = (req: Request) => ({
  ip: req.ip ?? null,
  userAgent: req.headers['user-agent'] ?? null,
});

@Controller('agenda/google')
export class GoogleController {
  constructor(
    private readonly servicio: GoogleService,
    private readonly config: ConfigService,
  ) {}

  @Get()
  @Roles(...GESTORES)
  estado(@UsuarioActual() u: UsuarioAutenticado) {
    return this.servicio.estado(u);
  }

  /** Inicia la conexión: devuelve la URL de Google y deja la cookie del nonce (un solo uso, 10 min). */
  @Post('conexion')
  @HttpCode(200)
  @Roles(...GESTORES)
  async conectar(
    @UsuarioActual() u: UsuarioAutenticado,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { url, nonce } = await this.servicio.iniciarConexion(u);
    res.setHeader('Cache-Control', 'no-store');
    res.cookie(COOKIE_GOAUTH, nonce, {
      httpOnly: true,
      secure: this.config.getOrThrow<boolean>('COOKIE_SECURE'),
      sameSite: 'lax',
      path: RUTA_COOKIE_GOAUTH,
      maxAge: VIGENCIA_ESTADO_MS,
    });
    return { url };
  }

  /** Vuelta de Google: siempre 302 a la URL fija de la web (sin reflejar nada de la petición). */
  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Get('callback')
  async callback(@Req() req: Request, @Res() res: Response) {
    const cookies = req.cookies as Record<string, string> | undefined;
    const destino = await this.servicio.callback(
      req.query,
      cookies?.[COOKIE_GOAUTH],
      contexto(req),
    );
    res.clearCookie(COOKIE_GOAUTH, { path: RUTA_COOKIE_GOAUTH });
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.redirect(302, destino);
  }

  @Get('calendarios')
  @Roles(...GESTORES)
  calendarios(@UsuarioActual() u: UsuarioAutenticado) {
    return this.servicio.calendariosDisponibles(u);
  }

  @Put('calendarios')
  @Roles(...GESTORES)
  guardar(@Req() req: RequestAutenticada, @Body() dto: GuardarCalendariosDto) {
    return this.servicio.guardarCalendarios(req.usuario, dto, contexto(req));
  }

  @Post('importacion/reintentar')
  @HttpCode(202)
  @Roles(...GESTORES)
  reintentar(@UsuarioActual() u: UsuarioAutenticado) {
    return this.servicio.reintentar(u);
  }

  @Delete('conexion')
  @Roles(...GESTORES)
  desconectar(@Req() req: RequestAutenticada) {
    return this.servicio.desconectar(req.usuario, contexto(req));
  }
}
