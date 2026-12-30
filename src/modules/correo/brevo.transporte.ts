import { parsearRemitente } from '../../common/remitente';
import { ErrorCorreo, MensajeCorreo, TransporteCorreo } from './correo.service';

export const URL_BREVO = 'https://api.brevo.com/v3/smtp/email';
const TIMEOUT_MS = 10_000;

/**
 * API transaccional de Brevo por HTTPS (fetch nativo). Render free bloquea los puertos SMTP, por
 * eso no se usa SMTP. Sin reintentos: un reintento tras un timeout podría duplicar el correo.
 */
export class BrevoTransporte implements TransporteCorreo {
  private readonly remitente: { name: string; email: string };

  constructor(
    private readonly apiKey: string,
    remitente: string,
    private readonly http: typeof fetch = fetch,
  ) {
    const r = parsearRemitente(remitente);
    // validateEnv ya lo comprobó; esto solo protege un uso directo.
    if (!r) throw new Error('CORREO_REMITENTE inválido');
    this.remitente = { name: r.nombre, email: r.email };
  }

  async enviar(m: MensajeCorreo): Promise<void> {
    let respuesta: Response;
    try {
      respuesta = await this.http(URL_BREVO, {
        method: 'POST',
        headers: {
          'api-key': this.apiKey,
          accept: 'application/json',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          sender: this.remitente,
          to: [{ email: m.para }],
          subject: m.asunto,
          htmlContent: m.html,
          textContent: m.texto,
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (e) {
      throw new ErrorCorreo(
        e instanceof Error && e.name === 'TimeoutError' ? 'TIMEOUT' : 'RED',
      );
    }
    // El cuerpo de error de Brevo puede repetir la dirección: no se lee ni se registra.
    if (!respuesta.ok) throw new ErrorCorreo(`HTTP ${respuesta.status}`);
  }
}
