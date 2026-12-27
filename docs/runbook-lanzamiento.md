# Runbook — migraciones del lanzamiento (perfil, historia, plan, portal)

> **Despliegue completo paso a paso para Kevin (Neon, Render, Cloudflare, GitHub, Google Play, smoke test y rollback): [`docs/runbook-kevin.md`](runbook-kevin.md).** Este archivo cubre solo las migraciones del lanzamiento y su rollback manual. Desde entonces `prisma/migrations` tiene más migraciones (p. ej. `20261225000100_cargo_anulado_por_cita`); `prisma migrate deploy` aplica todas las pendientes en orden.

Cinco migraciones aditivas, en este orden: `20261218000000_perfil_archivos` → `…0100_historia_clinica` → `…0200_plan_enums` → `…0300_plan_cuenta` → `…0400_portal`.
Cada una tiene su rollback manual en `prisma/rollback/<migración>.down.sql` (`plan_enums` no tiene: PostgreSQL no admite quitar valores de un enum; son inofensivos).

## Antes de aplicar en un entorno con datos
1. Respaldo completo de la base (Neon: snapshot/rama) y comprobar que se puede restaurar.
2. `SELECT count(*) FROM citas WHERE estado = 'SOLICITADA';` debe dar 0 (hoy nadie las crea). La migración `portal` lo comprueba sola y **aborta sin cambiar nada** si no.
3. Variables nuevas en el entorno **antes de arrancar** la API: `JWT_PORTAL_SECRET`, `DPI_HMAC_KEY`, `DATOS_PERSONALES_KEY` (distintas entre sí y de las existentes; ver `.env.example`).
4. `npx prisma migrate deploy` (nunca `migrate reset`). Después `npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script` debe imprimir una migración vacía.
5. La migración `portal` toma `LOCK TABLE citas IN SHARE ROW EXCLUSIVE MODE` (bloquea escrituras de citas unos segundos, `lock_timeout` 10 s) **antes de cualquier DDL**; aplicarla fuera del horario de la clínica.

## Rollback (DESTRUCTIVO: borra datos del lanzamiento; solo con autorización y respaldo)
Orden obligatorio, de la más reciente a la más antigua: **portal → plan_cuenta → historia_clinica → perfil_archivos** (`plan_enums` no se revierte).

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
