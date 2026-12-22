# Runbook — Agenda (operación y recuperación)

## 1. Restaurar un respaldo (época del cursor obligatoria)
El cursor de sincronización (`<época>:<valor>`) depende de `sync_contador`. Si se restaura un respaldo, el contador vuelve atrás y un teléfono con un cursor posterior se saltaría cambios sin enterarse. Por eso, **tras toda restauración**:

1. Antes de restaurar, haz un `pg_dump` del estado actual (`pg_dump -Fc -f antes-de-restaurar.dump "$DATABASE_URL"`), por si hay que volver atrás.
2. Restaura el respaldo.
3. Renueva la época (cambia `sync_contador.epoca` y audita `SYNC_EPOCA_RENOVADA` con origen CLI):
   ```bash
   npm run sync:nueva-epoca -- --todas          # o --clinica <uuid>
   # producción: node dist/cli/nueva-epoca-sync.js --todas
   ```
4. Los teléfonos reciben 409 `CURSOR_INVALIDO` en su siguiente pull y hacen la carga inicial; las operaciones pendientes de su bandeja se envían antes (push) y se aplican con las reglas normales.
5. Comprueba: `GET /api/v1/sync/cambios` con un cursor viejo responde 409.

## 2. Migraciones de agenda
- `20261207000000_agenda` (esquema, exclusion constraints, CHECK, triggers de `cambioSeq`, siembra) y `20261208000000_agenda_endurecimiento` (FKs de bloqueos y horarios, índices, CHECK de minutos y referencia, `ultimoCursorPull`) son aditivas. **No se editan una vez aplicadas** (cambiaría el checksum): todo cambio va en una migración nueva.
- El rol que ejecuta las migraciones necesita `CREATE` sobre la base de datos para crear las extensiones `btree_gist` y `pg_trgm` (son *trusted* en PostgreSQL 16; sin el permiso, la migración falla en `CREATE EXTENSION`).
- Tras cambiar el esquema, `npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script` debe salir vacío.

### Rollback manual (solo con respaldo previo; destruye los datos de agenda)
Orden inverso. Para deshacer solo el endurecimiento:
```sql
ALTER TABLE pagos DROP CONSTRAINT pagos_referencia_ck;
ALTER TABLE pagos ADD CONSTRAINT pagos_referencia_ck CHECK ("medio" = 'EFECTIVO' OR "referencia" IS NOT NULL);
ALTER TABLE bloqueos DROP CONSTRAINT bloqueos_minuto_ck;
ALTER TABLE citas DROP CONSTRAINT citas_minuto_ck;
ALTER TABLE bloqueos DROP CONSTRAINT "bloqueos_creadoPorId_clinicaId_fkey", DROP CONSTRAINT "bloqueos_doctorId_clinicaId_fkey";
ALTER TABLE horarios_atencion DROP CONSTRAINT "horarios_atencion_doctorId_clinicaId_fkey";
DROP INDEX citas_activas_inicio_idx, "bloqueos_clinicaId_fin_idx", "cargos_clinicaId_citaId_idx", "pagos_clinicaId_cargoId_idx";
ALTER TABLE dispositivos_sync DROP COLUMN "ultimoCursorPull";
DELETE FROM _prisma_migrations WHERE migration_name = '20261208000000_agenda_endurecimiento';
```
Para deshacer toda la agenda: lo anterior y, después, `DROP TRIGGER` de `*_cambio_seq` y `clinicas_sync_contador`, `DROP FUNCTION asignar_cambio_seq, crear_sync_contador`, `DROP TABLE` (pagos, cargos, citas, bloqueos, horarios_atencion, sillones, catalogo_entradas, pacientes, sync_operaciones, dispositivos_sync, sync_contador), `ALTER TABLE usuarios DROP COLUMN "cambioSeq"`, `ALTER TABLE clinicas DROP COLUMN "horarioProvisional"`, `DROP TYPE` de los enums de agenda y borrar su fila de `_prisma_migrations`. Las extensiones se pueden dejar.

## 3. Datos que crecen (pendiente)
- `sync_operaciones` **no se purga** (un teléfono puede reenviar semanas después). El plazo mínimo de purga debe ser mayor que lo que un pendiente puede vivir en un teléfono; se decide con un ADR cuando el volumen lo pida (estimación: decenas de MB al año por clínica).
- `dispositivos_sync`: máximo 10 dispositivos **activos** por usuario (422 `DEMASIADOS_DISPOSITIVOS`); uno sin contacto en 90 días no cuenta. Para liberar cupo antes (teléfono perdido o robado):
  ```bash
  npm run dispositivos:liberar -- --usuario <uuid>                    # todos los dispositivos del usuario
  npm run dispositivos:liberar -- --usuario <uuid> --dispositivo <uuid>   # uno solo
  # producción: node dist/cli/dispositivos-liberar.js --usuario ...
  ```
  Si falla, el comando imprime solo la clase y el código del error (nunca el mensaje, que puede traer datos); el detalle está en los registros del servidor. Borra las filas de `dispositivos_sync` (el teléfono vuelve a registrarse en su siguiente pull y hace carga inicial si pierde el cursor) y audita `SYNC_DISPOSITIVO_LIBERADO` con origen CLI y la cantidad, sin identificadores del dispositivo. No cierra la sesión del usuario: para eso, desactivarlo o cerrar sesiones desde administración.
- `SYNC_TOKEN_SECRET` (obligatoria): clave HMAC del token de página de la carga inicial; generarla con `openssl rand -base64 32`. Rotarla invalida solo los tokens en vuelo.

## 4. Google Calendar (solo importación única)
### 4.1 Configurar Google Cloud (acción de Kevin, modo «prueba»)
1. En <https://console.cloud.google.com/> crea un proyecto «DentApp» y habilita **Google Calendar API**.
2. «Pantalla de consentimiento de OAuth» (Google Auth Platform → «Público»): tipo **Externo**, estado **En prueba**; añade como usuarios de prueba los correos Gmail que vayan a conectar. En «Acceso a datos» añade exactamente los scopes `https://www.googleapis.com/auth/calendar.calendarlist.readonly` y `https://www.googleapis.com/auth/calendar.events.readonly` (solo lectura).
3. «Clientes» → «Crear cliente» → **Aplicación web**. URI de redireccionamiento autorizado: la de `GOOGLE_REDIRECT_URI` (local: `http://localhost:3001/api/v1/agenda/google/callback`).
4. Copia el ID y el secreto **directamente** al `.env` (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`), nunca al chat ni a git. Genera `GOOGLE_TOKEN_KEY` con `openssl rand -base64 32`. Define `GOOGLE_REDIRECT_URI` y `GOOGLE_RETORNO_WEB` (su origen debe estar en `CORS_ORIGINS`).
5. Al conectar, Google mostrará «Google no verificó esta app» → «Continuar» (normal en prueba). Como no se guarda acceso permanente (se revoca al terminar la importación), la caducidad de 7 días del modo prueba solo importa si la importación queda a medias.
6. La cookie del nonce exige que la web y la API compartan *site* en producción (p. ej. `app.dentapp.gt` y `api.dentapp.gt`).

### 4.2 Operación
- **Estado**: `GET /api/v1/agenda/google` (gestores). La importación avanza sola en segundo plano; con `GOOGLE_WORKER_ACTIVO=false` no corre.
- **Se quedó a medias o falló**: la web ofrece «Reintentar importación» (solo si está `FALLIDA`); no duplica (ids deterministas). Si el permiso caducó o lo revocaron (`REVOCADA`), basta reconectar la misma cuenta.
- **Rotar `GOOGLE_TOKEN_KEY`**: sube `GOOGLE_TOKEN_KEY_VERSION`, pon la llave vieja en `GOOGLE_TOKEN_KEY_ANTERIOR` y la nueva en `GOOGLE_TOKEN_KEY`; los tokens se re-cifran al siguiente refresh. Como los tokens viven solo durante una importación, lo habitual es esperar a que no haya ninguna en curso.
- **Rollback de la migración** `20261217000000_google_importacion` (los bloqueos importados, `origen = GOOGLE`, se quedan en `bloqueos`): `DROP TABLE google_calendarios_doctor, google_importaciones, google_conexiones;` `DROP TYPE "EstadoConexionGoogle", "ModoCalendarioGoogle", "EstadoImportacionGoogle";` y `DELETE FROM _prisma_migrations WHERE migration_name = '20261217000000_google_importacion';`.
- **Si la revocación en Google falla** (Google caído al terminar, o `revocadoEnGoogle:false` al desconectar): los tokens de DentApp ya se borraron en la misma transacción que cierra la importación, así que no queda acceso utilizable desde DentApp; para quitar además el permiso en Google, la persona puede revocarlo desde su cuenta: <https://myaccount.google.com/permissions> → DentApp → «Quitar acceso».
- **Respaldo**: ningún respaldo contiene tokens en claro (están cifrados y se borran al terminar); restaurar uno antiguo puede traer una conexión con un token ya revocado: se verá como `REVOCADA`.
