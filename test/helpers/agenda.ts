import { randomUUID } from 'node:crypto';
import { Rol } from '../../src/generated/prisma/enums';
import { SesionesService } from '../../src/modules/auth/sesiones.service';
import {
  bearer,
  Contexto,
  iniciarSesion,
  json,
  prefijoUnico,
  Sembrado,
  sembrarClinica,
  Sesion,
} from './app';

export interface Entorno {
  ctx: Contexto;
  a: Sembrado;
  b: Sembrado;
  s: Record<
    'doctor' | 'doctor2' | 'encargada' | 'asistente' | 'admin' | 'otro',
    Sesion
  >;
  /** UUID de dispositivo por sesión (cabecera X-Dispositivo-Id). */
  disp: string;
}

/** Siembra dos clínicas (A con todos los roles; B con un doctor) y abre sesión de cada uno. */
export async function prepararEntorno(
  ctx: Contexto,
  base: string,
): Promise<Entorno> {
  const a = await sembrarClinica(ctx, prefijoUnico(`${base}a`), {
    doctor: Rol.DOCTOR,
    doctor2: Rol.DOCTOR,
    encargada: Rol.ASISTENTE_ENCARGADA,
    asistente: Rol.ASISTENTE,
    admin: Rol.ADMIN_TECNICO,
  });
  const b = await sembrarClinica(ctx, prefijoUnico(`${base}b`), {
    doctor: Rol.DOCTOR,
  });
  const s = {
    doctor: await iniciarSesion(ctx, a.usuarios.doctor, { cliente: 'MOVIL' }),
    doctor2: await iniciarSesion(ctx, a.usuarios.doctor2, { cliente: 'MOVIL' }),
    encargada: await iniciarSesion(ctx, a.usuarios.encargada, {
      cliente: 'MOVIL',
    }),
    asistente: await iniciarSesion(ctx, a.usuarios.asistente, {
      cliente: 'MOVIL',
    }),
    admin: await sesionDirecta(ctx, a.clinicaId, a.usuarios.admin.id),
    otro: await iniciarSesion(ctx, b.usuarios.doctor, { cliente: 'MOVIL' }),
  };
  return { ctx, a, b, s, disp: randomUUID() };
}

/** Instante (ISO, UTC) del próximo día ISO `dia` (1..7) a las `hora`:`min` de Guatemala, al menos `minDias` adelante. */
export function proximo(
  dia: number,
  hora: number,
  min = 0,
  minDias = 3,
  semanas = 0,
): string {
  const d = new Date(Date.now() + minDias * 86_400_000);
  for (let i = 0; i < 8; i++) {
    const iso = d.getUTCDay() === 0 ? 7 : d.getUTCDay();
    if (iso === dia) break;
    d.setUTCDate(d.getUTCDate() + 1);
  }
  d.setUTCDate(d.getUTCDate() + semanas * 7);
  d.setUTCHours(hora + 6, min, 0, 0);
  return d.toISOString().replace('.000Z', 'Z');
}

export const nuevoId = () => randomUUID();

export function api(e: Entorno, quien: keyof Entorno['s']) {
  const auth = bearer(e.s[quien]);
  const h = (t: ReturnType<Contexto['http']>['get']) => t;
  void h;
  return {
    get: (ruta: string) =>
      e.ctx
        .http()
        .get(`/api/v1${ruta}`)
        .set('Authorization', auth)
        .set('X-Dispositivo-Id', e.disp),
    post: (ruta: string, cuerpo?: object) =>
      e.ctx
        .http()
        .post(`/api/v1${ruta}`)
        .set('Authorization', auth)
        .set('X-Dispositivo-Id', e.disp)
        .send(cuerpo ?? {}),
    patch: (ruta: string, cuerpo: object) =>
      e.ctx
        .http()
        .patch(`/api/v1${ruta}`)
        .set('Authorization', auth)
        .set('X-Dispositivo-Id', e.disp)
        .send(cuerpo),
    put: (ruta: string, cuerpo: object) =>
      e.ctx
        .http()
        .put(`/api/v1${ruta}`)
        .set('Authorization', auth)
        .set('X-Dispositivo-Id', e.disp)
        .send(cuerpo),
    del: (ruta: string) =>
      e.ctx
        .http()
        .delete(`/api/v1${ruta}`)
        .set('Authorization', auth)
        .set('X-Dispositivo-Id', e.disp),
  };
}

export const cuerpo = <T = any>(r: { body: unknown }) => json<T>(r);

/** Crea un paciente con la entrada "Facebook" del catálogo y devuelve su id. */
export async function crearPaciente(
  e: Entorno,
  quien: keyof Entorno['s'],
  extra: Record<string, unknown> = {},
) {
  const cfg = cuerpo(
    await api(e, quien === 'otro' ? 'otro' : 'doctor')
      .get('/agenda/configuracion')
      .expect(200),
  );
  const origen = cfg.catalogos.ORIGEN_PACIENTE.find(
    (x: any) => x.codigo === 'FACEBOOK',
  ).id;
  const id = nuevoId();
  const tel = `+5025${String(Math.floor(Math.random() * 1e7)).padStart(7, '0')}`;
  const r = await api(e, quien).post('/pacientes', {
    opId: nuevoId(),
    id,
    nombres: 'Ana',
    apellidos: `Prueba${Math.random().toString(36).slice(2, 8)}`,
    telefono: tel,
    origenId: origen,
    ...extra,
  });
  return { id, res: r, origen };
}
/** ADMIN_TECNICO no puede iniciar sesión por la API: se crea la sesión directamente para probar el 403. */
export async function sesionDirecta(
  ctx: Contexto,
  clinicaId: string,
  usuarioId: string,
): Promise<Sesion> {
  const sesiones = ctx.app.get(SesionesService, { strict: false });
  const { sesion } = await sesiones.crear({
    usuarioId,
    clinicaId,
    cliente: 'MOVIL',
    dispositivoId: randomUUID(),
  });
  const { accessToken } = await sesiones.emitirAccessToken(
    sesion.id,
    usuarioId,
  );
  return { accessToken, cuerpo: {} };
}
