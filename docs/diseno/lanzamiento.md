# Diseño técnico — Lanzamiento esencial (PE, PT, PP, TE, DE)

**Autor:** software-architect · **Fecha:** 2026-12-17 (actualizado 2026-12-18) · **Estado:** propuesta para el CTO.
**Entradas:** `criterios-lanzamiento.md` (aprobado), decisiones D1–D6 y **cambio de Kevin posterior que sustituye D5 y parte de D4**:

> Sin verificación por SMS/WhatsApp ni proveedor de mensajes. **Toda cuenta de paciente la aprueba el personal**; la coincidencia por DPI/celular solo **sugiere** el paciente. Respuesta al solicitante siempre «en revisión». Acceso: celular **o** correo + contraseña, sin código por dispositivo nuevo; bloqueo y límites como el personal. Recuperación **asistida** (contraseña temporal). Avisos al paciente **in-app** (correo opcional, no bloqueante). El aviso «24 h sin pago» va al personal in-app.

El criterio ya está actualizado por el analista con ese cambio (PP-02..PP-15, RN-PP-01..08, D4, D5). **No existe** tabla de códigos ni proveedor de mensajes.

**Precisiones finales (2026-12-18):** (1) Kevin: si el paciente **pagó la reserva** y luego cancela o no asiste, la reserva `RETENIDO` **reemplaza** el cargo de cancelación (no se genera `CANCELACION`); si no la había pagado, se aplica el cargo de cancelación normal. (2) CTO: anticipación mínima para apartar desde el portal **2 h**, configurable (`clinicas.portalAnticipacionMinHoras`). (3) El portal protege datos de salud **solo con contraseña**: las mitigaciones obligatorias están en §2.6.

Principio rector: **monolito modular actual**, sin colas, sin servicios nuevos salvo **Cloudflare R2** para archivos. Todo lo nuevo sigue las reglas de `DentApp-BackEnd/CLAUDE.md` (UUID, `clinicaId`, `version`, `borradoEn`, candado de clínica, `opId` en comandos, 404 uniforme, bitácora sin texto libre).

---

## 0. Decisiones de arquitectura (resumen)

| # | Decisión | Por qué (alternativa descartada) |
|---|---|---|
| A1 | **Cuenta de paciente = tabla global nueva `cuentas_paciente`** (sin `clinicaId`), enlazada a `Paciente` de cada clínica por `enlaces_portal` (TITULAR/TUTOR). `Usuario` sigue siendo solo personal. | `Usuario` exige `clinicaId` y correo único global (J). Meter pacientes ahí mezclaría superficies de ataque y romperías el «un usuario = una clínica». |
| A2 | **Sesiones del portal en tablas propias** (`sesiones_portal`, `refresh_tokens_portal`) y **JWT con audiencia distinta** (`dentapp-portal`). Mismo algoritmo de rotación, gracia y reuso que el personal. | Un token de paciente nunca puede resolverse a una sesión de personal (aislamiento por construcción). Se duplica ~150 líneas de rotación, pero se prueban con la **misma batería e2e parametrizada**. Generalizar `Sesion` tocaría código endurecido y su tipado. |
| A3 | **Guard único con despacho por audiencia** + decorador `@Portal()`. Ruta `@Portal` ⇒ solo cuenta de paciente; ruta sin `@Portal` ⇒ un paciente recibe 403 aunque tenga `@Roles`. Todo acceso a datos del paciente pasa por `contextoPortal(cuenta, enlaceId)`. | Denegar por defecto (AU-34) y fail secure (PP-16). |
| A4 | **Portal web = mismo proyecto Angular**, árbol de rutas perezoso propio (`/p/:slug`, `/portal/**`) con su `PortalAuthService`, interceptor y canales propios. Mismo origen y despliegue. | KISS: un build, un CSP, un tema (lo hace el equipo v2). Una app aparte duplicaría `core/` y tema sin ganancia real de seguridad (mismo código, mismo autor). Los chunks del personal no se descargan en el portal. |
| A5 | **Móvil = misma app**, sesión con `tipoSesion` (PERSONAL/PACIENTE) en el almacén seguro; el paciente **no** abre sincronización, no escribe en ObjectBox y no pide PIN. Datos del portal y la historia/plan del personal: **en línea**, solo en memoria (D6). | D6 y PP-16b. |
| A6 | **Avisos al personal derivados del estado** (consultas en vivo, sin tabla): solicitudes pendientes, comprobantes por validar, citas SOLICITADAS sin pago a ≤ 24 h, planes vencidos recientes. **El «job de 24 h» no hace falta**: la condición `estado = SOLICITADA AND inicio − now() ≤ 24 h` es la alerta (idempotente por construcción). | Sin scheduler para eso, sin duplicados, desaparece sola al resolverse. |
| A7 | **Avisos al paciente = tabla `notificaciones_paciente`** escrita en la misma transacción del evento, sin texto (tipo + ids; el cliente arma el texto). | Sin datos clínicos (RN-PP-06), sin proveedor. |
| A8 | **Un worker en proceso** (`TareasWorker`, patrón de `GoogleWorker`) con `pg_try_advisory_lock` para lo que sí cambia estado con el tiempo: planes → VENCIDO, solicitudes → VENCIDA (30 d), aviso al tutor 30 d antes de la mayoría de edad, purga de archivos huérfanos. Idempotente (UPDATE con condición, `claveDedupe` única). | Render `starter` = una instancia; el candado asesor lo hace seguro si algún día hay dos. |
| A9 | **Abonos = `Pago` con `cargoId NULL`**. El saldo no cambia de fórmula salvo restar abonos; la aplicación «a los cargos más antiguos» es un **cálculo puro FIFO** en lectura (no muta pagos, que son inmutables). Anticipo/reserva pagados de cita ATENDIDA se marcan `aplicadoComoAbonoEn` y su pago pasa a contar como crédito. | Pagos inmutables (RN-AG-18); una tabla de aplicaciones obligaría a cambiar sync y móvil. |
| A10 | **Archivos en Cloudflare R2** (bucket privado, API S3). Subida **a través de la API** (validación por contenido antes de guardar); descarga por **URL prefirmada GET de 5 min**. PDF del plan **generado al vuelo** en el servidor (pdfkit), no se guarda. | URL prefirmada de subida no permite validar el contenido antes de persistir. R2 encaja con Cloudflare y no cobra egress. |
| A11 | **Historia clínica como JSON versionado** (`datos` + `formularioVersion`) validado por DTO del lado servidor; snapshots inmutables por edición. | PE-08b exige cambiar el formulario sin migrar datos; ~70 campos en columnas sería rígido. Las alertas se materializan en una columna para la franja. |
| A12 | **Lo nuevo de historia, notas, planes, cargos `TRATAMIENTO` y abonos NO entra en la sincronización** (D6). La agenda sigue igual; `RESERVA` sí se sincroniza (es de la cita). | D6 y mínimo cambio en el protocolo de sync. |

---

## 1. Modelo de datos (resuelve la sección J)

Convención: todas las tablas llevan `id uuid`, `clinicaId`, `creadoEn`, `actualizadoEn`, `version`, `borradoEn` salvo donde se indica. Las que el móvil **no** sincroniza no llevan `cambioSeq`.

### 1.1 Identidad: cuenta de persona ↔ pacientes de varias clínicas

```mermaid
erDiagram
  CUENTA_PACIENTE ||--o{ ENLACE_PORTAL : tiene
  PACIENTE ||--o{ ENLACE_PORTAL : "es visto por"
  CLINICA ||--o{ ENLACE_PORTAL : ""
  CUENTA_PACIENTE ||--o{ SOLICITUD_PORTAL : pide
  SOLICITUD_PORTAL }o--|| CLINICA : "a"
  CUENTA_PACIENTE ||--o{ SESION_PORTAL : ""
  SESION_PORTAL ||--o{ REFRESH_TOKEN_PORTAL : ""
  PACIENTE ||--o{ TUTOR_PACIENTE : ""
```

**`cuentas_paciente`** (global; **excepción documentada a `clinicaId`**, como `auditoria`)
- `nombres`, `apellidos` (≤ 80), `fechaNacimiento date`
- `celular varchar(12)` `^\+502\d{8}$`, nullable · `correo varchar(254)` nullable, trim+minúsculas · CHECK al menos uno.
- Únicos parciales: `celular` y `correo` donde `borradoEn IS NULL` (son identificadores de login).
- `passwordHash` (Argon2id, mismo `PasswordService`), `debeCambiarPassword`, `passwordTemporalExpiraEn`, `intentosFallidos`, `bloqueadoHasta`.
- `terminosVersion varchar(20)`, `terminosAceptadosEn`.
- `borradoEn` = cuenta eliminada (PP-17): al borrar se ponen `celular`/`correo` en NULL (libera el identificador; la bitácora conserva el id).

**`enlaces_portal`** — qué paciente de qué clínica ve una cuenta
- `clinicaId`, `cuentaPacienteId`, `pacienteId` (FK compuesta `(pacienteId, clinicaId)`), `relacion` enum `TITULAR | TUTOR`.
- `solicitudId`, `aprobadoPorId`, `metodoVerificacion` enum **cerrado** `LLAMADA_NUMERO_FICHA | PRESENCIAL_DPI` (§2.7 A1), `aprobadoEn`.
- `revocadoEn`, `revocadoMotivo` enum `BAJA_CUENTA | MAYORIA_EDAD | PERSONAL | TUTOR_REVOCADO | SUSPENDIDO_RESTABLECIMIENTO`.
- Al revocar por `MAYORIA_EDAD` o `TUTOR_REVOCADO` el ex-tutor deja de ver al paciente **en todo** (lista de enlaces, notificaciones antiguas de ese enlace, PDF): las consultas filtran `revocadoEn IS NULL` (§2.7 B1).
- Únicos parciales (`revocadoEn IS NULL`): `(pacienteId) WHERE relacion='TITULAR'` (un titular por paciente); `(cuentaPacienteId, pacienteId)`; `(cuentaPacienteId, clinicaId) WHERE relacion='TITULAR'` (una persona = un expediente propio por clínica).
- El acceso TUTOR se evalúa **en cada petición**: si el menor ya cumplió 18 en la zona de la clínica → 404 (fail secure) aunque el worker aún no haya revocado.

**`solicitudes_portal`**
- `clinicaId`, `cuentaPacienteId` nullable (NULL cuando el celular/correo ya pertenece a otra cuenta: ver 2.1), `tipo` enum `TITULAR | TUTOR`.
- Datos declarados (de la persona o del menor): `nombres`, `apellidos`, `fechaNacimiento`, `celular`, `correo`, `dpiHmac`, `dpiCifrado`; `identificadorEnUso boolean`.
- `estado` enum `PENDIENTE | APROBADA | DENEGADA | VENCIDA`, `resueltaPorId`, `resueltaEn`, `metodoVerificacion`, `denegacionMotivo varchar(200)` (interno; nunca al paciente ni a la bitácora), `pacienteId` (resultado).
- Índices: `(clinicaId, estado, creadoEn)`; único parcial `(cuentaPacienteId, clinicaId, tipo) WHERE estado='PENDIENTE' AND tipo='TITULAR'`.
- Las **sugerencias** (pacientes de la clínica que coinciden por `dpiHmac` o `telefono`) se calculan **al leer** la solicitud, nunca se exponen al solicitante.

**`sesiones_portal` / `refresh_tokens_portal`**: copia de `Sesion`/`RefreshToken` con `cuentaPacienteId` en vez de `usuarioId` y **sin `clinicaId`** (la sesión es de la persona). Mismos `cliente` (WEB/MOVIL), `expiraEn`, `revocadaEn`, `motivoRevocacion`, `tokenHash` SHA-256, `usadoEn`; además `ultimaActividadEn` (inactividad en el servidor) y `expiraAbsolutoEn` (WEB: creación + 12 h; MOVIL: creación + 90 d) (§2.7 M5).

**`cuentas_paciente`** (añadidos §2.7): `celularNormalizado`/`correoNormalizado` son las columnas únicas (normalización única en `src/common/identificadores.ts`); `bloqueosEn24h int`, `bloqueoNivel int` (progresivo, M4); `cambiosIdentificadorHoy int` + `cambiosIdentificadorFecha date` (3/día, M3); `terminosVersion` y `privacidadVersion` aceptadas.

**`solicitudes_borrado_portal`** (Play Store, sin sesión): `clinicaId?` (por slug), `identificadorHmac char(64)` (HMAC del celular/correo normalizado; nunca en claro), `estado` `PENDIENTE | ATENDIDA | DESCARTADA`, `atendidaPorId`, `creadoEn`. Crea un aviso en `/avisos`; la ejecuta el personal tras verificar identidad o el propio paciente desde su sesión.

**`Paciente.usuarioId`**: queda **sin uso** (reservado de la agenda). No se borra en el lanzamiento (migración solo aditiva); se marca obsoleto en el esquema y se elimina más adelante con autorización.

**`tutores_paciente`** (PE-05): `clinicaId`, `pacienteId`, `nombre (≤120)`, `parentesco` enum `MADRE | PADRE | TUTOR_LEGAL | OTRO`, `celular`, `dpiHmac?`, `dpiCifrado?`. Sin `cambioSeq` (solo en línea).

### 1.2 Campos nuevos de `Paciente` y `Clinica`

`pacientes` (+ columnas nullable, migración aditiva):
- `dpiHmac char(64)` = HMAC-SHA256(`DPI_HMAC_KEY`, 13 dígitos normalizados) → **índice ciego**; único parcial `(clinicaId, dpiHmac) WHERE dpiHmac IS NOT NULL AND borradoEn IS NULL` (PE-03 `DPI_DUPLICADO`).
- `dpiCifrado text` = AES-256-GCM (`DATOS_PERSONALES_KEY`, AAD `paciente:<id>`, mismo formato versionado que `cripto.ts`); se descifra solo en `GET /pacientes/:id/perfil`.
- `dpiFinal char(4)` (para mostrar `**** ***** 0101` sin descifrar).
- `correo varchar(254)`, `ocupacion varchar(80)`, `estadoCivil` enum `SOLTERO | CASADO | UNIDO | DIVORCIADO | VIUDO | OTRO`, `municipioCodigo varchar(4)` (catálogo fijo de Guatemala en código, S1), `fotoArchivoId uuid`.
- **Sync**: `PacienteDto` de agenda **no cambia** (ni DPI, ni correo, ni foto viajan al teléfono). El perfil completo es una lectura en línea.

`clinicas` (+ configuración del portal, PP-43):
`portalActivo bool default false`, `portalSlug varchar(40)` único (enlace/QR `https://app.<dominio>/p/<slug>`), `portalMediosPago varchar(1000)`, `portalTelefono varchar(12)`, `montoReserva decimal(10,2) default 200`, `portalAnticipacionMinHoras int default 2`, `logoArchivoId uuid`. `Usuario.firmaArchivoId uuid` (firma para el PDF, P11).

### 1.3 Historia clínica y notas (PE)

**`historias_clinicas`** (una por paciente; único `(clinicaId, pacienteId)`)
- `formularioVersion int` (1 = historia dental estándar D2), `datos jsonb` (secciones a–f de PE-08; validadas por `HistoriaV1Dto` con lista blanca estricta), `alertas jsonb` = `[{ clave, origen: AUTO|MANUAL, visiblePaciente: bool }]` (las AUTO de antecedentes del propio paciente son visibles; las MANUAL solo si el DOCTOR marca `visiblePaciente`, por defecto `false`; §2.7 M6) materializada por el servidor en cada guardado (reglas PE-08c en una función pura probada), `actualizadoPorId`.
- **`historias_versiones`** (solo inserción, trigger que impide UPDATE/DELETE como `auditoria`): `historiaId`, `version`, `formularioVersion`, `datos`, `alertas`, `autorId`, `creadoEn`. Cada guardado inserta el **estado anterior** (PE-09).

**`notas_evolucion`**
- `pacienteId`, `autorId`, `fechaAtencion date`, `citaId?` (debe ser ATENDIDA del mismo paciente), `piezas smallint[]` (FDI válidas: 11–18, 21–28, 31–38, 41–48, 51–55, 61–65, 71–75, 81–85), `presionSistolica?`, `presionDiastolica?`, `pulso?`, `comentario varchar(4000)`, `visibilidad` enum `EQUIPO | SOLO_DOCTORES | COMPARTIDA` (**por defecto `EQUIPO`**, como PE-12 aprobado; **nunca `COMPARTIDA` por defecto**: compartir es un comando aparte, §2.7 M6), `compartidaEn?`, `compartidaPorId?`, `editableHasta = creadoEn + 24 h`.
- **`notas_versiones`** (solo inserción): estado anterior en cada edición (PE-13).
- **`notas_adendas`** (solo inserción): `notaId`, `autorId`, `texto varchar(2000)`, `visibilidad` **propia** (por defecto `EQUIPO`; se comparte con el mismo comando explícito), `creadoEn`. Una adenda COMPARTIDA solo se ve si su nota también lo es.
- Índices: `(clinicaId, pacienteId, fechaAtencion DESC)`, GIN en `piezas` (filtro por pieza).
- Sin borrado: no hay endpoint DELETE; `borradoEn` existe por convención pero ninguna ruta lo escribe.

**Auditoría de lecturas (PE-16, PP-36)**: se reutiliza `auditoria` con acciones nuevas (`HISTORIA_LEIDA`, `NOTAS_LEIDAS`, `PLAN_LEIDO`, `ESTADO_CUENTA_LEIDO`, `PORTAL_*`), **una fila por petición** con `entidad='Paciente'`, `entidadId`, `cliente`. Columna nueva `auditoria.cuentaPacienteId uuid NULL` (actor paciente; `usuarioId` queda NULL). Eventos de cuenta sin clínica (login del portal) llevan `clinicaId NULL` → **se amplía la excepción documentada** del `clinicaId` nullable. Sin texto clínico (PE-18): solo ids, visibilidad, claves de alerta, montos.

### 1.4 Plan, cargos y abonos (PT)

**`catalogo_tratamientos`**: `nombre varchar(80)` único `(clinicaId, lower(nombre))`, `precioSugerido decimal(10,2) ≥ 0`, `activo`. Nunca se borra si está usado.

**`planes_tratamiento`**: `pacienteId`, `doctorTratanteId`, `estado` enum `PROPUESTO | ACEPTADO | RECHAZADO | VENCIDO | COMPLETADO`, `aceptadoEn/PorId/medio` (`MedioContacto`), `rechazoMotivoId` (catálogo `MOTIVO_RECHAZO_PLAN`) + `rechazoMotivoTexto`, `vencidoEn`, `reactivadoEn/PorId`, `creadoPorId`.
- Único parcial `(pacienteId, doctorTratanteId) WHERE estado IN ('PROPUESTO','ACEPTADO') AND borradoEn IS NULL` (PT-07).
- **Vencimiento (S4 del CTO)**: `base = max(última cita ATENDIDA del paciente, plan.creadoEn)`; vence si `base + 6 meses < now()` y tiene líneas PENDIENTES. Lo aplica el worker (A8).

**`planes_lineas`**: `planId`, `catalogoId`, `nombre` (copia), `piezas smallint[]`, `fechaProgramada date?`, `precio`, `descuento`, `montoCobrar` (CHECK `montoCobrar = precio − descuento`, `descuento ≤ precio`, todo ≥ 0), `precioMotivo varchar(200)?` (obligatorio si difiere del catálogo o hay descuento: RN-PT-02), `estado` enum `PENDIENTE | REALIZADA | QUITADA`, `realizadaEn date`, `realizadaPorId`, `quitadaMotivo`, `orden`.

**`planes_versiones`** (solo inserción): snapshot del plan + líneas en cada comando (PT-05).

**Cargos** (cambios aditivos en `cargos`):
- `TipoCargo` + `TRATAMIENTO`, `RESERVA`. `OrigenCargo` + `PLAN_TRATAMIENTO`, `RESERVA_PORTAL`.
- `planLineaId uuid NULL` + único parcial `(planLineaId) WHERE estado <> 'ANULADO' AND borradoEn IS NULL` (RN-PT-05: un cargo vigente por línea).
- Único parcial `(citaId) WHERE tipo='RESERVA' AND estado <> 'ANULADO' AND estado <> 'RETENIDO' AND borradoEn IS NULL`.
- `aplicadoComoAbonoEn timestamptz NULL`: se fija al **atender** una cita cuyo `ANTICIPO`/`RESERVA` tiene pagos; se limpia si `corregir-estado` saca la cita de ATENDIDA (PT-14).
- **Sync**: cargos `TRATAMIENTO` excluidos del pull (D6); `RESERVA` sí viaja.
- Tope: `PAGO_MONTO_MAXIMO` (Q 20 000) aplica al monto del cargo. **Una línea de tratamiento de más de Q 20 000 sería rechazada** → ver Riesgos R9.

**Pagos** (cambio aditivo): `pagos.cargoId DROP NOT NULL` ⇒ **abono a cuenta** (`pacienteId` obligatorio ya existe). Se mantienen el único de referencia y los CHECK. Abonos **excluidos del pull** (D6).

**Saldo (una sola fórmula, `src/modules/pagos/saldo.ts`)**
```
vigente(c)   = c.estado ∈ {PENDIENTE, PAGADO} y c.aplicadoComoAbonoEn = null
creditoLibre = Σ pagos vigentes con cargoId null
             + Σ pagos vigentes de cargos con aplicadoComoAbonoEn ≠ null y estado ∈ {PENDIENTE, PAGADO}
saldo        = Σ_{vigente(c)} (c.monto − pagos vigentes de c) − creditoLibre
```
`aplicarCreditosFifo(cargos, creditoLibre)` (pura) reparte el crédito a los cargos vigentes con saldo > 0, del más antiguo al más nuevo, y devuelve por cargo `cubiertoPorAbono`: lo usan el estado de cuenta y los totales del plan («pagado»). `Cargo.estado` almacenado sigue reflejando solo pagos directos (lo que ya usa la agenda). **PT-16**: `ficha.saldo` y estado de cuenta llaman a la misma función → prueba de propiedad obligatoria.

> Móvil: `cobros.dart` debe ignorar cargos con `aplicadoComoAbonoEn` (y sus pagos) y tratar `RESERVA` como `ANTICIPO`. Ese saldo local pasa a llamarse «Cobros de agenda»; el saldo total se ve en línea en «Estado de cuenta».

### 1.5 Cita SOLICITADA, reserva y comprobantes (PP-18..30)

- **Solape**: se recrean `citas_sin_solape_doctor`, `citas_sin_solape_sillon` y el índice `citas_activas_inicio_idx` con `estado IN ('SOLICITADA','AGENDADA','CONFIRMADA')` (en el índice parcial, forma `OR` por la regla B0 de Prisma). `ESTADOS_ACTIVOS` en `espacios.ts` y `evaluar-agendamiento.ts`, y `activa` en `espacios.dart`, añaden `SOLICITADA`. Casos nuevos en `docs/agenda/espacios-casos.json`.
- **Transiciones** (añadir a `transiciones.ts` y `transiciones-casos.json`): `(portal) → SOLICITADA`; `SOLICITADA → CONFIRMADA` (validar comprobante **o** aceptar sin pago); `SOLICITADA → CANCELADA` (clínica, sin cobro). Desde SOLICITADA: `atender`, `no-asistio`, `confirmar`, `reprogramar` → `TRANSICION_INVALIDA`; `PATCH` (sillón, doctor, motivo) sí. Una SOLICITADA a la hora de inicio **no cambia sola** (D3).
- `MedioContacto` + `PORTAL`. Cita creada por el portal: `canal = PORTAL`, `creadoPorId = estadoCambiadoPorId = cuentaPacienteId` (columnas sin FK; la UI lo distingue por `canal`).
- **Cobro al apartar**: paciente nuevo sin anticipo vigente → `ANTICIPO/PACIENTE_NUEVO` por `montoAnticipo` (regla existente); paciente nuevo **con** anticipo vigente → nada; paciente existente → `RESERVA/RESERVA_PORTAL` por `montoReserva` (copia, RN-AG-13). Monto 0 → sin cargo.
- **Cancelación** (reglas de §5.4 extendidas a `RESERVA`):
  | Situación de la reserva de esa cita | Cancela el paciente / NO_ASISTIO / reprogramar como cancelación | Cancela la clínica |
  |---|---|---|
  | Sin pagos vigentes | reserva → `ANULADO` **y** se genera el `CANCELACION` normal (con `sinCobro` solo G, como hoy) | reserva → `ANULADO`, sin cargo |
  | Con algún pago vigente | reserva → `RETENIDO` y **no** se genera `CANCELACION` (Kevin: la reserva lo reemplaza) | reserva → `aplicadoComoAbonoEn` (saldo a favor; propuesta, §9) |
  - La regla vive en **una sola función** de agenda (`cobros` de cancelación) usada por REST y push, con casos nuevos en `transiciones-casos.json` (o un `cobros-casos.json` compartido) para que el móvil la reproduzca igual en su vista optimista. *No verificado* si el móvil genera hoy el cargo `CANCELACION` en local o solo lo recibe por pull: M3 lo comprueba.
  - **Solo aplica a `RESERVA`.** Para `ANTICIPO` de paciente nuevo se mantiene la regla actual (`RETENIDO` + `CANCELACION`) salvo que Kevin decida extenderla (§9).
  - Corregir el estado saliendo de `CANCELADA`/`NO_ASISTIO`: la reserva `RETENIDO` vuelve a `PAGADO` (o `PENDIENTE`) como hoy el anticipo; no hay `CANCELACION` que anular.

**`comprobantes_portal`**: `citaId`, `cargoId`, `archivoId`, `monto`, `pagadoEn`, `medio` (no EFECTIVO), `referencia`, `estado` enum `PENDIENTE | VALIDADO | RECHAZADO`, `rechazoMotivo` enum `ILEGIBLE | MONTO_INCORRECTO | DEPOSITO_NO_ENCONTRADO | OTRO`, `revisadoPorId`, `revisadoEn`, `pagoId`. Único parcial `(citaId) WHERE estado='PENDIENTE'`.

### 1.6 Archivos

**`archivos`**: `clinicaId`, `proposito` enum `FOTO_PACIENTE | COMPROBANTE | LOGO_CLINICA | FIRMA_USUARIO`, `pacienteId?`, `claveObjeto varchar(200)` (`<clinicaId>/<proposito>/<uuid>`; sin nombres ni datos), `mime` (`image/jpeg | image/png`; **no se suben PDF** en el lanzamiento, §2.7 M7), `bytes int ≤ 5 MB`, `sha256 char(64)`, `subidoPorUsuarioId?`, `subidoPorCuentaId?`, `estado` enum `PENDIENTE | LISTO`, `borradoEn`. `Pago.comprobanteArchivoId` ya existe y apunta aquí.

### 1.7 Notificaciones al paciente

**`notificaciones_paciente`**: `clinicaId` (NULL en los avisos de cuenta: inicio de sesión y contraseña), `cuentaPacienteId`, `enlaceId`, `tipo` enum `SOLICITUD_APROBADA | SOLICITUD_DENEGADA | CITA_APARTADA | COMPROBANTE_RECIBIDO | COMPROBANTE_RECHAZADO | CITA_CONFIRMADA | CITA_CANCELADA | TUTOR_ACCESO_POR_TERMINAR | NUEVO_INICIO_SESION | PASSWORD_CAMBIADA | PASSWORD_TEMPORAL_ASIGNADA`, `sesionPortalId?` (para los avisos de sesión), `citaId?`, `leidaEn?`, `claveDedupe varchar(120)` única (p. ej. `CITA_CONFIRMADA:<citaId>:<version>`). **Sin texto**: el cliente compone «Clínica X · 14 ene · 10:00» con ids y datos que ya puede ver. Para `SOLICITUD_DENEGADA` la cuenta puede no tener enlace: `enlaceId` NULL y `clinicaId` de la solicitud.

### 1.8 Migraciones (todas aditivas; una por módulo; orden)

| # | Nombre | Contenido | Notas |
|---|---|---|---|
| M1 | `perfil_archivos` | columnas de `pacientes`, `clinicas`, `usuarios.firmaArchivoId`; `tutores_paciente`; `archivos`; enums nuevos | Sin cambios de sync. |
| M2 | `historia_clinica` | `historias_clinicas`, `historias_versiones`, `notas_*`; triggers solo-inserción; `auditoria.cuentaPacienteId` | El trigger de inmutabilidad de `auditoria` no impide `ADD COLUMN`; verificar en local. |
| M3a | `plan_enums` | `ALTER TYPE ... ADD VALUE` (`TipoCargo`, `OrigenCargo`, `TipoCatalogo.MOTIVO_RECHAZO_PLAN`, `MedioContacto.PORTAL`) | **Separada**: un valor de enum nuevo no se puede usar en la misma transacción que lo crea. |
| M3b | `plan_cuenta` | catálogo, planes, líneas, versiones; `cargos.planLineaId`, `cargos.aplicadoComoAbonoEn`, índices parciales que usan `'RESERVA'`; `pagos.cargoId DROP NOT NULL`; siembra del catálogo `MOTIVO_RECHAZO_PLAN` en clínicas existentes y en `inicializarAgendaClinica` | `DROP NOT NULL` es relajación, sin pérdida. |
| M4 | `portal` | `cuentas_paciente`, `enlaces_portal`, `solicitudes_portal`, `solicitudes_borrado_portal`, `sesiones_portal`, `refresh_tokens_portal`, `comprobantes_portal`, `notificaciones_paciente`; **DROP + ADD** de las dos exclusion constraints y del índice parcial con SOLICITADA | Antes de aplicar: `SELECT count(*) FROM citas WHERE estado='SOLICITADA'` debe ser 0 (hoy nadie las crea). Bloqueo corto de `citas`. |

Procedimiento B0 del backend: `migrate diff --from-config-datasource --to-schema` revisado a mano, `migrate diff` vacío tras aplicar. Ninguna migración borra columnas ni datos.

---

## 2. Auth de pacientes

### 2.1 Registro (todo pasa por el personal)

```mermaid
sequenceDiagram
  participant P as Persona (portal)
  participant API
  participant S as Personal
  P->>API: POST /portal/registro (slug, datos, password, términos)
  API->>API: valida, Argon2id SIEMPRE, ¿celular/correo libre?
  alt identificador libre
    API->>API: crea cuenta (sin enlaces) + solicitud PENDIENTE
  else identificador en uso
    API->>API: solo solicitud (cuentaId NULL, identificadorEnUso)
  end
  API-->>P: 202 {estado: EN_REVISION} (misma forma y tiempo)
  S->>API: GET /admin-portal/solicitudes/:id (con sugerencias por DPI/celular)
  S->>API: POST .../aprobar {pacienteId | crearPaciente, metodoVerificacion}
  API->>API: crea enlace + notificación SOLICITUD_APROBADA
```

- Menor de 18 en la solicitud TITULAR → 422 `MENOR_DE_EDAD` (no revela nada de terceros; el texto pide que lo haga el tutor).
- **Una solicitud pendiente por celular y clínica** (PP-05): si ya existe, se responde el mismo 202 sin crear nada (índice único parcial `(clinicaId, celular) WHERE estado='PENDIENTE'` en `solicitudes_portal`). Máx. 3 registros por celular al día.
- Portal desactivado o slug inexistente → **misma** respuesta 202 (no se revela qué clínicas existen; no se crea nada). El formulario solo muestra el nombre de la clínica vía `GET /portal/clinicas/:slug` que devuelve 404 uniforme si no está activo.
- `identificadorEnUso`: el personal ve «Ese celular/correo ya tiene cuenta» y lo resuelve por llamada (la persona entra con su cuenta y pide acceso a la clínica desde dentro). Nunca se le dice al solicitante.
- **Cuenta ya existente que pide otra clínica o un menor**: `POST /portal/solicitudes` autenticado (tipo TITULAR o TUTOR + datos del menor). Misma bandeja.
- **Aprobar** (**G: DOCTOR o ENCARGADA**, §2.7 A1; la ASISTENTE ve la bandeja pero no aprueba): elegir paciente existente (de las sugerencias o por búsqueda) **o** crear uno nuevo con los datos (y, para TUTOR, comprobar que el tutor figura en `tutores_paciente` del menor: si no, 422 `TUTOR_NO_REGISTRADO`); método de verificación obligatorio. Enlazar a un paciente **existente** exige que **DPI y fecha de nacimiento** declarados coincidan con la ficha (422 `IDENTIDAD_NO_COINCIDE`); el celular solo nunca basta. Paciente que ya tiene titular → 409 `PACIENTE_YA_ENLAZADO`. Si la cuenta es NULL (identificador en uso) no se puede aprobar: solo denegar. Denegar: motivo interno obligatorio.
- **Sugerencias**: `dpiHmac` igual, o `telefono` igual a un paciente **adulto** (ordenadas: DPI primero). Solo las ve el personal de esa clínica.
- Vencimiento a 30 d (worker) → `VENCIDA` + notificación `SOLICITUD_DENEGADA` neutra. Recordatorio a 72 h: derivado en la campana (A6).

### 2.2 Login, sesión y refresh (mismos mecanismos que el personal, tablas propias)

- `POST /portal/auth/login { identificador, password, dispositivoId, cliente }`; `identificador` = celular (`+502…` u 8 dígitos normalizados) **o** correo. Respuesta genérica 401 `CREDENCIALES_INVALIDAS` en todo fallo (incluye cuenta borrada o inexistente, con verificación Argon2 ficticia para igualar tiempos, como el login actual).
- Bloqueo: 5 fallos → 15 min (`intentosFallidos`, `bloqueadoHasta`); límite **10/min por IP** (`LIMITE_LOGIN`) y **por identificador** (`LimiteUsuarioService` con clave hash del identificador).
- Access JWT HS256 15 min, `aud = dentapp-portal`, `iss` propio, `sub = cuentaId`, `sid = sesionPortalId`, firmado con **`JWT_PORTAL_SECRET` obligatorio y distinto de `JWT_SECRET`** (`validateEnv` falla si faltan o son iguales; §2.7 M1).
- Refresh opaco rotado, SHA-256, reuso ⇒ revoca, gracia `REFRESH_GRACIA_S`, `FOR UPDATE` por sesión, límite `REFRESH_LIMITE_POR_MIN`. Web: cookie **`dentapp_prt`** (HttpOnly, Secure, SameSite=Strict, `Path=/api/v1/portal/auth`, validación de `Origin`); móvil: en el cuerpo.
- Duración (PP-15): WEB 12 h fijas + 30 min de inactividad **comprobada en el servidor** (`ultimaActividadEn`); MOVIL 30 d deslizante con **tope absoluto de 90 d** (§2.7 M5).
- **Sin 2.º factor** ni código por dispositivo nuevo (cambio de Kevin). Mitigaciones en §2.6.
- Login con cuenta **sin enlaces** → éxito; la app muestra «Tu solicitud está en revisión» (`GET /portal/cuenta` devuelve `solicitudes: [{clinicaNombre, estado}]`). Solo ve lo suyo.

### 2.3 Contraseña temporal (recuperación asistida)

- `POST /admin-portal/cuentas/:cuentaId/password-temporal` (**G: DOCTOR o ENCARGADA**, decisión del CTO §2.7 A1, sustituye a la matriz del criterio) solo si la cuenta tiene un enlace vigente en la clínica del actor (si no, 404). Cuerpo `{ metodoVerificacion, metodoTexto?, celular?, correo? }` (PP-14: en la misma acción se puede corregir el celular o correo de acceso; único → 409 `IDENTIFICADOR_NO_DISPONIBLE`). Devuelve la contraseña una vez (`Cache-Control: no-store`), caduca a `PASSWORD_TEMPORAL_HORAS` (72 h), `debeCambiarPassword`, revoca todas las sesiones portal de la cuenta y deja la notificación `PASSWORD_TEMPORAL_ASIGNADA`. Auditado con el método de verificación (sin la contraseña ni el identificador en claro).
- **Regla anti-fuga entre clínicas (nueva, importante)**: el personal de la clínica A conoce la contraseña temporal y podría entrar como el paciente y ver lo de la clínica B. Por eso el restablecimiento **suspende los enlaces de las demás clínicas** (`revocadoMotivo = SUSPENDIDO_RESTABLECIMIENTO`); el paciente ve «Para volver a ver tu información de Clínica B, pide a esa clínica que reactive tu acceso» y la clínica B lo reactiva desde su bandeja (`POST /admin-portal/enlaces/:id/reactivar`, con método de verificación). Hoy hay una sola clínica, así que el coste práctico es nulo.
- Con contraseña temporal la sesión **solo** puede usar `POST /portal/auth/password` y `POST /portal/auth/logout` (`GET`/`PATCH /portal/cuenta` también 403 `CAMBIO_PASSWORD_REQUERIDO`; §2.7 A2).
- Cambiar el celular/correo de la cuenta: el propio paciente (`PATCH /portal/cuenta`, pide la contraseña actual) o el personal **solo dentro de la acción de contraseña temporal** (que ya suspende los enlaces de otras clínicas). Nunca como edición suelta.

### 2.4 Separación estricta PACIENTE vs personal

1. `JwtAuthGuard` **decide la rama por la marca de la ruta**, no por el token: ruta `@Portal()` → verifica solo con `JWT_PORTAL_SECRET`, `aud`/`iss` exactos del portal → `SesionesPortalService.autenticar` → `req.cuenta = { id, sesionId, cliente, debeCambiarPassword }`; ruta `@Roles(...)` → verifica solo con `JWT_SECRET`, `aud`/`iss` exactos del personal → `req.usuario`. Nunca se rellenan ambos. Un token del portal presentado en una ruta del personal **no valida su firma ni su audiencia** en esa rama → **403** `ACCESO_DENEGADO` (se distingue leyendo `aud` sin confiar en él, solo para elegir el código; §2.7 M1).
2. `RolesGuard` y una **prueba de arranque** que recorre todas las rutas registradas: cada ruta lleva **exactamente una** marca de `@Public` / `@Portal` / `@Roles`; cero o dos → la app no arranca (y falla el e2e).
3. Controladores del portal en `src/modules/portal/**` con prefijo `/portal`; las rutas del personal para gestionar el portal usan `/admin-portal` (nunca `/portal`), para que la regla «PACIENTE solo `/portal/*`» sea literal (PP-16).
4. **`contextoPortal(cuenta, enlaceId)`** (único punto de resolución): carga el enlace `WHERE id = :enlaceId AND cuentaPacienteId = :cuenta AND revocadoEn IS NULL`, clínica con `portalActivo`, y, si `TUTOR`, que el menor tenga < 18; devuelve `{ clinicaId, pacienteId, relacion }` o 404 uniforme. Los servicios del portal **solo** reciben ese contexto, nunca ids del cliente para paciente o clínica.
5. DTOs de salida del portal **propios** (no se reutilizan los del personal): sin motivos internos (ajuste, exoneración, anulación, denegación), sin notas no compartidas, sin `creadoPorId`, sin datos de otras clínicas.
6. Prueba e2e de matriz: recorre **todas** las rutas registradas con un token de paciente (esperado 403 salvo `/portal/*`) y las `/portal/*` con un token de personal (esperado 403).

### 2.5 Límites (además del throttler global)

| Ruta | Límite |
|---|---|
| `POST /portal/registro` | 5/h por IP; 3/día por celular normalizado **y por IP** (la cuota es por par, para que nadie agote la de un tercero). Superado → **el mismo 202**, sin crear nada (§2.7 M3) |
| `POST /portal/auth/login` | 10/min por IP + 10/15 min por identificador; bloqueo por cuenta y por (cuenta, IP) (§2.7 M4) |
| Argon2 (login, registro, cambio de contraseña) | semáforo global de **3 cálculos simultáneos**; si no hay hueco en 2 s → 429 `DEMASIADOS_INTENTOS` (§2.7 M3) |
| `PATCH /portal/cuenta` (celular/correo) | pide contraseña; 3 cambios/día |
| `POST /portal/auth/refresh` | `REFRESH_LIMITE_POR_MIN` |
| `POST /portal/solicitudes` | 5/día por cuenta |
| Apartar cita | 5/h por cuenta (+ reglas de negocio PP-24) |
| Subir comprobante | 10/h por cuenta |
| Lecturas `/portal/*` | 120/min por cuenta |

### 2.6 Mitigaciones obligatorias: datos de salud protegidos solo con contraseña

Sin segundo factor (decisión de Kevin), la seguridad del portal descansa en este conjunto. Todas son **requisito de salida** de B3/B4/W3/M2 y tienen prueba en §8.2.

| # | Mitigación | Dónde se implementa |
|---|---|---|
| MP-1 | **Aprobación manual de toda cuenta** con método de verificación registrado; ninguna cuenta ve datos sin un enlace aprobado por el personal | §2.1, `enlaces_portal` |
| MP-2 | **Bloqueo** 5 fallos → 15 min por cuenta; **límites** 10/min por IP y por identificador; 401 genérico con tiempo igualado | §2.2, §2.5 |
| MP-3 | **Contraseña robusta**: ≥ 12, rechazo de comunes y de las que contienen el celular, nombre o correo (`password-politica.ts`) | B3 |
| MP-4 | **Sesiones web cortas**: 30 min de inactividad (aviso a los 28) y 12 h máximo; access token solo en memoria; refresh HttpOnly `SameSite=Strict`. Móvil: 30 d deslizante, tokens en el almacén seguro, rotación con detección de reuso | §2.2, §5 |
| MP-5 | **Avisos de inicio de sesión**: cada login exitoso crea la notificación `NUEVO_INICIO_SESION` (cliente WEB/MOVIL, nombre del dispositivo truncado, fecha; sin IP) visible en la campana del portal en **todos** los dispositivos de la cuenta, con el botón «¿No fuiste tú? Cerrar todas las sesiones y cambiar contraseña». También `PASSWORD_CAMBIADA` y `PASSWORD_TEMPORAL_ASIGNADA`. Si la cuenta tiene correo, el correo opcional (§4) se envía para estos tres avisos | B3 (+ B5 para el envío de correo) |
| MP-6 | **Sesiones visibles y revocables** («Mi cuenta → Sesiones», cerrar una o todas); cambiar la contraseña revoca las demás (PP-15) | §6.5 |
| MP-7 | **Auditoría de lecturas** del paciente (historia, notas, plan, estado de cuenta, archivos) igual que las del personal, con `cuentaPacienteId` y canal; el DOCTOR las ve en la bitácora | §1.3 |
| MP-8 | **Mínimo dato expuesto**: DPI solo con los 4 últimos dígitos, sin notas que no sean COMPARTIDA, sin motivos internos, URL de archivos de 5 min, `Cache-Control: no-store` en todas las respuestas `/portal/*` con datos clínicos o de cuenta | §2.4, §3 |
| MP-9 | **Pantalla protegida en la app**: `FLAG_SECURE` en las pantallas de historia, evolución, plan y estado de cuenta del paciente, y capa opaca al pasar a segundo plano (reutiliza la del personal) | M2 |
| MP-10 | **Revocación rápida por la clínica**: el personal revoca un enlace (G) o asigna contraseña temporal (G), lo que cierra todas las sesiones de la cuenta al instante (el guard lee la sesión de la BD en cada petición) | §2.3, §6.4 |
| MP-11 | **Alerta de abuso al personal**: una cuenta bloqueada 3 veces en 24 h aparece en `/avisos` como «Accesos fallidos repetidos» (solo nombre del paciente enlazado y conteo) | B5 |

Riesgo residual aceptado: contraseña reutilizada y filtrada en otro servicio. MP-5 y MP-11 permiten detectarlo; no lo previenen.

### 2.7 Cambios de seguridad (revisión de seguridad: APTO CON CAMBIOS; decisiones del CTO, 2026-12-18)

Prevalecen sobre cualquier texto anterior de este documento y sobre la matriz del criterio donde la contradigan.

**A1 — Aprobación y contraseñas temporales**
- Aprobar o denegar solicitudes, reactivar enlaces y emitir contraseñas temporales: **solo DOCTOR o ENCARGADA**. La ASISTENTE ve la bandeja (lectura) y puede llamar al paciente.
- `metodoVerificacion` enum cerrado `LLAMADA_NUMERO_FICHA` (llamada al celular **de la ficha**, nunca al declarado) | `PRESENCIAL_DPI`. Sin «otro».
- La pantalla de aprobación muestra **declarado vs ficha** lado a lado (nombres, fecha de nacimiento, DPI con los 4 últimos, celular parcial). Enlazar a un paciente existente exige **DPI y fecha de nacimiento coincidentes** (el servidor compara `dpiHmac` y la fecha) → si no, 422 `IDENTIDAD_NO_COINCIDE`; si la ficha no tiene DPI, solo `PRESENCIAL_DPI` y el personal registra el DPI en la ficha en la misma acción. El celular coincidente nunca basta.
- Contraseña temporal **generada por el servidor** con CSPRNG (`crypto.randomInt` sobre un alfabeto sin ambiguos, 14 caracteres); el personal nunca la teclea.
- Límite **5 acciones/h por actor** (aprobar + contraseña temporal + reactivar); la 6.ª → 429 y aviso al DOCTOR en `/avisos` («Actividad inusual en accesos del portal», actor y conteo).

**A2 — Suspensiones y contraseña temporal**
- `POST /admin-portal/enlaces/:id/reactivar` → 409 `CAMBIO_PASSWORD_PENDIENTE` mientras la cuenta tenga `debeCambiarPassword`.
- Con contraseña temporal solo `POST /portal/auth/password` y logout; `GET`/`PATCH /portal/cuenta` y todo lo demás → 403 `CAMBIO_PASSWORD_REQUERIDO`.
- Cuando el paciente cambia la contraseña, las clínicas con enlaces `SUSPENDIDO_RESTABLECIMIENTO` reciben el aviso «Paciente pide reactivar acceso» en `/avisos`.

**M1 — Tokens y rutas**: `JWT_PORTAL_SECRET` obligatorio y distinto; verificación por rama con `aud`/`iss` exactos (§2.4); exactamente una marca por ruta, comprobado al arrancar; token del portal en ruta del personal → 403.

**M2 — Subrecursos**: todo subrecurso (`citaId`, `planId`, `notaId`, `archivoId`, `comprobanteId`) se busca con `WHERE id = :id AND clinicaId = ctx.clinicaId AND pacienteId = ctx.pacienteId`; ausente → 404 uniforme. e2e cruzados: cuenta A con enlace de A pidiendo subrecursos de B, misma clínica y otra clínica.

**M3 — Registro e identificadores**: registro **siempre 202** (incluidas cuota superada, slug inexistente, identificador en uso, duplicado); la cuota por (celular, IP) impide agotar la de un tercero. `PATCH /portal/cuenta` exige la contraseña y permite 3 cambios/día. **Normalización única** (`src/common/identificadores.ts`): celular → `+502` + 8 dígitos; correo → trim + minúsculas + NFC; la usan registro, login, unicidad, sugerencias y límites. Semáforo de Argon2 (3) con 429.

**M4 — Bloqueo**: siempre 401 genérico (nunca «cuenta bloqueada»). Conteo por cuenta **y** por (cuenta, IP): 5 fallos → 15 min. **Progresivo** desde el 3.er bloqueo en 24 h: 1 h, luego 24 h; desde el 3.er bloqueo, aviso al personal (MP-11). Lista local de **10 000 contraseñas comunes** en el repo (archivo de datos, sin red). `TRUST_PROXY` fijado y probado para la cadena Cloudflare → Render (la IP real sale de `CF-Connecting-IP` solo si la petición viene del proxy; lo valida DevOps con el login real, como ya indica `docs/despliegue.md` §6.4).

**M5 — Sesión**: inactividad de 30 min aplicada **en el servidor** (`ultimaActividadEn` se actualiza en cada petición, como máx. una escritura por minuto; vencida → 401 `SESION_INVALIDA` y revocación `INACTIVIDAD`); móvil con tope absoluto de 90 d. **Web y API en el mismo sitio**: `app.<dominio>` y `api.<dominio>` (la cookie `SameSite=Strict` lo necesita; nunca `*.onrender.com` para el portal). Cierre de sesión: revoca en el servidor y borra token en memoria, `enlaceId` de `sessionStorage`, cachés de Riverpod/servicios y el PDF temporal del móvil.

**M6 — Exposición mínima y notas**: el portal serializa con **DTOs de lista blanca** (campo no listado = no sale; prueba que compara las claves de cada respuesta con la lista). Alertas MANUAL solo si `visiblePaciente`. Notas y adendas nacen `EQUIPO` (PE-12) y **nunca** `COMPARTIDA` por defecto; compartir es el comando `POST /notas/:id/compartir` (y `/adendas/:id/compartir`) con diálogo de advertencia («El paciente verá este texto tal como está escrito») y auditoría `NOTA_COMPARTIDA`; dejar de compartir, `NOTA_DESCOMPARTIDA`. `PATCH /notas/:id` ya **no** acepta `visibilidad: COMPARTIDA`.

**M7 — Archivos**: comprobantes y fotos solo **JPEG/PNG re-codificados**; **sin subida de PDF** (el único PDF es el del plan, generado por el servidor). `sharp` con `limitInputPixels` **16 MP**, `sharp.concurrency(1)` y cola de **2** trabajos (el 3.º → 429). Subir comprobante solo con enlace aprobado y cita propia SOLICITADA. Descarga: URL prefirmada de **5 min**; como la documentación de R2 consultada no confirma que acepte los parámetros `response-cache-control`/`response-content-disposition` en URLs prefirmadas (*No verificado*), el objeto se guarda con `CacheControl: private, no-store` y `ContentDisposition` en el `PutObject` (R2 conserva y devuelve los metadatos HTTP del objeto). Si la prueba de B1 muestra que R2 no devuelve `no-store`, se cambia a **descarga por la API** (`GET .../archivos/:id/contenido`, transmitida, `no-store`). `Referrer-Policy: no-referrer` en web y API. Sin antivirus: **riesgo aceptado y documentado** (mitigado por re-codificación de imágenes y ausencia de PDF subidos).

**M8 — Cambios de credenciales**: cambio de contraseña, celular o correo (por el paciente o en la contraseña temporal) → aviso al personal de las clínicas enlazadas en `/avisos` y notificación al paciente; si cambió el correo, el correo opcional va a la dirección **anterior**.

**B1** — Fallos del portal (login, 401/403/404 de `/portal/*`, registro rechazado por cuota) se auditan **sin identificadores** (ni celular, ni correo, ni contraseña; solo resultado, IP truncada y `cuentaPacienteId` si se conoce). El personal (G) puede revocar un enlace TUTOR (`TUTOR_REVOCADO`); el ex-tutor no ve nada del paciente tras la mayoría de edad o la revocación.

**B2** — `Cache-Control: no-store` también en **errores** y en el **PDF** de `/portal/*` y de `/admin-portal/*`. En Cloudflare, regla de **bypass de caché** para `api.<dominio>/*` (DE).

**Play Store y legal**: el registro guarda `terminosVersion` y `privacidadVersion` aceptadas (rechazo 422 si no coinciden con las vigentes). URL web pública **`/portal/solicitar-borrado`** (sin sesión): formulario con celular o correo y clínica → siempre la misma respuesta; crea `solicitudes_borrado_portal` y un aviso al personal, que verifica identidad y ejecuta el borrado. **Borrar la cuenta** (paciente con su contraseña, o personal G tras verificar): elimina de verdad la cuenta, sus enlaces, sesiones y refresh, notificaciones y solicitudes (excepción explícita a `borradoEn`: es un borrado exigido por Play Store); la clínica conserva el expediente (`Paciente`, historia, notas, plan, cargos, pagos, comprobantes). La bitácora conserva solo el id de la cuenta borrada (inmutable).

---

## 3. Archivos (R2)

- **Bucket privado** por entorno (`dentapp-pruebas`, `dentapp-prod`), sin dominio público ni `r2.dev`. Token de API de R2 con permiso **solo sobre ese bucket** (lectura/escritura de objetos). Variables: `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`, `ARCHIVOS_URL_TTL_S=300`. Cliente `@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner` contra `https://<cuenta>.r2.cloudflarestorage.com` (*No verificado*: el implementador debe confirmar con Context7 la versión compatible con CJS/Node 22 y la firma prefirmada en R2).
- **Subida por la API** (`multipart/form-data`, `FileInterceptor` de `@nestjs/platform-express` con `limits.fileSize = 5 MB`, en memoria): 
  1. Tipo por **bytes mágicos**, solo JPEG `FF D8 FF` y PNG `89 50 4E 47 0D 0A 1A 0A`; **no se aceptan PDF** (§2.7 M7). Nunca por extensión ni `Content-Type`.
  2. **Re-codificar siempre** con `sharp` (`limitInputPixels` **16 MP**, `sharp.concurrency(1)`, cola de **2** trabajos y la 3.ª petición → 429, rotación EXIF aplicada, **metadatos eliminados**: quita GPS) a JPEG/PNG. *Riesgo de instalación*: `sharp` es nativo; confirmar binario para macOS Intel/Node 22 y Linux del Dockerfile (R10).
  3. Sin antivirus: riesgo aceptado y documentado (§2.7 M7).
  4. `sha256`, `PutObject` con `ContentType`, **`CacheControl: private, no-store`** y `ContentDisposition: inline` fijados por el servidor; fila `archivos` `LISTO` en la misma petición. Si la escritura en BD falla tras subir, el objeto queda huérfano y lo purga el worker (objetos sin fila de más de 24 h; se listan por prefijo de clínica).
- **Descarga**: `GET .../archivos/:id/url` autoriza (clínica + `pacienteId` del contexto + propósito + rol/enlace) y devuelve `{ url, expiraEn }` prefirmada **5 min**. Las cabeceras salen de los metadatos guardados en el objeto (no de parámetros `response-*`, no confirmados en la documentación de R2). Prueba obligatoria de B1 contra R2 real: si la respuesta no trae `no-store`, se usa `GET .../archivos/:id/contenido` (la API transmite el objeto con `no-store`) y se retira la URL prefirmada. Auditado (`ARCHIVO_URL_EMITIDA`, solo ids). La URL nunca se guarda en BD, logs ni `localStorage`. `Referrer-Policy: no-referrer` en web y API.
- **Quién ve qué**: FOTO_PACIENTE → personal de la clínica (y el propio paciente en «Mis datos»); COMPROBANTE → personal de la clínica y la cuenta que lo subió; LOGO/FIRMA → personal (se incrustan en el PDF en el servidor).
- **CSP web**: añadir `img-src` y `frame-src`/`connect-src` para `https://*.r2.cloudflarestorage.com` (aviso al equipo de despliegue web: `DentApp-FrontEnd` README de cabeceras).
- **Respaldo (DE-03)**: R2 no tiene respaldo automático; copia diaria del bucket a un segundo bucket con versión (*No verificado* cómo: rclone desde un cron de Render o Lifecycle/«Object versioning» si R2 lo ofrece; lo decide DevOps).
- **PDF del plan**: generado al vuelo con **pdfkit** (JS puro, sin Chrome) y Roboto embebida (licencia Apache 2.0, ya está en la web); siempre tema claro (TE-04). `GET /planes/:id/pdf` y `GET /portal/enlaces/:enlaceId/planes/:planId/pdf` responden `application/pdf` con `Cache-Control: no-store`. Incluye saldo (no hace falta PDF de estado de cuenta aparte; si Kevin lo pide, es el mismo generador).

---

## 4. Notificaciones

| Destino | Mecanismo | Contenido |
|---|---|---|
| **Personal — web (campana nueva)** y **móvil (campana existente)** | `GET /avisos` (P) calculado en vivo, sondeo cada 2 min con la app/pestaña en primer plano | `solicitudesPortal` (pendientes; marca `vencida72h`), `comprobantesPorValidar`, `citasSinPago` (SOLICITADA con `inicio − now ≤ 24 h`, incluidas las ya pasadas), `planesVencidos` (vencidos en los últimos 7 días). Ids, fechas y nombres del paciente (el personal ya los ve). Sin tabla, sin «leído»: desaparecen al resolverse |
| **Paciente — portal web y app** | `notificaciones_paciente` + `GET /portal/notificaciones` (sondeo al abrir y cada 2 min) | Tipos de §1.7, sin texto |
| **Correo opcional** (PP-10, MP-5) | `CorreoService` con implementación **nula por defecto**; si el correo está configurado (desde 2026-12-30: `BREVO_API_KEY`, API HTTPS de Brevo, no SMTP), envía después del commit un texto genérico («Tienes un aviso nuevo en DentApp», «Se inició sesión en tu cuenta», «Tu solicitud fue revisada»), sin datos clínicos, sin nombre de la clínica en el asunto, un intento y sin bloquear nada | Lo pide el criterio aprobado, pero no bloquea: se construye la interfaz y el envío SMTP (`nodemailer`); se activa cuando Kevin elija proveedor SMTP. Sin proveedor, el portal funciona igual |

- **«24 h antes sin pago»**: no hay job: es la condición de la consulta de `citasSinPago` (A6). Es idempotente y no puede cancelar nada (D3: nunca se cancela sola). Para el caso «apartó con menos de 24 h», la alerta aparece de inmediato por la misma condición.
- **Campana móvil**: hoy muestra `ConflictoLocal` (local). Se añade una sección «Portal» que consulta `/avisos` solo con red (no se guarda en ObjectBox). **Campana web**: componente `dentapp-campana` nuevo; su inserción en la barra depende del shell del rediseño v2 (coordinar).
- **Worker `TareasWorker`** (`src/modules/avisos/tareas.worker.ts`), cada `TAREAS_INTERVALO_MS` (5 min), `pg_try_advisory_lock(<constante>)`, desactivable con `TAREAS_WORKER_ACTIVO=false` (los e2e llaman a `tick`):
  1. Planes → `VENCIDO` (`UPDATE ... WHERE estado IN (PROPUESTO, ACEPTADO) AND base + 6 meses < now() AND tiene pendientes`), uno por uno bajo `bloquearClinica`, con versión, snapshot y bitácora `PLAN_VENCIDO` (actor sistema).
  2. Solicitudes `PENDIENTE` de más de 30 d → `VENCIDA` + notificación.
  3. Enlaces TUTOR: a 30 d de los 18 → notificación `TUTOR_ACCESO_POR_TERMINAR` (`claveDedupe` = `TUTOR18:<enlaceId>`); al cumplir 18 → `revocadoMotivo = MAYORIA_EDAD`.
  4. Archivos huérfanos y `PENDIENTE` > 24 h → borrado del objeto y de la fila.
  Repetir un tick no produce efectos dobles (condiciones + únicos).

---

## 5. Portal: web y móvil

### 5.1 Web (mismo proyecto Angular, A4)
- Rutas públicas: `/p/:slug` (inicio con nombre de la clínica, «Entrar» y «Crear cuenta»), `/p/:slug/registro`, `/portal/entrar`, `/portal/solicitar-borrado` (formulario sin sesión, URL de borrado para Play Store), `/portal/eliminar-cuenta` (página pública con instrucciones; URL para Play Store).
- Rutas con sesión de paciente (`portalGuard`): `/portal` (selector «Clínica» y «Ver: Yo / menor» = elegir `enlaceId`), `/portal/citas`, `/portal/apartar`, `/portal/citas/:id/comprobante`, `/portal/mis-datos`, `/portal/historia`, `/portal/evolucion`, `/portal/plan`, `/portal/estado-de-cuenta`, `/portal/avisos`, `/portal/mi-cuenta` (sesiones, contraseña, eliminar).
- `core/portal/`: `PortalAuthService` (token en memoria; **no** comparte estado con `AuthService`), `portalInterceptor` (solo añade Bearer a `/portal/*`), `BroadcastChannel('dentapp-portal')` y `navigator.locks('dentapp-portal-refresh')` (nombres distintos al personal), `withCredentials` solo en `/portal/auth/refresh|logout|login`. El `authInterceptor` del personal debe **excluir** `/portal/*` (si no, adjuntaría el token del personal).
- `enlaceId` activo en `sessionStorage` (no es secreto; se revalida en el servidor).
- Inactividad 28/30 min reutilizando `InactividadService` parametrizado.

### 5.2 Móvil (misma app, A5)
- Pantalla de entrada con dos opciones: «Soy paciente» (celular o correo + contraseña) y «Soy del personal» (flujo actual con MFA). Registro: pide **código de la clínica** (`slug`) escrito o abre el enlace en el navegador; App Links fuera del lanzamiento.
- `tipoSesion` en `flutter_secure_storage`; `decidirRedireccion` ramifica: PACIENTE → `/portal/**`; nunca abre `SyncService`, `AlmacenAgenda`, PIN ni tope de 2 días. Si hay datos locales de otro dueño, regla de borrado UX-3 (PP-16b). `ObjectBox` se sigue abriendo en `main.dart` (vacío para el paciente); **no se escribe nada**.
- `features/portal/`: `data/portal_api.dart` (dio, interceptor propio que renueva solo ante 401 `SESION_INVALIDA` contra `/portal/auth/refresh`), Riverpod `Notifier` con caché en memoria, `presentation/`.
- Personal: perfil, historia, notas, plan y estado de cuenta en línea (`features/pacientes`, `historia_clinica`, `plan_tratamiento`) — sin red: datos personales del caché de agenda + «Necesitas conexión para ver la historia» (PE-17).
- Archivos: elegir foto/PDF y compartir PDF necesitan paquetes nuevos (`image_picker`, `file_picker`, `share_plus`) **en versiones compatibles con Dart 3.4.4, exactas, sin `^`** — *No verificado*; el especialista móvil debe fijarlas con evidencia antes de empezar. El PDF se descarga a un archivo temporal, se comparte y se borra.
- `FLAG_SECURE` en pantallas de historia/notas del personal y del portal (salud) — propuesta; hoy solo MFA.

---

## 6. Contratos REST por módulo (prefijo `/api/v1`)

Convenciones de `docs/api/agenda.md` §1 (errores, 404 uniforme, dinero string, `versionEsperada`, `opId` en comandos que escriben entidades de negocio, lista blanca estricta, instantes UTC, fechas `YYYY-MM-DD` en zona de la clínica). Roles: **P** = personal (DOCTOR, ENCARGADA, ASISTENTE), **G** = DOCTOR+ENCARGADA, **D** = DOCTOR, **PAC** = cuenta de paciente (`@Portal`). El backend publica estos contratos en `DentApp-BackEnd/docs/api/lanzamiento.md` y los copia a web y móvil.

### 6.1 Pacientes (perfil) — módulo `pacientes`
| Ruta | Rol | Cuerpo / respuesta |
|---|---|---|
| `GET /pacientes/:id/perfil` | P | `PerfilDto { paciente (con dpi completo, correo, ocupacion, estadoCivil, municipioCodigo, fotoArchivoId, edad, esMenor), tutores[], alertas[] (claves), resumen: { saldo, planesActivos } }` · auditado |
| `PATCH /pacientes/:id` (amplía el actual) | P | + `dpi?` (13 díg.; null lo quita), `correo?`, `ocupacion?`, `estadoCivil?`, `municipioCodigo?` · 409 `DPI_DUPLICADO` `detalle.paciente {id, nombres, apellidos}` · 422 `DPI_INVALIDO`, `MUNICIPIO_INVALIDO`, `TUTOR_REQUERIDO` (menor sin tutor) |
| `PUT /pacientes/:id/tutores` | P | `{ versionEsperada, tutores: [{ id?, nombre, parentesco, celular, dpi? }] }` (≤ 3) |
| `POST /pacientes/:id/foto` | P | multipart `archivo` → `{ archivoId, version }` · 422 `ARCHIVO_TIPO_NO_PERMITIDO`, 413 `ARCHIVO_MUY_GRANDE` |
| `GET /archivos/:id/url` | P | `{ url, expiraEn }` |
| `GET /catalogos/municipios` | P, público para el portal | lista fija (S1) |

### 6.2 Historia clínica — módulo `historia-clinica`
| Ruta | Rol | Notas |
|---|---|---|
| `GET /pacientes/:id/historia` | P (ENCARGADA/ASISTENTE solo lectura) | `{ formularioVersion, datos, alertas, version, actualizadoEn, actualizadoPor }` o `null` · auditado |
| `PUT /pacientes/:id/historia` | D | `{ versionEsperada (0 si no existe), formularioVersion: 1, datos: HistoriaV1, alertasManuales: { agregar[], quitar[] } }` · 403 para ENCARGADA/ASISTENTE · 409 `VERSION_DESACTUALIZADA` · 422 `FORMULARIO_INVALIDO` |
| `GET /pacientes/:id/historia/versiones` | D | `[{ version, autor, creadoEn }]`; `GET .../versiones/:v` el snapshot |
| `GET /pacientes/:id/notas?pieza&doctorId&cursor` | P | filtra por visibilidad según rol (SOLO_DOCTORES solo D); `[{ nota, adendas[] }]`, página de 20 · auditado |
| `POST /pacientes/:id/notas` | D | `{ id, fechaAtencion, citaId?, piezas?, presion?, pulso?, comentario, visibilidad?: EQUIPO\|SOLO_DOCTORES }` (por defecto `EQUIPO`; `COMPARTIDA` → 422 `VISIBILIDAD_INVALIDA`) · 422 `PIEZA_INVALIDA`, `CITA_NO_VALIDA` |
| `PATCH /notas/:id` | D (autor) | `{ versionEsperada, comentario?, piezas?, visibilidad?: EQUIPO\|SOLO_DOCTORES }` · 409 `NOTA_NO_EDITABLE` (pasaron 24 h o no es autor) |
| `POST /notas/:id/compartir` · `/dejar-de-compartir` | D | `{ versionEsperada, confirmado: true }` (la UI muestra la advertencia) · auditado `NOTA_COMPARTIDA` / `NOTA_DESCOMPARTIDA` |
| `POST /notas/:id/adendas` | D | `{ texto, visibilidad?: EQUIPO\|SOLO_DOCTORES }` |
| `POST /adendas/:id/compartir` · `/dejar-de-compartir` | D | igual que las notas; solo visible en el portal si la nota también es COMPARTIDA |
| `PUT /pacientes/:id/historia` (añadido) | D | `alertasManuales.agregar[]` lleva `{ clave, visiblePaciente }` |

### 6.3 Plan y estado de cuenta — módulos `plan-tratamiento`, `pagos`, `reportes`
| Ruta | Rol | Notas |
|---|---|---|
| `GET/POST /tratamientos` · `PATCH /tratamientos/:id` | G (GET: P) | `{ nombre, precioSugerido, activo }` · 409 `NOMBRE_DUPLICADO` |
| `GET /pacientes/:id/planes` | P | lista con totales |
| `GET /planes/:id` | P | `PlanDto { estado, doctorTratante, lineas[], totales: { total, descuento, realizado, pendientePorRealizar, pagado, saldo }, venceEn }` · auditado |
| `POST /pacientes/:id/planes` | P | `{ opId, id, doctorTratanteId, lineas: LineaIn[] }` · 409 `PLAN_ACTIVO_EXISTE` |
| `POST /planes/:id/lineas` · `PATCH /planes/:id/lineas/:lineaId` · `POST .../lineas/:lineaId/quitar` | P (precio≠catálogo o descuento: G) | `LineaIn { catalogoId, piezas?, fechaProgramada?, precio?, descuento?, montoCobrar?, precioMotivo? }` · 403 `ACCION_NO_PERMITIDA` · 409 `LINEA_NO_EDITABLE` (realizada) |
| `POST /planes/:id/aceptar` | P | `{ opId, versionEsperada, medio: EN_PERSONA\|LLAMADA }` |
| `POST /planes/:id/rechazar` | P | `{ opId, versionEsperada, motivoId, motivoTexto? }` |
| `POST /planes/:id/reactivar` | G | VENCIDO → PROPUESTO |
| `POST /planes/:id/lineas/:lineaId/realizar` | P | `{ opId, versionEsperada, realizadaEn, realizadaPorId? }` → genera cargo `TRATAMIENTO` (`id = uuidv5(opId,"cargo")`); si todas realizadas → COMPLETADO |
| `POST /planes/:id/lineas/:lineaId/corregir` | G | `{ opId, versionEsperada, motivo, realizadaEn?, montoCobrar? }` · 409 `CARGO_CON_PAGOS` si el cargo tiene pagos directos |
| `GET /planes/:id/pdf` | P | `application/pdf` |
| `POST /pacientes/:id/abonos` | P | `{ opId, id, monto, pagadoEn, medio, referencia? }` (mismas validaciones de pago; no tope por saldo) |
| `GET /pacientes/:id/estado-cuenta` | P | `{ movimientos: [{ fecha, tipo: CARGO\|PAGO\|ABONO, cargoTipo?, estado, monto, cubiertoPorAbono?, saldoAcumulado, motivos? (solo G) }], saldo, retenido? (G) }` · auditado |
| `POST /pagos/:id/comprobante` | P | multipart (solo JPEG/PNG); adjunta comprobante a un pago existente (PP-30b) |

### 6.4 Portal — gestión por el personal (`/admin-portal`, módulo `portal`)
| Ruta | Rol | Notas |
|---|---|---|
| `GET /admin-portal/configuracion` · `PUT` | G | `{ versionEsperada, portalActivo, portalSlug, portalMediosPago, portalTelefono, montoReserva, portalAnticipacionMinHoras }` · 409 `SLUG_EN_USO` |
| `GET /admin-portal/solicitudes?estado` | P (lectura) | `[{ id, tipo, declarado: { nombres, apellidos, fechaNacimiento, dpiFinal, celularParcial }, identificadorEnUso, creadoEn, sugerencias: [{ pacienteId, ficha: { nombres, apellidos, fechaNacimiento, dpiFinal, telefonoParcial }, coincidePor: DPI\|CELULAR\|AMBOS, coincideFechaNacimiento }] }]` (declarado vs ficha, §2.7 A1) |
| `POST /admin-portal/solicitudes/:id/aprobar` | **G** | `{ versionEsperada, pacienteId? , crearPaciente?: { opId, id, origenId, ... }, metodoVerificacion: LLAMADA_NUMERO_FICHA\|PRESENCIAL_DPI, dpiFicha? }` · 409 `PACIENTE_YA_ENLAZADO`, `SOLICITUD_RESUELTA` · 422 `IDENTIDAD_NO_COINCIDE`, `TUTOR_NO_REGISTRADO`, `CUENTA_NO_DISPONIBLE` · 429 (5/h por actor) |
| `POST /admin-portal/solicitudes/:id/denegar` | **G** | `{ versionEsperada, motivo }` |
| `GET /admin-portal/pacientes/:id/accesos` | P | enlaces vigentes de **esta** clínica: `[{ enlaceId, relacion, cuenta: { nombres, celularParcial }, aprobadoEn, suspendido }]` |
| `POST /admin-portal/enlaces/:id/revocar` · `/reactivar` | G | `{ motivo }` (incluye `TUTOR_REVOCADO`) / `{ metodoVerificacion }` · reactivar → 409 `CAMBIO_PASSWORD_PENDIENTE` |
| `POST /admin-portal/cuentas/:cuentaId/password-temporal` | **G** | `{ metodoVerificacion, celular?, correo? }` → `{ passwordTemporal (generada por el servidor), expiraEn }` · 429 (5/h por actor) · ver 2.3 |
| `GET /admin-portal/solicitudes-borrado` · `POST .../:id/ejecutar` · `/descartar` | G | borrado de cuenta pedido por la web pública; `ejecutar` exige `{ cuentaId, metodoVerificacion }` |
| `GET /admin-portal/comprobantes?estado=PENDIENTE` | P | `[{ id, cita {id, inicio, doctorId}, paciente {id, nombres, apellidos}, monto, pagadoEn, medio, referencia, archivoId }]` |
| `POST /admin-portal/comprobantes/:id/validar` | P | `{ opId, versionEsperada, monto, pagadoEn, medio, referencia }` → `Pago` (con `comprobanteArchivoId`) + cita CONFIRMADA + notificación · 409 `REFERENCIA_DUPLICADA` |
| `POST /admin-portal/comprobantes/:id/rechazar` | P | `{ versionEsperada, motivo: ILEGIBLE\|... }` → cita sigue SOLICITADA |
| `POST /agenda/citas/:id/aceptar-sin-pago` | P | `{ opId, versionEsperada }` SOLICITADA → CONFIRMADA; la reserva queda PENDIENTE |
| `POST /agenda/citas/:id/rechazar-solicitud` | P | `{ opId, versionEsperada, motivoCancelacionId }` SOLICITADA → CANCELADA (CLINICA, sin cobro, reserva sin pagar → ANULADO). Ruta propia porque hoy `canceladaPor=CLINICA` es solo G y PP-29 se lo permite al personal |
| `GET /avisos` | P | §4 |

Estos tres comandos de cita son **solo REST en línea** (no se añaden al push de sync).

### 6.5 Portal — paciente (`/portal`, `@Portal`)
| Ruta | Notas |
|---|---|
| `GET /portal/clinicas/:slug` *(público)* | `{ nombre, logoUrl? }` o 404 |
| `POST /portal/registro` *(público)* | `{ ..., terminosVersion, privacidadVersion }` → 202 `{ estado: "EN_REVISION" }` siempre (también con cuota superada, slug inexistente o duplicado) · 422 solo por validación de forma propia: `MENOR_DE_EDAD`, `PASSWORD_DEBIL`, `TERMINOS_DESACTUALIZADOS` · 429 solo por el semáforo de Argon2 |
| `POST /portal/solicitar-borrado` *(público)* | `{ clinicaSlug, identificador }` → 202 siempre; crea `solicitudes_borrado_portal` y aviso al personal |
| `POST /portal/auth/login` · `/refresh` · `/logout` *(públicos salvo logout)* | ver 2.2. Login → `{ accessToken, refreshToken? (MOVIL), debeCambiarPassword }`; la cuenta se lee después con `GET /portal/cuenta` (prohibido con contraseña temporal) |
| `POST /portal/auth/password` | `{ passwordActual, passwordNueva }` (revoca las demás sesiones; avisa al personal y a las clínicas suspendidas, M8/A2) |
| `GET /portal/cuenta` · `PATCH /portal/cuenta` · `DELETE /portal/cuenta` | `CuentaDto { nombres, apellidos, celular, correo, enlaces: [{ enlaceId, clinica {nombre, telefono}, relacion, paciente {nombres}, suspendido }], solicitudes: [{ clinicaNombre, estado }] }` · PATCH `{ passwordActual, celular?, correo? }` (3/día) · DELETE pide `{ password }` y borra cuenta, enlaces, sesiones, notificaciones y solicitudes · los tres → 403 `CAMBIO_PASSWORD_REQUERIDO` con contraseña temporal |
| `GET /portal/auth/sesiones` · `DELETE /portal/auth/sesiones/:id` | |
| `POST /portal/solicitudes` | `{ clinicaSlug, tipo, menor? }` → 202 |
| `GET /portal/enlaces/:e/configuracion` | `{ montoReserva, esNuevo, montoAnticipo, mediosPago, telefono, anticipacionMinHoras }` |
| `GET /portal/enlaces/:e/doctores` | `[{ id, nombre }]` activos |
| `GET /portal/enlaces/:e/espacios?desde&hasta&doctorId?` | mismo servicio de espacios (≤ 30 días, desde `now + anticipación`), `{ dias: [{ fecha, tramos: [{ inicio, doctorIds }] }] }`, sin `citasActivas` ni datos de pacientes |
| `GET /portal/enlaces/:e/citas` | `[{ id, inicio, fin, doctor, estado, estadoPortal: APARTADA_PAGO_PENDIENTE\|APARTADA_EN_REVISION\|CONFIRMADA\|..., cobroPendiente? }]` |
| `POST /portal/enlaces/:e/citas` | `{ opId, id, inicio, doctorId? (null = Cualquiera, el servidor elige el primero libre del tramo), motivo? }` → `{ cita, cargo? }` · 409 `HORARIO_NO_DISPONIBLE` (solape, bloqueo, fuera de horario o anticipación: un solo código, no revela el porqué), `LIMITE_CITAS` (PP-24) · 404 si el portal está inactivo |
| `POST /portal/enlaces/:e/citas/:id/comprobantes` | multipart `archivo` + `monto, pagadoEn, medio, referencia` · 409 `COMPROBANTE_EN_REVISION`, `CITA_NO_ADMITE_COMPROBANTE` |
| `GET /portal/enlaces/:e/perfil` | datos personales (sin DPI completo: `dpiFinal`) |
| `GET /portal/enlaces/:e/historia` | antecedentes, alergias, medicamentos, alertas (sin historial de versiones) |
| `GET /portal/enlaces/:e/notas` | solo `COMPARTIDA` (+ sus adendas): `{ fechaAtencion, doctor, piezas, comentario }` |
| `GET /portal/enlaces/:e/planes` · `/planes/:id` · `/planes/:id/pdf` | sin `precioMotivo` ni motivos internos |
| `GET /portal/enlaces/:e/estado-cuenta` | sin motivos |
| `GET /portal/enlaces/:e/archivos/:id/url` | solo comprobantes propios y su foto (o `/contenido` si R2 no devuelve `no-store`, M7) |
| `GET /portal/notificaciones` · `POST /portal/notificaciones/leidas` | `{ ids[] }` |

Todas las respuestas `/portal/*` y `/admin-portal/*`, **incluidos errores y PDF**, llevan `Cache-Control: no-store` (§2.7 B2). Los DTOs del portal son de lista blanca (M6).

Errores nuevos (añadir a la lista cerrada): `DPI_DUPLICADO`, `DPI_INVALIDO`, `MUNICIPIO_INVALIDO`, `TUTOR_REQUERIDO`, `TUTOR_NO_REGISTRADO`, `FORMULARIO_INVALIDO`, `PIEZA_INVALIDA`, `CITA_NO_VALIDA`, `NOTA_NO_EDITABLE`, `PLAN_ACTIVO_EXISTE`, `LINEA_NO_EDITABLE`, `CARGO_CON_PAGOS`, `SLUG_EN_USO`, `PACIENTE_YA_ENLAZADO`, `SOLICITUD_RESUELTA`, `CUENTA_NO_DISPONIBLE`, `MENOR_DE_EDAD`, `CREDENCIALES_INVALIDAS` (si no existe ya con otro nombre en auth: reutilizar el del personal), `IDENTIFICADOR_NO_DISPONIBLE`, `HORARIO_NO_DISPONIBLE`, `LIMITE_CITAS`, `COMPROBANTE_EN_REVISION`, `CITA_NO_ADMITE_COMPROBANTE`, `ARCHIVO_TIPO_NO_PERMITIDO` (422), `ARCHIVO_MUY_GRANDE` (413), `IDENTIDAD_NO_COINCIDE` (422), `CAMBIO_PASSWORD_PENDIENTE` (409), `VISIBILIDAD_INVALIDA` (422), `TERMINOS_DESACTUALIZADOS` (422). `CAMBIO_PASSWORD_REQUERIDO` (403) y `DEMASIADOS_INTENTOS` (429) se reutilizan.

Variables de entorno nuevas (en `.env.example`, `env.validation.ts` y `render.yaml` con `sync:false`): `DPI_HMAC_KEY`, `DATOS_PERSONALES_KEY`, **`JWT_PORTAL_SECRET` (obligatoria, ≥ 32 bytes, distinta de `JWT_SECRET`)**, `PORTAL_PRIVACIDAD_VERSION`, `ARGON2_MAX_CONCURRENTES=3`, `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`, `ARCHIVOS_URL_TTL_S`, `TAREAS_WORKER_ACTIVO`, `TAREAS_INTERVALO_MS`, `PORTAL_TERMINOS_VERSION`. CSP de la web: dominio de R2.

---

## 7. Workstreams paralelos

### 7.1 Orden de dependencias
```mermaid
flowchart LR
  B0[B0 Esquema + migraciones + contrato lanzamiento.md + env + acciones auditoría] --> B1 & B2 & B3 & B4
  B3[B3 Auth portal + guard] --> B4[B4 Portal citas/comprobantes + SOLICITADA]
  B1[B1 Perfil + historia + archivos] --> B4
  B2[B2 Plan + cuenta + abonos + PDF] --> B5[B5 Avisos + worker]
  B4 --> B5
  B0 -. contrato publicado .-> W1 & W2 & W3 & M1 & M2 & M3
  TV2[Rediseño v2 web/móvil: shell y tema] --> W2 & W3 & M2
```

**Publicar primero (bloquea a todos):** B0 = `prisma/schema.prisma` + las 5 migraciones + `docs/api/lanzamiento.md` + `docs/agenda/espacios-casos.json` y `transiciones-casos.json` actualizados + `acciones.ts` con todas las acciones nuevas + variables de entorno. Con el contrato mergeado, web y móvil trabajan contra mocks.

### 7.2 Propietarios (sin solapes)

| WS | Especialista | Archivos que posee | Tamaño |
|---|---|---|---|
| **B0** | database-engineer (+ revisión del arquitecto) | `prisma/schema.prisma`, `prisma/migrations/2026121X_*`, `docs/api/lanzamiento.md`, `docs/agenda/*.json`, `src/modules/auditoria/acciones.ts`, `src/config/env.validation.ts`, `.env.example`, `src/app.module.ts` (registro de módulos vacíos `portal`, `avisos`) | M |
| **B1** | backend-dev A | `src/modules/pacientes/**`, `src/modules/historia-clinica/**`, `src/modules/archivos/**` (R2, validación, URLs), `src/common/cripto-datos.ts` (HMAC/AES de DPI) | L |
| **B2** | backend-dev B | `src/modules/plan-tratamiento/**`, `src/modules/pagos/**` (abonos, `saldo.ts` + FIFO, estado de cuenta), `src/modules/reportes/**` (PDF), regla de `aplicadoComoAbonoEn` vía función exportada que B4 llama | L |
| **B3** | backend-dev C (seguridad) | `src/modules/auth/jwt-auth.guard.ts`, `roles.guard.ts`, `decoradores.ts`, `auth.tipos.ts`; nuevo `src/modules/portal/auth/**` (login, sesiones portal, registro, cuenta, solicitudes, admin de solicitudes/enlaces/contraseña temporal) | L |
| **B4** | backend-dev A tras B1 (o D) | `src/modules/agenda/**` (SOLICITADA, transiciones, espacios, `aceptar-sin-pago`, `rechazar-solicitud`, sync excluye TRATAMIENTO/abonos), `src/modules/portal/citas/**`, `src/modules/portal/comprobantes/**`, `src/modules/portal/lecturas/**` (perfil/historia/notas/plan/estado de cuenta del paciente, llamando servicios de B1/B2) | L |
| **B5** | backend-dev B tras B2 | `src/modules/avisos/**` (`/avisos`, `notificaciones_paciente`, `TareasWorker`) | S |
| **W1** | frontend-dev A | `src/app/features/pacientes/**` (buscador, perfil, historia, notas, plan, estado de cuenta), `src/app/core/pacientes/**`, `features/administracion/tratamientos/**` | L |
| **W2** | frontend-dev B | `src/app/features/portal-admin/**` (bandejas, configuración del portal, accesos), `src/app/shared/campana/**`, `src/app/core/avisos/**`; **inserción en el shell coordinada con el equipo v2** | M |
| **W3** | frontend-dev C | `src/app/features/portal/**`, `src/app/core/portal/**`, ajuste puntual de exclusión `/portal/*` en `core/auth/auth.interceptor.ts` (único archivo compartido: cambio de 1–3 líneas, revisado por W-seguridad) | L |
| **M1** | mobile-dev A | `lib/features/pacientes/**` (perfil en línea), `lib/features/historia_clinica/**`, `lib/features/plan_tratamiento/**`, `lib/features/pagos/**` (estado de cuenta en línea) | L |
| **M2** | mobile-dev B | `lib/features/portal/**`, `lib/features/auth/**` (selector personal/paciente, `tipoSesion`), `lib/core/router/app_router.dart` (**coordinar con el equipo de tema móvil**), `pubspec.yaml` (paquetes nuevos fijados) | L |
| **M3** | mobile-dev A tras M1 | `lib/features/agenda/**` (SOLICITADA en espacios/transiciones/UI, `RESERVA` y `aplicadoComoAbonoEn` en `cobros.dart`, sección «Portal» de la campana, acciones en línea aceptar/rechazar/validar), copia de `docs/agenda/*.json` | M |
| **DE** | devops | `render.yaml`/Dockerfile (vars nuevas, `sharp` en la imagen), bucket R2 por entorno, respaldo de R2, CSP de la web con R2, ficha Play Store (Data Safety, declaración de app de salud, cuentas de prueba para revisión) | M |
| **QA/SEC** | qa-engineer + security-auditor | `test/e2e/portal-*.e2e-spec.ts` (matriz de rutas, IDOR, anti-enumeración), pruebas de propiedad del saldo | M |

Estimación relativa total: backend ≈ 45 %, web ≈ 25 %, móvil ≈ 25 %, DE ≈ 5 %. Camino crítico: **B0 → B3 → B4 → W3/M2 → QA**. Lo más grande y arriesgado: B3 (seguridad) y B4 (agenda compartida con el móvil).

---

## 8. Riesgos y pruebas clave

### 8.1 Riesgos
| # | Riesgo | Mitigación |
|---|---|---|
| R1 | **IDOR en el portal** (un paciente pide `enlaceId`, `citaId`, `planId`, `archivoId` ajenos) | `contextoPortal` único; todo filtro por `(clinicaId, pacienteId)` del enlace; e2e de IDOR por recurso |
| R2 | **Confusión de audiencias / guard** (token de paciente en ruta de personal o al revés) | Despacho por `aud`, regla `@Portal` en `RolesGuard`, prueba de arranque y e2e de matriz de rutas; `JWT_PORTAL_SECRET` aparte (recomendado) |
| R3 | **Fuga entre clínicas** por contraseña temporal o por el DTO de cuenta | Suspensión de otros enlaces al restablecer o al corregir celular/correo (2.3); el personal solo ve enlaces de su clínica; la cuenta solo se edita desde el personal dentro de esa acción |
| R4 | **Enumeración** en registro/login | 202 uniforme con Argon2 siempre; 401 genérico; límites por IP e identificador. Riesgo residual: diferencias de tiempo de BD (aceptado, medir en QA) |
| R5 | **Acaparar horarios** con citas SOLICITADAS sin pagar (solo cuentas aprobadas) | Máx. 1 SOLICITADA y 3 futuras, anticipación mínima, alerta a 24 h, el personal rechaza; cuenta revocable |
| R6 | **Datos de salud protegidos solo con contraseña** (decisión de Kevin) | Conjunto de §2.6 (aprobación manual, bloqueo, límites, auditoría de lecturas, sesiones web cortas, avisos de inicio de sesión, sesiones visibles y revocables). Riesgo residual: robo de contraseña reutilizada en otro sitio. Aceptado por Kevin; documentado en el criterio |
| R7 | **Archivos maliciosos / metadatos** (GPS en fotos, bombas de descompresión) | Solo JPEG/PNG por bytes mágicos, sin PDF subidos, re-codificación con `sharp` (16 MP, concurrencia 1, cola 2), `nosniff`, `no-store`, URL de 5 min. Sin antivirus: riesgo aceptado y documentado (§2.7 M7) |
| R8 | **Cambio de solape en la agenda** rompe al móvil offline | `espacios-casos.json`/`transiciones-casos.json` actualizados primero (B0) y probados en TS y Dart; SOLICITADA llega por pull como cita activa |
| R9 | `PAGO_MONTO_MAXIMO` Q 20 000 limita líneas de tratamiento caras (ortodoncia) | Pregunta al CTO/Kevin: tope propio para cargos `TRATAMIENTO` o dividir en líneas |
| R10 | Dependencias nativas/fijadas: `sharp` (Mac Intel/Monterey y Docker), paquetes Flutter compatibles con Dart 3.4.4 | Verificar instalación antes de empezar B1/M2; alternativa sin `sharp`: rechazar imágenes > 5 MB y aceptar EXIF (peor) |
| R11 | **Legal (Guatemala, datos de salud)**: sin asesoría legal no se afirma cumplimiento | Aviso de privacidad y términos versionados aceptados en el registro (`terminosVersion`); consentimiento del tutor para menores; finalidad, retención (P12 de Auth) y procesadores (Neon, Render, Cloudflare R2) declarados; borrado de cuenta que no borra el expediente explicado. **Revisión por abogado antes de abrir el portal** |
| R12 | **Play Store** | Formulario de seguridad de datos: recoge información personal (nombre, teléfono, correo), **información de salud**, fotos, información financiera (comprobantes); cifrado en tránsito; borrado de cuenta en app y web (`/portal/eliminar-cuenta`); no se comparte con terceros salvo proveedores de servicio. **Declaración de apps de salud** de Play Console. Cuentas de prueba (personal y paciente) con datos ficticios para la revisión. Una app para dos públicos: la ficha debe explicarlo |
| R13 | Interacción con el rediseño v2 (shell, router móvil) | Componentes nuevos aislados; inserción en shell/router como último paso, coordinada |
| R14 | Auditoría de lecturas: volumen de `auditoria` | Una fila por petición, no por elemento; índice existente `(clinicaId, creadoEn)` basta para el volumen de una clínica |

### 8.2 Pruebas clave (obligatorias)
1. **Matriz de autorización e2e**: todas las rutas × {sin token, DOCTOR, ENCARGADA, ASISTENTE, cuenta paciente, cuenta con contraseña temporal} contra la matriz G del criterio.
2. **IDOR**: enlace de otra cuenta, enlace revocado, enlace de menor ya adulto, cita/plan/archivo de otro paciente o clínica → 404 uniforme.
3. **Anti-enumeración**: registro con/sin coincidencia, identificador en uso, slug inexistente → misma forma de respuesta; login con cuenta inexistente/borrada/bloqueada → mismo 401.
4. **Rotación de refresh del portal**: la misma batería del personal (reuso, gracia, concurrencia, cookie) parametrizada para `/portal/auth/refresh`.
5. **Saldo (PT-16)**: prueba de propiedad: `ficha.saldo == estadoCuenta.saldo` y `Σ cubiertoPorAbono ≤ creditoLibre` para combinaciones aleatorias de cargos, pagos, abonos, anulaciones, retenidos y anticipos aplicados.
6. **SOLICITADA**: exclusion constraint impide otra cita encima; espacios no la ofrecen (TS y Dart con los mismos casos); transiciones de §1.5; nunca cambia sola (worker y paso del tiempo).
7. **Reserva/anticipo**: paciente nuevo → anticipo, nunca reserva y anticipo a la vez; cancelación por paciente, por clínica y no asistencia con y sin pago. **Regla de Kevin**: reserva con pago vigente + cancela el paciente / NO_ASISTIO / reprogramar como cancelación → reserva `RETENIDO` y **cero** cargos `CANCELACION`; reserva sin pago → `ANULADO` + un `CANCELACION`; corregir el estado restaura la reserva; el anticipo de paciente nuevo conserva la regla actual. Mismos casos en TS y Dart.
7b. **Anticipación**: el portal no ofrece ni acepta tramos que empiezan antes de `now + portalAnticipacionMinHoras` (2 h por defecto; prueba con 0 h, 2 h y 24 h, y con un cambio de configuración que no altera citas ya apartadas).
7c. **Mitigaciones §2.6**: login exitoso crea `NUEVO_INICIO_SESION` visible desde otra sesión; «Cerrar todas» revoca todas; contraseña temporal y cambio de contraseña generan su aviso y revocan sesiones; inactividad web de 30 min cierra la sesión en el servidor; tres bloqueos en 24 h aparecen en `/avisos`; las respuestas `/portal/*` llevan `Cache-Control: no-store`.
8. **Historia y notas**: ENCARGADA/ASISTENTE 403 al escribir; SOLO_DOCTORES nunca aparece para ellos ni en el portal; COMPARTIDA sí; edición a las 24 h → 409; versiones y adendas inmutables (trigger); bitácora sin texto clínico (búsqueda de cadenas del comentario en `auditoria.cambio`).
9. **Archivos**: tipos falsos (HTML con extensión .jpg, PDF real → 422), > 5 MB, imagen de > 16 MP, 3 subidas simultáneas (la 3.ª → 429), foto con GPS → sin EXIF tras subir; URL expira a los 5 min; la respuesta de R2 trae `no-store` (si no, se activa `/contenido`).
9b. **§2.7**: aprobar y contraseña temporal con ASISTENTE → 403; aprobar con DPI o fecha distintos → 422; 6.ª acción en 1 h → 429 + aviso al DOCTOR; reactivar con `debeCambiarPassword` → 409; con contraseña temporal `GET /portal/cuenta` → 403; arranque falla si una ruta tiene 0 o 2 marcas; token del portal firmado con `JWT_SECRET` → 401 en `/portal/*`; registro siempre 202 aunque otra IP haya agotado la cuota de ese celular; semáforo de Argon2 → 429 con la 4.ª petición simultánea; inactividad de 30 min vence en el servidor aunque el cliente no avise; móvil a los 90 d pide login; claves de cada DTO del portal = lista blanca; `PATCH /notas` con `COMPARTIDA` → 422; borrado de cuenta elimina cuenta, enlaces, sesiones, notificaciones y solicitudes y conserva la historia; errores y PDF con `no-store`.
10. **Worker**: dos ticks seguidos y dos instancias simultáneas no duplican notificaciones ni vencimientos.
11. **Móvil**: una sesión de paciente no abre `SyncService` ni escribe en ObjectBox (prueba de widget/unitaria del router y de los providers); cambio de persona en el teléfono borra datos locales del personal.

---

## 9. Pendientes para el CTO (no los invento)

1. ~~Cobro de cancelación + reserva retenida~~ **Resuelto por Kevin**: la reserva pagada retenida reemplaza el cargo de cancelación (§1.5). Queda por confirmar si la misma regla se extiende al **anticipo** de paciente nuevo (hoy: `RETENIDO` + `CANCELACION`); el diseño no lo cambia.
2. **Reserva pagada y la clínica cancela**: propongo convertirla en saldo a favor (`aplicadoComoAbonoEn`). Confirmar.
3. ~~Contraseña temporal del paciente~~ **Resuelto por el CTO (§2.7 A1)**: solo DOCTOR o ENCARGADA, también para aprobar. **El analista debe corregir la fila de la matriz G del criterio** (hoy dice «Sí» para ASISTENTE).
4. ~~Visibilidad de una nota después de 24 h~~ **Resuelto (§2.7 M6)**: compartir y dejar de compartir son comandos explícitos y auditados, disponibles siempre para el DOCTOR; el texto sigue congelado a las 24 h.
5. **Tope Q 20 000 por cargo** frente a tratamientos caros (R9).
6. **Proveedor SMTP para el correo opcional**: no bloquea; mientras no exista, `CorreoService` nulo.
7. ~~`JWT_PORTAL_SECRET` separado~~ **Resuelto: obligatorio** (§2.7 M1).
8. El criterio ya refleja el cambio de Kevin. Comprobar que PP-30 (avisos al paciente) y DE-07 ya no mencionan WhatsApp automático ni Meta; si quedara algo, el diseño manda: **solo in-app + correo opcional**.
9. **MP-11** (alerta por accesos fallidos repetidos) y los avisos de inicio de sesión por correo son añadidos de este diseño: confirmar que el CTO los acepta (coste S).

## §10 Decisiones del CTO sobre §9 (2026-12-18, prevalecen)
1. La regla «reserva/anticipo pagado retenido reemplaza el cargo de cancelación» aplica también al anticipo de paciente nuevo.
2. Si la clínica cancela una cita con reserva pagada, el pago queda como saldo a favor (abono).
3. El autor puede cambiar la visibilidad de su nota después de 24 h (salvo a COMPARTIDA, que es el comando explícito), auditado.
4. Tope de Q 20,000 por PAGO (aprobado por Kevin). Cargos TRATAMIENTO: tope propio configurable `CARGO_TRATAMIENTO_MAXIMO` = Q 150,000.
5. Correo opcional: adaptador nulo hasta elegir proveedor SMTP; no bloquea.
6. MP-1…MP-11 aprobadas.

## §11 Decisiones del CTO tras B3 (2026-12-22, prevalecen)
1. HMAC del DPI: una sola función, `hmacDpi` en `src/common/identificadores.ts` (B3). B1 la reutiliza (puede moverla a `src/common/cripto-datos.ts` manteniendo la misma fórmula y actualizando los imports de B3); nunca dos fórmulas.
2. Revocar un enlace corta el acceso a esa clínica (contextoPortal → 404) pero NO cierra las sesiones de la cuenta, para no expulsar al paciente de sus otras clínicas.
3. Aprobación de menor (TUTOR): fecha de nacimiento + que sea menor + celular de la cuenta en tutores_paciente; DPI del menor opcional. Ficha nueva de menor registra al tutor con `parentesco`.
4. Cuotas del portal en memoria: aceptadas con una instancia; con varias, Redis.
5. Lista de contraseñas comunes generada desde zxcvbn + variantes: aceptada.
