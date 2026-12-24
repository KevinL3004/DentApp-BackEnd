import type { Request } from 'express';
import { Cliente, Rol } from '../../generated/prisma/enums';

/** Lo que el guard pone en `req.usuario`: rol y clínica salen de la BD, nunca del token. */
export interface UsuarioAutenticado {
  id: string;
  clinicaId: string;
  rol: Rol;
  sesionId: string;
  cliente: Cliente;
  debeCambiarPassword: boolean;
}

/** Lo que el guard pone en `req.cuenta` en rutas `@Portal()`: la cuenta de paciente (sin clínica). */
export interface CuentaAutenticada {
  id: string;
  sesionId: string;
  cliente: Cliente;
  debeCambiarPassword: boolean;
}

export type RequestAutenticada = Request & { usuario: UsuarioAutenticado };
export type RequestPortal = Request & { cuenta: CuentaAutenticada };
