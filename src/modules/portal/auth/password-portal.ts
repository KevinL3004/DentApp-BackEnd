import {
  PASSWORD_MAX,
  PASSWORD_MIN,
  validarPassword,
} from '../../auth/password-politica';
import { PASSWORDS_COMUNES_PORTAL } from './passwords-comunes';

const COMUNES = new Set(PASSWORDS_COMUNES_PORTAL);
const soloAlfanumerico = (t: string) =>
  t.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

export interface DatosPersona {
  nombres: string;
  apellidos: string;
  celular?: string | null;
  correo?: string | null;
}

/**
 * Política de contraseñas del portal (MP-3): 12..128, sin reglas de composición, rechaza las
 * comunes (diccionario + lista local de 10 000), y las que contienen el celular, el nombre o el
 * correo. Devuelve el motivo o null si es aceptable.
 */
export function validarPasswordPortal(
  password: string,
  persona: DatosPersona,
): 'PASSWORD_DEBIL' | null {
  if (password.length < PASSWORD_MIN || password.length > PASSWORD_MAX) {
    return 'PASSWORD_DEBIL';
  }
  const base = validarPassword(password, {
    correo: persona.correo ?? '',
    nombre: `${persona.nombres} ${persona.apellidos}`,
  });
  if (base) return 'PASSWORD_DEBIL';
  const minuscula = password.toLowerCase();
  if (COMUNES.has(minuscula) || COMUNES.has(soloAlfanumerico(password))) {
    return 'PASSWORD_DEBIL';
  }
  const celular = persona.celular?.replace(/\D/g, '').slice(-8);
  if (
    celular &&
    celular.length === 8 &&
    password.replace(/\D/g, '').includes(celular)
  ) {
    return 'PASSWORD_DEBIL';
  }
  return null;
}
