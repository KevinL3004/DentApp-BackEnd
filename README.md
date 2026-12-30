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
npm run start:dev             # http://localhost:3001/api/v1/health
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
| `npm run desbloquear:usuario -- --correo x@y [--reasignar-password]` | Emergencia: desbloquea a un usuario y, opcionalmente, le emite una contraseña temporal nueva (auditado, origen CLI) |
| `npm run lint` | ESLint + Prettier |
| `npm run build` | Compila a `dist/` |
| `npm run prisma:migrate` | Crea/aplica migraciones |

## Variables de entorno de autenticación
Ver `.env.example` (solo marcadores). Genera las claves con `openssl rand -base64 32`:
- `SYNC_TOKEN_SECRET` (obligatoria, `openssl rand -base64 32`): firma el token de página de la carga inicial de sincronización.
- `JWT_SECRET`, `JWT_PORTAL_SECRET` (distinta de la anterior), `MFA_ENCRYPTION_KEY`, `DPI_HMAC_KEY` y `DATOS_PERSONALES_KEY` son obligatorias (la app no arranca sin ellas). Perder `DATOS_PERSONALES_KEY` deja ilegible el DPI guardado y perder `DPI_HMAC_KEY` impide buscar por DPI: guárdalas en el gestor de secretos con copia. R2 (`R2_*`) y correo (`BREVO_API_KEY` + `CORREO_REMITENTE`, API HTTPS de Brevo) son opcionales. Perder `MFA_ENCRYPTION_KEY` invalida todos los MFA: guárdala en el gestor de secretos con copia.
- `COOKIE_SECURE` debe ser `true` en producción (la web y la API deben ser *same-site*).
- `TRUST_PROXY` = saltos de proxy de confianza para `req.ip` (límite de peticiones y auditoría). Local sin proxy: `0`. Detrás de un balanceador o proxy inverso (producción): `1` por cada salto (p. ej. `1` con un solo proxy). En producción con `0` la API arranca pero registra un aviso, porque `req.ip` sería el del proxy.
- `PAGO_MONTO_MAXIMO` (20000) y `AGENDA_MAX_CONFLICTOS` (20): topes de la agenda (monto máximo en quetzales por pago y por cargo; citas o bloqueos en conflicto sin resolver por usuario).
- `REFRESH_LIMITE_POR_MIN` (30): peticiones por minuto y por IP a `POST /auth/refresh` (límite propio, separado del login, que se queda en 10).
- `PASSWORD_TEMPORAL_HORAS` (72): vigencia de una contraseña temporal; vencida, hay que asignar otra.
- `REFRESH_GRACIA_S` (30; 0 la desactiva; máximo 120): segundos en que se acepta reenviar un refresh ya usado (respuesta perdida) sin revocar la sesión.
- Límites: `LOGIN_MAX_INTENTOS`, `LOGIN_BLOQUEO_MIN`, `WEB_INACTIVIDAD_MIN`, `WEB_SESION_MAX_H`, `MOVIL_REFRESH_DIAS`, `JWT_ACCESS_TTL_S`, `MFA_TOKEN_TTL_S`, `TOTP_ISSUER`.

Primer usuario de una clínica nueva (no hay pantalla ni endpoint público):
```bash
npm run init:doctor -- --clinica "Clínica X" --nombre "Dra. Y" --correo y@clinica.gt --colegiado 1234
# producción: node dist/cli/crear-doctor-inicial.js --clinica ... (tras npm run build)
```
En su primer ingreso debe configurar el MFA (TOTP) y cambiar la contraseña temporal.

**Emergencia: único doctor bloqueado o con la contraseña temporal vencida.** Tras 5 fallos la cuenta se bloquea 15 min (se levanta sola) y otro gestor puede desbloquearla antes; si era el único y no se puede esperar, un operador con acceso al despliegue ejecuta (queda auditado con origen CLI):
```bash
npm run desbloquear:usuario -- --correo doctor@clinica.gt
# producción: node dist/cli/desbloquear-usuario.js --correo doctor@clinica.gt
```
Si el único doctor dejó vencer su contraseña temporal (`PASSWORD_TEMPORAL_HORAS`), la clínica queda sin acceso: añade `--reasignar-password`. Además de desbloquear, emite otra contraseña temporal (obligatoria de cambiar, con vencimiento nuevo), cierra sus sesiones, la imprime **una sola vez** por stdout y audita `PASSWORD_TEMPORAL_ASIGNADA{origen:'CLI'}` sin la contraseña:
```bash
npm run desbloquear:usuario -- --correo doctor@clinica.gt --reasignar-password
```

## Despliegue
Producción en Neon + Render + Cloudflare: `Dockerfile`, `render.yaml` y la guía [`docs/despliegue.md`](docs/despliegue.md). Imagen local: `docker build -t dentapp-api .`

## Pruebas e2e
Usan una base aparte de la misma instancia: créala una vez con `CREATE DATABASE dentapp_test;` (p. ej. `docker compose exec db psql -U dentapp -d postgres -c 'CREATE DATABASE dentapp_test'`). El `globalSetup` aplica las migraciones (`migrate deploy`) y las pruebas usan correos con sufijo aleatorio. En CI se ejecutan con un servicio PostgreSQL 16 y claves de prueba generadas en el job.

## Estructura
```
prisma.config.ts         Configuración de Prisma (lee DATABASE_URL del .env)
prisma/
  schema.prisma          Esquema (Clinica, Usuario, Sesion, RefreshToken, CodigoRecuperacion, Auditoria)
  migrations/            Migraciones versionadas
src/
  main.ts                Arranque: helmet, CORS, validación, prefijo /api/v1
  app.setup.ts           Configuración HTTP común (proxy, cookies, helmet, CORS, validación, no-store)
  app.module.ts          Configuración, guards globales (límite, sesión, rol), módulos
  common/                Errores con forma {statusCode, codigo, mensaje} y contexto de petición
  config/                Validación de variables de entorno
  cli/                   Comandos de despliegue (init:doctor, desbloquear:usuario)
  prisma/                Conexión a la base de datos (adaptador pg)
  generated/             Cliente de Prisma generado (no se sube a git)
  health/                GET /api/v1/health
  modules/               Un módulo por área
    auth            Login, MFA, sesiones, guards (implementado)
    administracion  Usuarios y consulta de la bitácora (implementado)
    auditoria       Servicio global de bitácora (implementado)
    agenda          Citas, horarios, bloqueos, sillones, montos, catálogos y espacios libres (implementado)
    pacientes       Alta rápida, búsqueda y ficha básica (implementado)
    pagos           Cargos y pagos de la agenda (implementado)
    sincronizacion  Pull y push del móvil (implementado)
    historia-clinica  plan-tratamiento  presupuestos  consentimientos
    archivos  laboratorio  mensajeria  reportes   (vacíos)
test/                    Pruebas e2e (base dentapp_test) y utilidades
docs/criterios/          Criterios de aceptación aprobados por módulo
docs/api/agenda.md       Contrato de la API de agenda (web y móvil)
docs/agenda/             Casos compartidos: espacios libres, transiciones y vectores de sync
```

## Seguridad ya configurada (OWASP Top 10)
- A03: `ValidationPipe` con `whitelist` y `forbidNonWhitelisted`; Prisma usa consultas parametrizadas.
- A05: cabeceras seguras con `helmet`; CORS solo para los orígenes de `CORS_ORIGINS`; la app no arranca si falta una variable de entorno.
- A06: Dependabot semanal y `npm audit` en CI. `overrides.effect` en package.json corrige una vulnerabilidad de una dependencia interna de Prisma; se puede quitar cuando Prisma la actualice.
- A07: límite de peticiones por IP (`@nestjs/throttler`, 10/min en login y MFA), bloqueo tras 5 fallos, MFA obligatorio.
- A09: bitácora `auditoria` inmutable también en la base (triggers que rechazan UPDATE, DELETE y TRUNCATE); registra accesos, MFA, bloqueos, cierres de sesión y gestión de usuarios, sin datos sensibles.
- Regla de modelo: toda tabla lleva `clinicaId`, `version` y `borradoEn` (borrado lógico). Única excepción: `auditoria.clinicaId` admite NULL para el login con correo inexistente.

Autenticación (Argon2id + MFA TOTP + refresh token rotado con detección de reutilización), roles con denegar por defecto y bitácora inmutable: ver `docs/criterios/auth-usuarios.md`.

## Overrides de dependencias

Definidos en `overrides` de `package.json`:
- `cross-spawn ^7.1.2`: corrige GHSA-ghv9-86vm-4v8m (transitiva vía prisma → @prisma/dev → foreground-child, y eslint/jest). Retirar cuando `npm ls cross-spawn` muestre que esos paquetes ya piden >=7.1.0 por sí mismos.
- `mysql2 ^3.27.0`: corrige GHSA-f763-mv98-7rv9 (transitiva vía prisma → @prisma/dev). `prisma` está en `dependencies` para que la imagen de producción lleve la CLI (`migrate deploy` probado en el CI con la imagen y disponible en la Shell de Render para emergencias). Retirar cuando `npm ls mysql2` muestre que prisma ya pide una versión corregida por sí mismo.
- `effect ^3.22.5`: ya estaba forzado antes (motivo previo, ver historial de git).
