# Despliegue a producción — Neon + Render + Cloudflare

Decidido por Kevin el 2026-12-17. Esta guía es paso a paso para él. **Nada de esto está desplegado todavía**: el repo solo contiene el código y la configuración (`Dockerfile`, `render.yaml`, workflows de GitHub Actions).
`<DOMINIO>` es el dominio que Kevin aún no ha decidido (p. ej. `miclinica.gt`).

```
Navegador / app móvil
        │ HTTPS
        ▼
   Cloudflare (DNS + proxy + WAF, SSL "Full (strict)")
        │                       │
 app.<DOMINIO>            api.<DOMINIO>
        ▼                       ▼
 Render Static Site        Render Web Service (Docker, NestJS)
 (web Angular)                  │ pooled, rol dentapp_app
                                ▼
                         Neon PostgreSQL 16 (AWS us-east-2, Ohio)

GitHub Actions (environment "production", aprobación manual):
  CI verde en main → prisma migrate deploy (URL directa, rol propietario) → deploy hook de Render
GitHub Actions (diario, environment "respaldos"): pg_dump (rol de solo lectura) → age → bucket PRIVADO de Cloudflare R2
                                         (no hay artefactos de Actions: los repos son públicos)
```
**Principio**: el rol propietario de la base (el que puede alterar el esquema) vive solo como secreto del environment `production` de GitHub; el servicio en ejecución en Render solo conoce `dentapp_app` (sin DDL). Y la API solo atiende tráfico que pasó por Cloudflare (cabecera secreta de origen, §5.3).

## 0. Decisiones que debe tomar Kevin antes de empezar
1. **Dominio** (`<DOMINIO>`) y dónde comprarlo. Debe ser un dominio propio: la web (`app.`) y la API (`api.`) tienen que ser *same-site* para que la cookie del refresh (`SameSite=Strict`) viaje. **No sirve probar la autenticación con las URL `*.onrender.com`**: `onrender.com` está en la Public Suffix List, así que cada servicio sería un sitio distinto y el navegador no enviaría la cookie.
2. Plan de Neon (recomendado: **Launch**, ventana de restauración de 7 días; el plan Free solo guarda 6 horas, insuficiente para datos de salud).
3. Plan de Render para la API: **Starter** como mínimo (la Shell para `init:doctor` exige plan de pago y el plan gratuito se duerme).
4. **GitHub** (repo `DentApp-BackEnd`, *Settings → Environments*): crear `production` con **Required reviewers** (Kevin) y `respaldos` (sin revisores: corre solo). Los secretos de cada uno están en §2.1.
5. Quién guarda las copias de los secretos (gestor de contraseñas) y quién tiene acceso a Neon/Render/Cloudflare (activar MFA en las tres cuentas).

## 1. Neon (PostgreSQL)
### 1.1 Proyecto
1. Cuenta en neon.com (MFA activado) → *New project*: nombre `dentapp`, **Postgres 16** (igual que CI y local), región **AWS US East 2 (Ohio)** (`us-east-2`, elegida el 2026-12-30), que coincide con la región `ohio` de Render (ambas deben coincidir; la región de Render no se puede cambiar después).
2. Ramas (*branches*): `production` (rama por defecto) y `dev` (creada desde producción cuando haya datos, o vacía). Cada rama tiene su propia cadena de conexión; **la API de producción solo usa las de `production`**. `dev` sirve para ensayar migraciones antes de tocar producción.
3. Ajustes → *Restore window* (historial para PITR): **7 días** (Launch). Es el tiempo hacia atrás al que se puede restaurar.
4. Plan Launch: deja desactivado el *scale to zero* de la rama `production` (Ajustes del *compute*), para evitar el arranque en frío de la base en la primera petición del día.

### 1.2 Cadenas de conexión (dos, no una)
En *Connect* de la rama `production` obtén las dos:
- **Directa** (host `ep-xxxx.<region>.aws.neon.tech`): para migraciones, `pg_dump`/`pg_restore` y los comandos CLI de largo aliento. → secreto `DATABASE_URL_MIGRACIONES` del environment `production` de GitHub (nunca en Render).
- **Pooled** (host `ep-xxxx-pooler.<region>.aws.neon.tech`, PgBouncer en modo transacción): para la API en ejecución (con el rol `dentapp_app`). → variable `DATABASE_URL` de Render.
Ambas con `?sslmode=require` en las migraciones. **Para la API en ejecución usa `?sslmode=verify-full`** (el cliente `pg` 8.x trata hoy `require` como `verify-full` con un aviso, y en su próxima versión mayor pasará a la semántica más débil de libpq; con `verify-full` se valida el certificado y el nombre del host, y funciona con los certificados públicos de Neon). **Quita `&channel_binding=require`** si Neon lo añade: el cliente lo ignora. `prisma migrate deploy` (cadena directa) se deja en `sslmode=require` hasta probar `verify-full` contra un Neon real. El código no fuerza ningún `sslmode`: lo que mande la cadena es lo que se usa. *No verificado contra un Neon real.* Compatibilidad con la API (revisada en el código): usa solo `SET LOCAL` y `pg_advisory_xact_lock` dentro de transacciones y sentencias preparadas del protocolo, que el *pooler* de Neon admite; **no** hay `SET` de sesión ni bloqueos asesores de sesión. *No verificado contra un Neon real* (ver §10).

### 1.3 Roles: mínimo privilegio (app) vs migraciones
- **Migraciones**: el rol propietario por defecto que crea Neon (`neondb_owner`, o el que elijas al crear el proyecto). Es dueño de las tablas y puede crear extensiones. Solo se usa en el secreto `DATABASE_URL_MIGRACIONES` del workflow de migraciones; **no** se configura en Render.
- **App** (el propietario por defecto de Neon ya tiene `CREATEROLE`; si usas otro, debe tenerlo): un rol sin DDL, creado **con SQL** (en Neon, los roles creados desde la consola/API reciben `neon_superuser`; los creados con `CREATE ROLE` no). En el *SQL Editor* de la rama `production`, conectado como propietario, **antes de la primera migración**:
```sql
CREATE ROLE dentapp_app WITH LOGIN PASSWORD '<GENERA-UNA-CONTRASEÑA-LARGA>';  -- no la pegues en ningún chat ni repo
GRANT CONNECT ON DATABASE neondb TO dentapp_app;          -- sustituye neondb por el nombre de tu base
GRANT USAGE ON SCHEMA public TO dentapp_app;
-- Tablas y secuencias que cree el propietario en el futuro (las migraciones) llegan con estos permisos:
ALTER DEFAULT PRIVILEGES FOR ROLE neondb_owner IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO dentapp_app;
ALTER DEFAULT PRIVILEGES FOR ROLE neondb_owner IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO dentapp_app;
```
  Después del **primer** despliegue (cuando ya existen las tablas), cierra la bitácora aunque los triggers ya la protegen:
```sql
REVOKE UPDATE, DELETE, TRUNCATE ON auditoria FROM dentapp_app;
REVOKE ALL ON _prisma_migrations FROM dentapp_app;   -- la app no debe poder tocar el historial de migraciones
```
  Comprobación (como propietario); debe devolver **solo** `INSERT` y `SELECT` para `auditoria` y **ninguna fila** para `_prisma_migrations`:
```sql
SELECT table_name, privilege_type FROM information_schema.role_table_grants
 WHERE grantee = 'dentapp_app' AND table_name IN ('auditoria', '_prisma_migrations')
 ORDER BY 1, 2;
```
  (Con tablas ya existentes y un rol nuevo, otorga lo mismo con `GRANT ... ON ALL TABLES IN SCHEMA public` y repite los `REVOKE`.) La cadena pooled de `DATABASE_URL` en Render usa este rol `dentapp_app`.
- **Respaldos**: un tercer rol de solo lectura para el `pg_dump` diario (§1.5), también creado con SQL:
```sql
CREATE ROLE dentapp_respaldo WITH LOGIN PASSWORD '<OTRA-CONTRASEÑA-LARGA>';
GRANT CONNECT ON DATABASE neondb TO dentapp_respaldo;
GRANT USAGE ON SCHEMA public TO dentapp_respaldo;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO dentapp_respaldo;       -- solo lectura (repite tras la primera migración)
GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO dentapp_respaldo;
ALTER DEFAULT PRIVILEGES FOR ROLE neondb_owner IN SCHEMA public GRANT SELECT ON TABLES TO dentapp_respaldo;
ALTER DEFAULT PRIVILEGES FOR ROLE neondb_owner IN SCHEMA public GRANT SELECT ON SEQUENCES TO dentapp_respaldo;
```
- Cada migración nueva se aplica con el propietario; los permisos del rol de la app se heredan por `DEFAULT PRIVILEGES`. Si una migración crea un tipo o función que la app deba ejecutar, la ejecución de funciones en `public` ya es pública por defecto en PostgreSQL.

### 1.4 Extensiones `btree_gist` y `pg_trgm`
La migración `20261207000000_agenda` ejecuta `CREATE EXTENSION IF NOT EXISTS btree_gist; CREATE EXTENSION IF NOT EXISTS pg_trgm;`. Ambas están soportadas en Neon (PG 14–19) y son *trusted*: las puede crear el propietario de la base sin ser superusuario. Si la migración fallara en ese paso (rol sin permiso), créalas a mano **una vez** en el SQL Editor con un rol con permiso (el propietario por defecto) y vuelve a desplegar:
```sql
CREATE EXTENSION IF NOT EXISTS btree_gist;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
SELECT extname, extversion FROM pg_extension WHERE extname IN ('btree_gist','pg_trgm');
```
Comprobación funcional tras la primera migración (opcional, en el SQL Editor):
```sql
SELECT 'ab'::text % 'abc'::text;                       -- pg_trgm operativo (devuelve t/f)
SELECT indexname FROM pg_indexes WHERE indexname = 'pacientes_busqueda_trgm';   -- índice GIN trigram
SELECT conname FROM pg_constraint WHERE contype = 'x';  -- exclusion constraints de agenda (btree_gist)
```

### 1.5 Respaldos, RPO y RTO
**Objetivos propuestos (a confirmar por Kevin): RPO 24 h, RTO 4 h.** Con el PITR de Neon el RPO real suele ser de minutos dentro de la ventana de 7 días; las 24 h son el peor caso (el respaldo lógico diario, si Neon mismo fallara).
- **PITR de Neon**: restauración a cualquier instante dentro de la ventana (7 días en Launch). *Branches → Restore* (a una rama nueva para inspeccionar, o sobre la existente). Probar en `dev` antes de necesitarla.
- **Copia lógica independiente y cifrada** (workflow `.github/workflows/respaldo.yml`, diario 01:17 hora de Guatemala): `pg_dump -Fc` con el rol de solo lectura `dentapp_respaldo` → comprobación (`pg_restore --list`, tamaño mínimo) → cifrado con **age** con una clave pública → subida a un **bucket privado de Cloudflare R2** distinto del de archivos, con comprobación del tamaño subido. **El volcado nunca se guarda sin cifrar y no se sube como artefacto de GitHub Actions** (los repos son públicos: un artefacto sería descargable por cualquiera). El paso a paso (bucket, token, *bucket lock* de 30 días, ciclo de vida, clave age, secretos y restauración de prueba) está en `docs/runbook-kevin.md` §12; el workflow **no corre** hasta que se define la variable de repositorio `RESPALDO_ACTIVO=true`, y con ella activa **falla cerrado** (y abre un *issue*) si falta cualquiera de estos valores del environment `respaldos`:
  - Secretos: `DATABASE_URL_RESPALDO` (cadena **directa** con el rol `dentapp_respaldo`), `R2_RESPALDO_ACCOUNT_ID`, `R2_RESPALDO_ACCESS_KEY_ID`, `R2_RESPALDO_SECRET_ACCESS_KEY`, `R2_RESPALDO_BUCKET`. Variable: `AGE_PUBLIC_KEY` (la línea `# public key: age1...` de `age-keygen`).
  - Una vez, en tu Mac: `brew install age` (o el binario de github.com/FiloSottile/age) y `age-keygen -o clave-respaldos.txt` en una carpeta fuera de iCloud y de repositorios. Guarda `clave-respaldos.txt` (la **privada**) fuera de línea en dos lugares (gestor de contraseñas + USB en un lugar físico distinto); sin ella los respaldos no se pueden abrir.
  - R2 no ofrece un token permanente de «solo escritura»: por eso el bucket lleva *bucket lock* (retención de 30 días) y el token se limita a ese bucket (`docs/runbook-kevin.md` §12 pasos 3-4).
  - **Alerta**: si el workflow falla abre un *issue* automático y GitHub envía correo por ejecución fallida (activa *Settings → Notifications → Actions*). Ojo: GitHub **desactiva los workflows programados tras 60 días sin actividad en el repo**; revisa el último respaldo exitoso (pestaña *Actions* y el bucket) cada semana y tras cada periodo sin commits.
  - **Copia mensual fuera de Cloudflare**: el primer día de cada mes descarga el respaldo más reciente del bucket (cifrado tal cual) y guárdalo en un disco externo o almacenamiento propio; conserva 12 meses. Los diarios cubren el periodo del ciclo de vida del bucket.
  - Descifrar y restaurar: descarga `dentapp-AAAA-MM-DD.dump.age` desde R2 (panel de Cloudflare), `age -d -i clave-respaldos.txt dentapp-AAAA-MM-DD.dump.age > dentapp.dump` y `pg_restore --no-owner -d "<cadena directa de una rama de prueba>" dentapp.dump`. Pruébalo en una rama efímera de Neon una vez al trimestre y anota la fecha y cuánto tardó (debe caber en el RTO de 4 h); borra el volcado y la clave del disco al terminar (`docs/runbook-kevin.md` §12 paso 8).
- Los secretos (`MFA_ENCRYPTION_KEY` sobre todo) **no** están en la base: guárdalos aparte; sin ella los MFA de todos los usuarios quedan inservibles.

## 2. Secretos y variables de entorno
Genera cada secreto en tu Mac y guárdalo en el gestor de contraseñas **antes** de pegarlo en Render:
```bash
openssl rand -base64 32    # una vez por: JWT_SECRET, MFA_ENCRYPTION_KEY, SYNC_TOKEN_SECRET, JWT_PORTAL_SECRET, DPI_HMAC_KEY, DATOS_PERSONALES_KEY, ORIGEN_SECRETO y, si se activa Google, GOOGLE_TOKEN_KEY (valores distintos)
```
| Variable (API) | Valor en producción | Dónde |
|---|---|---|
| `NODE_ENV` | `production` | `render.yaml` |
| `DATABASE_URL` | cadena **pooled** de Neon, rol `dentapp_app` | Dashboard (`sync: false`) |
| `ORIGEN_SECRETO` | secreto compartido con Cloudflare (§5.3); la API da 403 a lo que no traiga `X-Origen-Verificado` con él. **Obligatorio en producción** (la API no arranca sin él, mín. 32 caracteres) | Dashboard (`sync: false`) |
| `CORS_ORIGINS` | `https://app.<DOMINIO>` (un origen, sin `/` final). **Obligatorio en producción y cada origen debe empezar por `https://`** (sin comodín): la API no arranca de otro modo | Dashboard (`sync: false`) |
| `CORS_METHODS` / `CORS_HEADERS` | los de `.env.example` | `render.yaml` |
| `COOKIE_SECURE` | `true` (la API rechaza arrancar en producción con otro valor) | `render.yaml` |
| `TRUST_PROXY` | `2` de inicio; **verificar** (§5.2) | `render.yaml` |
| `JWT_SECRET`, `MFA_ENCRYPTION_KEY`, `SYNC_TOKEN_SECRET` | secretos propios (`MFA_ENCRYPTION_KEY`: exactamente 32 bytes en base64, es decir `openssl rand -base64 32`) | Dashboard (`sync: false`) |
| `JWT_PORTAL_SECRET`, `DPI_HMAC_KEY`, `DATOS_PERSONALES_KEY` (portal de pacientes y datos personales) | tres secretos propios (`openssl rand -base64 32`), distintos entre sí y de los demás (`DATOS_PERSONALES_KEY`: exactamente 32 bytes) | Dashboard (`sync: false`) |
| Archivos en Cloudflare R2: `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` (opcionales, **las cuatro o ninguna**; sin ellas los endpoints de archivos responden 503) | token de R2 con permiso solo sobre el bucket de archivos de DentApp; bucket privado (distinto del de respaldos) | `render.yaml` (`sync: false`) |
| Correo (Brevo, API HTTPS; Render free bloquea SMTP): `BREVO_API_KEY`, `CORREO_REMITENTE` (`DentApp <no-responder@estratok11.com>`) (opcionales, **las dos o ninguna**; sin ellas no se envía nada) | clave API de Brevo (runbook-kevin §5.4) | `render.yaml` (`sync: false`) |
| `URL_WEB` (origen de la web, base de los enlaces de los correos; https en producción) | `https://dentapp.estratok11.com` | `render.yaml` |
| Integración Google (opcionales): `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI=https://api.<DOMINIO>/api/v1/agenda/google/callback`, `GOOGLE_RETORNO_WEB=https://app.<DOMINIO>/administracion/agenda/google` (su origen debe estar en `CORS_ORIGINS`), `GOOGLE_TOKEN_KEY` (exactamente 32 bytes, distinta de las demás claves) | sin `GOOGLE_CLIENT_ID` la función queda desactivada; con él, las otras cuatro son obligatorias | `render.yaml` (`sync: false`) |
| Calibración (no necesarias): `PORTAL_TERMINOS_VERSION`, `PORTAL_PRIVACIDAD_VERSION`, `TAREAS_WORKER_ACTIVO`, `TAREAS_INTERVALO_MS`, `GOOGLE_WORKER_ACTIVO`, `GOOGLE_WORKER_INTERVALO_MS`, `GOOGLE_TOKEN_KEY_VERSION`, `GOOGLE_TOKEN_KEY_ANTERIOR` (solo durante una rotación de la llave de Google), `ARCHIVOS_URL_TTL_S`… | valores por defecto de `env.validation.ts` | no se declaran |
| Resto (`THROTTLE_*`, `LOGIN_*`, `PAGO_MONTO_MAXIMO`…) | valores por defecto de `env.validation.ts` | — |

Los nombres de la tabla coinciden con `src/config/env.validation.ts` (verificado con un cruce automático). Las variables opcionales (R2, correo, Google) **están declaradas en `render.yaml` con `sync: false`**: Render pide su valor **solo al crear el servicio** (en las sincronizaciones posteriores del Blueprint ignora las `sync: false` y **conserva** las variables que ya existen en el servicio, aunque no estén en el archivo). Para añadir una después de crear el servicio, hazlo en el Dashboard (*Environment*). Una variable opcional con valor vacío o solo espacios se trata como **no definida** (`validateEnv`), así que si en el aviso de creación no tienes el valor de una opcional puedes dejarla sin valor; las reglas de grupo siguen vigentes (`R2_*` las cuatro o ninguna; con `GOOGLE_CLIENT_ID`, el resto de Google es obligatorio). Las obligatorias vacías siguen fallando.

Reglas: ningún secreto en git, en el CI ni en `render.yaml`. **El rol propietario de Neon no se configura en Render.**

### 2.1 GitHub: secretos de los workflows (nunca en el repo)
| Environment | Tipo | Nombre | Valor |
|---|---|---|---|
| `production` (revisores requeridos) | secreto | `DATABASE_URL_MIGRACIONES` | cadena **directa**, rol propietario |
| `production` | secreto | `RENDER_DEPLOY_HOOK_API` | *Deploy Hook* del servicio `dentapp-api` (Render → Settings → Deploy Hook) |
| `production` | variable | `API_URL` | `https://api.<DOMINIO>/api/v1` (el workflow espera su `/health`) |
| `respaldos` | secreto | `DATABASE_URL_RESPALDO` | cadena **directa**, rol `dentapp_respaldo` |
| `respaldos` | secretos | `R2_RESPALDO_ACCOUNT_ID`, `R2_RESPALDO_ACCESS_KEY_ID`, `R2_RESPALDO_SECRET_ACCESS_KEY`, `R2_RESPALDO_BUCKET` | token de R2 limitado al bucket **privado** de respaldos (no el de archivos) |
| `respaldos` | variable | `AGE_PUBLIC_KEY` | clave pública age (§1.5) |
| repositorio | variable | `RESPALDO_ACTIVO` | `true` solo cuando todo lo anterior esté cargado (sin ella el workflow `respaldo.yml` se omite) |

### 2.2 Rotación y compromiso de secretos
Cada secreto es de un solo uso (no se reutiliza entre sí) y se rota **cada 12 meses** (contraseñas de base y claves de respaldo: 12 meses; tokens de Cloudflare y GitHub: 6 meses y con caducidad configurada al crearlos) **y de inmediato** ante cualquier sospecha o salida de una persona con acceso. Anota fecha y motivo en el gestor de contraseñas.
| Secreto | Cómo se rota | Efecto |
|---|---|---|
| `dentapp_app` (contraseña en `DATABASE_URL`) | `ALTER ROLE dentapp_app PASSWORD '<nueva>';` en Neon → actualizar `DATABASE_URL` en Render → *Manual Deploy* | Reinicio de la API (segundos); conexiones abiertas con la clave vieja caen al reconectar |
| Propietario (`DATABASE_URL_MIGRACIONES`) | Neon → *Roles → Reset password* → actualizar el secreto de GitHub | Ninguno en ejecución; la próxima migración usa la nueva. Si cambia la cadena, revisar también `dentapp_app` |
| `dentapp_respaldo` | `ALTER ROLE ... PASSWORD`, actualizar `DATABASE_URL_RESPALDO` | Ninguno |
| Clave de respaldos (age) | `age-keygen` nueva, actualizar `AGE_PUBLIC_KEY`; **conservar la privada anterior** hasta que expiren los respaldos cifrados con ella (30 días + copias mensuales) | Los respaldos nuevos usan la clave nueva |
| `JWT_SECRET` | nuevo valor en Render → deploy | Invalida los tokens de acceso (≤15 min) y de MFA en vuelo; **no cierra las sesiones**: el refresh token es opaco y vive en la base, así que web y móvil renuevan solos. Para cerrar todas las sesiones de verdad: `UPDATE sesiones SET "revocadaEn" = now(), "motivoRevocacion" = 'ROTACION_SECRETOS' WHERE "revocadaEn" IS NULL;` (rol propietario) |
| `SYNC_TOKEN_SECRET` | nuevo valor + deploy | Solo invalida tokens de página de `/sync/inicial` en vuelo |
| `ORIGEN_SECRETO` | sin corte: poner `nuevo,viejo` en Render y desplegar; cambiar la regla de Cloudflare al `nuevo`; quitar el viejo de Render | Ninguno si se sigue el orden |
| `MFA_ENCRYPTION_KEY` | **No rotar sin un plan**: invalida los MFA de todos los usuarios (requeriría reenrolar a todos) | — |
| Token de API de Cloudflare / Deploy Hook de Render / PAT de GitHub | regenerar en cada panel y actualizar su secreto | Ninguno |
**Procedimiento ante compromiso** (secreto filtrado, equipo perdido o persona que sale): 1) rotar de inmediato el secreto afectado (tabla); 2) si pudo ser `dentapp_app` o `JWT_SECRET`, revocar todas las sesiones (SQL de la fila `JWT_SECRET`) y revisar la bitácora (`GET /auditoria`) desde el momento estimado; 3) si pudo ser el propietario, rotarlo y revisar `_prisma_migrations` y los permisos con la consulta de §1.3; 4) quitar a la persona de Neon, Render, Cloudflare y GitHub; 5) anotar el incidente (fecha, alcance, acciones) y, al haber datos de pacientes expuestos, informar a la clínica.

## 3. Render — API (Blueprint) y flujo de despliegue
1. Cuenta en render.com (MFA) → conecta GitHub (solo los repos de DentApp).
2. *New → Blueprint* → repo `DentApp-BackEnd`, rama `main` (el `render.yaml` ya está en `main` tras el merge del PR). Render pedirá los valores `sync: false` (§2). El servicio `dentapp-api` (Docker, región `virginia`, plan `starter`) se crea con `autoDeployTrigger: off`: **Render no despliega por su cuenta ni ejecuta migraciones**.
3. Copia el *Deploy Hook* del servicio (Settings) y guárdalo como `RENDER_DEPLOY_HOOK_API` (§2.1).
4. **Flujo de cada cambio** (workflow `.github/workflows/migrar-y-desplegar.yml`):
   1. Se mergea a `main` y corre el workflow `CI` (lint, pruebas, e2e, build, audit, imagen Docker).
   2. Con el CI en verde, el workflow *Migrar y desplegar* queda **esperando tu aprobación** (environment `production`).
   3. Al aprobar: `npm ci`, `prisma migrate deploy` con la URL directa y el rol propietario (solo migraciones pendientes; **nunca `migrate reset`**) y, si salió bien, llama al deploy hook con el SHA exacto que pasó el CI.
   4. Espera `GET $API_URL/health` hasta 10 min; si no responde, el workflow falla y hay que hacer rollback (§7).
   Si la migración falla no se despliega nada y la versión anterior sigue sirviendo. Las migraciones son aditivas (expandir/contraer), así que la versión anterior sigue funcionando con el esquema nuevo.
5. Protección de rama en GitHub: exigir los checks `build` y `docker` para mergear a `main`.
6. El primer despliegue aplica todas las migraciones sobre la base vacía (permisos en §1.3; después ejecuta los `REVOKE` y la consulta de comprobación).

## 4. Render — Web (Static Site)
Se eligió **Render Static Site** y no Cloudflare Pages: mismo proveedor y mismo flujo (`render.yaml`, auto-deploy con CI verde; no usa base de datos, por eso no necesita el flujo de migraciones) que la API, cabeceras y reescritura SPA declarativas en el Blueprint y sin un tercer panel que operar; Cloudflare ya actúa delante como proxy/WAF. Pages sería equivalente (`_headers` + `_redirects`) y es la alternativa si Render limitara las cabeceras.
1. Edita `DentApp-FrontEnd/render.yaml`: sustituye `<DOMINIO>` (en `API_URL` y en `connect-src` de la CSP).
2. *New → Blueprint* → repo `DentApp-FrontEnd`. El build corre `npm ci && npm run build:render`: `ng build` y después `scripts/generar-config.mjs`, que escribe `config.json` con `API_URL` (falla si no es `https`). Un mismo build sirve para cualquier entorno; solo cambia `API_URL`.
3. La reescritura `/* → /index.html` da el *fallback* de la SPA; las cabeceras (CSP estricta `script-src 'self'` con `connect-src` solo al API, HSTS, nosniff, Referrer-Policy, Permissions-Policy, `no-store` en `index.html` y `config.json`) están en el mismo archivo.

## 5. Cloudflare
1. Compra o transfiere el dominio y agrégalo a Cloudflare (plan Free); cambia los *nameservers* en el registrador.
2. **Orden importante** (verificación del certificado de Render): en Render, *Settings → Custom Domains* de cada servicio: `api.<DOMINIO>` en `dentapp-api` y `app.<DOMINIO>` en `dentapp-web`. En Cloudflare → DNS crea dos `CNAME` (`api` → `dentapp-api.onrender.com`, `app` → `dentapp-web.onrender.com`) **primero en "Solo DNS" (nube gris)**; cuando Render marque cada dominio como verificado y con certificado, activa el **proxy (nube naranja)**.
3. SSL/TLS: modo **Full (strict)** (Render presenta un certificado válido), *Always Use HTTPS* activado, *Minimum TLS version* 1.2, *Automatic HTTPS Rewrites* activado. HSTS lo envían ya la API y la web.
4. Desactiva en la web lo que reescribe HTML (*Rocket Loader*, *Auto Minify*, *Email Obfuscation*): romperían la CSP.
5. **No cachear la API** (Cloudflare → Caching → *Cache Rules* → *Create rule*): nombre `api-sin-cache`, expresión `(http.host eq "api.<DOMINIO>")`, acción *Bypass cache*. Por defecto Cloudflare no cachea JSON ni respuestas sin extensión estática, pero la regla lo garantiza y la API además envía `Cache-Control: no-store` en todas las respuestas de `/api/v1`. Comprobación: `curl -sI https://api.<DOMINIO>/api/v1/health | grep -i cf-cache-status` debe dar `BYPASS` o `DYNAMIC`, nunca `HIT`.
6. WAF: activa los *Managed Rules* gratuitos. Límite de peticiones (el plan Free permite pocas reglas; verifica los valores vigentes): una regla sobre `api.<DOMINIO>` con ruta que empiece por `/api/v1/auth/` y p. ej. 30 peticiones/10 s por IP → bloquear 1 min. La API ya limita el login (10/min) y el refresh (30/min); esto es una segunda capa. **No actives *Bot Fight Mode* en `api.`**: puede bloquear a la app móvil.
7. **Requisito bloqueante**: cuando ambos dominios funcionen (verificados en Render), descomenta `renderSubdomainPolicy: disabled` en `render.yaml` de la API. **Es un cambio de código: requiere su propio PR a `main`** (rama, PR con CI en verde y merge; con repos públicos `main` exige PR) y, después, que Render sincronice el Blueprint (automático al fusionar o *Manual Sync* en el Dashboard; el servicio no se redespliega solo, `autoDeployTrigger: off`). En la web, el mismo ajuste va en el `render.yaml` de `DentApp-FrontEnd` (otro PR) o en su Dashboard. Resultado: `*.onrender.com` responde 404 y nadie salta Cloudflare. Sin esto no se sale a producción (checklist); el secreto de origen (§5.3) es la segunda barrera. Antes de verificar el dominio propio, la propiedad **no puede activarse** (exige un dominio personalizado).

### 5.3 Cabecera secreta de origen (`X-Origen-Verificado`)
La API en producción responde **403 genérico** (`{"codigo":"ORIGEN_NO_VERIFICADO"}`) a toda petición que no traiga `X-Origen-Verificado: <ORIGEN_SECRETO>`; solo `GET /api/v1/health` está exento (el health check de Render no pasa por Cloudflare y solo responde `ok`). Así, aunque alguien conozca la URL `*.onrender.com`, no puede falsear `X-Forwarded-For` para saltarse el límite de peticiones ni la auditoría.
1. Genera el secreto (`openssl rand -base64 32`), guárdalo en el gestor y ponlo en Render como `ORIGEN_SECRETO`.
2. Cloudflare → *Rules → Transform Rules → Modify Request Header → Create rule*: nombre `origen-verificado-api`, condición `(http.host eq "api.<DOMINIO>")`, acción *Set static*: cabecera `X-Origen-Verificado` con el mismo valor. Cloudflare sobrescribe la cabecera si el cliente la manda.
3. Despliega y comprueba: `curl -s -o /dev/null -w '%{http_code}' https://api.<DOMINIO>/api/v1/agenda/citas` → **401** (llegó a la app vía Cloudflare); `curl -s -o /dev/null -w '%{http_code}' https://dentapp-api.onrender.com/api/v1/agenda/citas` → **404** (con `renderSubdomainPolicy: disabled`) o, si aún no lo desactivas, **403**.
La web (`app.<DOMINIO>`) no necesita la regla: sirve archivos estáticos.

### 5.1 Cookie del refresh y *same-site*
La API fija `dentapp_rt` con `HttpOnly; Secure; SameSite=Strict; Path` propio y **sin atributo `Domain`** (cookie solo del host `api.<DOMINIO>`). La web (`app.<DOMINIO>`) y la API (`api.<DOMINIO>`) comparten sitio registrable, por lo que el navegador la envía en las llamadas `withCredentials`. La defensa CSRF adicional es `Origin` ∈ `CORS_ORIGINS`. No requiere cambios de código.

### 5.2 `TRUST_PROXY` detrás de Cloudflare + Render
`req.ip` alimenta el límite de peticiones y la bitácora. Express cuenta saltos **desde la derecha** de `X-Forwarded-For` (cada proxy añade la IP de quien le habló): con `TRUST_PROXY=N` se confía en la conexión directa más los N-1 últimos elementos, y `req.ip` es el siguiente. Cadena esperada: cliente → Cloudflare (el tuyo) → Render. Si el balanceador de Render recibe `X-Forwarded-For: <cliente>, <IP de Cloudflare>`, el valor correcto es **2**; si Render añade además un salto propio antes de la app, sería **3**. Esa pieza interna de Render no se puede confirmar sin el entorno real, por eso el valor inicial es `2` y **la verificación es obligatoria** (equivocarse hacia abajo muestra una IP de Cloudflare: el límite se comparte entre usuarios pero no se puede falsificar; hacia arriba, el cliente podría falsear su IP).

*Verificado localmente* (contenedor de producción con `TRUST_PROXY=2`, petición con `X-Forwarded-For: 6.6.6.6, 203.0.113.7, 198.41.200.1`): la bitácora guardó `203.0.113.7` (descarta el elemento falsificado de la izquierda y los dos saltos de confianza de la derecha).

Verificación en producción (antes de dar acceso a nadie; no necesita usuarios, el login con un correo inexistente audita la IP):
1. Desde tu Mac: `curl -s https://ifconfig.me` (tu IP pública) y luego
   `curl -s -X POST https://api.<DOMINIO>/api/v1/auth/login -H 'Content-Type: application/json' -d '{"correo":"prueba-ip@ejemplo.gt","password":"Xx-12345678-abc","cliente":"WEB","dispositivoId":"3f1c2b1e-8f3a-4c2e-9d44-2b7a1f0e5a11"}'` (responde 401).
2. En el SQL Editor de Neon: `SELECT ip, "creadoEn" FROM auditoria WHERE accion = 'LOGIN_FALLIDO' ORDER BY "creadoEn" DESC LIMIT 1;`
3. Debe salir **tu IP**. Si sale una de Cloudflare (104.x, 172.64–71.x, 162.158.x, 141.101.x…) → sube `TRUST_PROXY` en 1 en Render y repite.
4. Prueba de falsificación: repite el `curl` con `-H 'X-Forwarded-For: 6.6.6.6'`. La IP guardada **no** puede ser `6.6.6.6`; si lo es, baja `TRUST_PROXY` en 1.
5. **Ruta directa**: `curl -s -o /dev/null -w '%{http_code}' -X POST https://dentapp-api.onrender.com/api/v1/auth/login -H 'X-Forwarded-For: 6.6.6.6'` debe dar **404** (subdominio desactivado) o **403** (`ORIGEN_NO_VERIFICADO`); nunca 401/400. Si llega a la app, no se sale a producción.
6. Anota el valor final en este documento y en `render.yaml`.

## 6. Primer usuario (`init:doctor`)
No hay endpoint público. Con el servicio ya desplegado, en Render → `dentapp-api` → **Shell**:
```bash
node dist/cli/crear-doctor-inicial.js --clinica "Nombre de la clínica" --nombre "Dr. Nombre" --correo correo@clinica.gt --colegiado 1234
```
Imprime la contraseña temporal **una sola vez**: cópiala al instante y entrégala por un canal seguro (vigente `PASSWORD_TEMPORAL_HORAS`=72 h). En su primer ingreso el doctor configura MFA y cambia la contraseña. Emergencias (cuenta bloqueada o contraseña temporal vencida): `node dist/cli/desbloquear-usuario.js --correo ... [--reasignar-password]`; ver `docs/runbook-agenda.md` y `README.md`.

## 7. Restauración y rollback
- **Código** (un despliegue malo): Render → `dentapp-api` → *Events/Deploys* → *Rollback* a un despliegue anterior. Revierte solo el código, no la base.
- **Rollback de migraciones aplicadas**: solo cuatro migraciones tienen `prisma/rollback/*.down.sql` (`perfil_archivos`, `historia_clinica`, `plan_cuenta`, `portal`; ver `docs/runbook-lanzamiento.md`). Para **todas las demás** el rollback es **restaurar** el respaldo o el PITR de Neon (a una rama nueva primero); no se escriben scripts de reversa.
- **Migración fallida**: el workflow se detiene antes de llamar al deploy hook, no se despliega nada nuevo (§3.4); corrige y vuelve a desplegar. Las migraciones son aditivas y no se editan una vez aplicadas. Un rollback manual de la agenda está en `docs/runbook-agenda.md` §2 (destruye datos: solo con respaldo).
- **Antes de una migración riesgosa**: ensáyala en la rama `dev` de Neon y crea una rama de Neon o un `pg_dump` de `production`. Patrón expandir/contraer: nunca borrar columnas en la misma versión que deja de usarlas.
- **Restaurar datos** (borrado o corrupción): Neon → *Restore* al instante anterior al problema (primero a una rama nueva para verificar). Luego, **obligatorio** (`docs/runbook-agenda.md` §1): `node dist/cli/nueva-epoca-sync.js --todas` desde la Shell de Render, porque el cursor de sincronización de los móviles quedó adelantado. Comprueba `GET /api/v1/sync/cambios` con un cursor viejo → 409.
- Si se cambia la rama de producción a otra (por la restauración), actualiza `DATABASE_URL` en Render y los secretos `DATABASE_URL_MIGRACIONES` y `DATABASE_URL_RESPALDO` en GitHub.

## 8. CI y despliegue
- API, `ci.yml` (disparadores: `push` solo a `main` y `pull_request`): lint, pruebas, build, `npm audit`, e2e (PostgreSQL de servicio) y, en el job `docker`, construye la imagen de producción, comprueba que no corre como root, ejecuta `prisma migrate deploy` **con la imagen**, la arranca en modo producción y verifica `/health`, HSTS y el 403 sin la cabecera de origen.
- `migrar-y-desplegar.yml`: migración + deploy hook tras CI verde en `main` y con tu aprobación (§3.4). También admite ejecución manual (*Run workflow*) para el primer despliegue o para reintentar.
- `respaldo.yml`: respaldo diario cifrado con age y subido a un bucket privado de R2 (§1.5); inactivo hasta `RESPALDO_ACTIVO=true`.
- Supply chain: las *actions* de los workflows están fijadas por SHA de commit y la imagen base por versión **y digest** (`Dockerfile`); Dependabot (`github-actions` y `docker`) propone las actualizaciones: revisa sus PR, no los mergees a ciegas.
- Web: `ci.yml` (lint, pruebas, build, audit y comprobación de `build:render`); Render despliega el Static Site con `autoDeployTrigger: checksPass`.

## 9. Costos aproximados (USD/mes; **estimaciones, verifica en las páginas de precios**)
| Servicio | Plan | Aproximado |
|---|---|---|
| Render API | Starter (0.5 CPU / 512 MB) | ~7 |
| Render web | Static Site | 0 (dentro del ancho de banda incluido) |
| Neon | Launch, pago por uso (cómputo siempre encendido pequeño + almacenamiento a $0.35/GB-mes) | ~5–20 según cómputo |
| Cloudflare | Free | 0 |
| Dominio | anual | ~1–2 (≈12–25 al año) |
| **Total** | | **~15–30** |
Neon Free ($0, 6 h de historial, *scale to zero* obligatorio) no se recomienda para producción con datos de salud.

## 10. Lo que NO se ha verificado (riesgos)
- Ningún despliegue real: Neon/Render/Cloudflare/GitHub Environments no se han tocado. La compatibilidad con el *pooler* de Neon, el rol `dentapp_app`, `TRUST_PROXY`, el deploy hook y la regla de Cloudflare deben comprobarse en una rama `dev` / primer despliegue (checklist).
- Localmente se verificó (contenedor PostgreSQL 16 desechable, propietario sin superusuario pero con `CREATEROLE`, como el de Neon): `migrate deploy` con la imagen (con las 5 migraciones que había entonces; hoy son 13), `btree_gist` 1.7 y `pg_trgm` 1.6 sin superusuario, 2 exclusion constraints, rol `dentapp_app` sin DDL y sin `DELETE` en `auditoria`, y arranque de la API de producción con ese rol. No equivale a probar contra Neon.
- El workflow de respaldos (age, `pg_restore --list`, subida a R2) y el de migraciones no se han ejecutado en GitHub; pruébalos con *Run workflow* antes de confiar en ellos.
- **Arranque sin tablas** (`docs/runbook-kevin.md` P-12): verificado en local con una base vacía y `TAREAS_WORKER_ACTIVO=true`; el proceso sigue vivo y `/health` responde 200 mientras el worker registra `ERROR [TareasWorker] tick: PrismaClientKnownRequestError` en cada ciclo (cada `TAREAS_INTERVALO_MS`, 5 min por defecto). Es esperable hasta aplicar las migraciones (§3, punto 6); no tumba la API.
- Las reglas de límite de Cloudflare Free cambian: valida el cupo de reglas y el período mínimo en el panel. Precios: estimaciones.
- RPO 24 h / RTO 4 h son propuestas: confirmarlas y medir el RTO con una restauración real.

## 11. Checklist de salida a producción
- [ ] Dominio decidido y comprado; `<DOMINIO>` sustituido en `DentApp-FrontEnd/render.yaml`.
- [ ] MFA activado en GitHub, Neon, Render y Cloudflare; accesos mínimos.
- [ ] GitHub: environments `production` (revisores requeridos) y `respaldos`, ambos **restringidos a la rama `main`**, con sus secretos y variables (§2.1). Los repositorios son **públicos** (decisión de Kevin, 2026-12-27): no hay secretos ni datos de pacientes en el repo, los *logs* de Actions son públicos (ningún paso imprime datos), el respaldo no usa artefactos de Actions y `main` exige PR con CI requerido.
- [ ] Decisiones aceptadas por Kevin: respaldos cifrados en un bucket privado de R2 (no en GitHub), terceros que procesan datos de salud (Neon, Render, Cloudflare), repos públicos, RPO/RTO.
- [ ] Neon: proyecto PG 16 en us-east-2 (Ohio), ramas `production`/`dev`, ventana de restauración 7 días, *scale to zero* desactivado en producción.
- [ ] Roles: `dentapp_app` y `dentapp_respaldo` creados con SQL y `DEFAULT PRIVILEGES` antes de la primera migración; `REVOKE` sobre `auditoria` y `_prisma_migrations` y consulta de comprobación sin permisos de más (§1.3).
- [ ] Secretos generados y guardados (copia de `MFA_ENCRYPTION_KEY` y de la clave privada de respaldos fuera de Render/GitHub); ninguno en git; el rol propietario **no** está en Render.
- [ ] Render API creada con el Blueprint (`autoDeployTrigger: off`); deploy hook guardado; primer *Run workflow* de *Migrar y desplegar* en verde; `/api/v1/health` responde `ok`.
- [ ] Extensiones `btree_gist` y `pg_trgm` presentes (consulta de §1.4).
- [ ] Render web desplegada; `config.json` apunta a `https://api.<DOMINIO>/api/v1`.
- [ ] Cloudflare: DNS, proxy naranja, SSL Full (strict), HTTPS forzado, regla de límite, caché *bypass* en `api.`, regla `origen-verificado-api` (§5.3).
- [ ] **BLOQUEANTE**: `renderSubdomainPolicy: disabled` en API y web (cambio de código con su PR, §5 punto 7); `*.onrender.com` responde 404 y la ruta directa a la API nunca llega a la app (§5.2 punto 5).
- [ ] `TRUST_PROXY` verificado con la prueba de IP y la de falsificación (§5.2).
- [ ] Cookie `dentapp_rt` con `Secure; HttpOnly; SameSite=Strict` y login + refresh funcionando entre `app.` y `api.`.
- [ ] Cabeceras: `curl -sI https://app.<DOMINIO>` (CSP, HSTS) y `curl -s -D - -o /dev/null https://api.<DOMINIO>/api/v1/health`.
- [ ] `init:doctor` ejecutado; MFA y cambio de contraseña del primer doctor completados.
- [ ] Respaldos: bucket privado de R2 con *bucket lock*, secretos `R2_RESPALDO_*` y `RESPALDO_ACTIVO=true` cargados; primer *Run workflow* de `respaldo.yml` en verde, descifrado (y `AGE_PUBLIC_KEY` verificada contra la clave privada) y restauración de prueba en una rama efímera hechos (RTO medido ≤ 4 h); alerta por correo activa.
- [ ] Protección de la rama `main` (checks `build` y `docker` obligatorios).
- [ ] Calendario de rotación de secretos anotado (§2.2).
- [ ] Aprobación explícita de Kevin para el despliegue.
