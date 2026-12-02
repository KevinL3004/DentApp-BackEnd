import type { Request } from 'express';
import { Rol } from '../../generated/prisma/enums';

/** Lo que el guard pone en `req.usuario`: rol y clínica salen de la BD, nunca del token. */
export interface UsuarioAutenticado {
  id: string;
  clinicaId: string;
  rol: Rol;
  sesionId: string;
  debeCambiarPassword: boolean;
}

export type RequestAutenticada = Request & { usuario: UsuarioAutenticado };
