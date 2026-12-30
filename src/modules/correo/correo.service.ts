import { Inject, Injectable, Logger } from '@nestjs/common';

export interface MensajeCorreo {
  para: string;
  asunto: string;
  texto: string;
  html: string;
}

/**
 * Puerto de envío: Brevo (API HTTPS) en producción, uno simulado en las pruebas. Lanza si el
 * proveedor no acepta el mensaje.
 */
export interface TransporteCorreo {
  enviar(mensaje: MensajeCorreo): Promise<void>;
}

/** Token de inyección del transporte: `null` si `BREVO_API_KEY`/`CORREO_REMITENTE` no están. */
export const TRANSPORTE_CORREO = Symbol('TRANSPORTE_CORREO');

/**
 * Envío de correos transaccionales. Sin configuración no envía nada (fail secure: la función que lo
 * usa sigue respondiendo igual). Los logs nunca llevan el destinatario ni el contenido.
 */
@Injectable()
export class CorreoService {
  private readonly log = new Logger('CorreoService');

  constructor(
    @Inject(TRANSPORTE_CORREO)
    private readonly transporte: TransporteCorreo | null,
  ) {}

  get configurado(): boolean {
    return this.transporte !== null;
  }

  /** `true` si el proveedor aceptó el mensaje. Nunca lanza. */
  async enviar(mensaje: MensajeCorreo): Promise<boolean> {
    if (!this.transporte) {
      this.log.warn('Correo no configurado (BREVO_API_KEY): no se envía');
      return false;
    }
    try {
      await this.transporte.enviar(mensaje);
      return true;
    } catch (e) {
      // Solo la clase y el código/estado: un mensaje de error puede incluir la dirección.
      this.log.error(
        `Fallo al enviar un correo: ${e instanceof Error ? e.name : 'Error'}${
          e instanceof ErrorCorreo ? ` (${e.detalle})` : ''
        }`,
      );
      return false;
    }
  }
}

/** Error del proveedor con un detalle seguro de registrar (estado HTTP o tipo de fallo). */
export class ErrorCorreo extends Error {
  constructor(readonly detalle: string) {
    super(`Correo no aceptado: ${detalle}`);
    this.name = 'ErrorCorreo';
  }
}
