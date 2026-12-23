import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { cifrarSecreto, descifrarSecreto } from '../auth/cripto';
import { ErrorGoogle, GOOGLE_API, type GoogleApi } from './google-api';

export interface ConexionCifrada {
  id: string;
  clinicaId: string;
  refreshTokenCifrado: string;
  llaveVersion: number;
}

/** AAD: copiar el texto cifrado a otra clínica u otra conexión no lo descifra. */
export const aadGoogle = (clinicaId: string, conexionId: string) =>
  `google:${clinicaId}:${conexionId}`;

/**
 * Tokens de Google: el refresh token se guarda cifrado (AES-256-GCM, `GOOGLE_TOKEN_KEY`) solo mientras
 * dura la importación; el access token vive únicamente en memoria. Nunca se registran ni se auditan.
 */
@Injectable()
export class GoogleTokens {
  private readonly log = new Logger('GoogleTokens');
  private readonly cache = new Map<string, { token: string; expira: number }>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly auditoria: AuditoriaService,
    @Inject(GOOGLE_API) private readonly api: GoogleApi,
  ) {}

  get versionActual(): number {
    return this.config.getOrThrow<number>('GOOGLE_TOKEN_KEY_VERSION');
  }

  private llave(version: number): string {
    if (version === this.versionActual)
      return this.config.getOrThrow<string>('GOOGLE_TOKEN_KEY');
    const anterior = this.config.get<string>('GOOGLE_TOKEN_KEY_ANTERIOR');
    if (!anterior)
      throw new Error('Falta la llave anterior de tokens de Google');
    return anterior;
  }

  cifrar(clinicaId: string, conexionId: string, refreshToken: string) {
    return {
      refreshTokenCifrado: cifrarSecreto(
        this.llave(this.versionActual),
        aadGoogle(clinicaId, conexionId),
        refreshToken,
      ),
      llaveVersion: this.versionActual,
    };
  }

  descifrar(c: ConexionCifrada): string {
    return descifrarSecreto(
      this.llave(c.llaveVersion),
      aadGoogle(c.clinicaId, c.id),
      c.refreshTokenCifrado,
    );
  }

  olvidar(conexionId: string) {
    this.cache.delete(conexionId);
  }

  /** Access token vigente (se renueva 60 s antes de caducar). `invalid_grant` marca la conexión REVOCADA. */
  async accessToken(c: ConexionCifrada): Promise<string> {
    const en = this.cache.get(c.id);
    if (en && en.expira - 60_000 > Date.now()) return en.token;
    const refresh = this.descifrar(c);
    try {
      const r = await this.api.refrescar(refresh);
      this.cache.set(c.id, {
        token: r.accessToken,
        expira: Date.now() + r.expiraEnS * 1000,
      });
      // Rotación de llave, o un refresh token nuevo de Google: se guarda cifrado con la llave actual.
      if (r.refreshToken || c.llaveVersion !== this.versionActual) {
        await this.prisma.googleConexion.update({
          where: { id: c.id },
          data: this.cifrar(c.clinicaId, c.id, r.refreshToken ?? refresh),
        });
      }
      return r.accessToken;
    } catch (e) {
      if (e instanceof ErrorGoogle && e.tipo === 'INVALID_GRANT') {
        this.cache.delete(c.id);
        await this.prisma.googleConexion.updateMany({
          where: { id: c.id, estado: 'ACTIVA' },
          data: { estado: 'REVOCADA' },
        });
        await this.auditoria.registrar({
          clinicaId: c.clinicaId,
          usuarioId: null,
          accion: 'GOOGLE_PERMISO_REVOCADO',
          entidad: 'GoogleConexion',
          entidadId: c.id,
        });
        this.log.warn('Permiso de Google revocado o caducado');
      }
      throw e;
    }
  }
}
