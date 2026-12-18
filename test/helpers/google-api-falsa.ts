import {
  CalendarioGoogle,
  ErrorGoogle,
  EventoGoogle,
  GoogleApi,
  PaginaEventos,
  TokensGoogle,
} from '../../src/modules/google/google-api';
import { SCOPES_GOOGLE } from '../../src/modules/google/oauth';

export interface CuentaFalsa {
  calendarios: CalendarioGoogle[];
  eventos: Record<string, EventoGoogle[]>;
}
type Metodo =
  'intercambiarCodigo' | 'refrescar' | 'listarCalendarios' | 'listarEventos';

/** Google simulada en memoria: cuentas, calendarios, eventos, fallos programables y registro de llamadas. */
export class GoogleApiFalsa implements GoogleApi {
  cuentas = new Map<string, CuentaFalsa>();
  codigos = new Map<
    string,
    { correo: string; scope?: string; sinRefresh?: boolean }
  >();
  refresh = new Map<string, string>(); // refresh token → correo
  access = new Map<string, string>(); // access token → correo
  revocados: string[] = [];
  llamadas: { metodo: string; calendarioId?: string; pageToken?: string }[] =
    [];
  tamanoPagina = 250;
  revocarOk = true;
  private fallos: { metodo: Metodo; error: ErrorGoogle; veces: number }[] = [];
  private n = 0;

  cuenta(
    correo: string,
    calendarios: CalendarioGoogle[] = [],
    eventos: Record<string, EventoGoogle[]> = {},
  ) {
    this.cuentas.set(correo, {
      calendarios: [
        { id: correo, nombre: 'Principal', principal: true },
        ...calendarios,
      ],
      eventos,
    });
  }
  codigo(
    code: string,
    correo: string,
    extra: { scope?: string; sinRefresh?: boolean } = {},
  ) {
    this.codigos.set(code, { correo, ...extra });
  }
  /** El próximo `veces` llamado a `metodo` falla con `error` (permanente si veces = Infinity). */
  fallar(metodo: Metodo, error: ErrorGoogle, veces = 1) {
    this.fallos.push({ metodo, error, veces });
  }
  limpiarFallos() {
    this.fallos = [];
  }
  private tocar(metodo: Metodo) {
    const f = this.fallos.find((x) => x.metodo === metodo && x.veces > 0);
    if (f) {
      f.veces--;
      throw f.error;
    }
  }
  private nuevoAccess(correo: string) {
    const t = `AT-${++this.n}`;
    this.access.set(t, correo);
    return t;
  }

  intercambiarCodigo(p: {
    code: string;
    verificador: string;
  }): Promise<TokensGoogle> {
    this.llamadas.push({ metodo: 'intercambiarCodigo' });
    this.tocar('intercambiarCodigo');
    const c = this.codigos.get(p.code);
    if (!c || p.verificador.length !== 43)
      return Promise.reject(new ErrorGoogle('INVALID_GRANT', 400));
    this.codigos.delete(p.code); // un código se usa una sola vez
    let refreshToken: string | undefined;
    if (!c.sinRefresh) {
      refreshToken = `RT-${++this.n}`;
      this.refresh.set(refreshToken, c.correo);
    }
    return Promise.resolve({
      accessToken: this.nuevoAccess(c.correo),
      refreshToken,
      scope: c.scope ?? SCOPES_GOOGLE.join(' '),
      expiraEnS: 3600,
    });
  }

  refrescar(refreshToken: string) {
    this.llamadas.push({ metodo: 'refrescar' });
    this.tocar('refrescar');
    const correo = this.refresh.get(refreshToken);
    if (!correo) return Promise.reject(new ErrorGoogle('INVALID_GRANT', 400));
    return Promise.resolve({
      accessToken: this.nuevoAccess(correo),
      expiraEnS: 3600,
    });
  }

  revocar(token: string): Promise<boolean> {
    this.revocados.push(token);
    this.refresh.delete(token);
    this.access.delete(token);
    return Promise.resolve(this.revocarOk);
  }

  listarCalendarios(accessToken: string): Promise<CalendarioGoogle[]> {
    this.llamadas.push({ metodo: 'listarCalendarios' });
    this.tocar('listarCalendarios');
    const correo = this.access.get(accessToken);
    if (!correo) return Promise.reject(new ErrorGoogle('NO_AUTORIZADO', 401));
    return Promise.resolve(this.cuentas.get(correo)?.calendarios ?? []);
  }

  listarEventos(
    accessToken: string,
    p: { calendarioId: string; desde: Date; hasta: Date; pageToken?: string },
  ): Promise<PaginaEventos> {
    this.llamadas.push({
      metodo: 'listarEventos',
      calendarioId: p.calendarioId,
      pageToken: p.pageToken,
    });
    this.tocar('listarEventos');
    const correo = this.access.get(accessToken);
    const cuenta = correo ? this.cuentas.get(correo) : undefined;
    const todos = cuenta?.eventos[p.calendarioId] ?? [];
    const desde = p.pageToken ? Number(p.pageToken) : 0;
    if (Number.isNaN(desde))
      return Promise.reject(new ErrorGoogle('PARAMETROS', 400));
    const sig = desde + this.tamanoPagina;
    return Promise.resolve({
      eventos: todos.slice(desde, sig),
      siguiente: sig < todos.length ? String(sig) : undefined,
    });
  }
}
