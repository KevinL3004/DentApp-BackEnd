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
import { contextoPeticion } from '../../common/contexto';
import { errorApi, noAutorizado } from '../../common/error-api';
import {
  COOKIE_REFRESH,
  LIMITE_LOGIN,
  LIMITE_REFRESH,
  ROLES_PERSONAL,
  RUTA_COOKIE_REFRESH,
} from './auth.constants';
import {
  CambioPasswordDto,
  LoginDto,
  LogoutDto,
  MfaActivacionDto,
  MfaTokenDto,
  MfaVerificacionDto,
  RefreshDto,
} from './auth.dto';
import { AuthService, ResultadoSesion } from './auth.service';
import type { UsuarioAutenticado } from './auth.tipos';
import {
  PermitidoConPasswordTemporal,
  Public,
  Roles,
  UsuarioActual,
} from './decoradores';
import { SesionesService } from './sesiones.service';

@Controller('auth')
export class AuthController {
  private readonly origenesPermitidos: string[];

  constructor(
    private readonly auth: AuthService,
    private readonly sesiones: SesionesService,
    private readonly config: ConfigService,
  ) {
    this.origenesPermitidos = this.config
      .get<string>('CORS_ORIGINS', '')
      .split(',')
      .map((o) => o.trim())
      .filter(Boolean);
  }

  /** Entrega: WEB recibe el refresh en cookie HttpOnly; MOVIL lo recibe en el cuerpo. */
  private entregar(res: Response, r: ResultadoSesion) {
    const { refreshToken, cliente, sesionExpiraEn, ...cuerpo } = r;
    if (cliente === 'WEB') {
      res.cookie(COOKIE_REFRESH, refreshToken, {
        httpOnly: true,
        secure: this.config.getOrThrow<boolean>('COOKIE_SECURE'),
        sameSite: 'strict',
        path: RUTA_COOKIE_REFRESH,
        expires: sesionExpiraEn,
      });
      return cuerpo;
    }
    return { ...cuerpo, refreshToken };
  }

  /** Defensa CSRF de las rutas que usan la cookie: SameSite=Strict + Origin permitido. */
  private exigirOrigen(req: Request) {
    const origen = req.headers.origin;
    if (!origen || !this.origenesPermitidos.includes(origen)) {
      throw errorApi(403, 'ORIGEN_NO_PERMITIDO', 'Origen no permitido');
    }
  }

  private borrarCookie(res: Response) {
    res.clearCookie(COOKIE_REFRESH, {
      httpOnly: true,
      secure: this.config.getOrThrow<boolean>('COOKIE_SECURE'),
      sameSite: 'strict',
      path: RUTA_COOKIE_REFRESH,
    });
  }

  @Public()
  @Throttle(LIMITE_LOGIN)
  @HttpCode(200)
  @Post('login')
  login(@Body() dto: LoginDto, @Req() req: Request) {
    return this.auth.login(dto, {
      ...contextoPeticion(req),
      cliente: dto.cliente,
    });
  }

  @Public()
  @Throttle(LIMITE_LOGIN)
  @HttpCode(200)
  @Post('mfa/configuracion')
  configurarMfa(@Body() dto: MfaTokenDto) {
    return this.auth.configurarMfa(dto.mfaToken);
  }

  @Public()
  @Throttle(LIMITE_LOGIN)
  @HttpCode(200)
  @Post('mfa/activacion')
  async activarMfa(
    @Body() dto: MfaActivacionDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { resultado, codigosRecuperacion } = await this.auth.activarMfa(
      dto.mfaToken,
      dto.codigo,
      contextoPeticion(req),
    );
    return { ...this.entregar(res, resultado), codigosRecuperacion };
  }

  @Public()
  @Throttle(LIMITE_LOGIN)
  @HttpCode(200)
  @Post('mfa/verificacion')
  async verificarMfa(
    @Body() dto: MfaVerificacionDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.entregar(
      res,
      await this.auth.verificarMfa(dto, contextoPeticion(req)),
    );
  }

  @Public()
  @Throttle(LIMITE_REFRESH)
  @HttpCode(200)
  @Post('refresh')
  async refrescar(
    @Body() dto: RefreshDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const cookies = req.cookies as Record<string, string> | undefined;
    const desdeCookie = cookies?.[COOKIE_REFRESH];
    const canal = dto.refreshToken ? 'MOVIL' : 'WEB';
    const token = dto.refreshToken ?? desdeCookie;
    if (canal === 'WEB') this.exigirOrigen(req);
    if (!token) {
      if (canal === 'WEB') this.borrarCookie(res);
      throw noAutorizado();
    }
    try {
      return this.entregar(
        res,
        await this.auth.refrescar(token, canal, contextoPeticion(req)),
      );
    } catch (e) {
      // La cookie solo se borra si la sesión es inválida (401), no ante otros errores.
      if (
        canal === 'WEB' &&
        e instanceof HttpException &&
        ['SESION_INVALIDA', 'CUENTA_DESACTIVADA'].includes(
          (e.getResponse() as { codigo?: string }).codigo ?? '',
        )
      ) {
        this.borrarCookie(res);
      }
      throw e;
    }
  }

  @Roles(...ROLES_PERSONAL)
  @PermitidoConPasswordTemporal()
  @HttpCode(204)
  @Post('logout')
  async logout(
    @Body() dto: LogoutDto,
    @UsuarioActual() actual: UsuarioAutenticado,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const cookies = req.cookies as Record<string, string> | undefined;
    if (cookies?.[COOKIE_REFRESH]) this.exigirOrigen(req);
    await this.auth.logout(actual, dto.todas === true, contextoPeticion(req));
    this.borrarCookie(res);
  }

  @Roles(...ROLES_PERSONAL)
  @Get('sesiones')
  listarSesiones(@UsuarioActual() actual: UsuarioAutenticado) {
    return this.sesiones.listar(actual.clinicaId, actual.id, actual.sesionId);
  }

  @Roles(...ROLES_PERSONAL)
  @HttpCode(204)
  @Delete('sesiones/:id')
  async cerrarSesion(
    @Param('id', ParseUUIDPipe) id: string,
    @UsuarioActual() actual: UsuarioAutenticado,
    @Req() req: Request,
  ) {
    await this.sesiones.cerrarPropia(actual, id, contextoPeticion(req));
  }

  @Roles(...ROLES_PERSONAL)
  @PermitidoConPasswordTemporal()
  @HttpCode(204)
  @Post('password')
  async cambiarPassword(
    @Body() dto: CambioPasswordDto,
    @UsuarioActual() actual: UsuarioAutenticado,
    @Req() req: Request,
  ) {
    await this.auth.cambiarPassword(actual, dto, contextoPeticion(req));
  }
}
