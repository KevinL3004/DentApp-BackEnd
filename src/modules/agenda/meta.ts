import type { Request } from 'express';
import { esUuidV4 } from '../../common/uuid';
import type { UsuarioAutenticado } from '../auth/auth.tipos';
import { DISPOSITIVO_NULO, MetaComando } from './comando';
import { idInvalido } from './errores';

/** Metadatos de un comando REST (sin red = false, sin cursor). */
export function metaDeRequest(
  req: Request & { usuario: UsuarioAutenticado },
): MetaComando {
  const cab = req.headers['x-dispositivo-id'];
  let dispositivoId = DISPOSITIVO_NULO;
  if (cab !== undefined) {
    if (typeof cab !== 'string' || !esUuidV4(cab)) throw idInvalido();
    dispositivoId = cab.toLowerCase();
  }
  return {
    dispositivoId,
    sinRed: false,
    realizadaEnTexto: null,
    cursorBase: null,
    cliente: req.usuario.cliente,
    ip: req.ip ?? null,
    userAgent: req.headers['user-agent'] ?? null,
    esSync: false,
  };
}

/** Quita los campos del sobre (opId, id, versionEsperada) para el hash y la operación. */
export function datosDe(dto: object): Record<string, unknown> {
  const {
    opId: _o,
    id: _i,
    versionEsperada: _v,
    ...resto
  } = dto as Record<string, unknown>;
  void _o;
  void _i;
  void _v;
  return resto;
}
