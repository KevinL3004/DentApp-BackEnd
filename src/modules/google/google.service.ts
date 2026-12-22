import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { GESTORES } from '../agenda/permisos';
import {
  errorAgenda,
  noEncontrado,
  versionDesactualizada,
} from '../agenda/errores';
import { exigirDoctor } from '../agenda/referencias';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { SesionesService } from '../auth/sesiones.service';
import type { UsuarioAutenticado } from '../auth/auth.tipos';
import { ErrorGoogle, GOOGLE_API, type GoogleApi } from './google-api';
import { GuardarCalendariosDto } from './google.dto';
import {
  crearEstado,
  leerEstado,
  SCOPES_GOOGLE,
  secretoEstado,
  urlAutorizacion,
  verificadorDe,
} from './oauth';
import { GoogleTokens } from './tokens.service';
import { INMEDIATO, bloquearConexion, OPCIONES_TX } from './transaccion';

type Cliente = { ip?: string | null; userAgent?: string | null };
/** Motivos de la redirección de error: lista cerrada (la web los valida). */
type MotivoRetorno =
  | 'GOOGLE_RECHAZO'
  | 'ESTADO_INVALIDO'
  | 'SESION_INVALIDA'
  | 'GOOGLE_NO_RESPONDE'
  | 'SIN_PERMISO_PERMANENTE'
  | 'YA_IMPORTADO';

@Injectable()
export class GoogleService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly auditoria: AuditoriaService,
    private readonly tokens: GoogleTokens,
    private readonly sesiones: SesionesService,
    @Inject(GOOGLE_API) private readonly api: GoogleApi,
  ) {}

  get habilitado(): boolean {
    return !!this.config.get<string>('GOOGLE_CLIENT_ID');
  }

  private exigirHabilitado() {
    if (!this.habilitado) {
      throw errorAgenda(
        503,
        'GOOGLE_NO_CONFIGURADO',
        'La conexión con Google no está configurada',
      );
    }
  }

  private secreto() {
    return secretoEstado(this.config.getOrThrow<string>('GOOGLE_TOKEN_KEY'));
  }

  private async importacionTerminada(clinicaId: string) {
    const i = await this.prisma.googleImportacion.findUnique({
      where: { clinicaId },
      select: { estado: true },
    });
    return i?.estado === 'TERMINADA';
  }

  private yaImportado() {
    return errorAgenda(
      409,
      'GOOGLE_IMPORTACION_YA_REALIZADA',
      'La importación desde Google ya se realizó',
    );
  }

  // ---------- estado ----------

  async estado(actor: UsuarioAutenticado) {
    const clinicaId = actor.clinicaId;
    const [conexion, imp, doctores] = await Promise.all([
      this.prisma.googleConexion.findUnique({
        where: { clinicaId },
        include: { calendarios: true },
      }),
      this.prisma.googleImportacion.findUnique({ where: { clinicaId } }),
      this.prisma.usuario.findMany({
        where: { clinicaId, rol: 'DOCTOR', borradoEn: null },
        select: { id: true },
        orderBy: { nombre: 'asc' },
      }),
    ]);
    return {
      habilitado: this.habilitado,
      conectado: conexion !== null,
      conexion: conexion && {
        estado: conexion.estado,
        cuentaCorreo: conexion.cuentaCorreo,
        conectadoEn: conexion.conectadoEn.toISOString(),
        version: conexion.version,
        modo: conexion.modo,
        calendarioClinica: conexion.calendarioClinicaId
          ? {
              id: conexion.calendarioClinicaId,
              nombre: conexion.calendarioClinicaNombre,
            }
          : null,
        doctores: doctores.map((d) => {
          const c = conexion.calendarios.find((x) => x.doctorId === d.id);
          return {
            doctorId: d.id,
            calendario: c
              ? { id: c.calendarioId, nombre: c.calendarioNombre }
              : null,
          };
        }),
      },
      importacion: {
        estado: imp?.estado ?? 'NUNCA',
        importados: imp?.importados ?? 0,
        enConflicto: imp?.enConflicto ?? 0,
        omitidos: imp?.omitidos ?? 0,
        truncada: imp?.errorCodigo === 'TRUNCADA',
        terminadaEn: imp?.terminadaEn?.toISOString() ?? null,
        error:
          imp?.estado === 'FALLIDA' ? (imp.errorCodigo ?? 'DESCONOCIDO') : null,
      },
    };
  }

  // ---------- OAuth ----------

  async iniciarConexion(actor: UsuarioAutenticado) {
    this.exigirHabilitado();
    if (await this.importacionTerminada(actor.clinicaId))
      throw this.yaImportado();
    const previa = await this.prisma.googleConexion.findUnique({
      where: { clinicaId: actor.clinicaId },
      select: { cuentaCorreo: true },
    });
    const { state, nonce, desafio } = crearEstado(this.secreto(), {
      u: actor.id,
      s: actor.sesionId,
      c: actor.clinicaId,
    });
    const url = urlAutorizacion({
      clientId: this.config.getOrThrow<string>('GOOGLE_CLIENT_ID'),
      redirectUri: this.config.getOrThrow<string>('GOOGLE_REDIRECT_URI'),
      state,
      desafio,
      loginHint: previa?.cuentaCorreo,
    });
    return { url, nonce };
  }

  private retorno(p: Record<string, string>): string {
    const u = new URL(this.config.getOrThrow<string>('GOOGLE_RETORNO_WEB'));
    for (const [k, v] of Object.entries(p)) u.searchParams.set(k, v);
    return u.toString();
  }

  private error(motivo: MotivoRetorno) {
    return this.retorno({ resultado: 'error', motivo });
  }

  /** Devuelve siempre la URL de la web a la que redirigir (fija, con listas cerradas); nunca lanza. */
  async callback(
    q: { code?: unknown; state?: unknown; error?: unknown; scope?: unknown },
    nonceCookie: string | undefined,
    cli: Cliente,
  ): Promise<string> {
    if (!this.habilitado)
      return this.retorno({ resultado: 'error', motivo: 'GOOGLE_RECHAZO' });
    const texto = (v: unknown) =>
      typeof v === 'string' && v.length <= 4096 ? v : undefined;
    const state = texto(q.state);
    const e = state ? leerEstado(this.secreto(), state, nonceCookie) : null;
    if (!e) return this.error('ESTADO_INVALIDO');
    if (q.error !== undefined) {
      return q.error === 'access_denied'
        ? this.retorno({ resultado: 'cancelado' })
        : this.error('GOOGLE_RECHAZO');
    }
    const code = texto(q.code);
    if (!code) return this.error('GOOGLE_RECHAZO');

    // La autorización se revalida en la BD con la misma función que el guard (sesión viva, inactividad
    // WEB, cuenta activa) y además: misma clínica, rol G y sin cambio de contraseña pendiente.
    let u: UsuarioAutenticado;
    try {
      u = await this.sesiones.autenticar(e.s, e.u);
    } catch {
      return this.error('SESION_INVALIDA');
    }
    if (
      u.id !== e.u ||
      u.clinicaId !== e.c ||
      u.debeCambiarPassword ||
      !GESTORES.includes(u.rol)
    ) {
      return this.error('SESION_INVALIDA');
    }
    if (await this.importacionTerminada(e.c)) return this.error('YA_IMPORTADO');

    let tokens;
    try {
      tokens = await this.api.intercambiarCodigo({
        code,
        verificador: verificadorDe(this.secreto(), e.n),
      });
    } catch {
      return this.error('GOOGLE_NO_RESPONDE');
    }
    const concedidos = tokens.scope.split(/\s+/);
    if (!SCOPES_GOOGLE.every((s) => concedidos.includes(s))) {
      await this.api.revocar(tokens.refreshToken ?? tokens.accessToken);
      return this.retorno({ resultado: 'permisos_insuficientes' });
    }
    if (!tokens.refreshToken) {
      await this.api.revocar(tokens.accessToken);
      return this.error('SIN_PERMISO_PERMANENTE');
    }
    let cuenta: string;
    try {
      const cals = await this.api.listarCalendarios(tokens.accessToken);
      const principal = cals.find((c) => c.principal);
      if (!principal) throw new ErrorGoogle('PARAMETROS');
      cuenta = principal.id.slice(0, 254);
    } catch {
      await this.api.revocar(tokens.refreshToken);
      return this.error('GOOGLE_NO_RESPONDE');
    }

    const guardada = await this.prisma.$transaction(async (tx) => {
      // Orden único de candados: conexión → importación. Se repite la comprobación de «ya importado»
      // bajo el candado: la importación pudo terminar mientras el usuario autorizaba en Google.
      await bloquearConexion(tx, e.c);
      const imp = await tx.$queryRaw<
        { estado: string }[]
      >`SELECT estado FROM google_importaciones WHERE "clinicaId" = ${e.c}::uuid FOR UPDATE`;
      if (imp[0]?.estado === 'TERMINADA') return null;
      const previa = await tx.googleConexion.findUnique({
        where: { clinicaId: e.c },
      });
      const ahora = new Date();
      const scopes = concedidos.join(' ').slice(0, 300);
      if (!previa) {
        const id = randomUUID();
        await tx.googleConexion.create({
          data: {
            id,
            clinicaId: e.c,
            cuentaCorreo: cuenta,
            ...this.tokens.cifrar(e.c, id, tokens.refreshToken!),
            scopes,
            conectadoEn: ahora,
            conectadoPorId: e.u,
          },
        });
        return {
          otraCuenta: false,
          reconexion: false,
          tokenAnterior: null,
        };
      }
      const otra = previa.cuentaCorreo !== cuenta;
      let anterior: string | null = null;
      if (otra) {
        try {
          anterior = this.tokens.descifrar(previa);
        } catch {
          anterior = null;
        }
        await tx.googleCalendarioDoctor.deleteMany({
          where: { conexionId: previa.id },
        });
      }
      await tx.googleConexion.update({
        where: { id: previa.id },
        data: {
          cuentaCorreo: cuenta,
          ...this.tokens.cifrar(e.c, previa.id, tokens.refreshToken!),
          scopes,
          estado: 'ACTIVA',
          conectadoEn: ahora,
          conectadoPorId: e.u,
          version: { increment: 1 },
          ...(otra
            ? {
                modo: 'POR_DOCTOR',
                calendarioClinicaId: null,
                calendarioClinicaNombre: null,
              }
            : {}),
        },
      });
      this.tokens.olvidar(previa.id);
      return { otraCuenta: otra, reconexion: true, tokenAnterior: anterior };
    }, OPCIONES_TX);
    if (!guardada) {
      await this.api.revocar(tokens.refreshToken);
      return this.error('YA_IMPORTADO');
    }
    const { otraCuenta, reconexion, tokenAnterior } = guardada;
    if (tokenAnterior) await this.api.revocar(tokenAnterior);
    await this.auditoria.registrar({
      clinicaId: e.c,
      usuarioId: e.u,
      accion: 'GOOGLE_CONECTADO',
      entidad: 'GoogleConexion',
      cambio: { reconexion, otraCuenta },
      ip: cli.ip,
      cliente: 'WEB',
      userAgent: cli.userAgent,
    });
    return this.retorno({
      resultado: 'ok',
      ...(otraCuenta ? { aviso: 'OTRA_CUENTA' } : {}),
    });
  }

  // ---------- calendarios ----------

  private async conexionActiva(clinicaId: string) {
    const c = await this.prisma.googleConexion.findUnique({
      where: { clinicaId },
    });
    if (!c)
      throw errorAgenda(
        409,
        'GOOGLE_SIN_CONEXION',
        'No hay una cuenta de Google conectada',
      );
    if (c.estado === 'REVOCADA') {
      throw errorAgenda(
        409,
        'GOOGLE_PERMISO_CADUCADO',
        'El permiso de Google caducó o fue revocado; reconecta la cuenta',
      );
    }
    return c;
  }

  private async listarVivos(
    c: Awaited<ReturnType<GoogleService['conexionActiva']>>,
  ) {
    try {
      return await this.api.listarCalendarios(await this.tokens.accessToken(c));
    } catch (e) {
      if (e instanceof ErrorGoogle && e.tipo === 'INVALID_GRANT') {
        throw errorAgenda(
          409,
          'GOOGLE_PERMISO_CADUCADO',
          'El permiso de Google caducó o fue revocado; reconecta la cuenta',
        );
      }
      throw errorAgenda(
        503,
        'GOOGLE_NO_RESPONDE',
        'Google no responde; reintenta en unos minutos',
      );
    }
  }

  async calendariosDisponibles(actor: UsuarioAutenticado) {
    this.exigirHabilitado();
    return {
      calendarios: await this.listarVivos(
        await this.conexionActiva(actor.clinicaId),
      ),
    };
  }

  async guardarCalendarios(
    actor: UsuarioAutenticado,
    dto: GuardarCalendariosDto,
    cli: Cliente,
  ) {
    this.exigirHabilitado();
    const conexion = await this.conexionActiva(actor.clinicaId);
    if (await this.importacionTerminada(actor.clinicaId))
      throw this.yaImportado();
    const vivos = await this.listarVivos(conexion);
    const nombre = (id: string) => {
      const c = vivos.find((x) => x.id === id);
      if (!c)
        throw errorAgenda(
          422,
          'GOOGLE_CALENDARIO_NO_VALIDO',
          'Ese calendario no pertenece a la cuenta conectada',
        );
      return c.nombre;
    };
    const ids = dto.doctores.map((d) => d.doctorId);
    if (new Set(ids).size !== ids.length)
      throw errorAgenda(422, 'VALIDACION', 'Doctores repetidos');
    let calendarioClinica: { id: string; nombre: string } | null = null;
    const asignados: {
      doctorId: string;
      calendarioId: string;
      calendarioNombre: string;
    }[] = [];
    if (dto.modo === 'CLINICA') {
      if (!dto.calendarioClinicaId)
        throw errorAgenda(
          422,
          'VALIDACION',
          'Falta el calendario de la clínica',
        );
      calendarioClinica = {
        id: dto.calendarioClinicaId,
        nombre: nombre(dto.calendarioClinicaId),
      };
    } else {
      for (const d of dto.doctores) {
        if (d.calendarioId)
          asignados.push({
            doctorId: d.doctorId,
            calendarioId: d.calendarioId,
            calendarioNombre: nombre(d.calendarioId),
          });
      }
      if (asignados.length === 0)
        throw errorAgenda(422, 'VALIDACION', 'Elige al menos un calendario');
    }

    await this.prisma.$transaction(async (tx) => {
      // Orden único de candados: conexión → importación.
      if ((await bloquearConexion(tx, actor.clinicaId)) !== conexion.id)
        throw errorAgenda(
          409,
          'GOOGLE_SIN_CONEXION',
          'No hay una cuenta de Google conectada',
        );
      const actual = await tx.googleConexion.findUniqueOrThrow({
        where: { id: conexion.id },
      });
      const vivo = await tx.$queryRaw<
        { estado: string; lease: boolean }[]
      >`SELECT estado, ("bloqueadoHasta" > now()) AS lease FROM google_importaciones WHERE "clinicaId" = ${actor.clinicaId}::uuid FOR UPDATE`;
      if (vivo[0]?.estado === 'TERMINADA') throw this.yaImportado();
      if (vivo[0] && (vivo[0].estado === 'EN_CURSO' || vivo[0].lease)) {
        throw errorAgenda(
          409,
          'GOOGLE_IMPORTACION_EN_CURSO',
          'La importación está en curso; espera a que termine o desconecta la cuenta',
        );
      }
      if (actual.version !== dto.versionEsperada)
        throw versionDesactualizada({ version: actual.version });
      for (const d of dto.doctores)
        await exigirDoctor(tx, actor.clinicaId, d.doctorId);
      await tx.googleCalendarioDoctor.deleteMany({
        where: { conexionId: conexion.id },
      });
      if (asignados.length > 0) {
        await tx.googleCalendarioDoctor.createMany({
          data: asignados.map((a) => ({
            ...a,
            clinicaId: actor.clinicaId,
            conexionId: conexion.id,
          })),
        });
      }
      await tx.googleConexion.update({
        where: { id: conexion.id },
        data: {
          modo: dto.modo,
          calendarioClinicaId: calendarioClinica?.id ?? null,
          calendarioClinicaNombre: calendarioClinica?.nombre ?? null,
          version: { increment: 1 },
        },
      });
      // Foto de la configuración que importa (una entrada por doctor; o una sola, de toda la clínica).
      const calendarios = calendarioClinica
        ? [{ calendarioId: calendarioClinica.id, doctorId: null }]
        : asignados.map((a) => ({
            calendarioId: a.calendarioId,
            doctorId: a.doctorId,
          }));
      const ahora = new Date();
      const hasta = new Date(ahora);
      hasta.setUTCMonth(hasta.getUTCMonth() + 12);
      const imp = await tx.googleImportacion.findUnique({
        where: { clinicaId: actor.clinicaId },
      });
      if (!imp) {
        await tx.googleImportacion.create({
          data: {
            clinicaId: actor.clinicaId,
            iniciadaPorId: actor.id,
            ventanaDesde: ahora,
            ventanaHasta: hasta,
            calendarios,
          },
        });
      } else {
        // Importación a medias (cancelada o fallida): se reanuda con la nueva configuración y la misma ventana;
        // los ids deterministas de los bloqueos evitan duplicados.
        await tx.googleImportacion.update({
          where: { id: imp.id },
          data: {
            calendarios,
            indice: 0,
            pageToken: null,
            paginas: 0,
            estado: 'PENDIENTE',
            intentos: 0,
            errorCodigo: null,
            proximoIntento: INMEDIATO,
            bloqueadoHasta: null,
            version: { increment: 1 },
          },
        });
      }
      await this.auditoria.registrar(
        {
          clinicaId: actor.clinicaId,
          usuarioId: actor.id,
          accion: 'GOOGLE_CALENDARIOS_CAMBIADOS',
          entidad: 'GoogleConexion',
          entidadId: conexion.id,
          cambio: {
            modo: dto.modo,
            doctores: dto.doctores.map((d) => ({
              doctorId: d.doctorId,
              conCalendario: !!d.calendarioId,
            })),
          },
          ip: cli.ip,
          cliente: 'WEB',
          userAgent: cli.userAgent,
        },
        tx,
      );
    }, OPCIONES_TX);
    return this.estado(actor);
  }

  async reintentar(actor: UsuarioAutenticado) {
    this.exigirHabilitado();
    await this.conexionActiva(actor.clinicaId);
    const r = await this.prisma.googleImportacion.updateMany({
      where: { clinicaId: actor.clinicaId, estado: 'FALLIDA' },
      data: {
        estado: 'PENDIENTE',
        intentos: 0,
        errorCodigo: null,
        proximoIntento: INMEDIATO,
        bloqueadoHasta: null,
      },
    });
    if (r.count === 0) {
      throw errorAgenda(
        409,
        'GOOGLE_IMPORTACION_NO_FALLIDA',
        'La importación no está fallida',
      );
    }
    return this.estado(actor);
  }

  /** Cancelar o desconectar: borra los tokens y revoca el permiso en Google (después del commit). */
  async desconectar(actor: UsuarioAutenticado, cli: Cliente) {
    const c = await this.prisma.googleConexion.findUnique({
      where: { clinicaId: actor.clinicaId },
    });
    if (!c) throw noEncontrado();
    let token: string | null = null;
    try {
      token = this.tokens.descifrar(c);
    } catch {
      token = null;
    }
    await this.prisma.$transaction(async (tx) => {
      // Orden único de candados: conexión → importación.
      await bloquearConexion(tx, actor.clinicaId);
      await tx.googleConexion.deleteMany({ where: { id: c.id } });
      await tx.googleImportacion.updateMany({
        where: {
          clinicaId: actor.clinicaId,
          estado: { in: ['PENDIENTE', 'EN_CURSO'] },
        },
        data: {
          estado: 'FALLIDA',
          errorCodigo: 'DESCONECTADA',
          bloqueadoHasta: null,
        },
      });
      await this.auditoria.registrar(
        {
          clinicaId: actor.clinicaId,
          usuarioId: actor.id,
          accion: 'GOOGLE_DESCONECTADO',
          entidad: 'GoogleConexion',
          entidadId: c.id,
          cambio: { motivo: 'MANUAL' },
          ip: cli.ip,
          cliente: 'WEB',
          userAgent: cli.userAgent,
        },
        tx,
      );
    }, OPCIONES_TX);
    this.tokens.olvidar(c.id);
    const revocadoEnGoogle = token ? await this.api.revocar(token) : false;
    return { revocadoEnGoogle };
  }
}
