import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpException,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { contextoPeticion } from '../../../common/contexto';
import { errorApi, noAutorizado } from '../../../common/error-api';
import type { CuentaAutenticada } from '../../auth/auth.tipos';
import {
  CuentaActual,
  PermitidoConPasswordTemporal,
  Portal,
  Public,
} from '../../auth/decoradores';
import { LIMITE_REFRESH } from '../../auth/auth.constants';
import {
  CambioPasswordPortalDto,
  LoginPortalDto,
  LogoutPortalDto,
  RefreshPortalDto,
} from './portal-auth.dto';
import {
  PortalAuthService,
  ResultadoSesionPortal,
} from './portal-auth.service';
import {
  COOKIE_REFRESH_PORTAL,
  LIMITE_LOGIN_PORTAL,
  LIMITE_PASSWORD_ACTUAL,
  RUTA_COOKIE_REFRESH_PORTAL,
} from './portal.constants';
import { SesionesPortalService } from './sesiones-portal.service';

@Portal()
@Controller('portal/auth')
export class PortalAuthController {
  private readonly origenesPermitidos: string[];

  constructor(
    private readonly auth: PortalAuthService,
    private readonly sesiones: SesionesPortalService,
    private readonly config: ConfigService,
  ) {
    this.origenesPermitidos = this.config
      .get<string>('CORS_ORIGINS', '')
      .split(',')
      .map((o) => o.trim())
      .filter(Boolean);
  }

  private opcionesCookie() {
    return {
      httpOnly: true,
      secure: this.config.getOrThrow<boolean>('COOKIE_SECURE'),
      sameSite: 'strict' as const,
      path: RUTA_COOKIE_REFRESH_PORTAL,
    };
  }

  /** WEB: refresh en cookie HttpOnly; MOVIL: en el cuerpo. */
  private entregar(res: Response, r: ResultadoSesionPortal) {
    const { refreshToken, cliente, sesionExpiraEn, ...cuerpo } = r;
    if (cliente === 'WEB') {
      res.cookie(COOKIE_REFRESH_PORTAL, refreshToken, {
        ...this.opcionesCookie(),
        expires: sesionExpiraEn,
      });
      return cuerpo;
    }
    return { ...cuerpo, refreshToken };
  }

  private exigirOrigen(req: Request) {
    const origen = req.headers.origin;
    if (!origen || !this.origenesPermitidos.includes(origen)) {
      throw errorApi(403, 'ORIGEN_NO_PERMITIDO', 'Origen no permitido');
    }
  }

  @Public()
  @Throttle(LIMITE_LOGIN_PORTAL)
  @HttpCode(200)
  @Post('login')
  async login(
    @Body() dto: LoginPortalDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.entregar(
      res,
      await this.auth.login(dto, {
        ...contextoPeticion(req),
        cliente: dto.cliente,
      }),
    );
  }

  @Public()
  @Throttle(LIMITE_REFRESH)
  @HttpCode(200)
  @Post('refresh')
  async refrescar(
    @Body() dto: RefreshPortalDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const cookies = req.cookies as Record<string, string> | undefined;
    const canal = dto.refreshToken ? 'MOVIL' : 'WEB';
    const token = dto.refreshToken ?? cookies?.[COOKIE_REFRESH_PORTAL];
    if (canal === 'WEB') this.exigirOrigen(req);
    if (!token) {
      if (canal === 'WEB')
        res.clearCookie(COOKIE_REFRESH_PORTAL, this.opcionesCookie());
      throw noAutorizado();
    }
    try {
      return this.entregar(
        res,
        await this.auth.refrescar(token, canal, contextoPeticion(req)),
      );
    } catch (e) {
      if (
        canal === 'WEB' &&
        e instanceof HttpException &&
        (e.getResponse() as { codigo?: string }).codigo === 'SESION_INVALIDA'
      ) {
        res.clearCookie(COOKIE_REFRESH_PORTAL, this.opcionesCookie());
      }
      throw e;
    }
  }

  @PermitidoConPasswordTemporal()
  @HttpCode(204)
  @Post('logout')
  async logout(
    @Body() dto: LogoutPortalDto,
    @CuentaActual() cuenta: CuentaAutenticada,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const cookies = req.cookies as Record<string, string> | undefined;
    if (cookies?.[COOKIE_REFRESH_PORTAL]) this.exigirOrigen(req);
    await this.auth.logout(cuenta, dto.todas === true, contextoPeticion(req));
    res.clearCookie(COOKIE_REFRESH_PORTAL, this.opcionesCookie());
  }

  @PermitidoConPasswordTemporal()
  @Throttle(LIMITE_PASSWORD_ACTUAL)
  @HttpCode(204)
  @Post('password')
  async cambiarPassword(
    @Body() dto: CambioPasswordPortalDto,
    @CuentaActual() cuenta: CuentaAutenticada,
    @Req() req: Request,
  ) {
    await this.auth.cambiarPassword(cuenta, dto, contextoPeticion(req));
  }

  @Get('sesiones')
  listarSesiones(@CuentaActual() cuenta: CuentaAutenticada) {
    return this.sesiones.listar(cuenta.id, cuenta.sesionId);
  }

  @HttpCode(204)
  @Delete('sesiones/:id')
  async cerrarSesion(
    @Param('id', ParseUUIDPipe) id: string,
    @CuentaActual() cuenta: CuentaAutenticada,
    @Req() req: Request,
  ) {
    await this.sesiones.cerrarPropia(cuenta, id, contextoPeticion(req));
  }
}
