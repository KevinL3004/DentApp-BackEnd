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
- Portal de pacientes (web + móvil): **lanzamiento esencial en curso** (ver sección «Lanzamiento»).

## Stack
NestJS 11 + TypeScript, Prisma 7.10.1 (adaptador `pg`, config en `prisma.config.ts`), PostgreSQL 16 en Docker, Node 22 (`.nvmrc`, mínimo 20.19). Monolito modular con prefijo `/api/v1`.

## Comandos
```bash
cp .env.example .env && docker compose up -d   # PostgreSQL local en 127.0.0.1:5432
npm install                                    # también ejecuta prisma generate
npx prisma migrate dev                         # aplicar/crear migraciones
npm run start:dev                              # http://localhost:3001/api/v1/health
npm test                                       # unitarias (Jest, src/**/*.spec.ts)
npm run test:e2e                               # base dentapp_test (ver abajo); necesita PostgreSQL en marcha
npm run desbloquear:usuario -- --correo y@z.gt   # emergencia: desbloquea a un usuario; --reasignar-password emite otra temporal (auditado, origen CLI)
npm run init:doctor -- --clinica "X" --nombre "Dr. Y" --correo y@z.gt --colegiado 123   # primer DOCTOR de una clínica (imprime la contraseña temporal una vez)
npm run lint -- --max-warnings=0               # igual que CI
npm run build
npm run dispositivos:liberar -- --usuario <uuid>   # libera cupo de dispositivos de sync (runbook)
npm run sync:nueva-epoca -- --todas   # tras restaurar un respaldo: renueva la época del cursor de sync (runbook)
```
**e2e**: usan la base `<nombre>_test` de la misma instancia (créala una vez: `CREATE DATABASE dentapp_test;`). `test/global-setup.ts` solo aplica `prisma migrate deploy` y las pruebas usan correos con sufijo aleatorio (no se vacía la base; `auditoria` es inmutable). Se ejecutan con `--experimental-vm-modules` porque Prisma 7 carga su WASM con `import()`. `prisma migrate reset` lo bloquea la guarda de Prisma para agentes de IA: no lo uses desde un agente sin consentimiento del usuario.

CI (`.github/workflows/ci.yml`): `npm ci`, `prisma generate`, lint sin warnings, test, build y `npm audit --omit=dev --audit-level=high`. Deja todo eso en verde antes de abrir un PR.

## Estructura
- `src/main.ts`: helmet, CORS (`CORS_ORIGINS`), `ValidationPipe` estricto, prefijo `api/v1`.
- `src/app.module.ts`: config validada (`src/config/env.validation.ts`), throttler global, módulos.
- `src/modules/<area>/`: un módulo por área (auth, agenda, pacientes, historia-clinica, plan-tratamiento, presupuestos, consentimientos, archivos, laboratorio, pagos, mensajeria, reportes, administracion). Implementados: `auth` (login, MFA, sesiones), `administracion` (usuarios y bitácora), `auditoria` (servicio global), `agenda` (citas, horarios, bloqueos, sillones, montos, catálogos, espacios libres), `pacientes`, `pagos` (cargos y pagos) y `sincronizacion` (pull/push del móvil); el resto está vacío.
- `src/app.setup.ts`: configuración HTTP compartida por `main.ts` y las pruebas e2e. `src/cli/`: comandos de despliegue.
- `prisma/schema.prisma`: auth (`Clinica`, `Usuario`, `Sesion`, `RefreshToken`, `CodigoRecuperacion`, `Auditoria`) y agenda (`Paciente`, `Cita`, `HorarioAtencion`, `Bloqueo`, `Sillon`, `CatalogoEntrada`, `Cargo`, `Pago`, `SyncContador`, `SyncOperacion`, `DispositivoSync`). Cada entidad nueva llega con su módulo y su propia migración.
- `docs/api/agenda.md`: contrato de la API de agenda (copiado a web y móvil); `docs/agenda/*.json`: casos compartidos (espacios, transiciones, vectores de sync) que prueban TS y Dart; `docs/criterios/agenda.md`: criterios aprobados AG-xx / RN-AG-xx.
- `src/generated/`: cliente de Prisma generado, no se sube a git.

## Reglas
- **KISS**: la solución más simple que cumpla el requisito; nada de abstracciones "por si acaso".
- **OWASP Top 10** e ISO 27001/27799 aplicables (son datos de salud): validar toda entrada con DTOs `class-validator`, nunca SQL crudo concatenado, sin secretos en el repo, sin datos de pacientes en logs ni en mensajes de error.
- Toda tabla lleva `id` UUID, `clinicaId`, `creadoEn`, `actualizadoEn`, `version` (sincronización con ObjectBox) y `borradoEn` (borrado lógico). Toda consulta y escritura de un usuario autenticado filtra por el `clinicaId` del actor (excepción: login y MFA, que parten del correo o de un token firmado). Una escritura que no afecta a ninguna fila de su clínica responde 404.
- `auditoria` es solo de inserción: nunca editar ni borrar.
- **Auth y usuarios** (criterios: `docs/criterios/auth-usuarios.md`): contraseñas Argon2id; MFA TOTP obligatorio; el JWT de acceso (HS256, 15 min) solo apunta a una `Sesion`: en cada petición `JwtAuthGuard` carga sesión y usuario de la BD, así que rol y clínica nunca salen del token y revocar es inmediato. Refresh token opaco, rotado en cada uso, guardado como SHA-256; reutilizar uno ya usado revoca la sesión, salvo dentro de una gracia de `REFRESH_GRACIA_S` (30 s; 0 la desactiva) si la sesión sigue vigente y ningún sucesor se usó: entonces se invalidan los sucesores sin usar y se emite un par nuevo (`REFRESH_REUTILIZADO_EN_GRACIA`), para que una respuesta perdida por mala red no cierre la sesión (decisión de Kevin, ver AU-12; máximo 120 s). La rotación se serializa por sesión (`FOR UPDATE`); presentar sin usar un sucesor invalidado por la gracia es reuso real (revoca); perder una carrera responde 401 `REFRESH_CONCURRENTE` (auditado, sin revocar y sin borrar la cookie: el cliente reintenta); solo `SESION_INVALIDA` borra la cookie. `POST /auth/refresh` tiene su propio límite por IP (`REFRESH_LIMITE_POR_MIN`, 30/min por defecto, configurable; el login se queda en 10/min): la web refresca en cada carga completa y con el tope del login se quedaba sin conexión; sigue exigiendo un token opaco válido. Web: refresh en cookie `dentapp_rt` (HttpOnly, SameSite=Strict, `Origin` ∈ `CORS_ORIGINS`) y acceso en memoria; móvil: todo en el cuerpo.
- **Guards globales** (orden: throttler, `JwtAuthGuard`, `RolesGuard`): toda ruta exige sesión salvo `@Public()`; una ruta sin `@Roles(...)` responde 403 (denegar por defecto). Con contraseña temporal solo pasan las rutas con `@PermitidoConPasswordTemporal()`. El correo es único global (un usuario = una clínica). Recurso de otra clínica → 404.
- **Contraseña temporal**: caduca a las `PASSWORD_TEMPORAL_HORAS` (72); vencida, el login responde 401 genérico (`PASSWORD_TEMPORAL_VENCIDA` en la bitácora). Las respuestas de `/auth/*` y las que devuelven contraseñas temporales llevan `Cache-Control: no-store`.
- **Emergencia (único doctor bloqueado o con la contraseña temporal vencida)**: `npm run desbloquear:usuario -- --correo x@y [--reasignar-password]` (CLI, auditado con origen CLI; con `--reasignar-password` emite otra contraseña temporal, la imprime una vez y cierra sus sesiones). La contraseña temporal vencida no suma al contador de bloqueo. La política de bloqueo no cambia.
- **Contratos para la UI**: `UsuarioDto` incluye `bloqueadoHasta` y `passwordTemporalExpiraEn` (también devuelto por `POST /usuarios` y `POST /usuarios/:id/password-temporal`); mfaToken vencido o inválido → 401 `MFA_TOKEN_INVALIDO` (un TOTP erróneo sigue siendo `CODIGO_INVALIDO`); el 429 del límite responde `{statusCode, codigo:'DEMASIADOS_INTENTOS', mensaje}`; `GET /auditoria/acciones` (DOCTOR) lista las acciones de `src/modules/auditoria/acciones.ts`, que es la única fuente y la única que acepta `AuditoriaService.registrar`.
- **Excepción**: `auditoria.clinicaId` es nullable solo para el login con correo inexistente (no se guarda el correo tecleado). La bitácora es inmutable también en la base (triggers); `AuditoriaService.registrar` elimina claves password/hash/token/codigo/secreto.
- Toda variable de entorno nueva va en `.env.example` y en `env.validation.ts`.
- Dependencias: mantener `@nestjs/config` en 4.x y `@nestjs/jwt` en **11.0.2** exacta (las 12.x son solo ESM y el proyecto es CJS). `argon2` es nativo: sin prebuild para macOS Intel en 0.45.2, se compila al instalar (necesita Xcode CLT). Los `overrides` de `package.json` están explicados en el README; no los quites sin cumplir su condición de retiro.
- Jest necesita el `moduleNameMapper` de `package.json` por los imports `.js` del cliente generado.

## Migraciones con SQL manual (agenda)
La migración `agenda` lleva SQL que Prisma no modela: exclusion constraints (`btree_gist`), CHECK, índices por expresión, triggers de `cambioSeq` y la siembra de clínicas existentes. **B0 verificado (Prisma 7.10.1)**: `migrate dev`/`migrate diff` NO proponen borrar constraints, CHECK, triggers ni índices por expresión; solo ven (a) el índice GIN `pacientes_busqueda_trgm`, ya modelado con `ops: raw("gin_trgm_ops")`, y (b) los índices parciales cuyo `where` PostgreSQL reescribe (`NOT IN` → por eso `anticipo_unico_por_paciente` usa `<>`). Reglas: `migrate dev` no es interactivo en agentes; crea la migración con `npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script` (con la BD al día) y revisa el SQL antes de guardarlo; tras cambiar el esquema, `migrate diff` contra la BD debe salir vacío. Preview `partialIndexes` activada.

## Agenda (Fase 1a)
- **Candados**: toda transacción que escribe datos sincronizables o usuarios empieza con `bloquearClinica(tx, clinicaId)` (`src/common/bloquear-clinica.ts`): `clinicas FOR NO KEY UPDATE` → `sync_contador FOR NO KEY UPDATE` → resto (orden global `clinicas → sync_contador → resto`), con `lock_timeout 3s` y `statement_timeout 5s`. El trigger `asignar_cambio_seq` da a cada fila un `cambioSeq` (cursor de sync, orden = orden de commit). `clinicas` no tiene `cambioSeq`. Un `40P01`/`55P03` se reintenta una vez y luego responde 503 `REINTENTAR` + `Retry-After`.
- **Comandos**: todo comando de pacientes, citas, cargos, pagos y bloqueos lleva `opId` y pasa por `ComandosService.ejecutar` (rol → candado → idempotencia por `(clínica, usuario, dispositivo, opId)` + hash canónico → `aplicar` → entidades). REST (`X-Dispositivo-Id`) y push de sync usan los mismos servicios. Roles por operación: `src/modules/agenda/permisos.ts` (`ROLES_POR_OPERACION`, única fuente); las banderas `sobrecupo`, `confirmarFueraDeHorario`, `registroTardio`, `canceladaPor=CLINICA`, `sinCobro` exigen DOCTOR/ENCARGADA.
- **Solape**: `exclusion constraints` en la BD (doctor y sillón; excluyen sobrecupo y citas en `conflicto`) + validación bajo el candado (`evaluar-agendamiento.ts`). Referencias a otra clínica o inexistentes → 404 uniforme; existentes pero no válidas → 422.
- **Dinero**: centavos/`Decimal`, nunca float (`src/common/dinero.ts`); `RETENIDO` = anticipo pagado de una cita cancelada o no asistida (no es abono). Topes: `PAGO_MONTO_MAXIMO` (Q 20 000) y `AGENDA_MAX_CONFLICTOS` (20).
- **Auditoría de agenda**: solo ids, estados, montos y banderas; nunca textos libres. `limpiarCambio` elimina toda clave que contenga `codigo`, `token`, `hash`…: por eso se usan `resultadoClave`, `catalogoClave` y `porClave`.
- **Nueva clínica**: `inicializarAgendaClinica(tx, clinicaId)` (horario provisional y catálogos base; la fila de `sync_contador` la crea un trigger). La llaman `init:doctor` y los e2e (`sembrarClinica`).
- **Auth**: sesión revocada por `DESACTIVACION` o usuario con `borradoEn` → 401 `CUENTA_DESACTIVADA` (guard y `/auth/refresh`); el móvil borra sus datos locales solo con ese código.
- **Sync, endurecimiento** (revisiones independientes): el servidor no cree `cursorBase`: guarda `DispositivosService.ultimoCursorPull` por dispositivo (los pulls deben llevar `X-Dispositivo-Id`) y solo ese cursor decide si un choque sin red es un conflicto legítimo (`meta.fronteraCursor`); máx. 10 dispositivos por usuario; `registrarRechazo` guarda solo el código; `TodasExcepcionesFilter` responde 500 genérico y registra solo clase y código; incidentes 5/h; cita/bloqueo ≤ 2 años a futuro; consultas de solape con cota `inicio > desde − 240 min` (`MARGEN_DURACION_MAX_MS`). Operación y restauración: `docs/runbook-agenda.md` (`npm run sync:nueva-epoca` es obligatorio tras restaurar un respaldo).
- **Decisiones de Kevin (2026-12-14)**: aprueba los límites de la agenda: pago/cargo máximo Q 20,000 (`PAGO_MONTO_MAXIMO`), 20 conflictos pendientes por usuario (`AGENDA_MAX_CONFLICTOS`), 10 dispositivos de sync por usuario (sin contacto en 90 días no cuentan) y horizonte de 2 años para citas y bloqueos. Aprueba las plantillas de aviso por WhatsApp tal como están: nombre de la clínica, fecha, hora y cobro; **sin nombre del paciente ni motivo**.
- **Token de página firmado**: `/sync/inicial` firma su token con HMAC-SHA256 (`SYNC_TOKEN_SECRET`, obligatoria; ligado al usuario). Dispositivos: el cupo se comprueba dentro de una transacción con candado asesor por usuario; `npm run dispositivos:liberar -- --usuario <uuid> [--dispositivo <uuid>]` libera cupo (auditado). Riesgo residual del cursor (`limite=1`) aceptado y documentado en `docs/api/agenda.md`.
- **CORS**: `enableCors` declara `origin` (`CORS_ORIGINS`), `methods` (`CORS_METHODS`) y `allowedHeaders` (`CORS_HEADERS`, incluye `X-Dispositivo-Id`) desde la configuración, con credenciales; `validateEnv` rechaza `*` en las tres. Un cliente que envíe una cabecera nueva exige ampliar `CORS_HEADERS` (en `.env.example`, `env.validation.ts` y el despliegue).
- **Rangos de consulta**: parámetro ausente → 400; presente pero mal formado o rango inválido → 422 `RANGO_INVALIDO` (`src/modules/agenda/rangos.ts`).
- `POST /auth/borrado-confirmado` (opcional en el diseño) no se implementó.

<<<<<<< HEAD
## Lanzamiento esencial (perfil, historia, plan, portal de pacientes)
Contrato REST completo: [`docs/api/lanzamiento.md`](docs/api/lanzamiento.md) (copiado a web y móvil). B0 = esquema + migraciones + contrato (sin lógica de negocio).
- **Migraciones** (`20261218000000_perfil_archivos`, `…0100_historia_clinica`, `…0200_plan_enums`, `…0300_plan_cuenta`, `…0400_portal`): solo aditivas. `plan_enums` va separada (un valor de enum nuevo no se usa en la misma transacción). `portal` recrea `citas_sin_solape_doctor/sillon` y `citas_activas_inicio_idx` con `SOLICITADA` bajo `LOCK TABLE` y aborta si ya existen citas SOLICITADA. Rollback manual (destructivo, con respaldo previo; orden portal → plan_cuenta → historia → perfil): `prisma/rollback/*.down.sql` y `docs/runbook-lanzamiento.md`; los valores de enum no se pueden quitar. Archivos de firma/foto/comprobante: FK compuestas a `archivos(id, clinicaId)`; el logo de la clínica, FK simple + trigger `clinicas_logo_coherente` (Prisma no admite una FK compuesta que use la PK propia: anula `id` al crear). `validateEnv` exige que las seis claves criptográficas sean distintas entre sí (por bytes decodificados). `cuentas_paciente` no tiene `borradoEn` (el borrado es real). La migración de Google (rama aparte) se reordena al mergear.
- **Identidad de pacientes**: `cuentas_paciente` es global (excepción documentada a `clinicaId`, como `auditoria`); se enlaza a cada `Paciente` por `enlaces_portal`. Sesiones propias (`sesiones_portal`), JWT con audiencia distinta y `JWT_PORTAL_SECRET` obligatoria y ≠ `JWT_SECRET` (`validateEnv` lo exige). Toda cuenta la aprueba el personal G (`metodoVerificacion` cerrado: `LLAMADA_NUMERO_FICHA | PRESENCIAL_DPI`); sin SMS/WhatsApp. `auditoria.cuentaPacienteId` identifica al actor paciente (sin FK).
- **Solo en línea**: perfil, historia, notas, planes, cargos `TRATAMIENTO`, abonos (`pagos.cargoId` NULL) y el catálogo `MOTIVO_RECHAZO_PLAN` no llevan `cambioSeq` ni viajan al móvil (el pull ya filtra el catálogo; B4 debe excluir `TRATAMIENTO` y abonos). `SOLICITADA` y `RESERVA` sí son de la agenda.
- **Dinero**: reserva/anticipo pagado retenido reemplaza el cargo de cancelación; si cancela la clínica, el pago queda como saldo a favor (`aplicadoComoAbonoEn`). Tope por PAGO `PAGO_MONTO_MAXIMO` (Q 20,000); cargos `TRATAMIENTO` `CARGO_TRATAMIENTO_MAXIMO` (Q 150,000).
- **Datos personales**: DPI como índice ciego (`dpiHmac`, `DPI_HMAC_KEY`) + AES-256-GCM (`DATOS_PERSONALES_KEY`) + `dpiFinal`. R2 (`R2_*`) y correo (`CORREO_SMTP_URL`) opcionales. Notas y adendas nacen `EQUIPO`; `COMPARTIDA` solo por comando explícito auditado; las tablas de versiones son solo-inserción (trigger `solo_insercion`).
- Las acciones nuevas de bitácora están en `src/modules/auditoria/acciones.ts`.
=======
## Despliegue (decidido por Kevin el 2026-12-17)
Neon (PostgreSQL) + Render (API Docker y web Static Site) + Cloudflare (DNS/proxy/HTTPS); `<DOMINIO>` pendiente: `api.<DOMINIO>` y `app.<DOMINIO>` (deben ser same-site por la cookie `dentapp_rt`; `*.onrender.com` no sirve para probar auth). `Dockerfile` (Node 22.24.0 + digest, usuario `node`, `prisma` en dependencies y `npm prune --omit=dev`) y `render.yaml` (runtime con la URL pooled y el rol `dentapp_app`; secretos `sync: false`; `autoDeployTrigger: off`). **Migraciones y despliegue por GitHub Actions** (`migrar-y-desplegar.yml`, environment `production` con aprobación): el rol propietario de Neon nunca está en Render; en producción la API exige `X-Origen-Verificado` (`ORIGEN_SECRETO`, lo añade Cloudflare; solo `GET /health` exento); respaldo diario cifrado con age (`respaldo.yml`). Guía paso a paso y checklist: `docs/despliegue.md`. Helmet en producción: HSTS 1 año, CSP `default-src 'none'`. `TRUST_PROXY` inicial 2 detrás de Cloudflare + Render: verificar con la prueba de la guía §5.2. `renderSubdomainPolicy: disabled` es requisito bloqueante. Actions fijadas por SHA. CI: job `docker` construye la imagen, migra, arranca y comprueba el 403 de origen. Nunca `prisma migrate reset`.
>>>>>>> origin/main

## Mantener el contexto
Cuando se tome una decisión de producto o arquitectura (nuevo módulo, cambio de stack, regla de negocio, versión fijada), actualiza este `CLAUDE.md` en el mismo commit que la implementa. Si la decisión afecta a la web o al móvil, actualiza también el `CLAUDE.md` de ese repo. Mantenlo corto: lo que se deduce del código no va aquí.

## Flujo de trabajo
Decidido por Kevin el 2026-12-02:
- Al terminar cada tarea: commit en una rama nueva (nunca directo a `main`), push y PR. Commits y PR en español.
- Cuando cambie una decisión de producto o arquitectura, un comando o una dependencia, actualiza este `CLAUDE.md` en el mismo commit.
- Kevin autoriza mergear cada PR cuando su CI está en verde y la revisión independiente lo aprobó. Force-push, despliegues y push directo a `main` siguen necesitando su aprobación explícita.

### B1: perfil, historia clínica y archivos (decisiones)
- **DPI**: `src/common/cripto-datos.ts` (`hmacDpi` = HMAC-SHA256(`DPI_HMAC_KEY`, 13 dígitos), misma fórmula que `identificadores.ts` de B3; al mergear, que `identificadores.ts` reexporte esta función). AES-256-GCM con AAD `paciente:<id>` / `tutor:<id>`; solo el perfil lo descifra. El `opId` de `PATCH /pacientes/:id` hashea el HMAC, nunca el DPI en claro.
- **Historia**: `historia-v1.ts` valida con lista blanca estricta (tabla de esquema, sin eco de valores) y calcula alertas AUTO (función pura); alertas manuales: lista cerrada de claves `bloque.campo`. Cada guardado inserta el estado anterior en `historias_versiones`. Lecturas auditadas (`HISTORIA_LEIDA`, `NOTAS_LEIDAS`, `PACIENTE_PERFIL_LEIDO`) sin texto clínico.
- **Notas**: nacen `EQUIPO`; compartir/dejar de compartir solo el autor, comando aparte con `confirmado: true`; una nota COMPARTIDA no se edita por PATCH; `dejar-de-compartir` → `SOLO_DOCTORES`. Texto editable 24 h; la visibilidad cambia siempre (auditado). Lista: `{ items, siguienteCursor }`.
- **Archivos**: `ALMACEN_OBJETOS` (R2 vía `@aws-sdk/client-s3`; sin `R2_*` queda deshabilitado → 503 `ARCHIVOS_NO_DISPONIBLES`, la API arranca). `sharp` 16 MP, concurrencia 1, cola de 2 (429), bytes mágicos JPEG/PNG, re-codificación sin metadatos. Entrega: URL prefirmada 5 min o `GET /archivos/:id/contenido` (respaldo no-store). **No verificado contra R2 real**: que devuelva `Cache-Control: no-store`; si no, el cliente usa `/contenido`.
- **Portal (servicios listos para B4)**: `HistoriaClinicaService.alertasVisiblesParaPortal`, `NotasService.notasCompartidasParaPortal` (DTO de lista blanca); `ArchivosService.emitirUrl(..., filtro)` admite filtro por `pacienteId`/`proposito`. B4 audita con `cuentaPacienteId`.
- **DPI por rol (mínimo privilegio)**: `GET /pacientes/:id/perfil` (y la respuesta de `PUT /tutores`) descifra el DPI de paciente y tutores solo para DOCTOR y ENCARGADA; ASISTENTE recibe `•••• •••• •1234` (4 últimos). Carreras de unicidad (23505) en historia y notas → 409 `VERSION_DESACTUALIZADA` con la versión real (o la nota ya guardada si es el mismo `id` del mismo autor); nunca 500. `/archivos/:id/contenido` lee el objeto completo y ante fallo responde 503 `ARCHIVO_NO_DISPONIBLE`.
