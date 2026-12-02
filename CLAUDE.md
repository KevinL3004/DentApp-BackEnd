# DentApp — Backend (API)

Contexto compartido entre Claude en VS Code y el proyecto DentApp en claude.ai. Kevin escribe en español: responde, comenta el código y escribe commits en español.

## Producto
- Sistema para consultorios dentales (asistentes, doctores y, más adelante, pacientes): agenda, pacientes, historia clínica, plan de tratamiento y presupuestos, consentimientos, laboratorios, archivos, pagos, mensajería por WhatsApp y reportes.
- Clínica en Totonicapán, Guatemala: moneda quetzal (`GTQ`), DPI, número de colegiado, zona `America/Guatemala`.
- Roles: `DOCTOR`, `ASISTENTE_ENCARGADA`, `ASISTENTE`, `PACIENTE`, `ADMIN_TECNICO`.
- Proyecto desde cero, independiente de SIPAE y Ventas Intelecto (no copiar código ni convenciones de ellos).
- Prototipo visual aprobado por el cliente el 2026-11-26. **Solo se programa lo que tiene requisitos aprobados**; si algo no está definido, pregunta antes de inventarlo.
- Requisitos aprobados en [`docs/requisitos.md`](docs/requisitos.md) (idéntico en los tres repos). **Antes de programar cada módulo, propón sus criterios de aceptación y espera la aprobación de Kevin.**

## Repositorios
- `DentApp-BackEnd` (este): API REST única para web, móvil y portal de pacientes.
- `DentApp-FrontEnd`: web en Angular 22 + Angular Material (labs, archivos, administración).
- `DentApp-Mobil` (aparte): Flutter 3.22.3 / Dart 3.4.4 + ObjectBox, prioriza la agenda. Versión fija: no usar APIs ni paquetes que exijan Dart 3.5+.
- Portal de pacientes (web + móvil): fase posterior.

## Stack
NestJS 11 + TypeScript, Prisma 7.10.1 (adaptador `pg`, config en `prisma.config.ts`), PostgreSQL 16 en Docker, Node 22 (`.nvmrc`, mínimo 20.19). Monolito modular con prefijo `/api/v1`.

## Comandos
```bash
cp .env.example .env && docker compose up -d   # PostgreSQL local en 127.0.0.1:5432
npm install                                    # también ejecuta prisma generate
npx prisma migrate dev                         # aplicar/crear migraciones
npm run start:dev                              # http://localhost:3000/api/v1/health
npm test                                       # unitarias (Jest, src/**/*.spec.ts)
npm run test:e2e
npm run lint -- --max-warnings=0               # igual que CI
npm run build
```
CI (`.github/workflows/ci.yml`): `npm ci`, `prisma generate`, lint sin warnings, test, build y `npm audit --omit=dev --audit-level=high`. Deja todo eso en verde antes de abrir un PR.

## Estructura
- `src/main.ts`: helmet, CORS (`CORS_ORIGINS`), `ValidationPipe` estricto, prefijo `api/v1`.
- `src/app.module.ts`: config validada (`src/config/env.validation.ts`), throttler global, módulos.
- `src/modules/<area>/`: un módulo por área (auth, agenda, pacientes, historia-clinica, plan-tratamiento, presupuestos, consentimientos, archivos, laboratorio, pagos, mensajeria, reportes, administracion). Hoy están vacíos.
- `prisma/schema.prisma`: `Clinica`, `Usuario`, `Auditoria`. Cada entidad nueva llega con su módulo y su propia migración.
- `src/generated/`: cliente de Prisma generado, no se sube a git.

## Reglas
- **KISS**: la solución más simple que cumpla el requisito; nada de abstracciones "por si acaso".
- **OWASP Top 10** e ISO 27001/27799 aplicables (son datos de salud): validar toda entrada con DTOs `class-validator`, nunca SQL crudo concatenado, sin secretos en el repo, sin datos de pacientes en logs ni en mensajes de error.
- Toda tabla lleva `id` UUID, `clinicaId`, `creadoEn`, `actualizadoEn`, `version` (sincronización con ObjectBox) y `borradoEn` (borrado lógico). Filtra siempre por `clinicaId`.
- `auditoria` es solo de inserción: nunca editar ni borrar.
- Contraseñas con Argon2; auth pendiente (Argon2 + MFA + refresh token rotado).
- Toda variable de entorno nueva va en `.env.example` y en `env.validation.ts`.
- Dependencias: mantener `@nestjs/config` en 4.x (12.x es solo ESM). Los `overrides` de `package.json` están explicados en el README; no los quites sin cumplir su condición de retiro.
- Jest necesita el `moduleNameMapper` de `package.json` por los imports `.js` del cliente generado.

## Mantener el contexto
Cuando se tome una decisión de producto o arquitectura (nuevo módulo, cambio de stack, regla de negocio, versión fijada), actualiza este `CLAUDE.md` en el mismo commit que la implementa. Si la decisión afecta a la web o al móvil, actualiza también el `CLAUDE.md` de ese repo. Mantenlo corto: lo que se deduce del código no va aquí.
