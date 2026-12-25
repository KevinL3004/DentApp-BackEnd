import { errorApi } from '../../common/error-api';

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Id de la URL del portal. Mal formado = el mismo 404 uniforme que un recurso ajeno: el portal no
 * distingue «no existe» de «no es tuyo» ni de «no es un id».
 */
export function idRuta(valor: string): string {
  if (!UUID.test(valor)) throw errorApi(404, 'NO_ENCONTRADO', 'No encontrado');
  return valor.toLowerCase();
}
