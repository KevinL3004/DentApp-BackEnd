import './entorno';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test, TestingModuleBuilder } from '@nestjs/testing';
import { randomBytes, randomUUID } from 'node:crypto';
import { Secret, TOTP } from 'otpauth';
import request from 'supertest';

/** El cuerpo de supertest es `any`; se tipa explícitamente en cada uso. */
export const json = <T = Record<string, unknown>>(res: { body: unknown }): T =>
  res.body as T;

import { AppModule } from '../../src/app.module';
import { configurarApp } from '../../src/app.setup';
import { Rol } from '../../src/generated/prisma/enums';
import { inicializarAgendaClinica } from '../../src/modules/agenda/inicializar-clinica';
import { cifrarSecreto } from '../../src/modules/auth/cripto';
import { PasswordService } from '../../src/modules/auth/password.service';
import { PrismaService } from '../../src/prisma/prisma.service';

export const PASSWORD = 'caballo-azul-reloj-nube';
export const ORIGEN = 'http://localhost:8080';

export interface Contexto {
  app: NestExpressApplication;
  prisma: PrismaService;
  passwords: PasswordService;
  http: () => ReturnType<typeof request>;
}

export async function crearApp(
  configurar: (b: TestingModuleBuilder) => TestingModuleBuilder = (b) => b,
): Promise<Contexto> {
  const moduleRef = await configurar(
    Test.createTestingModule({ imports: [AppModule] }),
  ).compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>();
  configurarApp(app);
  await app.init();
  return {
    app,
    prisma: app.get(PrismaService),
    passwords: app.get(PasswordService),
    http: () => request(app.getHttpServer()),
  };
}

let contadorIp = 0;
/** IP única por llamada: el límite de login es por IP y las pruebas hacen muchos logins. */
/** Prefijo único por ejecución: la base de pruebas no se vacía entre ejecuciones. */
export const prefijoUnico = (base: string) =>
  `${base}${randomBytes(4).toString('hex')}`;

export const ipNueva = () =>
  `10.${Math.floor(++contadorIp / 250)}.${contadorIp % 250}.7`;

export interface Sembrado {
  clinicaId: string;
  usuarios: Record<string, { id: string; correo: string; secreto: string }>;
}

/**
 * Crea una clínica con usuarios que ya tienen MFA activo (secreto conocido por la prueba).
 * `claves` es el apodo de cada usuario → rol.
 */
export async function sembrarClinica(
  ctx: Contexto,
  prefijo: string,
  roles: Record<string, Rol>,
): Promise<Sembrado> {
  const clinica = await ctx.prisma.$transaction(
    async (tx) => {
      const c = await tx.clinica.create({
        data: { nombre: `Clínica ${prefijo}` },
      });
      await inicializarAgendaClinica(tx, c.id);
      return c;
      // Sembrar el catálogo son decenas de consultas: con la máquina cargada los 5 s por defecto no bastan.
    },
    { maxWait: 10_000, timeout: 30_000 },
  );
  const passwordHash = await ctx.passwords.hash(PASSWORD);
  const usuarios: Sembrado['usuarios'] = {};
  for (const [apodo, rol] of Object.entries(roles)) {
    const id = randomUUID();
    const secreto = new Secret({ size: 20 }).base32;
    const correo = `${prefijo}.${apodo}@prueba.gt`;
    await ctx.prisma.usuario.create({
      data: {
        id,
        clinicaId: clinica.id,
        nombre: `Persona ${apodo} ${prefijo}`,
        correo,
        passwordHash,
        rol,
        colegiado: rol === Rol.DOCTOR ? '1234' : null,
        mfaActivo: true,
        mfaSecretoCifrado: cifrarSecreto(
          process.env.MFA_ENCRYPTION_KEY!,
          id,
          secreto,
        ),
      },
    });
    usuarios[apodo] = { id, correo, secreto };
  }
  return { clinicaId: clinica.id, usuarios };
}

export const codigoTotp = (secretoBase32: string, desplazamientoPasos = 0) =>
  new TOTP({
    secret: Secret.fromBase32(secretoBase32),
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
  }).generate({ timestamp: Date.now() + desplazamientoPasos * 30_000 });

export interface Sesion {
  accessToken: string;
  refreshToken?: string;
  cookie?: string;
  cuerpo: Record<string, unknown>;
}

/** Login completo (contraseña + TOTP) de un usuario sembrado. */
export async function iniciarSesion(
  ctx: Contexto,
  u: { id: string; correo: string; secreto: string },
  opciones: {
    cliente?: 'WEB' | 'MOVIL';
    ip?: string;
    dispositivoId?: string;
  } = {},
): Promise<Sesion> {
  const cliente = opciones.cliente ?? 'WEB';
  const ip = opciones.ip ?? ipNueva();
  // El TOTP no se acepta dos veces en el mismo paso: se reinicia para poder repetir logins.
  await ctx.prisma.usuario.update({
    where: { id: u.id },
    data: { mfaUltimoPaso: null },
  });
  const login = await ctx
    .http()
    .post('/api/v1/auth/login')
    .set('X-Forwarded-For', ip)
    .send({
      correo: u.correo,
      password: PASSWORD,
      cliente,
      dispositivoId: opciones.dispositivoId ?? randomUUID(),
    })
    .expect(200);
  const r = await ctx
    .http()
    .post('/api/v1/auth/mfa/verificacion')
    .set('X-Forwarded-For', ip)
    .send({
      mfaToken: json<{ mfaToken: string }>(login).mfaToken,
      codigo: codigoTotp(u.secreto),
    })
    .expect(200);
  const setCookie = r.headers['set-cookie'] as unknown as string[] | undefined;
  return {
    accessToken: json<{ accessToken: string }>(r).accessToken,
    refreshToken: json<{ refreshToken?: string }>(r).refreshToken,
    cookie: setCookie?.find((c) => c.startsWith('dentapp_rt=')),
    cuerpo: json(r),
  };
}

export const bearer = (s: Sesion) => `Bearer ${s.accessToken}`;
export const nuevoSecretoClave = () => randomBytes(32).toString('base64');
