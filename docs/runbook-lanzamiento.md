# Runbook — migraciones del lanzamiento (perfil, historia, plan, portal)

> **Despliegue completo paso a paso para Kevin (Neon, Render, Cloudflare, GitHub, Google Play, smoke test y rollback): [`docs/runbook-kevin.md`](runbook-kevin.md).** Este archivo cubre las migraciones y su rollback.

`prisma/migrations` tiene **13 migraciones**, todas aditivas, que `prisma migrate deploy` aplica en este orden (las pendientes, nunca `migrate reset`):

| # | Migración | Rollback (`prisma/rollback/<migración>.down.sql`) |
|---|---|---|
| 1 | `20261126000000_init` | no |
| 2 | `20261202000000_auth_usuarios` | no |
| 3 | `20261203000000_password_temporal_expira` | no |
| 4 | `20261207000000_agenda` | no (ver `docs/runbook-agenda.md` §2) |
| 5 | `20261208000000_agenda_endurecimiento` | no |
| 6 | `20261217000000_google_importacion` | no |
| 7 | `20261218000000_google_paginas` | no |
| 8 | `20261218000000_perfil_archivos` | **sí** |
| 9 | `20261218000100_historia_clinica` | **sí** |
| 10 | `20261218000200_plan_enums` | no (PostgreSQL no admite quitar valores de un enum; son inofensivos) |
| 11 | `20261218000300_plan_cuenta` | **sí** |
| 12 | `20261218000400_portal` | **sí** |
| 13 | `20261225000100_cargo_anulado_por_cita` | no |

**Regla de rollback**: solo las cuatro migraciones marcadas «sí» tienen script `.down.sql`. Para **todas las demás** (y para cualquier caso dudoso) el rollback es **restaurar el respaldo o el PITR de Neon** (primero a una rama nueva para verificar; ver `docs/runbook-kevin.md` §12 y `docs/despliegue.md` §7). No se escriben scripts de reversa nuevos.

## Antes de aplicar en un entorno con datos
1. Respaldo completo de la base (Neon: snapshot/rama) y comprobar que se puede restaurar.
2. `SELECT count(*) FROM citas WHERE estado = 'SOLICITADA';` debe dar 0 (hoy nadie las crea). La migración `portal` lo comprueba sola y **aborta sin cambiar nada** si no.
3. Variables nuevas en el entorno **antes de arrancar** la API: `JWT_PORTAL_SECRET`, `DPI_HMAC_KEY`, `DATOS_PERSONALES_KEY` (distintas entre sí y de las existentes; ver `.env.example`).
4. `npx prisma migrate deploy` (nunca `migrate reset`). Después `npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script` debe imprimir una migración vacía.
5. La migración `portal` toma `LOCK TABLE citas IN SHARE ROW EXCLUSIVE MODE` (bloquea escrituras de citas unos segundos, `lock_timeout` 10 s) **antes de cualquier DDL**; aplicarla fuera del horario de la clínica.

## Rollback manual de las migraciones del lanzamiento (DESTRUCTIVO: borra datos; solo con autorización y respaldo)
Solo aplica a las cuatro con script (8, 9, 11 y 12). Orden obligatorio, de la más reciente a la más antigua: **portal → plan_cuenta → historia_clinica → perfil_archivos** (`plan_enums` no se revierte).

```bash
for m in 20261218000400_portal 20261218000300_plan_cuenta 20261218000100_historia_clinica 20261218000000_perfil_archivos; do
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f prisma/rollback/$m.down.sql
done
```
- `portal.down` falla si hay citas `SOLICITADA` (resolverlas antes) y restaura las constraints de solape originales.
- `plan_cuenta.down` falla si existen planes, cargos `TRATAMIENTO`/`RESERVA`, cargos con `aplicadoComoAbonoEn` o abonos (`pagos.cargoId` NULL): hay que decidir antes qué se hace con esos datos reales. Borra el catálogo `MOTIVO_RECHAZO_PLAN` **después** de los planes.
- Los objetos de R2 no se borran con estos scripts.
- Tras revertir, `migrate diff` contra el esquema anterior solo debe mostrar los valores de enum que no se pueden quitar. Si se revierte en una base con `_prisma_migrations`, borrar a mano sus filas (con autorización) o restaurar el respaldo.

## Restauración
Restaurar el respaldo es siempre preferible al rollback manual. Tras restaurar, ejecutar `npm run sync:nueva-epoca -- --todas` (ver `docs/runbook-agenda.md`).
