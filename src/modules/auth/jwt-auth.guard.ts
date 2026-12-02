import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { noAutorizado } from '../../common/error-api';
import { AUDIENCIA_API, EMISOR } from './auth.constants';
import { RequestAutenticada } from './auth.tipos';
import { CLAVE_PUBLICO } from './decoradores';
import { SesionesService } from './sesiones.service';

interface PayloadAcceso {
  sub?: unknown;
  sid?: unknown;
}

/** Verifica el JWT y carga sesión y usuario desde la BD (revocación inmediata). */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwt: JwtService,
    private readonly sesiones: SesionesService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (
      this.reflector.getAllAndOverride<boolean>(CLAVE_PUBLICO, [
        context.getHandler(),
        context.getClass(),
      ])
    ) {
      return true;
    }
    const req = context.switchToHttp().getRequest<RequestAutenticada>();
    const [esquema, token] = (req.headers.authorization ?? '').split(' ');
    if (esquema !== 'Bearer' || !token) throw noAutorizado();

    let payload: PayloadAcceso;
    try {
      payload = await this.jwt.verifyAsync<PayloadAcceso>(token, {
        algorithms: ['HS256'],
        audience: AUDIENCIA_API,
        issuer: EMISOR,
      });
    } catch {
      throw noAutorizado();
    }
    if (typeof payload.sub !== 'string' || typeof payload.sid !== 'string') {
      throw noAutorizado();
    }
    req.usuario = await this.sesiones.autenticar(payload.sid, payload.sub);
    return true;
  }
}
