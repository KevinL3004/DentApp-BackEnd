import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/** Puerto hacia Google. En producción es `GoogleApiHttp` (fetch nativo, sin dependencias); en pruebas, una falsa. */
export const GOOGLE_API = 'GOOGLE_API';

export type TipoErrorGoogle =
  | 'INVALID_GRANT' // el permiso caducó o lo revocaron
  | 'NO_AUTORIZADO' // 401/403 de permisos
  | 'LIMITE' // 429 o cuota
  | 'NO_ENCONTRADO'
  | 'PARAMETROS' // otro 4xx
  | 'SERVIDOR' // 5xx
  | 'RED'; // sin respuesta o timeout

/** Error de Google. Nunca lleva el cuerpo de la respuesta (puede traer datos): solo tipo y estado HTTP. */
export class ErrorGoogle extends Error {
  constructor(
    readonly tipo: TipoErrorGoogle,
    readonly estado?: number,
    readonly reintentarEnS?: number,
  ) {
    super(`Google: ${tipo}${estado ? ` ${estado}` : ''}`);
  }
  /** ¿Merece reintento con espera? (los demás son definitivos o requieren reconectar). */
  get reintentable() {
    return (
      this.tipo === 'LIMITE' || this.tipo === 'SERVIDOR' || this.tipo === 'RED'
    );
  }
}

export interface TokensGoogle {
  accessToken: string;
  refreshToken?: string;
  scope: string;
  expiraEnS: number;
}
export interface CalendarioGoogle {
  id: string;
  nombre: string;
  principal: boolean;
}
/** Solo los campos que se piden a Google (`fields`): nunca el título ni la descripción. */
export interface EventoGoogle {
  id: string;
  status?: string;
  transparency?: string;
  start?: { date?: string; dateTime?: string };
  end?: { date?: string; dateTime?: string };
  dentappId?: string;
  respuestaPropia?: string;
}
export interface PaginaEventos {
  eventos: EventoGoogle[];
  siguiente?: string;
}

export interface GoogleApi {
  intercambiarCodigo(p: {
    code: string;
    verificador: string;
  }): Promise<TokensGoogle>;
  refrescar(
    refreshToken: string,
  ): Promise<{ accessToken: string; expiraEnS: number; refreshToken?: string }>;
  /** true si Google confirmó la revocación. Nunca lanza. */
  revocar(token: string): Promise<boolean>;
  listarCalendarios(accessToken: string): Promise<CalendarioGoogle[]>;
  listarEventos(
    accessToken: string,
    p: { calendarioId: string; desde: Date; hasta: Date; pageToken?: string },
  ): Promise<PaginaEventos>;
}

export interface UrlsGoogle {
  token: string;
  revoke: string;
  api: string;
}
export const URLS_GOOGLE: UrlsGoogle = {
  token: 'https://oauth2.googleapis.com/token',
  revoke: 'https://oauth2.googleapis.com/revoke',
  api: 'https://www.googleapis.com/calendar/v3',
};
const TIMEOUT_MS = 10_000;
/** Tope del cuerpo de una respuesta de Google: protege la memoria de un servidor o un proxy hostil. */
export const MAX_RESPUESTA_BYTES = 5 * 1024 * 1024;

/** Lee el cuerpo como JSON sin pasar de `MAX_RESPUESTA_BYTES`; null si no es JSON. */
async function leerJsonAcotado(res: Response): Promise<unknown> {
  const declarado = Number(res.headers.get('content-length'));
  if (declarado > MAX_RESPUESTA_BYTES) throw new ErrorGoogle('PARAMETROS');
  if (!res.body) return null;
  const lector = res.body.getReader();
  const partes: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await lector.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_RESPUESTA_BYTES) {
      await lector.cancel().catch(() => undefined);
      throw new ErrorGoogle('PARAMETROS');
    }
    partes.push(value);
  }
  try {
    return JSON.parse(Buffer.concat(partes).toString('utf8'));
  } catch {
    return null;
  }
}

/** Clasifica una respuesta de error de Google sin conservar su cuerpo. */
export function clasificarRespuesta(
  estado: number,
  cuerpo: unknown,
  retryAfter?: string | null,
): ErrorGoogle {
  const c = cuerpo as {
    error?: unknown;
    error_description?: unknown;
    error_?: unknown;
  } | null;
  const reintento =
    retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) : undefined;
  if (estado === 400 && c?.error === 'invalid_grant')
    return new ErrorGoogle('INVALID_GRANT', estado);
  if (estado === 429) return new ErrorGoogle('LIMITE', estado, reintento);
  if (estado === 403) {
    const razon = JSON.stringify(cuerpo ?? '');
    if (/rateLimitExceeded|userRateLimitExceeded|quotaExceeded/.test(razon)) {
      return new ErrorGoogle('LIMITE', estado, reintento);
    }
    return new ErrorGoogle('NO_AUTORIZADO', estado);
  }
  if (estado === 401) return new ErrorGoogle('NO_AUTORIZADO', estado);
  if (estado === 404 || estado === 410)
    return new ErrorGoogle('NO_ENCONTRADO', estado);
  if (estado >= 500) return new ErrorGoogle('SERVIDOR', estado, reintento);
  return new ErrorGoogle('PARAMETROS', estado);
}

@Injectable()
export class GoogleApiHttp implements GoogleApi {
  constructor(
    private readonly config: ConfigService,
    private readonly urls: UrlsGoogle = URLS_GOOGLE,
  ) {}

  private async pedir(url: string, init: RequestInit): Promise<unknown> {
    let res: Response;
    try {
      res = await fetch(url, {
        ...init,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new ErrorGoogle('RED');
    }
    let cuerpo: unknown = null;
    try {
      cuerpo = await leerJsonAcotado(res);
    } catch (e) {
      if (e instanceof ErrorGoogle) throw e;
      throw new ErrorGoogle('RED');
    }
    if (!res.ok)
      throw clasificarRespuesta(
        res.status,
        cuerpo,
        res.headers.get('retry-after'),
      );
    return cuerpo;
  }

  private formulario(datos: Record<string, string>): RequestInit {
    return {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(datos).toString(),
    };
  }

  async intercambiarCodigo(p: {
    code: string;
    verificador: string;
  }): Promise<TokensGoogle> {
    const r = (await this.pedir(
      this.urls.token,
      this.formulario({
        code: p.code,
        client_id: this.config.getOrThrow<string>('GOOGLE_CLIENT_ID'),
        client_secret: this.config.getOrThrow<string>('GOOGLE_CLIENT_SECRET'),
        redirect_uri: this.config.getOrThrow<string>('GOOGLE_REDIRECT_URI'),
        grant_type: 'authorization_code',
        code_verifier: p.verificador,
      }),
    )) as {
      access_token?: string;
      refresh_token?: string;
      scope?: string;
      expires_in?: number;
    };
    if (!r?.access_token) throw new ErrorGoogle('PARAMETROS');
    return {
      accessToken: r.access_token,
      refreshToken: r.refresh_token,
      scope: r.scope ?? '',
      expiraEnS: r.expires_in ?? 3600,
    };
  }

  async refrescar(refreshToken: string) {
    const r = (await this.pedir(
      this.urls.token,
      this.formulario({
        client_id: this.config.getOrThrow<string>('GOOGLE_CLIENT_ID'),
        client_secret: this.config.getOrThrow<string>('GOOGLE_CLIENT_SECRET'),
        refresh_token: refreshToken,
        grant_type: 'refresh_token',
      }),
    )) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
    };
    if (!r?.access_token) throw new ErrorGoogle('PARAMETROS');
    return {
      accessToken: r.access_token,
      expiraEnS: r.expires_in ?? 3600,
      refreshToken: r.refresh_token,
    };
  }

  async revocar(token: string): Promise<boolean> {
    try {
      await this.pedir(this.urls.revoke, this.formulario({ token }));
      return true;
    } catch {
      return false;
    }
  }

  private auth(accessToken: string): RequestInit {
    return { headers: { Authorization: `Bearer ${accessToken}` } };
  }

  async listarCalendarios(accessToken: string): Promise<CalendarioGoogle[]> {
    const salida: CalendarioGoogle[] = [];
    let pageToken: string | undefined;
    for (let i = 0; i < 10; i++) {
      const q = new URLSearchParams({
        minAccessRole: 'reader',
        maxResults: '250',
        fields: 'nextPageToken,items(id,summary,primary)',
      });
      if (pageToken) q.set('pageToken', pageToken);
      const r = (await this.pedir(
        `${this.urls.api}/users/me/calendarList?${q}`,
        this.auth(accessToken),
      )) as {
        items?: { id: string; summary?: string; primary?: boolean }[];
        nextPageToken?: string;
      };
      for (const c of r.items ?? []) {
        salida.push({
          id: c.id,
          nombre: (c.summary ?? c.id).slice(0, 255),
          principal: c.primary === true,
        });
      }
      pageToken = r.nextPageToken;
      if (!pageToken) break;
    }
    return salida;
  }

  async listarEventos(
    accessToken: string,
    p: { calendarioId: string; desde: Date; hasta: Date; pageToken?: string },
  ): Promise<PaginaEventos> {
    const q = new URLSearchParams({
      singleEvents: 'true',
      orderBy: 'startTime',
      timeMin: p.desde.toISOString(),
      timeMax: p.hasta.toISOString(),
      maxResults: '250',
      // Minimización: no se descargan el título ni la descripción de los eventos.
      fields:
        'nextPageToken,items(id,status,transparency,start,end,extendedProperties/private,attendees(self,responseStatus))',
    });
    for (const t of ['default', 'outOfOffice', 'focusTime', 'fromGmail'])
      q.append('eventTypes', t);
    if (p.pageToken) q.set('pageToken', p.pageToken);
    const r = (await this.pedir(
      `${this.urls.api}/calendars/${encodeURIComponent(p.calendarioId)}/events?${q}`,
      this.auth(accessToken),
    )) as {
      items?: {
        id: string;
        status?: string;
        transparency?: string;
        start?: EventoGoogle['start'];
        end?: EventoGoogle['end'];
        extendedProperties?: { private?: Record<string, string> };
        attendees?: { self?: boolean; responseStatus?: string }[];
      }[];
      nextPageToken?: string;
    };
    return {
      eventos: (r.items ?? []).map((e) => ({
        id: e.id,
        status: e.status,
        transparency: e.transparency,
        start: e.start,
        end: e.end,
        dentappId: e.extendedProperties?.private?.dentappId,
        respuestaPropia: e.attendees?.find((a) => a.self)?.responseStatus,
      })),
      siguiente: r.nextPageToken,
    };
  }
}
