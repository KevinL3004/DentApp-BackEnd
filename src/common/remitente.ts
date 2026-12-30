const CORREO = /^[^\s<>@"]+@[^\s<>@"]+\.[^\s<>@"]+$/;

/**
 * Interpreta `CORREO_REMITENTE`: «Nombre <correo@dominio>» o solo «correo@dominio» (el nombre es
 * entonces «DentApp»). Devuelve null si no tiene esa forma.
 */
export function parsearRemitente(
  valor: string,
): { nombre: string; email: string } | null {
  const t = valor.trim();
  const conNombre = /^([^<>"]{1,70}?)\s*<([^<>]+)>$/.exec(t);
  if (conNombre) {
    const nombre = conNombre[1].trim();
    const email = conNombre[2].trim();
    return nombre && CORREO.test(email) ? { nombre, email } : null;
  }
  return CORREO.test(t) ? { nombre: 'DentApp', email: t } : null;
}
