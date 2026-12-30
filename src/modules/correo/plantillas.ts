/** Escapa texto para HTML (el enlace solo lleva base64url, pero no se confía en ello). */
const escapar = (t: string) =>
  t
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

/**
 * Correo de restablecimiento de contraseña del personal. Sin datos clínicos ni del usuario (ni
 * siquiera el nombre): solo el enlace, su caducidad y qué hacer si no se pidió.
 */
export function correoRestablecimiento(enlace: string, minutos: number) {
  const asunto = 'DentApp: restablece tu contraseña';
  const texto = [
    'Recibimos una solicitud para restablecer la contraseña de tu cuenta de DentApp.',
    '',
    'Abre este enlace para elegir una contraseña nueva:',
    enlace,
    '',
    `El enlace caduca en ${minutos} minutos y solo se puede usar una vez.`,
    'Si no lo pediste, ignora este correo: tu contraseña no cambiará.',
  ].join('\n');
  const e = escapar(enlace);
  const html = `<!DOCTYPE html>
<html lang="es"><body style="font-family:Arial,sans-serif;color:#1f2937;line-height:1.5">
<p>Recibimos una solicitud para restablecer la contraseña de tu cuenta de DentApp.</p>
<p><a href="${e}" style="display:inline-block;padding:10px 18px;background:#0f766e;color:#ffffff;text-decoration:none;border-radius:6px">Elegir una contraseña nueva</a></p>
<p style="font-size:13px">Si el botón no funciona, copia este enlace en tu navegador:<br>${e}</p>
<p>El enlace caduca en ${minutos} minutos y solo se puede usar una vez.</p>
<p>Si no lo pediste, ignora este correo: tu contraseña no cambiará.</p>
</body></html>`;
  return { asunto, texto, html };
}
