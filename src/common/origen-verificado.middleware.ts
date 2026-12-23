import { timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

export const CABECERA_ORIGEN = 'x-origen-verificado';

function iguales(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

/**
 * Producción: solo se atiende lo que pasó por Cloudflare, que añade `X-Origen-Verificado` con un
 * secreto compartido (regla de transformación). Quien llegue directo a `*.onrender.com` recibe 403
 * genérico, de modo que `X-Forwarded-For` nunca lo controla un cliente que se salte el proxy.
 * `secretos` admite varios valores (rotación sin corte). El health check de Render no pasa por
 * Cloudflare: `GET /api/v1/health` queda exento (solo responde `{status:'ok'}`).
 */
export function exigirOrigenVerificado(secretos: string[]) {
  const validos = secretos.map((s) => s.trim()).filter(Boolean);
  return (req: Request, res: Response, next: NextFunction) => {
    if (req.method === 'GET' && req.path === '/api/v1/health') return next();
    const recibido = req.headers[CABECERA_ORIGEN];
    if (
      typeof recibido === 'string' &&
      validos.some((s) => iguales(recibido, s))
    ) {
      return next();
    }
    res.status(403).json({
      statusCode: 403,
      codigo: 'ORIGEN_NO_VERIFICADO',
      mensaje: 'Prohibido',
    });
  };
}
