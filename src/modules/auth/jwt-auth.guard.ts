import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { errorApi, noAutorizado } from '../../common/error-api';
import { AUDIENCIA_API, EMISOR } from './auth.constants';
import { RequestAutenticada, RequestPortal } from './auth.tipos';
import { marcasDeRuta } from './decoradores';
import { SesionesService } from './sesiones.service';
import { SesionesPortalService } from '../portal/auth/sesiones-portal.service';
import { AUDIENCIA_PORTAL } from '../portal/auth/portal.constants';

interface PayloadAcceso {
  sub?: unknown;
  sid?: unknown;
}

const accesoDenegado = () =>
  errorApi(403, 'ACCESO_DENEGADO', 'Acceso denegado');

/**
 * Verifica el JWT y carga sesión y usuario/cuenta desde la BD (revocación inmediata).
 * La RAMA la decide la marca de la ruta, nunca el token (§2.4): `@Portal()` verifica solo con
 * `JWT_PORTAL_SECRET` y la audiencia/emisor del portal; `@Roles()` solo con `JWT_SECRET` y los del
 * personal. Nunca se rellenan `req.usuario` y `req.cuenta` a la vez.
 */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwt: JwtService,
    private readonly sesiones: SesionesService,
    private readonly sesionesPortal: SesionesPortalService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const marcas = marcasDeRuta(
      this.reflector,
      context.getHandler(),
      context.getClass(),
    );
    if (marcas.cantidad > 1) throw accesoDenegado();
    if (marcas.publico) return true;
    // Sin marca: denegar por defecto (el arranque ya impide que exista una ruta así).
    if (marcas.cantidad === 0) throw accesoDenegado();

    const req = context.switchToHttp().getRequest<RequestAutenticada>();
    const [esquema, token] = (req.headers.authorization ?? '').split(' ');
    if (esquema !== 'Bearer' || !token) throw noAutorizado();

    const audienciaRama = marcas.portal ? AUDIENCIA_PORTAL : AUDIENCIA_API;
    let payload: PayloadAcceso;
    try {
      payload = marcas.portal
        ? await this.sesionesPortal.verificarAccessToken<PayloadAcceso>(token)
        : await this.jwt.verifyAsync<PayloadAcceso>(token, {
            algorithms: ['HS256'],
            audience: AUDIENCIA_API,
            issuer: EMISOR,
          });
    } catch {
      // Solo para elegir el código (sin confiar en el token): un token de la OTRA superficie es 403.
      if (this.audienciaDeclarada(token) === otraAudiencia(audienciaRama)) {
        throw accesoDenegado();
      }
      throw noAutorizado();
    }
    if (typeof payload.sub !== 'string' || typeof payload.sid !== 'string') {
      throw noAutorizado();
    }
    if (marcas.portal) {
      (req as unknown as RequestPortal).cuenta =
        await this.sesionesPortal.autenticar(payload.sid, payload.sub);
    } else {
      req.usuario = await this.sesiones.autenticar(payload.sid, payload.sub);
    }
    return true;
  }

  private audienciaDeclarada(token: string): string | null {
    const d = this.jwt.decode<{ aud?: unknown } | null>(token);
    return typeof d?.aud === 'string' ? d.aud : null;
  }
}

const otraAudiencia = (propia: string) =>
  propia === AUDIENCIA_PORTAL ? AUDIENCIA_API : AUDIENCIA_PORTAL;
