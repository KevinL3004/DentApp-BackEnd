# Runbook de despliegue de DentApp — guía para Kevin

Esta guía es para que **tú** lleves DentApp a producción, paso a paso, sin ayuda de agentes. Está en el orden en que se ejecuta: no saltes pasos. Cada paso dice **qué hacer**, **dónde**, **qué valor poner**, **cómo comprobar** que quedó bien y **qué hacer si falla**.

Quién hace qué: **nadie más despliega ni toca los paneles de Neon, Render, Cloudflare, GitHub o Google Play**. Este documento solo se prepara y se revisa en el repositorio.

Estado al escribirlo (2026-12-26): **nada está desplegado**. Los nombres de menús de los paneles cambian con frecuencia; si no encuentras un botón, busca por el nombre en negrita del paso. Lo que dice «esperado» se dedujo del código y de la documentación de cada proveedor, pero **no se probó contra los servicios reales** (ver «Qué se verificó» al final).

Documentos relacionados (más detalle técnico): `docs/despliegue.md` (diseño, roles, rotación de secretos, respaldos), `docs/runbook-lanzamiento.md` (migraciones del lanzamiento y su rollback), `docs/runbook-agenda.md` (restaurar y época de sincronización, Google). Del móvil: `DentApp-Mobil/docs/play-store.md`.

Reglas de oro:
- **Nunca pegues un secreto** (contraseñas, claves, cadenas de conexión) en un chat, correo, issue ni archivo del repositorio. Solo en tu gestor de contraseñas y en el campo del panel donde se usa.
- **Nunca ejecutes `prisma migrate reset`** ni `migrate dev` contra producción. Solo `migrate deploy` (lo hace el workflow).
- Activa **verificación en dos pasos (MFA)** en GitHub, Neon, Render, Cloudflare y Google Play **antes** de crear nada.
- `<DOMINIO>` = tu dominio (ejemplo: `miclinica.gt`). En todo el documento, sustitúyelo por el real.

---

## 0. Qué debes tener antes de empezar

### 0.1 Decisiones
- [ ] **Dominio propio** comprado (p. ej. en Namecheap, GoDaddy o el registrador `.gt` que prefieras). Es obligatorio: la web (`app.<DOMINIO>`) y la API (`api.<DOMINIO>`) deben ser del mismo sitio para que la cookie de sesión funcione. No sirve probar con las direcciones `*.onrender.com`.
- [ ] **Planes de pago**: Render *Starter* para la API (≈ USD 7/mes; el gratuito se duerme y no tiene Shell), Neon *Launch* (pago por uso; el plan gratis guarda poco historial para datos de salud). Cloudflare *Free*. Verifica los precios vigentes en sus páginas.
- [x] **Repositorios: PÚBLICOS** (decisión de Kevin, 2026-12-27; ver §0.5). El runbook sigue ese camino.
- [ ] Qué clínica será la primera (nombre, y los datos del primer doctor: nombre, correo, número de colegiado).

### 0.2 Cuentas (todas con MFA)
- [ ] GitHub (`KevinL3004`, repos `DentApp-BackEnd`, `DentApp-FrontEnd`, `DentApp-Mobil`). **Nombre del repo móvil: `DentApp-Mobil`** en toda esta documentación; solo la carpeta local de tu Mac se llama `DentApp-Mobile` (es el mismo proyecto).
- [ ] Neon (neon.com), Render (render.com), Cloudflare (cloudflare.com): crea cada cuenta con tu correo y conecta Render a GitHub dando acceso **solo** a los repos de DentApp.
- [ ] Google Play Console (play.google.com/console): pago único de **USD 25**. Elige cuenta **personal** u **organización** (ver §13).
- [ ] Un **gestor de contraseñas** (1Password, Bitwarden, etc.) con una entrada por secreto (§1). Es el único lugar donde viven los secretos.
- [ ] Una tarjeta para Render, Neon, Cloudflare (R2 pide tarjeta aunque el uso entre en el plan gratis) y Google.
- [ ] Un correo de soporte para la ficha de Play y para la clínica (p. ej. `soporte@<DOMINIO>`).

### 0.3 Tu Mac
- [ ] Terminal con `openssl` (viene con macOS), `curl`, `git`, `gh` (ya autenticado) y `keytool` (viene con Java/JDK 17; si falta: `brew install --cask temurin@17` o el instalador de Adoptium; en este Mac `brew` puede no tener paquetes precompilados: descarga el instalador).
- [ ] `age` para los respaldos (§12). Si `brew install age` no funciona en tu macOS, descarga el binario de github.com/FiloSottile/age/releases.
- [ ] `psql` es **opcional** (todo se puede hacer desde el *SQL Editor* de Neon).

### 0.4 Contenido y materiales para Android / Play
- [ ] **Texto de la política de privacidad** y **texto de los términos de uso** (los redacta tú o un abogado; tratan datos de salud, DPI y comprobantes de pago). Deben decir como mínimo: qué datos se recogen, para qué, dónde se guardan, con quién se comparten, cuánto tiempo se conservan, cómo pedir acceso/corrección/borrado y un contacto. **Hoy la web no tiene páginas para estos textos** (ver «Pendientes para el equipo» §P-5): Play exige una **URL pública** de la política; hasta que el equipo agregue la página, puedes publicarla en cualquier página web pública (no un PDF) y usar esa URL.
- [ ] **Ícono** 512×512 PNG (el de la app es provisional) y **gráfico de funciones** 1024×500.
- [ ] **Capturas** de teléfono (2 a 8, PNG/JPG) con **datos ficticios**, nunca de pacientes reales.
- [ ] **Descripción corta** (máx. 80 caracteres) y **descripción completa** (hay un borrador en `DentApp-Mobil/docs/play-store.md` §5).
- [ ] **Un teléfono Android real de 64 bits** (con huella o PIN) para la prueba de humo del `.aab` (§13.5) y la prueba interna.
- [ ] Si tu cuenta de Play es **personal** (creada después del 13/11/2023): **12 personas** con cuenta Google para la prueba cerrada de **14 días seguidos**. Verifica el requisito vigente en Play Console antes de empezar.

### 0.5 Decisión de Kevin (2026-12-27): los tres repositorios quedan **PÚBLICOS**

Hecho comprobado con `gh` (solo lectura, 2026-12-26): `DentApp-BackEnd`, `DentApp-FrontEnd` y `DentApp-Mobil` son **públicos**. Lo que dice la documentación oficial de GitHub (repositorio `github/docs`, páginas *Deployments and environments* y *Managing environments*): (1) «If you are on a GitHub Free, Pro, or Team plan, required reviewers are only available for public repositories» (los **revisores obligatorios** de `production` solo existen en repos públicos con Free/Pro/Team; en privados exigen Enterprise); (2) con el plan **Free**, al convertir un repo a privado, «any configured protection rules or environment secrets will be ignored, and you will not be able to configure any environments» (**en Free + privado los secretos de los environments `production`, `respaldos` y `release` se ignoran**: los workflows no los verían); con Pro/Team sí hay environments y secretos de environment en privados, pero **sin revisores**; (3) la **protección de rama** de `main` en un repo privado exige GitHub Pro/Team. Comprueba qué plan tienes en GitHub → Settings → Billing and plans. Ninguna opción es «la buena»: cada una cambia una protección por otra.

| | (a) Repos privados (referencia) | **(b) Repos públicos — ELEGIDA** |
|---|---|---|
| Puerta de aprobación de producción (revisores en `production`) | **Se pierde** (solo existen en repos públicos con Free/Pro/Team) | Funciona |
| Protección de rama `main` | Solo con GitHub Pro | Gratis |
| Código y *logs* de Actions | Solo los ves tú | **Cualquiera los lee** (el código nunca lleva secretos; GitHub oculta los secretos en los logs, pero hay que cuidar que ningún paso imprima datos) |
| Qué compensa | Ver abajo | Revisores + protección de `main` (§2) |

**Referencia — solo si algún día pasas a privados (no es el camino de este runbook)**: la compensación es obligatoria. Con plan **Free** además no hay environments (sus secretos se ignoran): `DATABASE_URL_MIGRACIONES`, `RENDER_DEPLOY_HOOK_API`, `DATABASE_URL_RESPALDO`, `R2_RESPALDO_*` y `ANDROID_*` tendrían que ser secretos de **repositorio** (y el workflow no podría declarar `environment:`), por eso el secreto del propietario de la base **no** debe guardarse en GitHub. Con Pro/Team los secretos de environment sí funcionan, solo sin revisores: 1) el despliegue a producción **solo lo dispara Kevin a mano**: `autoDeployTrigger: off` ya está; además hay que **quitar el disparo automático** `workflow_run` de `migrar-y-desplegar.yml` (hoy, sin revisores, migraría y desplegaría solo tras cada CI verde; **no mergees nada a `main` hasta que el equipo lo cambie**, P-14); 2) el **secreto del propietario de la base no vive en GitHub**: las migraciones las aplicas tú desde tu Mac y el despliegue lo haces con *Manual Deploy* en Render:
```bash
cd <tu copia de DentApp-BackEnd, en main y limpia>      # fuera de iCloud si puedes
git pull --ff-only && npm ci
read -rs "DATABASE_URL?Pega la cadena DIRECTA del propietario (no se muestra): " && export DATABASE_URL
npx prisma migrate deploy        # nunca migrate reset
unset DATABASE_URL
```
y luego Render → `dentapp-api` → **Manual Deploy → Deploy latest commit** (comprueba `/api/v1/health`, que devuelve el `commit`). Con (a), en los pasos §2 y §6 omite lo que dice «solo opción b».

**Camino elegido: repos públicos.** Se sigue §2 y §6 tal como están: environment `production` con revisor (Kevin) y ramas restringidas, `main` protegida con PR obligatorio y CI requerido, environment `release` para Android (§13.3) y **respaldos fuera de GitHub** (§12: bucket privado de R2). No hay datos de pacientes ni secretos en el repo; los *logs* de Actions son públicos, así que ningún paso debe imprimir datos. **Límite honesto del revisor único:** con una sola persona como revisora no se puede activar «Prevent self-review» (si lo activas, quien dispara el despliegue no puede aprobarlo y, siendo tú el único, nadie lo aprueba). Sin esa casilla, la aprobación es una **pausa de confirmación** tuya, no una separación de funciones; para separación real hace falta un segundo revisor de confianza, y entonces sí se activa.

**En cualquier caso** el respaldo **no** se guarda como artefacto de GitHub (en un repo público es descargable por cualquiera; en uno privado, por cualquiera con acceso al repo): el workflow `respaldo.yml` ya sube el volcado cifrado a un bucket privado de R2 (§12) y no corre hasta que lo actives. Anota tu decisión y la fecha.

---

## 1. Genera y guarda los secretos

Todos son **distintos entre sí** (la API se niega a arrancar si dos claves coinciden). Genera cada uno **una sola vez**, pégalo en tu gestor de contraseñas con el nombre de la variable, y luego úsalo en el panel que corresponda.

Dónde: tu Mac, Terminal. Ejecuta (imprime una línea por secreto; cópialas al gestor y después borra la pantalla **y** el historial visible con `clear` y **Cmd+K** en Terminal):

```bash
for n in JWT_SECRET SYNC_TOKEN_SECRET JWT_PORTAL_SECRET DPI_HMAC_KEY MFA_ENCRYPTION_KEY DATOS_PERSONALES_KEY ORIGEN_SECRETO; do
  echo "$n=$(openssl rand -base64 32)"
done
echo "CONTRASENA_ROL_dentapp_app=$(openssl rand -hex 24)"
echo "CONTRASENA_ROL_dentapp_respaldo=$(openssl rand -hex 24)"
```

| Variable | Qué es | Formato exigido por la API | Si se pierde |
|---|---|---|---|
| `JWT_SECRET` | firma las sesiones del personal | base64, ≥ 32 bytes | todos tienen que volver a iniciar sesión (sin pérdida de datos) |
| `SYNC_TOKEN_SECRET` | firma los tokens de la sincronización del móvil | base64, ≥ 32 bytes | los móviles reinician la carga inicial |
| `JWT_PORTAL_SECRET` | firma las sesiones del portal de pacientes | base64, ≥ 32 bytes; **distinta** de `JWT_SECRET` | los pacientes vuelven a entrar |
| `DPI_HMAC_KEY` | índice ciego para buscar por DPI | base64, ≥ 32 bytes | **ya no se puede buscar por DPI** |
| `MFA_ENCRYPTION_KEY` | cifra el secreto MFA (TOTP) de cada usuario | base64, **exactamente 32 bytes** | **todos los MFA quedan inservibles** (hay que reenrolar a todos) |
| `DATOS_PERSONALES_KEY` | cifra datos personales (DPI) | base64, **exactamente 32 bytes** | **el DPI guardado queda ilegible** |
| `ORIGEN_SECRETO` | secreto que Cloudflare añade a cada petición | texto de ≥ 32 caracteres | se cambia sin pérdida (ver `docs/despliegue.md` §2.2) |
| contraseñas de rol | `dentapp_app` y `dentapp_respaldo` en Neon | cualquier texto (aquí hex, sin caracteres raros) | se restablecen en Neon |

> **Usa siempre `openssl rand -base64 32`.** No uses `-base64 48` (u otro tamaño) en `MFA_ENCRYPTION_KEY`, `DATOS_PERSONALES_KEY` ni `GOOGLE_TOKEN_KEY`: exigen **exactamente** 32 bytes y la API **no arrancaría**. (Comprobado con el validador de la API: con `-base64 48` en `MFA_ENCRYPTION_KEY` responde «Configuración inválida: MFA_ENCRYPTION_KEY»; con `-base64 32` en todas, pasa.)

**Copias de seguridad que no puedes perder** (aparte del gestor, p. ej. una nota cifrada en un USB guardado en otro lugar físico): `MFA_ENCRYPTION_KEY`, `DATOS_PERSONALES_KEY`, `DPI_HMAC_KEY`, la clave privada de respaldos (§12) y el keystore de Android (§13). Estos valores **no están en la base de datos**: si Render se pierde, sin ellos los datos cifrados no se recuperan.

Comprobar: el gestor tiene estas 9 entradas (7 variables + 2 contraseñas de rol) y no hay dos iguales. **Más adelante se sumarán otras 5** que también son secretas y van al gestor en cuanto las generes: la clave R2 de archivos (Access Key ID + Secret, §4.2), la clave R2 de respaldos (§12), el Deploy Hook de Render (§5.3), la clave **privada** de age (§12) y el keystore de Android con su contraseña (§13.2). Total esperado al final: 14 entradas. Si falla: vuelve a ejecutar solo la línea del secreto que falte.

---

## 2. GitHub: entornos y protección de `main`

Dónde: repo `DentApp-BackEnd` → **Settings**.

**Orden obligatorio: crea y protege cada environment ANTES de cargar secretos en él.** Si un workflow menciona un environment que no existe, GitHub lo crea al vuelo **sin reglas de rama ni revisores**, y un secreto cargado allí quedaría disponible para cualquier rama. Vale para `production` y `respaldos` (este repo) y para `release` (`DentApp-Mobil`, §13.3).

Estado actual (**configurado con `gh` el 2026-12-27**, con autorización de Kevin): `production` (revisor KevinL3004 + solo `main`), `respaldos` (solo `main`, sin revisores) y `release` en `DentApp-Mobil` (revisor + solo `main`), todos **sin secretos todavía**; `main` protegida en los 3 repos (PR obligatorio con 0 aprobaciones, CI requerido —`build`+`docker` / `test` / `test`—, también para administradores, sin force-push ni borrado); Dependabot (alertas y *security updates*) activado en los 3. Los pasos 1–3 de abajo ya están hechos: solo usa el **Comprobar** y carga los secretos en cada environment.

1. **Settings → Environments → `production`**:
   - **Required reviewers**: añade tu usuario (`KevinL3004`). Deja **desmarcado** «Prevent self-review»: con un solo revisor no se puede activar (si lo marcas y eres tú quien dispara el despliegue, nadie puede aprobar y se queda esperando para siempre). Con un segundo revisor de confianza sí se activa.
   - **Deployment branches and tags** → *Selected branches* → añade `main`.
2. **Settings → Environments → `respaldos`**: *Selected branches* → `main` (sin revisores: corre solo). Si el repo `DentApp-Mobil` va a firmar el `.aab` en Actions, crea allí el environment `release` con *Selected branches* = `main` **y** revisor obligatorio (tú) antes de cargar los secretos (§13.3).
3. **Settings → Branches → Add branch ruleset** (o *Add classic branch protection rule*) para `main`:
   - Require a pull request before merging (con **0 aprobaciones** requeridas mientras seas la única persona: con 1, nadie podría mergear tus propios PR; el CI obligatorio es la barrera).
   - Require status checks to pass → añade `build` y `docker` (son los jobs de `.github/workflows/ci.yml`; aparecen en el buscador después de que el CI haya corrido al menos una vez).
   - Require branches to be up to date before merging (recomendado); Block force pushes; no permitir borrar la rama.
4. **Settings → Notifications** (tu cuenta de GitHub) → Actions: activa el correo por ejecuciones fallidas.

Los secretos de los environments se cargan después (§6 y §12), cuando tengas los valores.

Comprobar (en tu Mac): `gh api repos/KevinL3004/DentApp-BackEnd/environments --jq '.environments[] | {name, reglas: [.protection_rules[].type], ramas: .deployment_branch_policy}'` debe mostrar `required_reviewers` en `production` y `custom_branch_policies: true` en ambos (`production` y `respaldos`); `gh api repos/KevinL3004/DentApp-BackEnd/branches/main/protection --jq '.required_status_checks.contexts'` debe listar `build` y `docker`.
Revisa lo mismo en el repo móvil antes de cargar secretos de Android: `gh api repos/KevinL3004/DentApp-Mobil/environments --jq '.environments[] | {name, reglas: [.protection_rules[].type], ramas: .deployment_branch_policy}'` debe mostrar `release` con `required_reviewers` y `custom_branch_policies: true` (y, con `gh api repos/KevinL3004/DentApp-Mobil/environments/release/deployment-branch-policies --jq '.branch_policies[].name'`, solo `main`). Si falta el environment o aparece sin reglas, **no cargues secretos**: configúralo primero.
Si falla: «Branch not protected» = falta el paso 3. Si algún día el repo pasa a privado, los revisores dejan de funcionar (§0.5).

---

## 3. Neon (base de datos PostgreSQL)

### 3.1 Crear el proyecto
Dónde: console.neon.tech → **New project**.
- Nombre: `dentapp`. **Postgres version: 16**. **Region: AWS US East 2 (Ohio)** (`aws-us-east-2`, la elegida el 2026-12-30): coincide con la región `ohio` de Render (`render.yaml`). Si no la ofrece, usa US East 2 (Ohio) y avisa al equipo: Render tendría que usar `ohio` y **la región de Render no se puede cambiar después**.
- Plan **Launch** (en *Billing*).

Comprobar: en el panel del proyecto, la región y la versión 16 aparecen en *Project settings / Overview*. Si falla: borra el proyecto vacío y créalo de nuevo (todavía no hay datos).

### 3.2 Ramas, historial y cómputo
Dónde: proyecto → **Branches** y **Settings**.
- La rama por defecto se llama `production` (renómbrala si trae otro nombre, p. ej. `main`). Crea después la rama `dev` (para ensayar migraciones y restauraciones; no la uses en la API real).
- **Restore window / History retention** (PITR, restauración a un instante): ponla en **7 días** (máximo del plan Launch; verifica el valor vigente).
- Rama `production` → **Computes → Edit**: desactiva **Scale to zero** (evita que la primera petición del día espere a que despierte la base).

Comprobar: en *Settings* se ve la ventana de 7 días y el cómputo de `production` sin «suspend after». Si no encuentras la opción: sigue; apunta que está pendiente y revísala antes de dar acceso a nadie.

### 3.3 Roles: el dueño (migraciones) y la app (mínimo privilegio)
Hay **dos usuarios de base de datos distintos** a propósito:
- el **propietario** (`neondb_owner`, el que crea Neon): puede crear tablas; solo lo usa GitHub para migrar;
- **`dentapp_app`**: el que usa la API en Render; **no** puede crear ni borrar tablas, ni modificar la bitácora de auditoría.

Dónde: **SQL Editor** del proyecto, rama `production`, base `neondb` (verifica el nombre de la base y del propietario en *Databases* y *Roles*; si no son `neondb` y `neondb_owner`, sustitúyelos en el SQL). **Antes de la primera migración**, ejecuta (sustituye `<CONTRASENA_ROL_dentapp_app>` por la del gestor):

```sql
CREATE ROLE dentapp_app WITH LOGIN PASSWORD '<CONTRASENA_ROL_dentapp_app>';
GRANT CONNECT ON DATABASE neondb TO dentapp_app;
GRANT USAGE ON SCHEMA public TO dentapp_app;
ALTER DEFAULT PRIVILEGES FOR ROLE neondb_owner IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO dentapp_app;
ALTER DEFAULT PRIVILEGES FOR ROLE neondb_owner IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO dentapp_app;

-- Rol de solo lectura para el respaldo diario (§12)
CREATE ROLE dentapp_respaldo WITH LOGIN PASSWORD '<CONTRASENA_ROL_dentapp_respaldo>';
GRANT CONNECT ON DATABASE neondb TO dentapp_respaldo;
GRANT USAGE ON SCHEMA public TO dentapp_respaldo;
ALTER DEFAULT PRIVILEGES FOR ROLE neondb_owner IN SCHEMA public GRANT SELECT ON TABLES TO dentapp_respaldo;
ALTER DEFAULT PRIVILEGES FOR ROLE neondb_owner IN SCHEMA public GRANT SELECT ON SEQUENCES TO dentapp_respaldo;
```

Los roles se crean **con SQL** (no con el botón de roles de la consola) porque los de la consola reciben el privilegio `neon_superuser`, que no queremos para la app.

Comprobar: `SELECT rolname, rolsuper, rolcreatedb, rolcreaterole FROM pg_roles WHERE rolname LIKE 'dentapp%';` → ambos roles con `f` (falso) en las tres columnas. Y que ninguno heredó `neon_superuser`:
```sql
SELECT pg_has_role('dentapp_app','neon_superuser','member') AS app_es_superuser,
       pg_has_role('dentapp_respaldo','neon_superuser','member') AS respaldo_es_superuser;
```
→ **`f` y `f`**. Si alguno da `t`, el rol quedó con privilegios de más (se creó desde la consola, no con SQL): bórralo y créalo de nuevo con `CREATE ROLE`.
Si falla: «permission denied to create role» = estás conectado con un rol sin `CREATEROLE`; usa el propietario por defecto del proyecto.

### 3.4 Las dos cadenas de conexión
Dónde: panel del proyecto → botón **Connect** → elige rama `production`, base `neondb`.
- **Cadena DIRECTA** (host `ep-xxxx.<región>.aws.neon.tech`, **sin** `-pooler`; rol propietario): para migraciones y respaldos. Va **solo** a GitHub (§6). Desactiva el interruptor «Connection pooling» para verla.
- **Cadena POOLED** (host `ep-xxxx-pooler.<región>.aws.neon.tech`): para la API. **No** copies la del propietario: arma la de la app con el rol `dentapp_app`:

```
postgresql://dentapp_app:<CONTRASENA_ROL_dentapp_app>@ep-xxxx-pooler.<región>.aws.neon.tech/neondb?sslmode=verify-full
```

Reglas: usa el host de **Connect** con `-pooler`, tu base (`neondb`) y, **para la API, `?sslmode=verify-full`** (Neon te muestra `require`: cámbialo a mano; `verify-full` valida el certificado y el nombre del host y funciona con los certificados públicos de Neon; con `require` el cliente `pg` emite un aviso de seguridad y su próxima versión mayor cambiará su significado a uno más débil). Si Neon añade `&channel_binding=require`, **quítalo** (el cliente de la API lo ignora). La cadena **directa** del propietario (migraciones, §6) y la de respaldos se dejan con `?sslmode=require` hasta que se pruebe `verify-full` con `prisma migrate deploy` contra un Neon real. El código de la API no fuerza ningún `sslmode`: se usa el de la cadena. La contraseña va en hexadecimal (§1) para no tener que codificar caracteres especiales.
Para respaldos, la cadena directa del rol `dentapp_respaldo` es la misma forma con host **sin** `-pooler`.

Comprobar: en el SQL Editor no se puede probar la cadena; se prueba al arrancar la API (§5) y al migrar (§6). Si luego la API muestra «password authentication failed», revisa la contraseña y que el rol exista; «SSL» o «certificate»: revisa que sea `sslmode=verify-full` y que el host sea el de Neon (si falla solo con `verify-full`, vuelve a `require` y avísanos). *No verificado contra un Neon real* (con `pg` 8.23, `sslmode=require` ya se trata como `verify-full` y emite un aviso en el log; por eso se fija `verify-full` de forma explícita).

---

## 4. Cloudflare: dominio y almacenamiento de archivos (R2)

### 4.1 Agregar el dominio
Dónde: dash.cloudflare.com → **Add a domain** → escribe `<DOMINIO>` → plan **Free**.
1. Cloudflare te da **dos nameservers** (p. ej. `ana.ns.cloudflare.com`). Entra a tu **registrador** y reemplaza los nameservers del dominio por esos dos.
2. Espera a que el panel diga **Active** (minutos a horas).

Comprobar: `dig NS <DOMINIO> +short` (o dnschecker.org) muestra los nameservers de Cloudflare. Si tarda más de 24 h: revisa que copiaste exactamente los dos y que no quedó el DNSSEC viejo del registrador activado (desactívalo o actualiza el DS).

### 4.2 R2 (archivos y comprobantes): sí lo usa el código
Sí: `src/modules/archivos/almacen-objetos.ts` guarda las fotos, comprobantes y archivos del paciente en R2 (bucket **privado**; la API sube los archivos ella misma y entrega a quien tenga permiso una dirección temporal de lectura de 5 minutos; `ARCHIVOS_URL_TTL_S`). Sin R2 la API **arranca igual**, pero los endpoints de archivos responden 503 (no se podrían subir comprobantes).

Dónde: Cloudflare → **R2 Object Storage** (te pedirá activar R2 y una tarjeta; el uso inicial entra en el plan gratis, verifica los límites vigentes).
1. **Create bucket**: nombre `dentapp-archivos`, ubicación automática. **No actives** acceso público ni dominio personalizado (el bucket debe quedar privado).
2. R2 → **Manage API tokens** → **Create API token**: permisos **Object Read & Write**, limitado **solo al bucket** `dentapp-archivos`. Crea y copia **Access Key ID** y **Secret Access Key** (se muestran **una sola vez**) al gestor.
3. Copia también el **Account ID** (panel de R2, columna derecha).

Variables que llevarás a Render (§5): `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`. Son **todas o ninguna**: si defines unas sí y otras no, la API no arranca («R2_* (definir las cuatro o ninguna)»).

CORS del bucket: **no hace falta configurarlo**. La web abre el archivo con una navegación en otra pestaña (no con `fetch`), y el móvil no usa CORS. Si algún día se cambia a que el navegador lea el archivo con `fetch`, habrá que añadir una regla CORS al bucket.

Comprobar: el bucket aparece en la lista con acceso público **desactivado**. La prueba funcional (subir y abrir un archivo) está en el §14. Si falla más adelante con 503 `ARCHIVOS_NO_CONFIGURADO` o similar: revisa que las cuatro variables estén en Render y que el token tenga permiso de escritura en ese bucket.

---

## 5. Render: la API

### 5.1 Crear el servicio desde `render.yaml`
Dónde: dashboard.render.com → **New +** → **Blueprint** → elige el repo `DentApp-BackEnd`, rama `main` (el `render.yaml` ya está en `main`).
Render lee el archivo y propone el servicio **`dentapp-api`**: Docker, región `ohio`, plan `starter`, `healthCheckPath: /api/v1/health`, **despliegue automático desactivado** (`autoDeployTrigger: off`: Render no despliega ni migra por su cuenta; lo hace el workflow de GitHub, §6).

Render te pedirá los valores de las variables marcadas `sync: false`. Pégalos desde el gestor (**nunca** desde un chat):

| Variable | Valor | ¿Secreta? |
|---|---|---|
| `DATABASE_URL` | cadena **pooled** del rol `dentapp_app` (§3.4) | sí |
| `ORIGEN_SECRETO` | el de §1 (≥ 32 caracteres; sin comas; la coma separa varios valores para rotar) | sí |
| `CORS_ORIGINS` | `https://app.<DOMINIO>` (un solo origen, sin `/` al final, sin comodín; **obligatorio en producción y debe empezar por `https://`**: la API no arranca si falta o usa `http://`) | no |
| `JWT_SECRET` | §1 | sí |
| `SYNC_TOKEN_SECRET` | §1 | sí |
| `MFA_ENCRYPTION_KEY` | §1 (32 bytes exactos) | sí |
| `JWT_PORTAL_SECRET` | §1 (distinta de `JWT_SECRET`) | sí |
| `DPI_HMAC_KEY` | §1 | sí |
| `DATOS_PERSONALES_KEY` | §1 (32 bytes exactos) | sí |

Ya vienen fijas en `render.yaml` (no las toques): `NODE_ENV=production`, `COOKIE_SECURE=true` (la API **no arranca** en producción con otro valor), `TRUST_PROXY=2` (ver §9), `CORS_METHODS=GET,POST,PUT,PATCH,DELETE,OPTIONS`, `CORS_HEADERS=Content-Type,Authorization,X-Dispositivo-Id`. **No definas `PORT`**: Render lo inyecta y la API lo lee.

Esas son **todas** las variables que `validateEnv` (`src/config/env.validation.ts`) exige en producción sin valor por defecto: `DATABASE_URL`, `JWT_SECRET`, `SYNC_TOKEN_SECRET`, `MFA_ENCRYPTION_KEY`, `JWT_PORTAL_SECRET`, `DPI_HMAC_KEY`, `DATOS_PERSONALES_KEY`, más `TRUST_PROXY`, `ORIGEN_SECRETO` y `COOKIE_SECURE=true` (obligatorias solo en producción). Todas las demás tienen valor por defecto razonable (`THROTTLE_*`, `LOGIN_*`, `PORTAL_*`, `PAGO_MONTO_MAXIMO`…) y no hace falta tocarlas.

Reglas que la API comprueba al arrancar y que verías como error «Configuración inválida: …» en el log (solo nombra variables, nunca valores): las claves deben ser base64 y **todas distintas entre sí** (se comparan por sus bytes); `CORS_*` no admite `*`; `CORS_ORIGINS` es obligatorio y cada origen debe empezar por `https://`; `ORIGEN_SECRETO` ≥ 32 caracteres cada valor.

Además de esas 9, el Blueprint pedirá otras 11 variables `sync: false` **opcionales** (R2, correo y Google: §5.2). Si aún no las tienes, déjalas sin valor: `validateEnv` trata una opcional vacía (o solo con espacios) como no definida, así que no impide el arranque. Las reglas de grupo siguen vigentes: `R2_*` son las cuatro o ninguna, y con `GOOGLE_CLIENT_ID` el resto de Google es obligatorio. Más tarde se añaden a mano.

Después de crear: **Apply**. Render hará un primer despliegue automático al crear el servicio, antes de la primera migración (la base aún no tiene tablas). **Comportamiento verificado en local (P-12)**: con una base vacía y `TAREAS_WORKER_ACTIVO=true` la API **arranca igual** y `/api/v1/health` responde 200; el worker de tareas solo registra `ERROR [TareasWorker] tick: PrismaClientKnownRequestError` en cada ciclo (cada 5 min por defecto) y **no tumba el proceso**. Esos errores en los *Logs* son esperables hasta §6 y desaparecen tras la primera migración. No es un problema: el despliegue real lo hace el workflow en §6.

### 5.2 Variables opcionales (declaradas en `render.yaml` con `sync: false`)
Dónde: se piden al crear el Blueprint (§5.1); si no las tenías entonces, añádelas después en Render → `dentapp-api` → **Environment** → *Add Environment Variable* (Render solo pide los valores `sync: false` al crear el servicio, y las sincronizaciones posteriores del Blueprint **conservan** las variables que ya existen).
- **Archivos (R2)**: `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` (de §4.2). Recomendado desde el día 1 (el portal usa comprobantes de pago). Opcional `ARCHIVOS_URL_TTL_S=300` (30–900).
- **Correo (Brevo)** (opcional, **las dos o ninguna**; sin ellas no se envía nada y la API funciona igual, pero «olvidé mi contraseña» no hará llegar el enlace): `BREVO_API_KEY` (secreta) y `CORREO_REMITENTE=DentApp <no-responder@estratok11.com>`. Pasos en §5.4. `URL_WEB` ya viene fija en `render.yaml` (`https://dentapp.estratok11.com`): es la base del enlace del correo.
- **Importación de Google Calendar** (opcional; déjala para después): `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI=https://api.<DOMINIO>/api/v1/agenda/google/callback`, `GOOGLE_RETORNO_WEB=https://app.<DOMINIO>/administracion/agenda/google`, `GOOGLE_TOKEN_KEY` (`openssl rand -base64 32`, **distinta** de las demás). Es todo o nada: si pones `GOOGLE_CLIENT_ID`, el resto es obligatorio. Pasos en la consola de Google: `docs/runbook-agenda.md` §4.1.
- **Calibración** (no necesarias): `PORTAL_TERMINOS_VERSION` y `PORTAL_PRIVACIDAD_VERSION` (por defecto `1`; si las subes, la web y el móvil deben coincidir, ver §P-6), `TAREAS_WORKER_ACTIVO` (por defecto `true`: déjalo así, es el proceso que vence solicitudes y purga archivos; usa **una sola** instancia de la API).

Comprobar: Render → `dentapp-api` → **Environment** lista las 9 variables `sync: false` obligatorias, las opcionales que ya hayas cargado y las fijas; ninguna con el valor visible en el repo. Si te equivocas en una: edítala y haz **Manual Deploy → Deploy latest commit**; la API relee el entorno al arrancar.

### 5.4 Correo transaccional con Brevo (API HTTPS, no SMTP)
Para qué: el enlace de «olvidé mi contraseña» del personal (doctores y asistentes). **No se usa SMTP**: Render free bloquea los puertos 25/465/587, así que la API llama a la API HTTPS de Brevo (`POST https://api.brevo.com/v3/smtp/email`). El plan gratuito de Brevo (300 correos/día) sobra.

1. **Cuenta**: crea la cuenta en brevo.com con tu correo y activa su MFA.
2. **Dominio** (Brevo → *Senders, Domains & Dedicated IPs* → *Domains* → *Add a domain* → `estratok11.com`): Brevo muestra unos registros DNS. Cópialos **tal cual** en Cloudflare → DNS, uno por uno:
   - el TXT `brevo-code:…` (verificación),
   - los dos **DKIM** (CNAME `brevo1._domainkey` y `brevo2._domainkey`, o el TXT que indique Brevo),
   - el **DMARC** (TXT `_dmarc`, p. ej. `v=DMARC1; p=none; rua=mailto:rua@dmarc.brevo.com`) si aún no tienes uno,
   - **SPF**: solo si Brevo lo pide; un dominio admite **un único** registro SPF: si ya existe `v=spf1 …`, añade `include:spf.brevo.com` dentro de ese mismo registro en vez de crear otro.
   
   Todos los CNAME de Brevo van con la **nube gris (DNS only)**: con el proxy de Cloudflare activado la verificación falla («no coincide»). Si un registro queda en «no coincide» y Cloudflare no te deja editarlo, bórralo y créalo de nuevo con el valor exacto de Brevo (sin el dominio repetido al final). Luego pulsa *Authenticate* en Brevo y espera a que todo quede en verde (minutos, a veces horas).
3. **Remitente**: *Senders* → *Add a sender* → nombre `DentApp`, correo `no-responder@estratok11.com` (queda verificado por el dominio).
4. **Seguimiento**: en Brevo desactiva el seguimiento de aperturas y clics de los correos transaccionales (*Transactional* → *Settings*): el enlace de restablecimiento no debe pasar por un redirector de terceros.
5. **Clave API**: *SMTP & API* → pestaña **API Keys** → *Generate a new API key* (nombre `dentapp-api`). Se muestra **una vez**: guárdala en tu gestor de contraseñas. No es la «clave SMTP».
6. **Render** → `dentapp-api` → *Environment*: `BREVO_API_KEY` = la clave y `CORREO_REMITENTE` = `DentApp <no-responder@estratok11.com>`. Guarda y redespliega.

Comprobar: en `https://dentapp.estratok11.com` pulsa «Olvidé mi contraseña» con el correo de un doctor de prueba: la respuesta es siempre la misma, y en menos de un minuto llega el correo con el enlace (caduca en 30 minutos, un solo uso). En los logs de Render no debe aparecer `Fallo al enviar un correo` ni `Correo no configurado`; si aparece `(HTTP 401)` la clave está mal, `(HTTP 400)` suele ser el remitente o el dominio sin verificar. Los logs nunca muestran el destinatario.

### 5.3 Dominio de la API y deploy hook
1. Render → `dentapp-api` → **Settings → Custom Domains → Add**: `api.<DOMINIO>`. Render muestra el destino CNAME (esperado: `dentapp-api.onrender.com`).
2. Cloudflare → `<DOMINIO>` → **DNS → Records → Add record**: Tipo `CNAME`, Nombre `api`, Destino `dentapp-api.onrender.com`, **Proxy status: DNS only (nube GRIS)**. Importante: en gris primero, para que Render verifique el dominio y emita el certificado.
3. Vuelve a Render y pulsa **Verify**. Espera a que diga *Verified* y el certificado *Issued* (minutos).
4. Render → `dentapp-api` → **Settings → Deploy Hook**: copia la URL a tu gestor (contiene una clave secreta; trátala como contraseña). Va a GitHub en §6.

Comprobar: `curl -sI https://api.<DOMINIO>/api/v1/health` responde `HTTP/2 200` (la ruta `health` está exenta de la comprobación de origen; aún no hay migraciones, pero `health` solo hace `SELECT 1`). Si da 5xx o no conecta: mira Render → **Logs**; si ves «Configuración inválida: X», corrige la variable X; «Can't reach database»: revisa `DATABASE_URL` (§3.4). Si el dominio no verifica: revisa que el CNAME exista y esté en gris, y espera unos minutos.

---

## 6. Primera migración y primer despliegue (GitHub Actions)

Aquí se conectan GitHub, Neon y Render. El workflow `.github/workflows/migrar-y-desplegar.yml` hace, **con tu aprobación**: `npm ci` → `prisma migrate deploy` (solo aplica migraciones pendientes; nunca borra ni reinicia nada) → llama al deploy hook de Render con el commit exacto → espera a que `/health` devuelva ese commit (hasta 10 min).

1. GitHub → `DentApp-BackEnd` → **Settings → Environments → `production`**:
   - **Secrets**: `DATABASE_URL_MIGRACIONES` = cadena **DIRECTA del propietario** (§3.4, la que el panel de Neon te muestra sin `-pooler`, con `?sslmode=require`); `RENDER_DEPLOY_HOOK_API` = la URL del deploy hook (§5.3).
   - **Variables**: `API_URL` = `https://api.<DOMINIO>/api/v1`.
2. GitHub → **Actions → «Migrar y desplegar (producción)» → Run workflow** → rama `main`.
3. Cuando el job quede «Waiting» (esperando revisión): **Review deployments → Approve and deploy**. (Cuando el CI de `main` termine en verde, el workflow arranca solo y también espera tu aprobación; solo en este primer despliegue lo lanzas a mano.)

Comprobar: el job termina en verde con la línea `Desplegado: <sha>`. Y:
```bash
curl -s https://api.<DOMINIO>/api/v1/health
```
→ `{"status":"ok","commit":"<los 40 caracteres del commit>"}`.
En Neon (SQL Editor, como propietario): `SELECT count(*) FROM _prisma_migrations;` debe dar el número de carpetas de `prisma/migrations` (hoy 13) y `SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NULL;` no debe devolver filas.

Si falla:
- *«Waiting» y nadie aprueba*: falta tu aprobación (§2 paso 1) o está marcado «Prevent self-review».
- *Falla `prisma migrate deploy`*: no se desplegó nada y la versión anterior sigue sirviendo. Lee el error: «authentication failed»/«can't reach» = revisa `DATABASE_URL_MIGRACIONES` (debe ser la **directa**, sin `-pooler`); `permission denied to create extension` = en el SQL Editor, como propietario, ejecuta `CREATE EXTENSION IF NOT EXISTS btree_gist; CREATE EXTENSION IF NOT EXISTS pg_trgm;` y vuelve a lanzar el workflow. **No uses `migrate reset` ni `migrate resolve` sin hablar con el equipo.**
- *El hook devuelve 401/404*: copia de nuevo el Deploy Hook de Render (si regeneraste la clave, el viejo deja de servir).
- *Se agota la espera de `/health`*: mira Render → Logs; si la versión nueva no arranca, haz rollback (§16).

### 6.1 Cerrar los permisos de la app (justo después de la primera migración)
Dónde: SQL Editor de Neon, rama `production`, como propietario. Ahora que las tablas existen:

```sql
REVOKE UPDATE, DELETE, TRUNCATE ON auditoria FROM dentapp_app;
REVOKE ALL ON _prisma_migrations FROM dentapp_app;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO dentapp_respaldo;
GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO dentapp_respaldo;
```

Comprobar (debe dar **solo** `INSERT` y `SELECT` para `auditoria` y **ninguna fila** para `_prisma_migrations`):
```sql
SELECT table_name, privilege_type FROM information_schema.role_table_grants
 WHERE grantee = 'dentapp_app' AND table_name IN ('auditoria', '_prisma_migrations')
 ORDER BY 1, 2;
```
Y de nuevo que los roles no son superusuarios: `SELECT pg_has_role('dentapp_app','neon_superuser','member'), pg_has_role('dentapp_respaldo','neon_superuser','member');` → **`f | f`**.
Extensiones (deben aparecer las dos): `SELECT extname, extversion FROM pg_extension WHERE extname IN ('btree_gist','pg_trgm');`
Si falla: «relation auditoria does not exist» = la migración no terminó (revisa §6).
Después de este paso, **reinicia la API** (Render → Manual Deploy → *Clear build cache & deploy* no hace falta; basta *Restart service*) para que los workers de fondo corran con las tablas ya presentes.

---

## 7. Cloudflare: proxy, HTTPS y reglas de seguridad

Hazlo **después** de que §5.3 y §6 funcionen en nube gris. Dónde: Cloudflare → `<DOMINIO>`.

1. **Regla de origen secreto (hazla ANTES de activar el proxy)** — **Rules → Transform Rules → Modify Request Header → Create rule**:
   - Nombre: `origen-verificado-api`.
   - Si: *Custom filter expression* `(http.host eq "api.<DOMINIO>")`.
   - Entonces: **Set static** → cabecera `X-Origen-Verificado` → valor = el `ORIGEN_SECRETO` del gestor (idéntico, carácter por carácter).
   Sin esta regla, **toda** la API (menos `/health`) responde `403 ORIGEN_NO_VERIFICADO` aunque todo lo demás esté bien. La web (`app.`) no necesita esta regla.
2. **SSL/TLS → Overview**: modo **Full (strict)**. **Edge Certificates**: *Always Use HTTPS* activado, *Minimum TLS Version* 1.2, *Automatic HTTPS Rewrites* activado.
3. **DNS → Records**: edita el registro `api` y pasa **Proxy status** a **Proxied (nube NARANJA)**.
4. **Caching → Cache Rules → Create rule**: nombre `api-sin-cache`; si `(http.host eq "api.<DOMINIO>")`; acción **Bypass cache**.
5. **Security → WAF → Managed rules**: activa los gratuitos. **Rate limiting rules** (el plan Free permite pocas; verifica el cupo): una regla sobre `api.<DOMINIO>`, ruta que empiece por `/api/v1/auth/`, p. ej. 30 peticiones por 10 s por IP → bloquear 1 minuto. La API ya limita por su cuenta (login 10/min, refresh 30/min); es una segunda capa.
6. **No** actives *Bot Fight Mode* ni *Under Attack* permanente sobre `api.`: bloquearían la app móvil (que no es un navegador).
7. Para la web (`app.`), cuando exista (§10): desactiva *Rocket Loader* (Speed → Optimization) y *Email Address Obfuscation* (Scrape Shield); reescriben HTML y romperían la política de seguridad de contenido.

Comprobar:
```bash
curl -s -o /dev/null -w '%{http_code}\n' https://api.<DOMINIO>/api/v1/agenda/citas        # esperado: 401 (llegó a la app vía Cloudflare, falta sesión)
curl -sI https://api.<DOMINIO>/api/v1/health | grep -i -E 'cf-cache-status|strict-transport|content-security|referrer'
```
→ `cf-cache-status: DYNAMIC` o `BYPASS` (nunca `HIT`), HSTS (`max-age=31536000; includeSubDomains`), `content-security-policy: default-src 'none'; frame-ancestors 'none'`, `referrer-policy: no-referrer`.
Si falla:
- `403` en `agenda/citas` = la regla del paso 1 no coincide (host mal escrito, valor distinto, o regla desactivada) o el secreto de Cloudflare no es el mismo que `ORIGEN_SECRETO` en Render.
- Error 525/526 = el modo SSL no es *Full (strict)* o el certificado de Render aún no se emitió (vuelve a nube gris, espera, repite).
- Error 521/522 = Render caído o dominio sin verificar en Render.
- Bucle de redirecciones = SSL en modo *Flexible*; ponlo en *Full (strict)*.

---

## 8. Render: cerrar `*.onrender.com`

Objetivo: que nadie pueda llegar a la API saltándose Cloudflare. La API ya se defiende con el secreto de origen (§7), pero esto es la segunda barrera y es **bloqueante para salir a producción**.

Dónde: repo `DentApp-BackEnd`, archivo `render.yaml`. Requiere al menos un dominio propio verificado (ya lo tienes).
1. En una rama nueva, descomenta la línea `renderSubdomainPolicy: disabled` del servicio (comentario «Cuando exista el dominio propio…»), commit, PR, CI verde, merge.
2. Lanza de nuevo «Migrar y desplegar» (§6, paso 2-3) para que Render lea el cambio, o aplica el Blueprint (Render → Blueprints → *Manual sync*).

Comprobar:
```bash
curl -s -o /dev/null -w '%{http_code}\n' https://dentapp-api.onrender.com/api/v1/agenda/citas   # esperado: 404
```
(Según la documentación de Render, con la política en `disabled` el subdominio responde 404.) Si da `403` (`ORIGEN_NO_VERIFICADO`) el secreto sigue protegiendo pero falta cerrar el subdominio; si da `401`/`400`, **STOP**: la ruta directa llega a la app, no sigas hasta corregirlo. Si Render rechaza el cambio, comprueba que el dominio `api.<DOMINIO>` figure como verificado.
El nombre real de tu servicio puede ser distinto (`dentapp-api-xxxx.onrender.com`): míralo en Render → `dentapp-api` → arriba.

---

## 9. `TRUST_PROXY`: comprobar que la API ve la IP real (resultado: `3`)

**Por qué importa.** La API limita intentos por IP (anti fuerza bruta) y guarda la IP en la bitácora. Detrás de Cloudflare y Render, la conexión llega «desde» el balanceador de Render; la IP del cliente viaja en la cabecera `X-Forwarded-For`, que cada proxy va ampliando por la derecha. `TRUST_PROXY=N` le dice a la API (Express) cuántos saltos desde la derecha son de confianza.

**Por qué 2.** Cadena: cliente → **Cloudflare** → **balanceador de Render** → API. La conexión directa a la API es el balanceador de Render (salto 1); la última IP de `X-Forwarded-For` es la de Cloudflare (salto 2); la anterior es el cliente real. Con `N=2` la API confía en esos dos saltos y toma el siguiente. Comprobado con Express en este repositorio (`trust proxy` y una petición con `X-Forwarded-For: 6.6.6.6, 203.0.113.7, 198.41.200.1`): con `1` devuelve `198.41.200.1` (IP de Cloudflare: el límite se compartiría entre usuarios), con **`2` devuelve `203.0.113.7` (el cliente real, ignora la IP falsificada `6.6.6.6`)**, con `3` devuelve `6.6.6.6` (el cliente podría falsificar su IP). Lo que **no** se puede confirmar sin el entorno real es si el balanceador de Render añade un salto propio extra; por eso `2` es el valor inicial y la comprobación de abajo es **obligatoria** antes de dar acceso a nadie.

Prueba (no necesita usuarios):
1. En tu Mac: `curl -s https://ifconfig.me` (tu IP pública; anótala).
2. ```bash
   curl -s -o /dev/null -w '%{http_code}\n' -X POST https://api.<DOMINIO>/api/v1/auth/login \
     -H 'Content-Type: application/json' \
     -d '{"correo":"prueba-ip@ejemplo.gt","password":"Xx-12345678-abc","cliente":"WEB","dispositivoId":"3f1c2b1e-8f3a-4c2e-9d44-2b7a1f0e5a11"}'
   ```
   Esperado: `401`.
3. En Neon (SQL Editor): `SELECT ip, "creadoEn" FROM auditoria WHERE accion = 'LOGIN_FALLIDO' ORDER BY "creadoEn" DESC LIMIT 1;`
4. **Debe salir tu IP.** Si sale una de Cloudflare (104.x, 172.64–71.x, 162.158.x, 141.101.x…): sube `TRUST_PROXY` a `3` en Render → Environment → *Save and deploy*, y repite.
5. Prueba de falsificación: repite el `curl` del paso 2 añadiendo `-H 'X-Forwarded-For: 6.6.6.6'`. La IP guardada **no** puede ser `6.6.6.6`. Si lo es, baja `TRUST_PROXY` en 1.
6. Anota el valor final (y avisa al equipo para actualizar `render.yaml` si cambió).

---

## 10. Render: la web (sitio estático)

La web Angular se publica como **Static Site** en Render (repo `DentApp-FrontEnd`, `render.yaml` propio).

1. **Edita `<DOMINIO>` en el repo `DentApp-FrontEnd`** (rama nueva → PR → CI verde → merge): en `render.yaml` hay **dos** lugares con `<DOMINIO>`: la variable `API_URL` (`https://api.<DOMINIO>/api/v1`) y la política `Content-Security-Policy` (`connect-src 'self' https://api.<DOMINIO>`). Sustituye **ambos** (búsqueda: `grep -n DOMINIO render.yaml` no debe devolver nada). Si olvidas el de la CSP, el navegador **bloquea** las llamadas a la API aunque todo lo demás esté bien.
2. Render → **New + → Blueprint** → repo `DentApp-FrontEnd`, rama `main`. Crea `dentapp-web`: build `npm ci && npm run build:render` (genera `config.json` con `API_URL`; **el build falla a propósito si no es `https`**), publica `./dist/dentapp-web/browser`, redirige todas las rutas a `index.html` (para que `/portal/entrar` o `/p/<clinica>` funcionen al recargar) y despliega solo cuando el CI de GitHub está en verde.
3. **Settings → Custom Domains → Add**: `app.<DOMINIO>`. En Cloudflare crea el `CNAME` `app` → `dentapp-web.onrender.com` en **nube gris**; en Render **Verify**; cuando esté verificado con certificado, pasa a **nube naranja**. Haz lo de §7 punto 7 (Rocket Loader / Email Obfuscation).
4. Cierra también `*.onrender.com` de la web (§8): Render → `dentapp-web` → agrega `renderSubdomainPolicy: disabled` en su `render.yaml` (misma mecánica).

Cabeceras de seguridad que el sitio debe enviar (están en `render.yaml` de la web): `Content-Security-Policy` estricta (`default-src 'self'; script-src 'self'; … connect-src 'self' https://api.<DOMINIO>; frame-ancestors 'none'`), `Strict-Transport-Security` (1 año), `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy` (sin cámara, micrófono, geolocalización ni pagos), y `Cache-Control: no-store` en `index.html` y `config.json` (JS y CSS con caché larga porque llevan hash).

Comprobar:
```bash
curl -sI https://app.<DOMINIO> | grep -i -E 'content-security|strict-transport|referrer|permissions|nosniff|cache-control'
curl -s https://app.<DOMINIO>/config.json          # esperado: {"apiUrl":"https://api.<DOMINIO>/api/v1"}
curl -s -o /dev/null -w '%{http_code}\n' https://app.<DOMINIO>/portal/entrar    # esperado: 200 (reescritura de la SPA)
curl -sI https://app.<DOMINIO>/portal/entrar | grep -i cache-control    # esperado: no-store (ver P-16: puede faltar)
```
y el CORS (esperado por el código: `204` con `access-control-allow-origin: https://app.<DOMINIO>` y `access-control-allow-credentials: true`; con otro `Origin`, sin esa cabecera):
```bash
curl -si -X OPTIONS https://api.<DOMINIO>/api/v1/auth/login \
  -H 'Origin: https://app.<DOMINIO>' -H 'Access-Control-Request-Method: POST' \
  -H 'Access-Control-Request-Headers: content-type' | head -12
```
Si falla: *config.json con localhost* = el build no usó `API_URL` (revisa la variable en Render → Environment); *falta una cabecera* = no se aplicó el Blueprint (Render → Blueprints → Manual sync); *CORS sin `allow-origin`* = `CORS_ORIGINS` en la API no es exactamente `https://app.<DOMINIO>` (sin barra final, con `https`); la web carga pero «no conecta con la API» en la consola del navegador (F12) casi siempre es CSP (`connect-src`) o CORS.

---

## 11. Primer usuario y activar el portal

### 11.1 Crear al primer doctor
No hay registro público de personal. Dónde: Render → `dentapp-api` → **Shell** (exige plan de pago: ya lo tienes con Starter):

```bash
node dist/cli/crear-doctor-inicial.js --clinica "Nombre de la clínica" --nombre "Dr. Nombre Apellido" --correo correo@clinica.gt --colegiado 1234
```
Imprime la **contraseña temporal una sola vez**: cópiala **al instante** al gestor y entrégala por un canal seguro (vence en 72 h, `PASSWORD_TEMPORAL_HORAS`). En el primer ingreso (`https://app.<DOMINIO>/iniciar-sesion`) el doctor cambia la contraseña y configura MFA (aplicación de autenticación) y guarda sus códigos de recuperación.
Si la cuenta se bloquea o la temporal vence: `node dist/cli/desbloquear-usuario.js --correo correo@clinica.gt --reasignar-password`.
Comprobar: inicias sesión en la web con ese correo y la temporal, te pide cambiarla y configurar MFA, y entras a la agenda. Si falla con «Credenciales inválidas»: revisa el correo y la temporal (¡sin espacios!); si falla con error de base de datos, mira los logs (§6.1).

### 11.2 Activar el portal de pacientes
Con sesión de doctor en la web: **Administración del portal → Configuración** (ruta `/portal-admin/configuracion`): activa el portal, define el **slug** (3–40 caracteres, minúsculas, números y guiones; p. ej. `clinica-ejemplo`), el teléfono y los medios de pago. El enlace público de los pacientes es `https://app.<DOMINIO>/p/<slug>` (puedes generar un QR con él).
Comprobar: abre `https://app.<DOMINIO>/p/<slug>` en una ventana privada: carga la página de la clínica. Antes de publicar el enlace, resuelve la política de privacidad y los términos (§0.4, §P-5).

---

## 12. Respaldos

Hay dos capas: (1) la restauración a un instante de Neon (**PITR**, ventana de 7 días, §3.2) y (2) una **copia diaria cifrada con `age`** que el workflow `respaldo.yml` sube a un **bucket privado de R2 distinto del de archivos**. **No** se guarda como artefacto de GitHub (ver §0.5). **Mientras no completes este paso, el workflow no corre** (necesita la variable `RESPALDO_ACTIVO=true`) y tu respaldo es el PITR de Neon.

1. **Probar el PITR** (una vez, en la rama `dev`): Neon → Branches → `dev` → *Restore* a un instante pasado. Anota fecha y cuánto tardó (objetivos propuestos: pérdida máxima 24 h, recuperación 4 h; confírmalos tú).
2. **Bucket de respaldos** (Cloudflare → R2 → *Create bucket*): nombre `dentapp-respaldos`, **privado** (sin acceso público ni dominio personalizado). Un bucket **aparte** del de archivos, para que un token filtrado no abra todo.
3. **Token de R2 para el workflow**: R2 → *Manage API tokens* → *Create API token* → permiso **Object Read & Write** limitado **solo** al bucket `dentapp-respaldos`. **R2 no ofrece un token permanente de «solo escritura»** (las opciones son Admin y Object, lectura/escritura o solo lectura; según su documentación): por eso el paso 4 es obligatorio, para que quien robe ese token no pueda borrar ni sobrescribir respaldos. Copia Access Key ID y Secret (se ven una sola vez), más el Account ID, al gestor.
4. **Bloqueo y ciclo de vida del bucket** (bucket → *Settings*):
   - **Bucket lock** (bloqueo de objetos): regla de retención **30 días** sobre todo el bucket (CLI equivalente: `npx wrangler r2 bucket lock add dentapp-respaldos --name retener-30d --retention-days 30`). Mientras dure, nadie —ni el token— puede borrar ni sobrescribir un respaldo; ni tú desde el panel. Un archivo de prueba subido también queda 30 días.
   - **Object lifecycle rule**: *Delete objects* tras **90 días** (elige entre 30 y 365 según cuánto histórico quieras; **nunca menos** que el bloqueo, que tiene prioridad sobre el ciclo de vida).
5. **Clave de cifrado** (en tu Mac, una vez): crea una carpeta **fuera de iCloud y de cualquier repositorio** (en este Mac, `~/Desktop` y `~/Documents` pueden estar sincronizados con iCloud: verifica *Ajustes → ID de Apple → iCloud → iCloud Drive*; usa p. ej. `~/claves-tmp`): `umask 077; mkdir -p ~/claves-tmp && cd ~/claves-tmp && age-keygen -o clave-respaldos.txt`. Guarda `clave-respaldos.txt` (contiene la clave **privada**) en el gestor y en un USB guardado en otro lugar físico, y **bórrala del disco** (`rm clave-respaldos.txt`) cuando tengas las dos copias; sin ella los respaldos no se pueden abrir. La línea `# public key: age1…` es la única que va a GitHub.
6. **GitHub** → `DentApp-BackEnd` → Settings → Environments → **`respaldos`**: secretos `DATABASE_URL_RESPALDO` (cadena **directa** del rol `dentapp_respaldo`, §3.4, host sin `-pooler`), `R2_RESPALDO_ACCOUNT_ID`, `R2_RESPALDO_ACCESS_KEY_ID`, `R2_RESPALDO_SECRET_ACCESS_KEY`, `R2_RESPALDO_BUCKET` (`dentapp-respaldos`); variable `AGE_PUBLIC_KEY` = la clave pública `age1…`. Después, **Settings → Secrets and variables → Actions → Variables (repositorio)** → `RESPALDO_ACTIVO` = `true`. (Sin esta variable el job se omite; con ella activa, si falta cualquier secreto el workflow **falla** y abre un *issue*: falla cerrado.)
7. Actions → **«Respaldo de la base» → Run workflow**. Los registros del workflow no muestran datos ni nombres de objetos; si falla, el *issue* solo trae el enlace a la ejecución.
8. **Restaurar de prueba** (obligatorio una vez, y cada trimestre): el volcado y la clave son datos sensibles, así que:
   1. Crea una carpeta temporal **fuera de iCloud y de repositorios**: `umask 077; mkdir -p ~/restauracion-tmp && chmod 700 ~/restauracion-tmp && cd ~/restauracion-tmp`.
   2. Descarga el último respaldo desde Cloudflare → R2 → `dentapp-respaldos` → el objeto `dentapp-AAAA-MM-DD.dump.age` → *Download*, a esa carpeta. Trae también `clave-respaldos.txt` desde tu gestor/USB a la misma carpeta (`chmod 600`).
   3. `age -d -i clave-respaldos.txt dentapp-AAAA-MM-DD.dump.age > dentapp.dump && chmod 600 dentapp.dump` y `pg_restore --list dentapp.dump | head` (lista tablas).
   4. Restaura en una **rama efímera de Neon**, no en `dev`: Neon → Branches → *Create branch* desde `dev` (sin datos reales), nombre `restauracion-prueba`; `pg_restore --no-owner -d "<cadena directa de esa rama>" dentapp.dump`; comprueba que hay tablas y filas (`SELECT count(*) FROM pacientes;` etc.) y anota cuánto tardó (debe caber en el RTO).
   5. **Limpia todo**: borra la rama `restauracion-prueba` en Neon; `cd ~ && rm -rf ~/restauracion-tmp` (incluye `dentapp.dump` y la copia de la clave); vacía la Papelera. Verifica con `ls ~/restauracion-tmp` que no existe.
9. **Retención y vigilancia**: los diarios cubren el periodo del ciclo de vida (§4). Cada **primer día del mes**, descarga el último respaldo (cifrado tal cual) a un disco externo y consérvalo 12 meses. Revisa semanalmente que haya un respaldo reciente: GitHub **desactiva los workflows programados tras 60 días sin actividad** del repo.

Comprobar: el workflow termina en verde; el bucket muestra el objeto del día (con su tamaño; el workflow ya compara el tamaño subido con el local); y la restauración de prueba funcionó. Si falla el workflow: se abre un *issue* y te llega correo. Causas típicas: `Respaldo activado pero faltan…` (secreto que no se cargó), `pg_dump falló` (cadena de conexión o rol sin permisos de lectura: repite los `GRANT SELECT` de §6.1), `AGE_PUBLIC_KEY no parece una clave pública age`, error de subida (token sin permiso en el bucket o Account ID mal).

---

## 13. Android / Google Play

El detalle técnico y las decisiones están en `DentApp-Mobil/docs/play-store.md`; aquí está el orden de ejecución. **iOS no va.** `applicationId`: **`com.dentapp.app`** (definitivo: no se puede cambiar después de la primera subida).

### 13.1 Cuenta de Play Console
Dónde: play.google.com/console → crear cuenta de desarrollador (USD 25), verificar identidad (documento y teléfono). **Personal** (exige la prueba cerrada de 12 testers × 14 días antes de producción) u **organización** (verificación D-U-N-S, sin esa prueba). Comprobar: la consola te deja crear apps. Si la verificación se atasca: contacta al soporte de Play desde la consola.

### 13.2 Llave de firma (keystore): **fuera del repositorio**
En tu Mac:
```bash
keytool -genkeypair -v -storetype PKCS12 -keystore dentapp-upload.jks -alias upload -keyalg RSA -keysize 2048 -validity 10000
```
Te pide una contraseña (con PKCS12 la contraseña de la llave es la misma que la del almacén). Guarda `dentapp-upload.jks` y su contraseña en el gestor **más** una copia cifrada en otro lugar físico. Nunca dentro de la carpeta del proyecto móvil (`DentApp-Mobil`; localmente `DentApp-Mobile`) (el `.gitignore` ya excluye `*.jks`, pero no confíes solo en eso). Es una llave **de subida**: Google guarda la de firma definitiva (*Play App Signing*) y, si pierdes la de subida, Play permite reemplazarla (con soporte, es lento).
Comprobar: `keytool -list -keystore dentapp-upload.jks` muestra el alias `upload`.

### 13.3 Construir el `.aab` firmado (recomendado: GitHub Actions)
1. **Crea y protege el environment `release` ANTES de cargar secretos** (§2): GitHub → repo `DentApp-Mobil` → **Settings → Environments → New environment** → `release`; *Deployment branches and tags* → *Selected branches* → `main`; **Required reviewers** → tú (`KevinL3004`; con un solo revisor deja desmarcado «Prevent self-review»). Compruébalo: `gh api repos/KevinL3004/DentApp-Mobil/environments --jq '.environments[] | {name, reglas: [.protection_rules[].type], ramas: .deployment_branch_policy}'` debe mostrar `release` con `required_reviewers` y `custom_branch_policies: true`. `android-release.yml` ya declara `environment: release` (PR #22 de `DentApp-Mobil`), así que los cuatro secretos `ANDROID_*` van **en ese environment** (*Environment secrets*), **no** como secretos de repositorio; si ya tenías alguno de repositorio, bórralo. Los cuatro: `ANDROID_KEYSTORE_BASE64` (salida de `base64 -i dentapp-upload.jks | pbcopy`; luego pégalo), `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` (`upload`), `ANDROID_KEY_PASSWORD` (igual que la del almacén).
   **Par age para los símbolos de Dart** (los símbolos del `.aab` ofuscado no se guardan sin cifrar en un repo público): en tu Mac, fuera de repositorios e iCloud, `umask 077; mkdir -p ~/claves-tmp && cd ~/claves-tmp && age-keygen -o simbolos.key`. Guarda `simbolos.key` (**clave privada**) en el gestor y en una copia cifrada en otro lugar físico (como la clave de respaldos, §12); sin ella no podrás leer los errores ofuscados. La línea `# public key: age1…` va como **variable** `SIMBOLOS_AGE_PUBLIC_KEY` (*Variables*, no secreto) del environment `release` (o del repositorio, según indique el workflow vigente de `DentApp-Mobil`). *Verificado en `android-release.yml` del PR móvil #22 (commit e5b988d): usa `vars.SIMBOLOS_AGE_PUBLIC_KEY`, falla si falta y publica el artefacto cifrado `dentapp-simbolos-dart-cifrados` (`simbolos.tar.gz.age`).* Para **leer un error ofuscado**: descarga el artefacto `dentapp-simbolos-dart-cifrados` de esa versión y descífralo: `age -d -i ~/claves-tmp/simbolos.key simbolos.tar.gz.age | tar -xzf -` (crea la carpeta `simbolos`) y usa `flutter symbolize -i <traza.txt> -d <carpeta-de-simbolos>`; borra lo descifrado al terminar.
2. **Actions → «Android release (AAB firmado)» → Run workflow** (el job queda esperando tu aprobación como revisor del environment `release`; solo corre desde `main`). Entradas: `api_url` = `https://api.<DOMINIO>/api/v1`; `privacidad_url` y `terminos_url` = las URL públicas de tus textos legales (**https obligatorio** en las tres: el workflow falla si no lo son; la app rechaza http fuera de depuración); `portal_terminos_version` y `portal_privacidad_version` (por defecto `1`; **deben coincidir con `PORTAL_TERMINOS_VERSION` / `PORTAL_PRIVACIDAD_VERSION` del backend**, si no el registro de pacientes responde 422 `TERMINOS_DESACTUALIZADOS`); y `build_number` (versionCode; **debe ser mayor que el anterior subido a Play**, empieza en `1`; sube el número cada vez, aunque sea una prueba).
3. Descarga los artefactos: `dentapp-aab` (el `.aab`, 14 días) y `dentapp-simbolos-dart` (símbolos para leer errores ofuscados; **guárdalos** por versión). El workflow **no publica nada solo**.
Comprobar: el workflow termina en verde; incluye pasos de verificación de firma (falla si el `.aab` quedó firmado con la llave de depuración) y de alineación a 16 KB. Si falla por «Falta la llave de release»: faltan secretos o están mal escritos.
Alternativa local: `flutter build appbundle --release --dart-define=API_URL=https://api.<DOMINIO>/api/v1 --obfuscate --split-debug-info=build/simbolos` con `android/key.properties` (plantilla `android/key.properties.example`).

### 13.4 Ficha de la tienda (Play Console → Crear app)
Nombre `DentApp`; idioma por defecto español (Latinoamérica); tipo *App*; *Gratis*. Luego, en **Panel → Configura tu app**:
- **Política de privacidad**: la **URL pública** del texto (§0.4). Debe estar también enlazada dentro de la app.
- **Seguridad de los datos (Data safety)**: el borrador de `play-store.md` §8 **está desactualizado**: ahora la app incluye el **portal de pacientes** (registro de pacientes con nombre, fecha de nacimiento, teléfono/correo y DPI opcional, citas, comprobantes de pago —archivos—, historia y plan de tratamiento, es decir **datos de salud y financieros**), cifrado en tránsito (HTTPS), y los datos viajan a tu servidor. Declara cada tipo de dato y que **se pueden eliminar**. Revisa estas respuestas con tu política y, si dudas, con un abogado (ver §P-7).
- **Eliminación de cuenta/datos** (obligatoria si la app permite crear cuentas): Play exige un **enlace web público** donde el usuario pueda pedir el borrado sin abrir la app. La web lo tendrá en `https://app.<DOMINIO>/legal/eliminar-cuenta` (**pendiente: lo agrega el bloque L2 de la web**; hasta que exista, no envíes el formulario). Esa URL va en **Play Console → Contenido de la app → Seguridad de los datos (Data safety)**, en la pregunta sobre cómo solicitar la eliminación de datos. Además, la opción dentro de la app (Mi cuenta → eliminar cuenta); la ruta `https://app.<DOMINIO>/portal/solicitar-borrado` existe para pacientes ya registrados.
- **Acceso a la app**: toda la app exige inicio de sesión con **MFA (TOTP)**. Crea una **cuenta de revisión** en una clínica de demostración con datos ficticios y escribe en «Acceso a la app» el correo, la contraseña y cómo obtener el código (secreto TOTP compartido o código de recuperación vigente). Sin esto, Google rechaza la app.
- **Clasificación de contenido** (cuestionario IARC), **público objetivo** (adultos 18+, no niños), **declaración de apps de salud** (maneja datos de salud; no es app médica ni de diagnóstico), **anuncios**: no.
- **Ficha principal**: descripciones, ícono 512, gráfico 1024×500, capturas (§0.4), categoría *Medicina* (o *Productividad*), correo de soporte.

### 13.5 Prueba de humo del `.aab` ANTES de subirlo
(De `play-store.md` §4.1.) Instala el `.aab` en tu Android 64 bits (con `bundletool build-apks --connected-device` o una APK universal firmada) y comprueba en orden: abre sin cerrarse; crear paciente y cita, cerrar del todo y reabrir: siguen ahí; iniciar sesión, cerrar y abrir (con y sin red): la sesión se conserva; crear PIN y huella, mandar al fondo 5 min y desbloquear con huella y con PIN. Si algo falla, **no subas**.

### 13.6 Prueba interna → cerrada → producción
1. **Testing → Internal testing → Create new release**: sube el `.aab`, acepta **Play App Signing**, agrega testers (hasta 100, por correo) y comparte el enlace de prueba. Instala desde ahí y repite la prueba de humo contra la **API de producción**.
2. Si tu cuenta es **personal**: **Closed testing** con ≥ 12 testers (con *opt-in*) durante **14 días seguidos** antes de poder pedir producción (verifica el requisito vigente).
3. **Production → Create release** → *Apply for production* y completa el cuestionario de Google. La revisión puede tardar días.

Comprobar: la versión aparece como «Disponible para testers» y se instala desde Play. Si Play rechaza el `.aab`: «versionCode ya usado» → sube `build_number`; «firmado con la llave de depuración» → faltan los secretos del paso 13.3; «política de privacidad» → falta la URL.

---

## 14. Prueba de humo posterior al despliegue (smoke test)

Hazla **completa** y en este orden después del §11. Marca cada línea.

**API y red**
- [ ] `curl -s https://api.<DOMINIO>/api/v1/health` → `{"status":"ok","commit":"<sha del último despliegue>"}`.
- [ ] `curl -sI https://api.<DOMINIO>/api/v1/health` → HSTS, `content-security-policy: default-src 'none'…`, `referrer-policy: no-referrer`, `cf-cache-status` = `DYNAMIC`/`BYPASS`.
- [ ] `curl -s -o /dev/null -w '%{http_code}' https://api.<DOMINIO>/api/v1/agenda/citas` → `401`.
- [ ] `curl -s -o /dev/null -w '%{http_code}' https://dentapp-api.onrender.com/api/v1/agenda/citas` → `404` (o, como mínimo, `403`; nunca `401`).
- [ ] `TRUST_PROXY` verificado (§9) y anotado.

**Web**
- [ ] `https://app.<DOMINIO>` carga; `curl -sI` muestra CSP, HSTS, `Referrer-Policy`, `Permissions-Policy`; `config.json` apunta a `https://api.<DOMINIO>/api/v1`.
- [ ] Iniciar sesión (doctor) con MFA: en DevTools (F12) → *Application → Cookies* → `https://api.<DOMINIO>` → cookie `dentapp_rt` con **Secure**, **HttpOnly**, **SameSite=Strict** y **sin** `Domain`. Recarga la página: la sesión se renueva sola (refresh por cookie).
- [ ] `curl -sI https://app.<DOMINIO>/portal/entrar | grep -i cache-control` → debe incluir `no-store`. Hoy el `render.yaml` de la web solo lo declara para `/index.html` y `/config.json`; si en una ruta profunda no aparece (o aparece una caché larga), anótalo: es el **P-16** para el equipo web. No bloquea la salida (es la cáscara de la aplicación, sin datos), pero no debe quedar con una caché larga.
- [ ] Sin errores rojos de CSP ni CORS en la consola del navegador.
- [ ] Crear un paciente y una cita de prueba; ver la agenda.

**Archivos (R2)**
- [ ] Subir una foto/archivo a un paciente de prueba y abrirlo (se abre en otra pestaña con una dirección temporal que vence a los 5 min). Si da 503: revisa las 4 variables `R2_*` (§5.2).

**Portal**
- [ ] `https://app.<DOMINIO>/p/<slug>` en ventana privada: se ve la clínica; el registro de prueba termina en «En revisión»; en la administración aparece la solicitud.

**Móvil**
- [ ] Instalar desde la prueba interna de Play: iniciar sesión (con MFA), ver la agenda, crear una cita sin red y comprobar que sincroniza al volver la red.

**Base y respaldos**
- [ ] SQL de §6.1 (permisos) con el resultado esperado; `SELECT count(*) FROM _prisma_migrations` = número de migraciones.
- [ ] Último respaldo en verde (§12) y PITR probado en `dev`.

**GitHub**
- [ ] Un PR de prueba no se puede mergear sin `build` y `docker` en verde; `production` pide tu aprobación.

Si cualquier línea falla y no está claro por qué, **no des acceso a pacientes**: mira Render → Logs, el *issue* de respaldos, y la consola del navegador, y avisa al equipo.

---

## 15. Operación diaria (resumen)

- **Cada cambio de código**: se mergea a `main` por PR → corre el CI → el workflow «Migrar y desplegar» queda esperando **tu aprobación** → apruebas → migra (solo lo pendiente) y despliega ese commit exacto. Si la migración falla, **no se despliega nada**.
- **Revisa semanalmente**: último respaldo, PR de Dependabot (no los mergees a ciegas), correos de GitHub/Render/Neon.
- **Rotación de secretos**: cada 12 meses (tokens de Cloudflare/GitHub, 6) y de inmediato ante cualquier sospecha: tabla y procedimiento en `docs/despliegue.md` §2.2. **No rotes `MFA_ENCRYPTION_KEY`, `DATOS_PERSONALES_KEY` ni `DPI_HMAC_KEY` sin un plan** (invalidan MFA/DPI).

---

## 16. Rollback (qué hacer si algo sale mal)

| Situación | Qué hacer |
|---|---|
| **Despliegue malo** (la API no arranca o falla algo nuevo) | Render → `dentapp-api` → **Deploys** → un despliegue anterior bueno → **Rollback**. Revierte solo el código, no la base. Las migraciones son aditivas (expandir/contraer), así que el código anterior sigue funcionando con el esquema nuevo. Como `autoDeployTrigger: off`, Render no vuelve a desplegar solo; no relances el workflow hasta corregir el commit. |
| **Migración fallida** | El workflow se detiene antes de llamar al hook: no se despliega nada nuevo y la versión anterior sigue sirviendo. Lee el error, corrige con una **migración nueva** (nunca se edita una ya aplicada) y vuelve a lanzar. |
| **Datos borrados o corrompidos** | Neon → Branches → **Restore** al instante anterior al problema: **primero a una rama nueva** para comprobar; luego, si es correcto, sobre `production` (o cambia `DATABASE_URL` a la rama restaurada y actualiza `DATABASE_URL_MIGRACIONES` y `DATABASE_URL_RESPALDO`). **Obligatorio después** (porque los móviles quedarían con cursores adelantados): en la Shell de Render `node dist/cli/nueva-epoca-sync.js --todas` y comprueba `GET /api/v1/sync/cambios` con un cursor viejo → 409 (`docs/runbook-agenda.md` §1). Antes de restaurar sobre producción haz un `pg_dump` del estado actual. |
| **Revertir una migración del lanzamiento** | **DESTRUCTIVO** (borra datos): solo con respaldo y con tu autorización explícita; sigue `docs/runbook-lanzamiento.md` (orden inverso, scripts en `prisma/rollback/`). **Solo 4 de las 13 migraciones tienen script** (`perfil_archivos`, `historia_clinica`, `plan_cuenta`, `portal`); para todas las demás el rollback es **restaurar el respaldo o el PITR de Neon**. Preferible siempre restaurar. |
| **Secreto filtrado** | Rota el secreto afectado de inmediato (`docs/despliegue.md` §2.2); si pudo ser `dentapp_app` o `JWT_SECRET`, revoca todas las sesiones con el SQL de esa tabla y revisa la bitácora (`auditoria`); si pudo ser el propietario, rótalo y revisa `_prisma_migrations` y permisos. |
| **Emergencia general** | Render → `dentapp-api` → **Suspend** (la API deja de responder) mientras investigas; o en Cloudflare, una regla WAF que bloquee `api.<DOMINIO>`. |
| **Android** | En Play Console, *Halt rollout* si hay un lanzamiento por etapas, y publica una versión nueva con `versionCode` mayor. Una versión ya publicada no se «borra»; se supera con otra. |

---

## 17. Pendientes para el equipo (inconsistencias encontradas)

Los marcados **RESUELTO** se cerraron en el bloque L1 (2026-12-27, PR `chore/l1-config-despliegue`).

Detectadas al contrastar `render.yaml`, `.env.example`, `validateEnv` y los repos de web/móvil el 2026-12-26.

- **P-1 Repos públicos y protecciones.** Decisión de Kevin (2026-12-27): los tres repos quedan **públicos** (`docs/despliegue.md` §11 ya lo refleja, ver P-3). `production` y `respaldos` existen sin revisores ni restricción de rama y `main` no tiene protección: se configuran en §2 (revisor único, sin «Prevent self-review»; PR obligatorio con 0 aprobaciones y CI requerido). **Resuelto en este PR**: `respaldo.yml` ya no sube artefactos de Actions: cifra con age y sube a un bucket privado de R2, con imágenes fijadas por digest y falla cerrado (§12). Falta que alguien lo ejecute realmente.
- **P-2 `render.yaml` incompleto respecto a `validateEnv` — RESUELTO.** Ahora declara con `sync: false` las 11 variables opcionales `R2_*`, `CORREO_*` y `GOOGLE_*` (sin las de calibración ni `GOOGLE_TOKEN_KEY_ANTERIOR`, solo de rotación); los nombres se cruzaron con `validateEnv` y el comentario obsoleto se quitó. Render conserva las variables no declaradas en sincronizaciones posteriores y solo pide los `sync: false` al crear el servicio (documentación de Render vía Context7). Una opcional vacía (o solo espacios) se trata como no definida (`validateEnv`).
- **P-3 `docs/despliegue.md` desactualizado — RESUELTO.** Respaldo a R2 (§1.5, diagrama, §2.1, §8, §10, §11), tabla de variables real (§2), bloque SQL de §1.3 cerrado, repos públicos en §11, `renderSubdomainPolicy` como cambio de código con PR (§5 punto 7) y `sslmode` (§1.2).
- **P-4 `docs/runbook-lanzamiento.md` — RESUELTO.** Lista las 13 migraciones y declara que, para las que no tienen `.down.sql` (todas menos cuatro), el rollback es restaurar el respaldo o el PITR de Neon; no se escribieron scripts de reversa nuevos.
- **P-5 Web sin páginas de política de privacidad ni términos.** El registro del portal (`portal-registro.ts`) pide aceptar «los términos y el aviso de privacidad» sin enlace, y no existen rutas públicas con esos textos. Play exige una URL pública de la política enlazada también dentro de la app. Falta que el equipo agregue las páginas (el texto lo aporta Kevin).
- **P-6 Versiones de términos/privacidad en tres sitios — RESUELTO en móvil (web en L2).** El workflow móvil `android-release.yml` (PR #22) pide `portal_terminos_version` y `portal_privacidad_version` (por defecto `1`) y los pasa como `--dart-define`; deben coincidir con `PORTAL_TERMINOS_VERSION` / `PORTAL_PRIVACIDAD_VERSION` del backend (§13.3). Falta la web (`portal.constantes.ts`), que se cierra en el bloque L2. Si no coinciden, el registro responde 422 `TERMINOS_DESACTUALIZADOS`.
- **P-7 `DentApp-Mobil/docs/play-store.md` §7–§9 desactualizado**: el borrador de «Seguridad de los datos» dice que solo se recogen datos de agenda y que no hay registro de pacientes; la app ya incluye el portal (datos de salud, DPI, comprobantes) y borrado de cuenta. Actualizar antes de enviar el formulario a Google.
- **P-8 `CORS_ORIGINS` obligatorio en producción — RESUELTO (código).** Con `NODE_ENV=production`, `validateEnv` exige `CORS_ORIGINS` y que cada origen empiece por `https://` (sin comodín); pruebas en `env.validation.spec.ts`. En desarrollo no cambia.
- **P-9 `<DOMINIO>` escrito a mano** en `DentApp-FrontEnd/render.yaml` (`API_URL` y `connect-src` de la CSP). Un olvido en la CSP bloquea la API en el navegador sin que falle el build. Parametrizar en el build o añadir una comprobación en el CI.
- **P-10 `sslmode=require` y `pg` 8.23 — RESUELTO (documentación).** §3.4 y `docs/despliegue.md` §1.2 indican `sslmode=verify-full` para la API y quitar `channel_binding=require`; las cadenas de migraciones y respaldos siguen en `require` hasta probar `verify-full` con `prisma migrate deploy`. El código no fuerza ningún `sslmode`. No verificado contra un Neon real.
- **P-11 `TRUST_PROXY` — RESUELTO (2026-12-30).** En producción (Cloudflare → Render) con `2` la bitácora guardaba IPs de Cloudflare (162.158.x.x); con **`3`** guarda la IP real del cliente y un `X-Forwarded-For` falsificado se ignora. `render.yaml` ya fija `3`. El balanceador de Render añade un salto propio.
- **P-12 Primer despliegue sin tablas — RESUELTO (verificado en local).** Con una base vacía y `TAREAS_WORKER_ACTIVO=true` la API arranca, `/health` responde 200 y el worker solo registra `ERROR [TareasWorker] tick: PrismaClientKnownRequestError` en cada ciclo; no tumba el proceso. Documentado en §5.1.
- **P-13 Nombre de repo móvil — RESUELTO.** La documentación usa `DentApp-Mobil` (nombre del repo) y aclara una vez (§0.2) que la carpeta local de Kevin es `DentApp-Mobile`.
- **P-14 Flujo para repos privados — RESUELTO / ya no aplica** (Kevin decidió repos públicos el 2026-12-27). Solo queda como referencia si algún día se pasa a privado: quitar `workflow_run` y `environment:` de `migrar-y-desplegar.yml` y `respaldo.yml` y aplicar las migraciones a mano (§0.5).
- **P-15 Secretos `ANDROID_*` sin environment — RESUELTO (PR #22 de `DentApp-Mobil`).** `android-release.yml` declara `environment: release`; Kevin debe crear el environment (solo `main` + revisor) antes de cargar los cuatro secretos allí (§2, §13.3).
- **P-16 `Cache-Control: no-store` en rutas profundas de la web.** `DentApp-FrontEnd/render.yaml` lo declara solo para `/index.html` y `/config.json`; las rutas reescritas a la SPA (`/portal/entrar`, `/p/<slug>`…) pueden no heredarlo. Comprobar con el `curl` del §14 y, si falta, añadir la cabecera para esas rutas (o para `/*` salvo los `.js`/`.css` con hash).

---

## 18. Qué se verificó y cómo (y qué no)

**Verificado (comando y resultado):**
- Todas las variables de este documento existen en `src/config/env.validation.ts`; cruce automático de `.env.example` y `render.yaml` contra `validateEnv`: sin variables faltantes, solo `DB_PORT` (de `docker-compose`) y `RENDER_GIT_COMMIT` (la define Render) fuera de él.
- Prueba con el validador real (Jest temporal, borrado después): con `openssl rand -base64 32` en todas las claves → válido; `-base64 48` en las de ≥ 32 bytes → válido; `-base64 48` en `MFA_ENCRYPTION_KEY` → «Configuración inválida: MFA_ENCRYPTION_KEY»; sin `TRUST_PROXY` en producción → rechaza; `JWT_PORTAL_SECRET` igual a `JWT_SECRET` → rechaza; `ORIGEN_SECRETO` vacío → rechaza.
- `TRUST_PROXY`: Express con `trust proxy` 1, 2 y 3 y la cabecera `X-Forwarded-For: 6.6.6.6, 203.0.113.7, 198.41.200.1` → `198.41.200.1`, `203.0.113.7`, `6.6.6.6` respectivamente (§9).
- Código: `health` exento de la comprobación de origen (`src/common/origen-verificado.middleware.ts`), `/api/v1/health` devuelve `commit` (`src/health/health.controller.ts`); CLI `dist/cli/crear-doctor-inicial.js` y `desbloquear-usuario.js` (`src/cli/`); R2 solo por subida del servidor y lectura con dirección temporal navegada (sin `fetch` del navegador, por eso no hay CORS de bucket); rutas web `/p/:slug`, `/portal/solicitar-borrado`, `/portal-admin/configuracion`; `applicationId com.dentapp.app` y firma por `key.properties`/`DENTAPP_*` en `build.gradle`; workflow `android-release.yml` y sus secretos `ANDROID_*`; jobs `build` y `docker` en `ci.yml`.
- `pg-connection-string` 2.14.1 con la cadena de Neon: trata `sslmode=require` como `verify-full` con aviso e ignora `channel_binding`.
- Documentación de Render (vía Context7 y su sitio): `renderSubdomainPolicy: disabled` (404 en el subdominio; exige un dominio propio), `autoDeployTrigger: off|checksPass|commit`, `headers` y `routes` de sitios estáticos, y el parámetro `ref` del deploy hook.
- GitHub (`gh`, solo lectura): repos públicos; `production` y `respaldos` existen sin reglas ni secretos; `main` sin protección.
- `respaldo.yml` nuevo: YAML válido (cargado con Ruby) y `bash -n` correcto en cada paso; el paso «Comprobar la configuración» se ejecutó en local: sin variables → falla listando los nombres faltantes; con `AGE_PUBLIC_KEY` sin prefijo `age1` → falla; con todo → pasa. El filtro `sed` del error de `pg_dump` oculta URL y host `*.neon.tech`. Imágenes: `postgres:16-alpine@sha256:e7642ac3…` (digest del índice multi-arquitectura leído del registro) y `amazon/aws-cli:2.44.8@sha256:907b5412…` (`aws --version` en local: 2.44.8). El resto de workflows con secretos (`migrar-y-desplegar.yml`) no usa imágenes de contenedor; el `postgres:16-alpine` de `ci.yml` es un servicio de pruebas sin secretos y no se tocó.
- Documentación de Cloudflare R2 (herramienta de búsqueda de su documentación): los tokens permanentes de R2 son Admin Read & Write/Read only y Object Read & Write/Read only (no existe «solo escritura»); las reglas de *bucket lock* tienen prioridad sobre las de ciclo de vida. Documentación de GitHub: los *environments* de repos privados dependen del plan.
- Bloque L1 (2026-12-27): `validateEnv` con `NODE_ENV=production` falla sin `CORS_ORIGINS`, con `http://…` o con `*`, y pasa con `https://…` (pruebas Jest); `render.yaml` cargado con `js-yaml` y cruzado con `validateEnv` (todas las `R2_*`, `CORREO_*` y `GOOGLE_*` obligatorias/opcionales declaradas; faltan solo las de calibración y rotación a propósito); P-12: API compilada arrancada contra una base vacía temporal en un PostgreSQL local de pruebas (borrada después), `/health` 200 y solo errores del worker por ciclo. Opcionales (`R2_*`, `CORREO_*`, `GOOGLE_*`) vacías o solo espacios = ausentes; obligatorias vacías siguen fallando; grupo R2 parcial y Google incompleto siguen fallando (pruebas Jest). `SIMBOLOS_AGE_PUBLIC_KEY` verificada en `android-release.yml` del PR móvil #22 (commit e5b988d).

**No verificado (requiere los servicios reales):** menús y nombres exactos de los paneles de Neon, Render, Cloudflare y Play Console; compatibilidad del *pooler* de Neon, del rol `dentapp_app` y del `migrate deploy` contra un Neon real; el número de saltos de proxy de Render; el comportamiento del primer despliegue sobre una base vacía; precios y límites de los planes; los workflows de GitHub no se han ejecutado; el `.aab` no se construyó ni se subió a Play; la subida real a R2 y la restauración completa con el workflow nuevo no se probaron (no hay bucket ni secretos); si el plan de GitHub deja usar revisores en repos privados; los textos legales no existen todavía.
