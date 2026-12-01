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
| `npm run lint` | ESLint + Prettier |
| `npm run build` | Compila a `dist/` |
| `npm run prisma:migrate` | Crea/aplica migraciones |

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
- A07: límite de peticiones por IP (`@nestjs/throttler`).
- A09: tabla `auditoria` lista para la bitácora.
- Regla de modelo: toda tabla lleva `clinicaId`, `version` y `borradoEn` (borrado lógico).

Pendiente para la Fase 0: autenticación (Argon2 + MFA + refresh token rotado) y roles.

## Overrides de dependencias

Definidos en `overrides` de `package.json`:
- `cross-spawn ^7.1.2`: corrige GHSA-ghv9-86vm-4v8m (transitiva vía prisma → @prisma/dev → foreground-child, y eslint/jest). Retirar cuando `npm ls cross-spawn` muestre que esos paquetes ya piden >=7.1.0 por sí mismos.
- `effect ^3.22.5`: ya estaba forzado antes (motivo previo, ver historial de git).
