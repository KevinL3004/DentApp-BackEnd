import { randomInt, randomUUID } from 'node:crypto';
import { Rol } from '../../src/generated/prisma/enums';
import { cifrarSecreto } from '../../src/modules/auth/cripto';
import { hmacDpi } from '../../src/common/identificadores';
import {
  Contexto,
  ipNueva,
  json,
  PASSWORD,
  prefijoUnico,
  sembrarClinica,
  Sembrado,
} from './app';

export const PASSWORD_PACIENTE = 'tortuga-verde-lluvia-sol';

export const celularAleatorio = () =>
  `+502${randomInt(20_000_000, 99_999_999)}`;

export const dpiAleatorio = () =>
  String(randomInt(1_000_000_000, 9_999_999_999)).padStart(10, '1') +
  String(randomInt(100, 999));

export interface ClinicaPortal extends Sembrado {
  slug: string;
  origenId: string;
}

/** Clínica con portal activo y un usuario por rol (doctor, encargada, asistente). */
export async function sembrarClinicaPortal(
  ctx: Contexto,
  base = 'prt',
): Promise<ClinicaPortal> {
  const prefijo = prefijoUnico(base);
  const s = await sembrarClinica(ctx, prefijo, {
    doctor: Rol.DOCTOR,
    encargada: Rol.ASISTENTE_ENCARGADA,
    asistente: Rol.ASISTENTE,
  });
  const slug = `c-${prefijo}`.toLowerCase();
  await ctx.prisma.clinica.update({
    where: { id: s.clinicaId },
    data: { portalActivo: true, portalSlug: slug },
  });
  const origen = await ctx.prisma.catalogoEntrada.findFirstOrThrow({
    where: { clinicaId: s.clinicaId, catalogo: 'ORIGEN_PACIENTE' },
  });
  return { ...s, slug, origenId: origen.id };
}

export async function crearPaciente(
  ctx: Contexto,
  clinica: ClinicaPortal,
  datos: {
    nombres?: string;
    fechaNacimiento?: string;
    dpi?: string | null;
    telefono?: string;
  } = {},
) {
  const id = randomUUID();
  return ctx.prisma.paciente.create({
    data: {
      id,
      clinicaId: clinica.clinicaId,
      nombres: datos.nombres ?? 'Lucia',
      apellidos: 'Gomez',
      telefono: datos.telefono ?? celularAleatorio(),
      busqueda: 'x',
      fechaNacimiento: new Date(datos.fechaNacimiento ?? '1990-05-10'),
      origenId: clinica.origenId,
      creadoPorId: clinica.usuarios.doctor.id,
      ...(datos.dpi
        ? {
            dpiHmac: hmacDpi(process.env.DPI_HMAC_KEY!, datos.dpi),
            dpiCifrado: cifrarSecreto(
              process.env.DATOS_PERSONALES_KEY!,
              `paciente:${id}`,
              datos.dpi,
            ),
            dpiFinal: datos.dpi.slice(-4),
          }
        : {}),
    },
  });
}

/** Cuenta de paciente sembrada directamente (sin pasar por el registro). */
export async function crearCuenta(
  ctx: Contexto,
  datos: {
    celular?: string;
    correo?: string;
    password?: string;
    nombres?: string;
  } = {},
) {
  const celular = datos.celular ?? celularAleatorio();
  const ahora = new Date();
  return ctx.prisma.cuentaPaciente.create({
    data: {
      nombres: datos.nombres ?? 'Marta',
      apellidos: 'Ramirez',
      fechaNacimiento: new Date('1990-05-10'),
      celularNormalizado: celular,
      correoNormalizado: datos.correo ?? null,
      passwordHash: await ctx.passwords.hash(
        datos.password ?? PASSWORD_PACIENTE,
      ),
      terminosVersion: '1',
      terminosAceptadosEn: ahora,
      privacidadVersion: '1',
      privacidadAceptadaEn: ahora,
    },
  });
}

export async function enlazar(
  ctx: Contexto,
  clinica: ClinicaPortal,
  cuentaId: string,
  pacienteId: string,
  relacion: 'TITULAR' | 'TUTOR' = 'TITULAR',
) {
  return ctx.prisma.enlacePortal.create({
    data: {
      clinicaId: clinica.clinicaId,
      cuentaPacienteId: cuentaId,
      pacienteId,
      relacion,
      aprobadoPorId: clinica.usuarios.doctor.id,
      metodoVerificacion: 'PRESENCIAL_DPI',
      aprobadoEn: new Date(),
    },
  });
}

export interface SesionPaciente {
  accessToken: string;
  refreshToken?: string;
  cookie?: string;
  cuerpo: Record<string, unknown>;
}

export async function loginPaciente(
  ctx: Contexto,
  identificador: string,
  opciones: {
    password?: string;
    cliente?: 'WEB' | 'MOVIL';
    ip?: string;
    dispositivoId?: string;
    esperar?: number;
  } = {},
): Promise<SesionPaciente> {
  const r = await ctx
    .http()
    .post('/api/v1/portal/auth/login')
    .set('X-Forwarded-For', opciones.ip ?? ipNueva())
    .send({
      identificador,
      password: opciones.password ?? PASSWORD_PACIENTE,
      cliente: opciones.cliente ?? 'WEB',
      dispositivoId: opciones.dispositivoId ?? randomUUID(),
    })
    .expect(opciones.esperar ?? 200);
  const setCookie = r.headers['set-cookie'] as unknown as string[] | undefined;
  return {
    accessToken: json<{ accessToken: string }>(r).accessToken,
    refreshToken: json<{ refreshToken?: string }>(r).refreshToken,
    cookie: setCookie?.find((c) => c.startsWith('dentapp_prt=')),
    cuerpo: json(r),
  };
}

export const bearerPaciente = (s: { accessToken: string }) =>
  `Bearer ${s.accessToken}`;

export function datosRegistro(
  slug: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    clinicaSlug: slug,
    nombres: 'Carla',
    apellidos: 'Mendez',
    fechaNacimiento: '1992-03-04',
    celular: celularAleatorio(),
    password: PASSWORD,
    terminosVersion: '1',
    privacidadVersion: '1',
    ...extra,
  };
}
