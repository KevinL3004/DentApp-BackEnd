import { Logger } from '@nestjs/common';
import { parsearRemitente } from '../../common/remitente';
import { BrevoTransporte, URL_BREVO } from './brevo.transporte';
import { CorreoService, ErrorCorreo } from './correo.service';
import { correoRestablecimiento } from './plantillas';

const mensaje = {
  para: 'ana@clinica.gt',
  asunto: 'Asunto',
  texto: 'texto',
  html: '<p>h</p>',
};

describe('CorreoService', () => {
  let warn: jest.SpyInstance;
  let error: jest.SpyInstance;
  beforeEach(() => {
    warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    error = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('sin configuración no envía, avisa sin el destinatario y devuelve false', async () => {
    const s = new CorreoService(null);
    expect(s.configurado).toBe(false);
    await expect(s.enviar(mensaje)).resolves.toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('ana@clinica.gt');
  });

  it('configurado: delega en el transporte y devuelve true', async () => {
    const transporte = { enviar: jest.fn().mockResolvedValue(undefined) };
    await expect(new CorreoService(transporte).enviar(mensaje)).resolves.toBe(
      true,
    );
    expect(transporte.enviar).toHaveBeenCalledWith(mensaje);
  });

  it('si el proveedor falla no lanza y el log solo lleva el estado', async () => {
    const s = new CorreoService({
      enviar: jest.fn().mockRejectedValue(new ErrorCorreo('HTTP 400')),
    });
    await expect(s.enviar(mensaje)).resolves.toBe(false);
    const log = JSON.stringify(error.mock.calls);
    expect(log).toContain('HTTP 400');
    expect(log).not.toContain('ana@clinica.gt');
  });

  it('un error inesperado con la dirección en el mensaje no la registra', async () => {
    const s = new CorreoService({
      enviar: jest.fn().mockRejectedValue(new Error('ana@clinica.gt falló')),
    });
    await expect(s.enviar(mensaje)).resolves.toBe(false);
    expect(JSON.stringify(error.mock.calls)).not.toContain('ana@clinica.gt');
  });
});

describe('BrevoTransporte (API HTTPS, fetch simulado)', () => {
  const ok = () =>
    jest.fn().mockResolvedValue(new Response('{}', { status: 201 }));

  it('envía POST a la API v3 con api-key, JSON y el remitente interpretado', async () => {
    const http = ok();
    await new BrevoTransporte(
      'xkeysib-prueba',
      'DentApp <no-responder@estratok11.com>',
      http as never,
    ).enviar(mensaje);
    expect(http).toHaveBeenCalledTimes(1);
    const [url, init] = http.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(URL_BREVO);
    expect(url).toBe('https://api.brevo.com/v3/smtp/email');
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({
      'api-key': 'xkeysib-prueba',
      accept: 'application/json',
      'content-type': 'application/json',
    });
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(init.body as string)).toEqual({
      sender: { name: 'DentApp', email: 'no-responder@estratok11.com' },
      to: [{ email: 'ana@clinica.gt' }],
      subject: 'Asunto',
      htmlContent: '<p>h</p>',
      textContent: 'texto',
    });
  });

  it('respuesta no 2xx: ErrorCorreo con solo el estado (sin leer el cuerpo)', async () => {
    const http = jest
      .fn()
      .mockResolvedValue(
        new Response('{"message":"ana@clinica.gt inválido"}', { status: 400 }),
      );
    const t = new BrevoTransporte('k', 'a@b.gt', http as never);
    const e = (await t.enviar(mensaje).catch((x: unknown) => x)) as ErrorCorreo;
    expect(e).toBeInstanceOf(ErrorCorreo);
    expect(e.detalle).toBe('HTTP 400');
    expect(e.message).not.toContain('ana@clinica.gt');
  });

  it('timeout o fallo de red: ErrorCorreo y sin reintentos', async () => {
    const timeout = Object.assign(new Error('t'), { name: 'TimeoutError' });
    const http = jest.fn().mockRejectedValue(timeout);
    const t = new BrevoTransporte('k', 'a@b.gt', http as never);
    await expect(t.enviar(mensaje)).rejects.toMatchObject({
      detalle: 'TIMEOUT',
    });
    expect(http).toHaveBeenCalledTimes(1);
    http.mockRejectedValue(new TypeError('fetch failed'));
    await expect(t.enviar(mensaje)).rejects.toMatchObject({ detalle: 'RED' });
  });
});

describe('parsearRemitente', () => {
  it.each([
    [
      'DentApp <no-responder@estratok11.com>',
      { nombre: 'DentApp', email: 'no-responder@estratok11.com' },
    ],
    [
      '  Clínica Sonrisa   <hola@clinica.gt> ',
      { nombre: 'Clínica Sonrisa', email: 'hola@clinica.gt' },
    ],
    ['hola@clinica.gt', { nombre: 'DentApp', email: 'hola@clinica.gt' }],
  ])('%s', (valor, esperado) => {
    expect(parsearRemitente(valor)).toEqual(esperado);
  });

  it.each(['DentApp', 'DentApp <x>', '<a@b.gt>', 'a b@c.gt', ''])(
    'rechaza %p',
    (valor) => {
      expect(parsearRemitente(valor)).toBeNull();
    },
  );
});

describe('correoRestablecimiento', () => {
  it('lleva el enlace, la caducidad y el aviso de ignorarlo, en texto y HTML', () => {
    const enlace =
      'https://dentapp.estratok11.com/restablecer-password#t=abc_-123';
    const c = correoRestablecimiento(enlace, 30);
    for (const cuerpo of [c.texto, c.html]) {
      expect(cuerpo).toContain(enlace);
      expect(cuerpo).toContain('30 minutos');
      expect(cuerpo).toContain('Si no lo pediste, ignora este correo');
    }
  });

  it('escapa el HTML del enlace', () => {
    const c = correoRestablecimiento('https://x/"><script>', 30);
    expect(c.html).not.toContain('<script>');
  });
});
