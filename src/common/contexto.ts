import type { Request } from 'express';

/** IP y user-agent de la petición, para la auditoría. */
export function contextoPeticion(req: Request) {
  return { ip: req.ip ?? null, userAgent: req.headers['user-agent'] ?? null };
}
