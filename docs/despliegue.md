# Despliegue a producción — Neon + Render + Cloudflare

Decidido por Kevin el 2026-12-17. Esta guía es paso a paso para él. **Nada de esto está desplegado todavía**: el repo solo contiene el código y la configuración (`Dockerfile`, `render.yaml`, CI).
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
 (web Angular)                  │ pooled (runtime) / direct (migraciones)
                                ▼
                         Neon PostgreSQL 16 (AWS us-east-1)
```

## 0. Decisiones que debe tomar Kevin antes de empezar
1. **Dominio** (`<DOMINIO>`) y dónde comprarlo. Debe ser un dominio propio: la web (`app.`) y la API (`api.`) tienen que ser *same-site* para que la cookie del refresh (`SameSite=Strict`) viaje. **No sirve probar la autenticación con las URL `*.onrender.com`**: `onrender.com` está en la Public Suffix List, así que cada servicio sería un sitio distinto y el navegador no enviaría la cookie.
2. Plan de Neon (recomendado: **Launch**, ventana de restauración de 7 días; el plan Free solo guarda 6 horas, insuficiente para datos de salud).
3. Plan de Render para la API: **Starter** como mínimo (el `preDeployCommand` de las migraciones y la Shell exigen plan de pago, y el plan gratuito se duerme).
4. Quién guarda las copias de los secretos (gestor de contraseñas) y quién tiene acceso a Neon/Render/Cloudflare (activar MFA en las tres cuentas).

## 1. Neon (PostgreSQL)
### 1.1 Proyecto
1. Cuenta en neon.com (MFA activado) → *New project*: nombre `dentapp`, **Postgres 16** (igual que CI y local), región **AWS US East 1 (N. Virginia)**: la más cercana a Guatemala que coincide con la región `virginia` de Render. Si no está disponible, `us-east-2` + región `ohio` en Render (ambas deben coincidir; la región de Render no se puede cambiar después).
2. Ramas (*branches*): `production` (rama por defecto) y `dev` (creada desde producción cuando haya datos, o vacía). Cada rama tiene su propia cadena de conexión; **la API de producción solo usa las de `production`**. `dev` sirve para ensayar migraciones antes de tocar producción.
3. Ajustes → *Restore window* (historial para PITR): **7 días** (Launch). Es el tiempo hacia atrás al que se puede restaurar.
4. Plan Launch: deja desactivado el *scale to zero* de la rama `production` (Ajustes del *compute*), para evitar el arranque en frío de la base en la primera petición del día.

### 1.2 Cadenas de conexión (dos, no una)
En *Connect* de la rama `production` obtén las dos:
- **Directa** (host `ep-xxxx.<region>.aws.neon.tech`): para migraciones, `pg_dump`/`pg_restore` y los comandos CLI de largo aliento. → variable `DATABASE_URL_DIRECT`.
- **Pooled** (host `ep-xxxx-pooler.<region>.aws.neon.tech`, PgBouncer en modo transacción): para la API en ejecución. → variable `DATABASE_URL`.
Ambas con `?sslmode=require`. Compatibilidad con la API (revisada en el código): usa solo `SET LOCAL` y `pg_advisory_xact_lock` dentro de transacciones y sentencias preparadas del protocolo, que el *pooler* de Neon admite; **no** hay `SET` de sesión ni bloqueos asesores de sesión. *No verificado contra un Neon real* (ver §10).

### 1.3 Roles: mínimo privilegio (app) vs migraciones
- **Migraciones**: el rol propietario por defecto que crea Neon (`neondb_owner`, o el que elijas al crear el proyecto). Es dueño de las tablas y puede crear extensiones. Solo se usa en `DATABASE_URL_DIRECT`.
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
```
  (Con tablas ya existentes y un rol nuevo, otorga lo mismo con `GRANT ... ON ALL TABLES IN SCHEMA public`.) La cadena pooled de `DATABASE_URL` usa este rol `dentapp_app`; la directa de `DATABASE_URL_DIRECT`, el propietario.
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

### 1.5 Respaldos
- **PITR de Neon**: restauración a cualquier instante dentro de la ventana (7 días en Launch). Se hace desde *Branches → Restore* (a una rama nueva para inspeccionar, o sobre la rama existente). Probar la restauración en `dev` antes de necesitarla.
- **Copia lógica independiente** (recomendado, no depende de Neon): `pg_dump` semanal con la cadena **directa**, guardado cifrado fuera de Neon y de Render:
```bash
pg_dump -Fc "$DATABASE_URL_DIRECT" -f dentapp-$(date +%F).dump     # el cliente debe ser PostgreSQL ≥ 16
```
  Retención sugerida: 4 semanales + 12 mensuales (ajustar con la política de la clínica). Probar restaurar un volcado en una rama `dev` una vez al trimestre.
- Los secretos (`MFA_ENCRYPTION_KEY` sobre todo) **no** están en la base: guárdalos aparte; sin ella los MFA de todos los usuarios quedan inservibles.

## 2. Secretos y variables de entorno
Genera cada secreto en tu Mac y guárdalo en el gestor de contraseñas **antes** de pegarlo en Render:
```bash
openssl rand -base64 32    # una vez por: JWT_SECRET, MFA_ENCRYPTION_KEY, SYNC_TOKEN_SECRET (valores distintos)
```
| Variable (API) | Valor en producción | Dónde |
|---|---|---|
| `NODE_ENV` | `production` | `render.yaml` |
| `DATABASE_URL` | cadena **pooled** de Neon, rol `dentapp_app` | Dashboard (`sync: false`) |
| `DATABASE_URL_DIRECT` | cadena **directa**, rol propietario (solo migraciones) | Dashboard (`sync: false`) |
| `CORS_ORIGINS` | `https://app.<DOMINIO>` (un origen, sin `/` final) | Dashboard (`sync: false`) |
| `CORS_METHODS` / `CORS_HEADERS` | los de `.env.example` | `render.yaml` |
| `COOKIE_SECURE` | `true` (la API rechaza arrancar en producción con otro valor) | `render.yaml` |
| `TRUST_PROXY` | `2` de inicio; **verificar** (§5.2) | `render.yaml` |
| `JWT_SECRET`, `MFA_ENCRYPTION_KEY`, `SYNC_TOKEN_SECRET` | secretos propios | Dashboard (`sync: false`) |
| `JWT_PORTAL_SECRET` (portal de pacientes) | secreto propio (`openssl rand -base64 32`), distinto de `JWT_SECRET` | Dashboard (`sync: false`), **al fusionar el portal a `main`** |
| Archivos en Cloudflare R2 (`R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`; **nombres provisionales**, confirmar con el módulo de archivos) | token de R2 con permiso solo sobre el bucket de DentApp; bucket privado | Dashboard (`sync: false`), al fusionar archivos |
| Integración Google (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI=https://api.<DOMINIO>/api/v1/agenda/google/callback`, `GOOGLE_RETORNO_WEB=https://app.<DOMINIO>/administracion/agenda/google`, `GOOGLE_TOKEN_KEY`, `GOOGLE_TOKEN_KEY_VERSION`, `GOOGLE_WORKER_*`) | según `.env.example` de esa rama; sin `GOOGLE_CLIENT_ID` la función queda desactivada | Dashboard (`sync: false`), al fusionar la integración |
| Resto (`THROTTLE_*`, `LOGIN_*`, `PAGO_MONTO_MAXIMO`…) | valores por defecto de `env.validation.ts` | — |

Las tres últimas filas **no están en `render.yaml`** a propósito (variables que aún no existen en `main`; una `sync: false` sin valor podría bloquear el Blueprint): se añaden al `render.yaml` y al Dashboard en el mismo PR que las introduce, siguiendo la regla de `CLAUDE.md` (`.env.example` + `env.validation.ts`).

Reglas: ningún secreto en git, en el CI ni en `render.yaml`. Rotar `JWT_SECRET` cierra todas las sesiones; rotar `SYNC_TOKEN_SECRET` solo invalida tokens de página en vuelo; **no rotar `MFA_ENCRYPTION_KEY`** sin un plan (invalida todos los MFA).

## 3. Render — API (Blueprint)
1. Cuenta en render.com (MFA) → conecta GitHub (solo los repos de DentApp).
2. *New → Blueprint* → repo `DentApp-BackEnd`, rama `main` (el `render.yaml` ya está en `main` tras el merge del PR). Render pedirá los valores `sync: false` (§2).
3. El servicio `dentapp-api` (Docker, región `virginia`, plan `starter`) se crea. Render:
   - construye con el `Dockerfile` (Node 22, usuario no root);
   - antes de cada despliegue ejecuta `DATABASE_URL="$DATABASE_URL_DIRECT" npx prisma migrate deploy` (solo aplica migraciones pendientes; **nunca `migrate reset`**). Si la migración falla, el despliegue se cancela y la versión anterior sigue sirviendo;
   - espera `GET /api/v1/health` (consulta la base) antes de enrutar tráfico.
4. **Despliegue automático tras CI verde** (`autoDeployTrigger: checksPass`): Render solo despliega un commit de `main` cuando sus *checks* de GitHub (workflow `CI`) pasaron. Complementa con protección de rama en GitHub: exigir el check `build` y `docker` antes de mergear a `main`.
5. El primer despliegue aplica todas las migraciones sobre la base vacía (ver §1.3 para los permisos; después ejecuta el `REVOKE` de `auditoria`).

## 4. Render — Web (Static Site)
Se eligió **Render Static Site** y no Cloudflare Pages: mismo proveedor y mismo flujo (`render.yaml`, auto-deploy con CI verde) que la API, cabeceras y reescritura SPA declarativas en el Blueprint y sin un tercer panel que operar; Cloudflare ya actúa delante como proxy/WAF. Pages sería equivalente (`_headers` + `_redirects`) y es la alternativa si Render limitara las cabeceras.
1. Edita `DentApp-FrontEnd/render.yaml`: sustituye `<DOMINIO>` (en `API_URL` y en `connect-src` de la CSP).
2. *New → Blueprint* → repo `DentApp-FrontEnd`. El build corre `npm ci && npm run build:render`: `ng build` y después `scripts/generar-config.mjs`, que escribe `config.json` con `API_URL` (falla si no es `https`). Un mismo build sirve para cualquier entorno; solo cambia `API_URL`.
3. La reescritura `/* → /index.html` da el *fallback* de la SPA; las cabeceras (CSP estricta `script-src 'self'` con `connect-src` solo al API, HSTS, nosniff, Referrer-Policy, Permissions-Policy, `no-store` en `index.html` y `config.json`) están en el mismo archivo.

## 5. Cloudflare
1. Compra o transfiere el dominio y agrégalo a Cloudflare (plan Free); cambia los *nameservers* en el registrador.
2. **Orden importante** (verificación del certificado de Render): en Render, *Settings → Custom Domains* de cada servicio: `api.<DOMINIO>` en `dentapp-api` y `app.<DOMINIO>` en `dentapp-web`. En Cloudflare → DNS crea dos `CNAME` (`api` → `dentapp-api.onrender.com`, `app` → `dentapp-web.onrender.com`) **primero en "Solo DNS" (nube gris)**; cuando Render marque cada dominio como verificado y con certificado, activa el **proxy (nube naranja)**.
3. SSL/TLS: modo **Full (strict)** (Render presenta un certificado válido), *Always Use HTTPS* activado, *Minimum TLS version* 1.2, *Automatic HTTPS Rewrites* activado. HSTS lo envían ya la API y la web.
4. Desactiva en la web lo que reescribe HTML (*Rocket Loader*, *Auto Minify*, *Email Obfuscation*): romperían la CSP.
5. **No cachear la API** (Cloudflare → Caching → *Cache Rules* → *Create rule*): nombre `api-sin-cache`, expresión `(http.host eq "api.<DOMINIO>")`, acción *Bypass cache*. Por defecto Cloudflare no cachea JSON ni respuestas sin extensión estática, pero la regla lo garantiza y la API además envía `Cache-Control: no-store` en `/auth/*` y en las contraseñas temporales. Comprobación: `curl -sI https://api.<DOMINIO>/api/v1/health | grep -i cf-cache-status` debe dar `BYPASS` o `DYNAMIC`, nunca `HIT`.
6. WAF: activa los *Managed Rules* gratuitos. Límite de peticiones (el plan Free permite pocas reglas; verifica los valores vigentes): una regla sobre `api.<DOMINIO>` con ruta que empiece por `/api/v1/auth/` y p. ej. 30 peticiones/10 s por IP → bloquear 1 min. La API ya limita el login (10/min) y el refresh (30/min); esto es una segunda capa. **No actives *Bot Fight Mode* en `api.`**: puede bloquear a la app móvil.
7. Cuando ambos dominios funcionen, en `render.yaml` de la API descomenta `renderSubdomainPolicy: disabled` (y el equivalente en el Dashboard de la web): así `*.onrender.com` responde 404 y nadie salta Cloudflare (necesario para que `TRUST_PROXY` sea fiable).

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
5. Anota el valor final en este documento y en `render.yaml`.

## 6. Primer usuario (`init:doctor`)
No hay endpoint público. Con el servicio ya desplegado, en Render → `dentapp-api` → **Shell**:
```bash
node dist/cli/crear-doctor-inicial.js --clinica "Nombre de la clínica" --nombre "Dr. Nombre" --correo correo@clinica.gt --colegiado 1234
```
Imprime la contraseña temporal **una sola vez**: cópiala al instante y entrégala por un canal seguro (vigente `PASSWORD_TEMPORAL_HORAS`=72 h). En su primer ingreso el doctor configura MFA y cambia la contraseña. Emergencias (cuenta bloqueada o contraseña temporal vencida): `node dist/cli/desbloquear-usuario.js --correo ... [--reasignar-password]`; ver `docs/runbook-agenda.md` y `README.md`.

## 7. Restauración y rollback
- **Código** (un despliegue malo): Render → `dentapp-api` → *Events/Deploys* → *Rollback* a un despliegue anterior. Revierte solo el código, no la base.
- **Migración fallida**: no se despliega nada nuevo (§3.3); corrige y vuelve a desplegar. Las migraciones son aditivas y no se editan una vez aplicadas. Un rollback manual de la agenda está en `docs/runbook-agenda.md` §2 (destruye datos: solo con respaldo).
- **Antes de una migración riesgosa**: ensáyala en la rama `dev` de Neon y crea una rama de Neon o un `pg_dump` de `production`. Patrón expandir/contraer: nunca borrar columnas en la misma versión que deja de usarlas.
- **Restaurar datos** (borrado o corrupción): Neon → *Restore* al instante anterior al problema (primero a una rama nueva para verificar). Luego, **obligatorio** (`docs/runbook-agenda.md` §1): `node dist/cli/nueva-epoca-sync.js --todas` desde la Shell de Render, porque el cursor de sincronización de los móviles quedó adelantado. Comprueba `GET /api/v1/sync/cambios` con un cursor viejo → 409.
- Si se cambia la rama de producción a otra (por la restauración), actualiza las dos cadenas de conexión en Render.

## 8. CI y despliegue
- API: `.github/workflows/ci.yml` corre lint, pruebas, build, `npm audit`, e2e (PostgreSQL de servicio) y, en el job `docker`, **construye la imagen** de producción y arranca un contenedor para comprobar que el proceso inicia como usuario no root. El push a `main` solo despliega si ese CI está en verde (`checksPass`).
- Web: `ci.yml` (lint, pruebas, build, audit y comprobación de `build:render`).
- Dependabot ya está activo; revisa sus PR antes de mergear (imagen base `node:22.24.0-bookworm-slim` fijada por versión: súbela deliberadamente).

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
- Ningún despliegue real: Neon/Render/Cloudflare no se han tocado. La compatibilidad con el *pooler* de Neon, los permisos del rol `dentapp_app` y `TRUST_PROXY` deben comprobarse en una rama `dev` / primer despliegue (checklist).
- Localmente se verificó (contenedor PostgreSQL 16 desechable, propietario sin superusuario pero con `CREATEROLE`, como el rol por defecto de Neon): el comando exacto del `preDeployCommand` con la imagen (`migrate deploy`, 5 migraciones), creación de `btree_gist` 1.7 y `pg_trgm` 1.6 sin superusuario, 2 exclusion constraints, `pg_trgm` operativo, rol `dentapp_app` sin DDL (`CREATE TABLE` denegado) y sin `DELETE` en `auditoria`, y arranque de la API de producción con ese rol (`/api/v1/health` = ok, cabeceras HSTS/CSP). No equivale a probar contra Neon.
- La imagen conserva las `devDependencies` (≈600 MB de `node_modules`) porque la CLI de Prisma debe estar en el runtime para `migrate deploy`; optimizable moviendo `prisma` a `dependencies`.
- Las reglas de límite de Cloudflare Free cambian: valida el cupo de reglas y el período mínimo en el panel.

## 11. Checklist de salida a producción
- [ ] Dominio decidido y comprado; `<DOMINIO>` sustituido en `DentApp-FrontEnd/render.yaml`.
- [ ] MFA activado en GitHub, Neon, Render y Cloudflare; accesos mínimos.
- [ ] Neon: proyecto PG 16 en us-east-1, ramas `production`/`dev`, ventana de restauración 7 días, *scale to zero* desactivado en producción.
- [ ] Roles: `dentapp_app` creado con SQL y `DEFAULT PRIVILEGES` antes de la primera migración; `REVOKE` sobre `auditoria` tras ella.
- [ ] Secretos generados y guardados (copia de `MFA_ENCRYPTION_KEY` fuera de Render); ninguno en git.
- [ ] Render API creada con el Blueprint; primer despliegue y migraciones en verde; `/api/v1/health` responde `ok`.
- [ ] Extensiones `btree_gist` y `pg_trgm` presentes (consulta de §1.4).
- [ ] Render web desplegada; `config.json` apunta a `https://api.<DOMINIO>/api/v1`.
- [ ] Cloudflare: DNS, proxy naranja, SSL Full (strict), HTTPS forzado, regla de límite, caché *bypass* en `api.`.
- [ ] `renderSubdomainPolicy: disabled` en API y web; `*.onrender.com` responde 404.
- [ ] `TRUST_PROXY` verificado con login real y prueba de `X-Forwarded-For` (§5.2).
- [ ] Cookie `dentapp_rt` con `Secure; HttpOnly; SameSite=Strict` y login + refresh funcionando entre `app.` y `api.`.
- [ ] Cabeceras: `curl -sI https://app.<DOMINIO>` (CSP, HSTS) y `curl -sI https://api.<DOMINIO>/api/v1/health`.
- [ ] `init:doctor` ejecutado; MFA y cambio de contraseña del primer doctor completados.
- [ ] Respaldo: restauración de prueba en `dev` hecha; `pg_dump` programado; `nueva-epoca-sync` entendido.
- [ ] Protección de la rama `main` (CI obligatorio) y `autoDeployTrigger: checksPass` activo.
- [ ] Aprobación explícita de Kevin para el despliegue.
