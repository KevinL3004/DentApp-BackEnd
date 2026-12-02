# DentApp — Backend (API)

API REST única para la app móvil, la web y (después) el portal de pacientes.
Monolito modular: **NestJS 11 + TypeScript + Prisma 7 + PostgreSQL 16**.

## Requisitos
- Node.js 20 o superior (recomendado 22, ver `.nvmrc`)
- Docker Desktop (para la base de datos local)

## Arranque
```bash
cp .env.example .env          # ajusta valores si hace falta
docker compose up -d          # PostgreSQL en localhost:5432
npm install                   # también genera el cliente de Prisma
npx prisma migrate dev        # aplica la migración inicial
npm run start:dev             # http://localhost:3000/api/v1/health
```

> Las credenciales de `docker-compose.yml` y `.env.example` (`dentapp` / `dentapp_local`) son **solo para desarrollo local**; el puerto de PostgreSQL está ligado a `127.0.0.1`. En cualquier otro entorno deben provenir de un gestor de secretos.
>
> Si el puerto 5432 está ocupado, define `DB_PORT` en `.env` (p. ej. `DB_PORT=5433`) y ajusta el puerto en `DATABASE_URL` (`...@localhost:5433/...`).

## Scripts
| Comando | Qué hace |
|---|---|
| `npm run start:dev` | API con recarga automática |
| `npm test` | Pruebas unitarias |
| `npm run test:e2e` | Pruebas e2e (base `dentapp_test`, ver abajo) |
| `npm run init:doctor -- --clinica ... --nombre ... --correo ... --colegiado ...` | Crea una clínica y su primer DOCTOR; imprime la contraseña temporal una sola vez |
| `npm run lint` | ESLint + Prettier |
| `npm run build` | Compila a `dist/` |
| `npm run prisma:migrate` | Crea/aplica migraciones |

## Variables de entorno de autenticación
Ver `.env.example` (solo marcadores). Genera las claves con `openssl rand -base64 32`:
- `JWT_SECRET` y `MFA_ENCRYPTION_KEY` son obligatorias (la app no arranca sin ellas). Perder `MFA_ENCRYPTION_KEY` invalida todos los MFA: guárdala en el gestor de secretos con copia.
- `COOKIE_SECURE` debe ser `true` en producción (la web y la API deben ser *same-site*); `TRUST_PROXY` = saltos de proxy para `req.ip`.
- Límites: `LOGIN_MAX_INTENTOS`, `LOGIN_BLOQUEO_MIN`, `WEB_INACTIVIDAD_MIN`, `WEB_SESION_MAX_H`, `MOVIL_REFRESH_DIAS`, `JWT_ACCESS_TTL_S`, `MFA_TOKEN_TTL_S`, `TOTP_ISSUER`.

Primer usuario de una clínica nueva (no hay pantalla ni endpoint público):
```bash
npm run init:doctor -- --clinica "Clínica X" --nombre "Dra. Y" --correo y@clinica.gt --colegiado 1234
# producción: node dist/cli/crear-doctor-inicial.js --clinica ... (tras npm run build)
```
En su primer ingreso debe configurar el MFA (TOTP) y cambiar la contraseña temporal.

## Pruebas e2e
Usan una base aparte de la misma instancia: créala una vez con `CREATE DATABASE dentapp_test;` (p. ej. `docker compose exec db psql -U dentapp -d postgres -c 'CREATE DATABASE dentapp_test'`). El `globalSetup` aplica las migraciones (`migrate deploy`) y las pruebas usan correos con sufijo aleatorio. No forman parte de CI todavía (necesitan PostgreSQL).

## Estructura
```
prisma.config.ts         Configuración de Prisma (lee DATABASE_URL del .env)
prisma/
  schema.prisma          Esquema base (Clinica, Usuario, Auditoria)
  migrations/            Migraciones versionadas
src/
  main.ts                Arranque: helmet, CORS, validación, prefijo /api/v1
  app.module.ts          Configuración, límite de peticiones, módulos
  config/                Validación de variables de entorno
  prisma/                Conexión a la base de datos (adaptador pg)
  generated/             Cliente de Prisma generado (no se sube a git)
  health/                GET /api/v1/health
  modules/               Un módulo por área (vacíos, listos para trabajar)
    auth  agenda  pacientes  historia-clinica  plan-tratamiento
    presupuestos  consentimientos  archivos  laboratorio  pagos
    mensajeria  reportes  administracion
```

## Seguridad ya configurada (OWASP Top 10)
- A03: `ValidationPipe` con `whitelist` y `forbidNonWhitelisted`; Prisma usa consultas parametrizadas.
- A05: cabeceras seguras con `helmet`; CORS solo para los orígenes de `CORS_ORIGINS`; la app no arranca si falta una variable de entorno.
- A06: Dependabot semanal y `npm audit` en CI. `overrides.effect` en package.json corrige una vulnerabilidad de una dependencia interna de Prisma; se puede quitar cuando Prisma la actualice.
- A07: límite de peticiones por IP (`@nestjs/throttler`, 10/min en login y MFA), bloqueo tras 5 fallos, MFA obligatorio.
- A09: tabla `auditoria` lista para la bitácora.
- Regla de modelo: toda tabla lleva `clinicaId`, `version` y `borradoEn` (borrado lógico).

Autenticación (Argon2id + MFA TOTP + refresh token rotado con detección de reutilización), roles con denegar por defecto y bitácora inmutable: ver `docs/criterios/auth-usuarios.md`.

## Overrides de dependencias

Definidos en `overrides` de `package.json`:
- `cross-spawn ^7.1.2`: corrige GHSA-ghv9-86vm-4v8m (transitiva vía prisma → @prisma/dev → foreground-child, y eslint/jest). Retirar cuando `npm ls cross-spawn` muestre que esos paquetes ya piden >=7.1.0 por sí mismos.
- `effect ^3.22.5`: ya estaba forzado antes (motivo previo, ver historial de git).
