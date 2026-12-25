# Contrato de la API — Agenda (Fase 1a)

Fuente de verdad del contrato para el backend, la web y el móvil. Deriva del diseño técnico aprobado (con los cambios de la auditoría de seguridad, H-01…H-15) y de `docs/criterios/agenda.md`. Si algo de este documento cambia, se avisa a los tres repos. Ante duda entre este documento y el código, **manda el código del backend** y se corrige el documento.

Archivos compartidos (copiar tal cual a web y móvil, como `docs/requisitos.md`):
- `docs/agenda/espacios-casos.json`: casos del cálculo de espacios libres (§8).
- `docs/agenda/transiciones-casos.json`: máquina de estados de la cita (§7.1).
- `docs/agenda/sync-vectores.json`: vectores del hash canónico y de `uuidv5` (§9.4, §9.5).

Todas las rutas llevan el prefijo `/api/v1`.

## 1. Convenciones

- **Autenticación**: `Authorization: Bearer <accessToken>` (ver `docs/criterios/auth-usuarios.md`). Roles: `P` = personal (`DOCTOR`, `ASISTENTE_ENCARGADA`, `ASISTENTE`); `G` = gestores (`DOCTOR`, `ASISTENTE_ENCARGADA`). `ADMIN_TECNICO` y `PACIENTE` reciben 403 en todo este documento.
- **Cabecera `X-Dispositivo-Id`** (UUID): identifica al cliente para la idempotencia (web: el UUID guardado en `localStorage`; móvil: el `dispositivoId` de la sesión). Si falta se usa un valor nulo (la idempotencia sigue valiendo por usuario). Si no es un UUID → 422 `ID_INVALIDO`.
- **Errores**: `{ "statusCode": 409, "codigo": "SOLAPE_DOCTOR", "mensaje": "...", "detalle": {...} }`. `detalle` solo en 409/422, con ids y horas, **nunca textos libres de pacientes**. La UI no muestra `mensaje` (usa los textos de `ui-agenda.md` §12 por `codigo`).
- **404 uniforme**: un recurso inexistente o de otra clínica responde siempre el mismo `404 NO_ENCONTRADO` (mismo cuerpo, en todas las rutas y operaciones del push). Una **referencia** (paciente, doctor, sillón, entrada de catálogo, cita) inexistente o de otra clínica responde `404 NO_ENCONTRADO`; una referencia de la clínica que existe pero no es válida (doctor inactivo o sin rol DOCTOR, sillón o entrada inactivos) responde `422` con `DOCTOR_NO_VALIDO`, `SILLON_NO_VALIDO` o `CATALOGO_NO_VALIDO`.
- **Orden de comprobaciones** de todo comando: rol → clínica (existencia y pertenencia) → versión → estado y reglas.
- **Instantes**: ISO-8601 UTC con `Z`. El servidor **emite** milisegundos (`2026-12-10T15:00:00.000Z`) y acepta con o sin ellos; los clientes deben comparar instantes, no cadenas. Los segundos de una cita son `00`. **Fechas de calendario** (`fecha`, `fechaNacimiento`, parámetros `desde`/`hasta` de espacios): `YYYY-MM-DD` en la zona de la clínica (`America/Guatemala`).
- **Dinero**: string con 2 decimales, regex `^\d{1,8}(\.\d{2})?$` (`"200.00"`; `"200"` también se acepta y se normaliza). Nunca número. Un monto mal formado o mayor que `PAGO_MONTO_MAXIMO` → 422 `MONTO_INVALIDO`. En el móvil se guarda en centavos.
- **Concurrencia optimista**: toda escritura sobre una entidad existente lleva `versionEsperada` (entero). Si no coincide → 409 `VERSION_DESACTUALIZADA` con `detalle.actual` (la entidad vigente, con el DTO del rol). Cada comando aplicado sube en **exactamente 1** la `version` de su entidad principal; un pago registrado o anulado sube además en 1 la `version` de su cargo.
- **Ids que crea el cliente** (`Paciente`, `Cita`, `Bloqueo`, `Pago`): UUID **v4**. Un id mal formado, o que ya existe (en cualquier clínica) sin ser una repetición idempotente, responde 422 `ID_INVALIDO` (misma respuesta en ambos casos).
- **`opId`** (UUID v4, en el cuerpo) en **todo comando de pacientes, citas, cargos, pagos y bloqueos**, también por REST. Ver §9.3. Los comandos de configuración de la web (horarios, sillones, montos, catálogos) **no** llevan `opId`: usan `versionEsperada`.
- **Validación de entrada**: lista blanca estricta (`whitelist` + `forbidNonWhitelisted`, también en objetos anidados). Un campo desconocido o de un tipo equivocado → 400 con la forma estándar de NestJS. **Campos que el servidor deriva y que nunca se aceptan del cliente**: `pacienteId` de cargos y pagos, `cargoId` generado, `fin`, `esPrimeraCita`, `anticipacionHoras`, `canal`, `estado`, `montoSugerido`, `version`, `cambioSeq`, `creadoPorId`, `busqueda`.
- **Textos libres**: recortados (`trim`); un texto vacío equivale a no enviarlo. Los textos libres (motivo, justificaciones, nota, referencia) **no** se guardan en la bitácora ni en logs.
- **Horizonte**: el `inicio` de una cita y el `fin` de un bloqueo no pueden estar a más de 2 años en el futuro (422 `FECHA_FUERA_DE_RANGO`). Los `inicio`/`fin` de bloqueos y el `inicio` de citas llevan segundos en 0 (si no, 422 `RANGO_INVALIDO` / `VALIDACION`).
- **Errores inesperados**: cualquier fallo no previsto responde 500 `{ statusCode: 500, codigo: "ERROR_INTERNO", mensaje: "Error interno" }`, sin detalles; el servidor solo registra la clase y el código del error.
- **Rangos de consulta** (`GET /agenda/bloqueos`, `/agenda/citas`, `/agenda/espacios`, `/agenda/espacios/sugerencias`): un parámetro **ausente** responde 400 (validación estándar); uno **presente pero mal formado** (instante o fecha que no cumple el formato, p. ej. `2026-13-45`), un rango invertido o uno demasiado largo responden **siempre** 422 `RANGO_INVALIDO`.
- **CORS**: la API acepta solo los orígenes de `CORS_ORIGINS`, los métodos de `CORS_METHODS` (`GET,POST,PUT,PATCH,DELETE,OPTIONS`) y las cabeceras de `CORS_HEADERS` (`Content-Type,Authorization,X-Dispositivo-Id`), con credenciales; nunca comodín. Expone `Retry-After`. Una cabecera nueva en un cliente exige añadirla a `CORS_HEADERS`.
- **Reintentos**: 503 `REINTENTAR` con `Retry-After: 2` ante un interbloqueo o un candado vencido (el servidor ya reintentó una vez). El cliente reintenta con espera exponencial (2 s … 5 min, respetando `Retry-After`).
- **Límites**: cuerpo ≤ 64 KB (≤ 128 KB solo en `POST /sync/operaciones`).

## 2. Enums

```
EstadoCita            SOLICITADA(reservado) AGENDADA CONFIRMADA ATENDIDA NO_ASISTIO CANCELADA
CanalCita             MOVIL WEB(reservado) PORTAL(reservado)
ConflictoCita         SOLAPE_DOCTOR SOLAPE_SILLON FUERA_DE_HORARIO
RespuestaConfirmacion SIN_RESPUESTA ASISTIRA NO_ASISTIRA
MedioContacto         LLAMADA WHATSAPP EN_PERSONA
CanceladaPor          PACIENTE CLINICA
EstadoAviso           NO_REQUIERE PENDIENTE NOTIFICADO
MotivoAviso           CANCELACION REPROGRAMACION
TipoBloqueo           FERIADO VACACIONES CURSO PERSONAL OTRO GOOGLE(1b; el cliente no lo envía)
OrigenRegistro        WEB MOVIL GOOGLE
TipoCatalogo          ORIGEN_PACIENTE MOTIVO_CANCELACION
TipoCargo             ANTICIPO CANCELACION
OrigenCargo           PACIENTE_NUEVO CANCELACION_PACIENTE NO_ASISTIO REPROGRAMACION_COMO_CANCELACION
EstadoCargo           PENDIENTE PAGADO EXONERADO ANULADO RETENIDO
MedioPago             EFECTIVO TRANSFERENCIA DEPOSITO TARJETA OTRO
ResultadoOperacion    APLICADA CONFLICTO_VERSION CONFLICTO_HORARIO RECHAZADA (+ NO_PROCESADA solo en la respuesta del push)
```

## 3. DTOs de salida

Todos incluyen `id`, `version`, `cambioSeq` y `borradoEn` (`null` o instante; una fila con `borradoEn` se elimina localmente). Los campos `…Id` de "quién" son UUID de usuario. `null` significa "sin valor".

**`ClinicaDto`**: `{ zonaHoraria, montoAnticipo, montoCancelacion, horarioProvisional, version }` (sin `id`, sin `cambioSeq`: viaja completa en cada respuesta de pull).

**`UsuarioDto`** (solo personal): `{ id, nombre, rol, activo, version, cambioSeq }` (nunca correo, hash ni MFA).

**`PacienteDto`**: `{ id, nombres, apellidos, telefono, fechaNacimiento, origenId, origenTexto, campanaOrigen, aceptaWhatsapp, aceptaWhatsappPorId, aceptaWhatsappEn, nota, primeraAtencionEn, creadoPorId, creadoEn, actualizadoEn, version, cambioSeq, borradoEn }`. `busqueda` y `usuarioId` no viajan nunca. `primeraAtencionEn = null` ⇒ paciente nuevo.

**`CitaDto`**: `{ id, pacienteId, doctorId, sillonId, inicio, fin, duracionMin, motivo, estado, estadoCambiadoEn, estadoCambiadoPorId, canal, creadoPorId, esPrimeraCita, registroTardio, fueraDeHorario, sobrecupo, sobrecupoMotivo, conflicto, reprogramaciones, reprogramadaDesdeId, confirmacionRespuesta, confirmacionMedio, confirmacionEn, confirmacionPorId, confirmacionJustificacion, canceladaPor, motivoCancelacionId, motivoCancelacionTexto, anticipacionHoras, canceladaEn, noAsistioJustificacion, correccionMotivo, avisoEstado, avisoMotivo, avisoMedio, avisoEn, avisoPorId, avisoSinConsentimientoWhatsapp, creadoEn, actualizadoEn, version, cambioSeq, borradoEn }`. **Para `ASISTENTE`**, `sobrecupoMotivo` y `correccionMotivo` van siempre en `null` (H-08).

**`CargoDto`**: `{ id, pacienteId, citaId, tipo, origen, montoSugerido, monto, estado, ajusteMotivo, exoneradoMotivo, exoneradoPorId, exoneradoEn, anuladoMotivo, anuladoEn, generadoPorId, creadoEn, actualizadoEn, version, cambioSeq, borradoEn }`. **Para `ASISTENTE`**, `ajusteMotivo`, `exoneradoMotivo` y `anuladoMotivo` van en `null`.

**`PagoDto`**: `{ id, cargoId, pacienteId, monto, pagadoEn, medio, referencia, comprobanteArchivoId, registradoPorId, anuladoEn, anuladoMotivo, anuladoPorId, creadoEn, actualizadoEn, version, cambioSeq, borradoEn }`. Para `ASISTENTE`, `anuladoMotivo` va en `null`. Un pago con `anuladoEn` no cuenta.

**`BloqueoDto`**: `{ id, doctorId, inicio, fin, tipo, motivoTexto, origen, conflicto, creadoPorId, creadoEn, actualizadoEn, version, cambioSeq, borradoEn }`. `doctorId = null` ⇒ toda la clínica.

**`SillonDto`**: `{ id, nombre, activo, version, cambioSeq, borradoEn }`.

**`CatalogoEntradaDto`**: `{ id, catalogo, codigo, nombre, orden, activo, pideTexto, version, cambioSeq, borradoEn }`. El `codigo` nunca cambia (los reportes agrupan por él).

**`HorarioDto`**: `{ id, doctorId, dias, version, cambioSeq, borradoEn }` (`doctorId = null` ⇒ horario de la clínica). Formato de `dias` (siempre 7 elementos, uno por día ISO 1 = lunes … 7 = domingo, en ese orden):

```json
[ { "dia": 1, "abierto": true, "apertura": 480, "cierre": 1020, "pausaInicio": 720, "pausaFin": 780 },
  { "dia": 6, "abierto": false } ]
```
Minutos desde la medianoche **en la zona de la clínica**; múltiplos de 15; `0 ≤ apertura < cierre ≤ 1440`; si hay pausa (ambos campos o ninguno): `apertura < pausaInicio < pausaFin < cierre`. Un día cerrado solo lleva `dia` y `abierto: false`.

**`ResultadoComando`** (respuesta de todo comando de pacientes, citas, cargos, pagos y bloqueos, y de cada operación del push):

```json
{ "resultado": "APLICADA", "repetida": false, "avisos": ["PACIENTE_CON_OTRA_CITA"],
  "entidades": { "pacientes": [], "citas": [], "cargos": [], "pagos": [], "bloqueos": [] } }
```
`resultado`: `APLICADA` o `CONFLICTO_HORARIO` (la cita o el bloqueo se guardó marcado como conflicto, §7.4). `repetida: true` si es la repetición idempotente de una operación ya aplicada (se devuelve el estado **actual** de las entidades). `avisos`: `PACIENTE_CON_OTRA_CITA`, `POSIBLE_DUPLICADO`, `ANTICIPO_PENDIENTE` (al marcar ATENDIDA una cita con anticipo **o reserva del portal** pendiente; el nombre se conserva por compatibilidad con el móvil), `CARGO_PAGADO_NO_ANULADO` (al corregir una cita cuyo cobro ya estaba pagado), `ANTICIPO_YA_EXISTENTE`. `entidades` lleva las filas que cambiaron (la cita, los cargos que se generaron o cambiaron, el paciente, etc.).

## 4. Configuración (web de administración; móvil solo bloqueos) — rol G

| Método y ruta | Cuerpo / respuesta | Errores |
|---|---|---|
| `GET /agenda/configuracion` | `{ clinica: ClinicaDto, horarioClinica: HorarioDto\|null, horariosDoctor: HorarioDto[], sillones: SillonDto[], catalogos: { ORIGEN_PACIENTE: CatalogoEntradaDto[], MOTIVO_CANCELACION: CatalogoEntradaDto[] }, doctores: [{ id, nombre, activo }] }` (catálogos y sillones con inactivos, ordenados por `orden`/nombre) | |
| `PUT /agenda/horarios/clinica` | `{ dias, versionEsperada }` → `{ horario: HorarioDto, citasFueraDeHorario: [{ id, inicio, fin, doctorId }] }`. El primer guardado pone `clinica.horarioProvisional = false` | 422 `HORARIO_INVALIDO`, 409 `VERSION_DESACTUALIZADA` |
| `PUT /agenda/horarios/doctores/:doctorId` | `{ dias, versionEsperada? }` (sin versión = crear; si ya existe → 409 `VERSION_DESACTUALIZADA`) → igual que arriba | 404, 422 `DOCTOR_NO_VALIDO`, `HORARIO_INVALIDO` |
| `DELETE /agenda/horarios/doctores/:doctorId?versionEsperada=n` | vuelve al de la clínica → `{ citasFueraDeHorario }` | 404, 409 |
| `GET /agenda/bloqueos?desde&hasta&doctorId?` | `BloqueoDto[]` (`desde`/`hasta` = instantes, rango máx. 400 días; `hasta` exclusivo) | 422 `RANGO_INVALIDO` |
| `POST /agenda/bloqueos` | `{ opId, id, doctorId?, inicio, fin, tipo, motivoTexto? }` → `ResultadoComando` (`motivoTexto` obligatorio si `tipo = OTRO`) | 409 `BLOQUEO_CON_CITAS`, 422 `BLOQUEO_PASADO` |
| `PATCH /agenda/bloqueos/:id` | `{ opId, versionEsperada, doctorId?, inicio?, fin?, tipo?, motivoTexto? }` (`doctorId: null` = toda la clínica; solo si el `fin` actual es futuro) | 409 (versión o citas), 422 |
| `DELETE /agenda/bloqueos/:id?versionEsperada=n&opId=<uuid>` | borrado lógico (solo futuros) → `ResultadoComando` | 409, 422 `BLOQUEO_PASADO` |
| `POST /agenda/bloqueos/:id/revalidar` | `{ opId, versionEsperada }` quita `conflicto` si ya no choca con citas | 409 `BLOQUEO_CON_CITAS` |
| `GET /agenda/sillones` · `POST /agenda/sillones` · `PATCH /agenda/sillones/:id` | `POST { nombre }` → `SillonDto`; `PATCH { nombre?, activo?, versionEsperada }` → `{ sillon: SillonDto, citasFuturasAfectadas: [{ id, inicio, fin, doctorId }] }` (la lista solo al desactivar) | 409 `NOMBRE_DUPLICADO` |
| `PUT /agenda/montos` | `{ montoAnticipo, montoCancelacion, versionEsperada }` (versión de `Clinica`) → `ClinicaDto` | 422 `MONTO_INVALIDO` |
| `GET /agenda/catalogos/:tipo` · `POST /agenda/catalogos/:tipo` · `PATCH /agenda/catalogos/entradas/:id` | `POST { nombre }` (el `codigo` lo genera el servidor, `C_` + 8 hex); `PATCH { nombre?, activo?, versionEsperada }` | 409 `NOMBRE_DUPLICADO` (único por clínica y catálogo, sin distinguir mayúsculas), 422 `OTRO_NO_DESACTIVABLE` |
| `PUT /agenda/catalogos/:tipo/orden` | `{ orden: [{ id, versionEsperada }] }` con **todas** las entradas del catálogo (activas e inactivas) en el orden nuevo; reescribe `orden` = 10, 20, 30… y responde la lista `CatalogoEntradaDto[]` en el nuevo orden | 422 `ORDEN_INCOMPLETO`, 409 `VERSION_DESACTUALIZADA` |

**Resultado de los comandos de bloqueo**: es un `ResultadoComando` con `entidades.bloqueos[0]`. `CONFLICTO_HORARIO` **solo** se produce en el push con `sinRed = true` (§7.4); un comando REST (la web) nunca lo recibe: si el bloqueo choca con citas responde 409 `BLOQUEO_CON_CITAS`. Si aun así llegara, vendría como 200/201 con `resultado: "CONFLICTO_HORARIO"`, `avisos: []` y `entidades.bloqueos[0].conflicto = true` (el bloqueo ya está guardado; se resuelve con `POST /agenda/bloqueos/:id/revalidar` o editándolo).

`BLOQUEO_CON_CITAS`: `detalle: { citas: [{ id, inicio, fin, doctorId, pacienteNombre }] }` (los bloqueos solo los crean G, que pueden ver el nombre). Un bloqueo sobre citas activas **no se guarda** salvo en el caso de §7.4.

## 5. Agenda, pacientes y cobros — rol P (salvo donde dice G)

### 5.1 Consulta

| Método y ruta | Notas |
|---|---|
| `GET /agenda/citas?desde&hasta&doctorId?` | `desde` inclusive, `hasta` exclusivo, instantes; rango máx. 62 días. Respuesta: `{ citas: CitaDto[], pacientes: PacienteDto[], cargos: CargoDto[], pagos: PagoDto[] }` (los pacientes de esas citas; los cargos de esas citas y los `PENDIENTE` de esos pacientes; sus pagos) |
| `GET /agenda/citas/:id` | mismo formato con una cita |
| `GET /agenda/espacios?desde&hasta&doctorId?&duracionMin?` | `desde`/`hasta` = fechas (inclusivas, máx. 62 días). `{ dias: [{ fecha, citasActivas, hayLibres, cerrado, bloqueos: [{ tipo }], huecos: [{ inicio, fin, doctorIds }] }] }`. `huecos` = los **tramos** (§8) del día; con `doctorId` solo ese doctor; sin él, "Todos" (unión por tramo con los `doctorIds` disponibles). **Sin datos de pacientes** (RN-AG-37) |
| `GET /agenda/espacios/sugerencias?doctorId&desde&duracionMin?&n=3` | `desde` = instante. `{ sugerencias: [{ inicio, fin }] }` (§8.3). `n` ≤ 10 |
| `GET /pacientes?q&limite=20` | `q` de **3** a 50 caracteres (sin distinguir mayúsculas ni tildes; `%`, `_` y `\` se escapan); `limite` ≤ 20; límite de **60 búsquedas por minuto por usuario**. `[{ id, nombres, apellidos, telefonoParcial: "+502 ****-1234", proximaCita: { id, inicio, doctorId } \| null }]` |
| `GET /pacientes/:id/ficha` | `{ paciente: PacienteDto, esNuevo, citas: CitaDto[] (últimas 50 pasadas + todas las futuras), cargosPendientes: CargoDto[], saldo: "0.00", retenido?: "200.00" (solo G) }`. Ver §5.4 |

### 5.2 Comandos de citas (todos llevan `opId`; el cuerpo de `POST /agenda/citas` lleva además el `id` de la cita)

| Método y ruta | Rol | Cuerpo |
|---|---|---|
| `POST /agenda/citas` | P | `{ opId, id, pacienteId, doctorId, sillonId?, inicio, duracionMin (15…240, múltiplo de 15; por defecto 30), motivo? (≤120), confirmarFueraDeHorario?, sobrecupo?: { motivo }, registroTardio?, reprogramadaDesdeId? }` |
| `PATCH /agenda/citas/:id` | P | `{ opId, versionEsperada, pacienteId?, doctorId?, sillonId? (null quita el sillón), motivo?, duracionMin?, confirmarFueraDeHorario?, sobrecupo? }`. **No cambia `inicio`**: conserva `CONFIRMADA` y la confirmación |
| `POST /agenda/citas/:id/reprogramar` | P | `{ opId, versionEsperada, inicio, duracionMin?, doctorId?, sillonId?, cuentaComoCancelacion?, confirmarFueraDeHorario?, sobrecupo? }`. Vuelve a `AGENDADA`, limpia la confirmación, suma 1 a `reprogramaciones` y deja el aviso `PENDIENTE` (`REPROGRAMACION`) |
| `POST /agenda/citas/:id/confirmar` | P | `{ opId, versionEsperada, respuesta: "ASISTIRA"\|"NO_ASISTIRA", medio, justificacion? (≤300) }`. `ASISTIRA` → `CONFIRMADA`; `NO_ASISTIRA` registra la respuesta y deja `AGENDADA` |
| `POST /agenda/citas/:id/atender` | P | `{ opId, versionEsperada }` (hora del servidor ≥ `inicio`) |
| `POST /agenda/citas/:id/no-asistio` | P | `{ opId, versionEsperada, justificacion? }` (hora del servidor ≥ `inicio` + 15 min) |
| `POST /agenda/citas/:id/cancelar` | P | `{ opId, versionEsperada, canceladaPor, motivoCancelacionId, motivoTexto? (≤200; obligatorio si la entrada "pide texto"), sinCobro?: { motivo } }`. `canceladaPor = CLINICA` y `sinCobro` solo G |
| `POST /agenda/citas/:id/corregir-estado` | G | `{ opId, versionEsperada, estadoNuevo, motivo (≤200), canceladaPor?, motivoCancelacionId? }`. `canceladaPor` es obligatorio si `estadoNuevo = CANCELADA` |
| `POST /agenda/citas/:id/aviso` | P | `{ opId, versionEsperada, medio, sinConsentimientoWhatsapp? }` → `NOTIFICADO`. Si `medio = WHATSAPP` y el paciente no tiene `aceptaWhatsapp = true`, la bandera es obligatoria (422 `CONSENTIMIENTO_WHATSAPP_REQUERIDO`) |
| `POST /agenda/citas/:id/revalidar` | P | `{ opId, versionEsperada, sobrecupo?: { motivo }, confirmarFueraDeHorario? }`: resuelve o aprueba una cita en `conflicto` (§7.4) |

`sobrecupo` y `confirmarFueraDeHorario`, `registroTardio`, `canceladaPor = CLINICA`, `sinCobro` solo los pueden enviar G (un `ASISTENTE` que los envíe recibe 403 `ACCION_NO_PERMITIDA`). `cuentaComoCancelacion` lo permiten los tres roles.

### 5.3 Comandos de pacientes, cargos y pagos

| Método y ruta | Rol | Cuerpo |
|---|---|---|
| `POST /pacientes` | P | `{ opId, id, nombres (≤80), apellidos (≤80), telefono (^\+502\d{8}$), origenId, origenTexto? (≤80; obligatorio si la entrada "pide texto"), fechaNacimiento?, campanaOrigen?, aceptaWhatsapp?, nota? (≤200), confirmarNoDuplicado? }` → 409 `POSIBLE_DUPLICADO` `detalle.candidatos[{ id, nombres, apellidos, telefonoParcial }]` (mismo teléfono o mismo nombre y apellidos en la clínica) |
| `PATCH /pacientes/:id` | P | `{ opId, versionEsperada, nombres?, apellidos?, telefono?, origenId?, origenTexto?, fechaNacimiento?, campanaOrigen?, aceptaWhatsapp?, nota? }`. Cambiar `aceptaWhatsapp` registra quién y cuándo (`aceptaWhatsappPorId/En`, lo fija el servidor) |
| `POST /cargos/:id/ajustar-monto` | G | `{ opId, versionEsperada, monto, motivo (≤200) }` (solo cargos `PENDIENTE`; el monto no puede ser menor que lo ya pagado) |
| `POST /cargos/:id/exonerar` | G | `{ opId, versionEsperada, motivo }` (solo `PENDIENTE` y **sin pagos vigentes**: si los hay → 409 `CARGO_NO_EDITABLE`; primero se anulan los pagos) |
| `POST /cargos/:id/pagos` | P | `{ opId, id, monto, pagadoEn, medio, referencia? (≤60) }`. `referencia` obligatoria salvo `EFECTIVO`; se normaliza (sin espacios, mayúsculas). `monto ≤ saldo` salvo G (422 `MONTO_EXCEDE_SALDO`); `pagadoEn ∈ [ahora − 60 d, ahora + 5 min]` (422 `FECHA_PAGO_INVALIDA`); `monto ≤ PAGO_MONTO_MAXIMO`; referencia repetida (mismo medio, no efectivo, no anulado) → 409 `REFERENCIA_DUPLICADA` |
| `POST /pagos/:id/anular` | G | `{ opId, versionEsperada, motivo }` (409 `PAGO_YA_ANULADO`) |

Todos responden `ResultadoComando`.

### 5.4 Cobros: reglas

| Evento | Cargo generado |
|---|---|
| Crear la cita de un paciente nuevo (`primeraAtencionEn = null`) sin anticipo vigente | `ANTICIPO / PACIENTE_NUEVO`, `monto = montoSugerido = clinica.montoAnticipo` (copia, RN-AG-13), `PENDIENTE`. Si el monto sugerido es 0 no se genera. No se genera en un registro tardío |
| Cancelar con `canceladaPor = PACIENTE` | `CANCELACION / CANCELACION_PACIENTE`, `PENDIENTE`; con `sinCobro` (solo G) nace `EXONERADO` con ese motivo |
| Cancelar con `canceladaPor = CLINICA` (solo G) | ninguno; el anticipo de esa cita **no cambia** (sigue `PENDIENTE` o `PAGADO` y sirve para la siguiente cita del paciente nuevo, que no genera otro) |
| Marcar `NO_ASISTIO` | `CANCELACION / NO_ASISTIO`, `PENDIENTE` |
| Reprogramar con `cuentaComoCancelacion` | `CANCELACION / REPROGRAMACION_COMO_CANCELACION`, `PENDIENTE` |
| Cancelar o no asistir con el anticipo de esa cita **sin pagar** | el anticipo pasa a `ANULADO` |
| Cancelar o no asistir con el anticipo **con algún pago vigente** | el anticipo pasa a `RETENIDO` (la clínica lo conserva; **no** es abono ni saldo a favor; BI lo cuenta como anticipo perdido). La siguiente cita del paciente, si sigue siendo nuevo, pide otro anticipo |
| Corregir la cita saliendo de `NO_ASISTIO`/`CANCELADA` | el cargo `CANCELACION` **pendiente** de esa cita pasa a `ANULADO` (con el motivo de la corrección); si ya estaba pagado no se toca y se avisa `CARGO_PAGADO_NO_ANULADO`. Si el destino es activo o `ATENDIDA`, un anticipo `RETENIDO` vuelve a `PAGADO` (o `PENDIENTE` si quedaba saldo) |
| Reprogramar | el anticipo sigue ligado a la misma cita |

El `id` del cargo que genera un comando es `uuidv5(opId, "cargo")` (§9.5): el cliente lo calcula y **no lo envía**. Un comando genera a lo sumo un cargo.

**Saldo** (`ficha.saldo`): string con signo; **positivo = el paciente debe; negativo = saldo a favor; `"0.00"` = al día**. Es `Σ (monto − Σ pagos vigentes)` de sus cargos en estado `PENDIENTE` o `PAGADO`. Los cargos `ANULADO`, `EXONERADO` y `RETENIDO` y sus pagos no cuentan. El saldo de un cargo es `monto − Σ pagos no anulados`; pasa a `PAGADO` cuando es ≤ 0 y vuelve a `PENDIENTE` si se anula un pago. `ficha.retenido` (solo G) suma, de forma informativa, los anticipos `RETENIDO`.

## 6. Sincronización del móvil — rol P

| Método y ruta | Notas |
|---|---|
| `GET /sync/inicial?pagina=` | carga de la ventana, paginada (§9.1) |
| `GET /sync/cambios?desde=<cursor>&limite=500&rolDatos=<rol>` | pull incremental (§9.2) |
| `POST /sync/operaciones` | push (§9.3) |
| `POST /sync/incidentes` | `{ tipo: "DATOS_LOCALES_DESCARTADOS", motivo: "LLAVE_PERDIDA"\|"CANARIO_INVALIDO", operacionesPerdidas: n }` → 204; queda en la bitácora |

Las rutas de sync aceptan `X-Dispositivo-Id`; un pull o push actualiza el último contacto del dispositivo.

## 7. Reglas de las citas

### 7.1 Máquina de estados

```
(crear) → AGENDADA            (registro tardío, G) → ATENDIDA
AGENDADA → CONFIRMADA (confirmar ASISTIRA)
AGENDADA|CONFIRMADA → ATENDIDA   (hora del servidor ≥ inicio)
AGENDADA|CONFIRMADA → NO_ASISTIO (hora del servidor ≥ inicio + 15 min)
AGENDADA|CONFIRMADA → CANCELADA
ATENDIDA|NO_ASISTIO|CANCELADA → cualquier otro de {AGENDADA, CONFIRMADA, ATENDIDA, NO_ASISTIO, CANCELADA} (corregir-estado, G, con motivo)
```
`docs/agenda/transiciones-casos.json` fija el resultado exacto de cada acción en cada estado: `TRANSICION_INVALIDA` (409), `CITA_NO_EDITABLE` (409, editar o reprogramar una cita en estado final) o `DEMASIADO_PRONTO` (409, `detalle: { desde }`). Corregir un estado final, si el destino es activo, revalida doctor y sillón **sin** permitir forzar el sillón.

### 7.2 Validaciones de servidor, en este orden (dentro de la transacción)

1. **Rol** (tabla `ROLES_POR_OPERACION` y banderas por campo con el rol leído de la BD) → 403 `ACCION_NO_PERMITIDA`.
2. Candado de la clínica y tiempos máximos de la transacción.
3. **Clínica**: paciente, doctor (rol DOCTOR, activo), sillón (activo) y catálogo (activo) → 404 o 422 (§1).
4. **Pasado**: `inicio` anterior a la hora del servidor → 422 `CITA_EN_PASADO`, salvo `registroTardio` (G; la cita nace `ATENDIDA` y su `inicio` debe ser ≤ ahora, si no 409 `DEMASIADO_PRONTO`) o el caso de `realizadaEn` de §9.3.
5. **Horario y bloqueos** (§8.2): fuera de horario o en un bloqueo → 409 `FUERA_DE_HORARIO` `detalle: { motivos: ["CERRADO"\|"PAUSA"\|"BLOQUEO"], bloqueoIds }`, salvo `confirmarFueraDeHorario` (G), que guarda `fueraDeHorario = true`.
6. **Solape del doctor** con otra cita activa (`AGENDADA`/`CONFIRMADA`, con cualquier marca) → 409 `SOLAPE_DOCTOR` `detalle: { citas: [{ id, inicio, fin }], sugerencias: [{ inicio, fin }] }`, salvo `sobrecupo: { motivo }` (G; marca `sobrecupo = true`; solo se marca si de verdad hay solape). `inicio == fin` de otra no es solape.
7. **Solape del sillón** → 409 `SOLAPE_SILLON` `detalle: { sillonesLibres: [id] }`. Nunca se fuerza. Una cita existente conserva un sillón desactivado.
8. **Paciente con otra cita a la vez** → no bloquea; `avisos: ["PACIENTE_CON_OTRA_CITA"]`.
9. Una violación de las *exclusion constraints* de la BD (`23P01`) se traduce a 409 `SOLAPE_DOCTOR` / `SOLAPE_SILLON`.
10. `40P01` (interbloqueo) o `55P03` (candado vencido): se reintenta una vez; si vuelve a fallar → 503 `REINTENTAR`.

### 7.3 Editar, reprogramar y confirmar

- Editar sin cambiar `inicio` conserva `CONFIRMADA`. Solo reprogramar (cambiar `inicio`) vuelve a `AGENDADA` y limpia la confirmación (AG-31).
- Una cita en `ATENDIDA`, `NO_ASISTIO` o `CANCELADA` no se edita ni se reprograma (409 `CITA_NO_EDITABLE`): se crea otra con `reprogramadaDesdeId`.
- Toda cancelación o reprogramación deja `avisoEstado = PENDIENTE`; `aviso` lo pasa a `NOTIFICADO`. Un `aviso` sobre una cita con `avisoEstado ≠ PENDIENTE` → 409 `TRANSICION_INVALIDA`.

### 7.4 Conflictos (cita o bloqueo guardado a pesar del choque)

Una cita o un bloqueo creado **sin red** (`sinRed = true` en el push) que al llegar choca (doctor, sillón, horario o citas bajo el bloqueo) **se guarda** marcado `conflicto` (cita: `SOLAPE_DOCTOR` > `SOLAPE_SILLON` > `FUERA_DE_HORARIO`; bloqueo: `true`) y el resultado es `CONFLICTO_HORARIO`. Solo es legítimo si **todas** las filas con las que choca tienen `cambioSeq > cursorBase` (el teléfono no podía conocerlas); si no, `RECHAZADA` como una creación en línea. Tope de conflictos pendientes por usuario: `AGENDA_MAX_CONFLICTOS` (20) → `RECHAZADA` `DEMASIADOS_CONFLICTOS`. Una cita en conflicto queda fuera de las *exclusion constraints*. Cancelar, atender o marcar «no asistió» una cita en conflicto **resuelve** el conflicto (`conflicto = null`, auditoría `CITA_CONFLICTO_RESUELTO` con la vía `CANCELADA`, `ATENDIDA` o `NO_ASISTIO`) y libera cupo del tope.

`POST /agenda/citas/:id/revalidar` (operación `CITA_REVALIDAR`) recalcula los choques de la cita tal como está:
- ninguno → `conflicto = null` (cualquier rol P);
- `SOLAPE_DOCTOR` + `sobrecupo: { motivo }` (solo G) → `sobrecupo = true`, `conflicto = null`;
- `FUERA_DE_HORARIO` + `confirmarFueraDeHorario: true` (solo G) → `fueraDeHorario = true`, `conflicto = null` (es la **aprobación**);
- `SOLAPE_SILLON` no se aprueba nunca: hay que editar (otro sillón, o sin sillón) o reprogramar;
- si persiste un choque no cubierto → 409 con su código.
Una edición o reprogramación que deja la cita sin choques también limpia `conflicto`. El bloqueo en conflicto se resuelve con `POST /agenda/bloqueos/:id/revalidar` o editándolo.

## 8. Espacios libres (servidor TypeScript y cliente Dart, misma especificación)

Función pura, sin E/S, implementada dos veces y probada contra `docs/agenda/espacios-casos.json` (idéntico en los repos). **El servidor manda.**

### 8.1 Algoritmo del día

Entrada: fecha local `D`, zona `Z`, doctores, horario de la clínica, horarios por doctor, bloqueos, citas, `ahora`, `duracionMin?`. Constantes: tramo = 30 min, paso = 30 min, "redondeo de hoy" = 15 min.

Para cada doctor `d`:
1. `H = horariosDoctor[d] ?? horarioClinica` (RN-AG-05). Día ISO de `D`; si no está `abierto` → cerrado.
2. `intervalos = [apertura, cierre) − [pausaInicio, pausaFin)`, convertidos a UTC con `Z` para la fecha `D` (los minutos son hora de pared local; en zonas con horario de verano cada instante se calcula con el desfase de ese día).
3. Se restan los bloqueos con `doctorId == null` o `== d` (incluidos los marcados `conflicto`).
4. Se restan las citas de `d` en `AGENDADA` o `CONFIRMADA` (incluidas las de sobrecupo y conflicto).
5. Si `D` es hoy: se recorta el inicio a `max(inicio, ahora redondeado hacia arriba a 15 min)`. Si `D` es anterior a hoy: no hay espacios.
6. `L = max(30, duracionMin ?? 0)`. `huecos` = los intervalos restantes de longitud ≥ `L`.
7. `tramos` = desde el inicio de cada hueco, cada 30 min mientras `inicio + L ≤ fin del hueco` (son las horas de inicio válidas para una cita de esa duración).

"Todos" = unión por inicio de tramo, con los `doctorIds` disponibles en el orden de la lista de doctores. Indicador del día: `citasActivas` = citas activas de los doctores considerados que **empiezan** ese día local; `hayLibres` = hay algún tramo; `cerrado` = todos los doctores considerados tienen el día cerrado; `bloqueos` = los tipos de los bloqueos (de los doctores considerados o de la clínica) que tocan el día.

### 8.2 Fuera de horario (AG-21)

Una cita `[inicio, fin)` queda fuera de horario si no está contenida en `intervalos − bloqueos` del doctor. `motivosFueraDeHorario` devuelve, en este orden y sin repetir: `CERRADO` (el día está cerrado o la cita sale de `[apertura, cierre)`), `PAUSA` (se cruza con la pausa) y `BLOQUEO` (se cruza con un bloqueo de la clínica o del doctor). Contigüidad (`fin == inicio` del otro) no cuenta.

### 8.3 Sugerencias (AG-23)

Recorre desde el día local de `desde` hasta 14 días más (15 días), toma los tramos con `L = max(30, duracionMin ?? 30)` del doctor (con la regla de "hoy"), los ordena por cercanía a `desde` (empate: el más temprano), toma los `n` primeros y los devuelve **ordenados por hora** como `{ inicio, fin = inicio + L }`. Así se ofrecen espacios antes y después de la hora pedida.

### 8.4 Zona horaria

Todo se calcula en la zona de la clínica (`America/Guatemala`, UTC−6, sin horario de verano), pero el código no debe suponerlo: los casos incluyen `America/New_York` en los cambios de horario de verano.

## 9. Protocolo de sincronización

### 9.1 Carga inicial — `GET /sync/inicial?pagina=`

Se usa con la base local vacía, tras un cambio de persona, si el rol cambió o si el cursor se perdió (`CURSOR_INVALIDO`). Contenido: configuración completa (clínica, usuarios, horarios, bloqueos con `fin ≥ hoy − 30 d`, sillones, catálogo); citas con `inicio ∈ [hoy − 30 d, hoy + 180 d)` (días calculados en la zona de la clínica); los pacientes con alguna cita en esa ventana o algún cargo `PENDIENTE`; sus cargos `PENDIENTE` (de cualquier fecha) y los cargos y pagos de las citas de la ventana.

Respuesta (una página, ≤ 500 filas; la configuración va completa en la primera):

```json
{ "siguiente": "<token opaco>" , "cursor": "<epoca>:<valor>", "rol": "ASISTENTE", "servidorAhora": "...Z",
  "clinica": {...}, "usuarios": [], "horarios": [], "bloqueos": [], "sillones": [], "catalogo": [],
  "pacientes": [], "citas": [], "cargos": [], "pagos": [] }
```
`siguiente = null` en la última página. El teléfono pide la siguiente con `?pagina=<siguiente>` hasta recibir `null`. `cursor` es el valor del contador **al iniciar** la primera página y se repite en todas; lo que cambie durante la carga llega en el primer pull incremental. En las páginas posteriores a la primera, `clinica` es `null` y las listas de configuración van vacías. Un `pagina` mal formado → 422 `CURSOR_INVALIDO`.

### 9.2 Pull incremental — `GET /sync/cambios?desde=<cursor>&limite=500&rolDatos=<rol>`

- Cursor `"<epoca>:<valor>"` (`epoca` = UUID que cambia si la base se restaura; `valor` = entero). Si `desde` está mal formado, la época no coincide o `valor` supera el contador actual → **409 `CURSOR_INVALIDO`** y el teléfono hace la carga inicial. Si `rolDatos` (el rol con el que se descargaron los datos) no coincide con el rol actual → 409 `CURSOR_INVALIDO` con `detalle: { motivo: "ROL_CAMBIADO" }`. `rolDatos` es opcional.
- Por cada tabla sincronizable se toman las filas de la clínica con `cambioSeq > valor`, se mezclan, se ordenan por `cambioSeq` y se toman las primeras `limite` (máx. 500). `cursor` de la respuesta = `cambioSeq` de la última tomada, o el valor actual del contador si no queda nada más (`hayMas = false`).
- **Ventana también en el incremental**: una cita cambiada cuyo `inicio` quedó **fuera** de `[hoy − 30 d, hoy + 180 d)` viaja como `{ "id", "version", "cambioSeq", "fueraDeVentana": true }` (sin datos) para que el teléfono la quite. Pacientes, cargos y pagos solo viajan si el paciente tiene una cita en la ventana o un cargo `PENDIENTE`.
- Si una cita del lote referencia a un paciente que no viene en él, el servidor lo añade (versión vigente, siempre filtrado por clínica).
- Las filas con `borradoEn` viajan igual que las demás; el teléfono las elimina si no tiene operaciones pendientes sobre ellas. Si las tiene, guarda la versión remota como `versionServidor` y espera el resultado del push.
- Respuesta: `{ cursor, hayMas, rol, servidorAhora, clinica, usuarios, horarios, bloqueos, sillones, catalogo, pacientes, citas, cargos, pagos }`.

### 9.2.1 Qué cree el servidor del teléfono (M-1) — **afecta al móvil**
El servidor **no cree el `cursorBase` que declara el teléfono**. En cada pull exitoso (`/sync/cambios`, y la última página de `/sync/inicial`) guarda, por dispositivo, el cursor que entregó (`ultimoCursorPull`). Para ello **el móvil debe enviar `X-Dispositivo-Id` (el mismo UUID que `dispositivoId` del push) en todos sus pulls**; sin la cabecera el servidor no sabe qué descargó el dispositivo. Un conflicto legítimo sin red (§7.4) exige además que el `cursorBase` de la operación sea de la misma época y **no mayor** que lo descargado; la frontera que decide qué es "desconocido para el teléfono" es el último cursor descargado (no el declarado): un choque con una fila con `cambioSeq ≤` ese cursor se rechaza como en línea (`SOLAPE_*`, `FUERA_DE_HORARIO`, `BLOQUEO_CON_CITAS`) aunque la operación diga `sinRed: true` con un cursor viejo. Un dispositivo que nunca ha hecho pull nunca tiene conflictos legítimos. Un usuario puede tener **como máximo 10 dispositivos activos** (422 `DEMASIADOS_DISPOSITIVOS`); un dispositivo **sin contacto en 90 días no cuenta** para el cupo (si vuelve, cuenta como nuevo). El cupo se comprueba de forma atómica (varias peticiones simultáneas no lo superan). Un operador libera cupo con `npm run dispositivos:liberar` (runbook).

**Token de página firmado (R-1)**: el token `pagina` de `/sync/inicial` es opaco (`<carga>.<firma>`, HMAC-SHA256 con `SYNC_TOKEN_SECRET`). La carga firmada incluye el usuario, el **dispositivo** (`X-Dispositivo-Id` de la primera página) y una **caducidad de 1 hora**. El cliente lo devuelve tal cual, **con la misma cabecera `X-Dispositivo-Id`**; uno alterado, sin firma, de otro usuario, de otro dispositivo o caducado → 422 `CURSOR_INVALIDO` (el cliente reinicia la carga inicial).

**Cupo del push**: `POST /sync/operaciones` decide el cupo de dispositivos (de forma atómica) **antes** de aplicar las operaciones: un 422 `DEMASIADOS_DISPOSITIVOS` nunca llega después de haber aplicado algo. Si el candado del cupo tarda más de 3 s responde 503 `REINTENTAR` con `Retry-After: 2` (reintentable).

**Riesgo residual aceptado**: un cliente deshonesto puede mantener bajo su cursor haciendo pulls con `limite=1` (o no terminando la carga inicial) para que un choque anterior parezca "desconocido" y se guarde como conflicto en lugar de rechazarse. Está acotado por el tope de 20 conflictos pendientes por usuario (`AGENDA_MAX_CONFLICTOS`), por el de 10 dispositivos y porque cada conflicto guardado queda auditado y visible para DOCTOR/ENCARGADA, que lo resuelven.

### 9.3 Push — `POST /sync/operaciones`

```json
{ "dispositivoId": "<uuid>", "cursorBase": "<epoca>:<valor>",
  "operaciones": [ { "opId": "<uuid v4>", "tipo": "CITA_CANCELAR", "entidadId": "<uuid>", "versionEsperada": 3,
      "realizadaEn": "2026-12-10T15:02:11Z", "sinRed": true, "cursorBase": "<epoca>:<valor>",
      "datos": { "canceladaPor": "PACIENTE", "motivoCancelacionId": "<uuid>" } } ] }
```
Hasta **50 operaciones** por lote (51 → 422 `LOTE_INVALIDO`), cuerpo ≤ 128 KB. Límites por **usuario**: 30 lotes por minuto y 600 operaciones por hora (429 `DEMASIADOS_INTENTOS`). Presupuesto de 10 s por lote: lo que no se alcanza a procesar vuelve como `NO_PROCESADA` (con cabecera `Retry-After`) y el teléfono lo reenvía.

- `cursorBase` de la operación = el cursor que el teléfono tenía al **crearla** (el del lote es el de ahora). `versionEsperada` solo en operaciones sobre una entidad existente; `entidadId` = el id de la entidad principal.
- `datos` es el cuerpo del endpoint equivalente **sin** `opId`, `id`, `versionEsperada` (esos van en el sobre) y, en `PAGO_REGISTRAR`, **con** `cargoId` (la ruta REST lo lleva en la URL).
- Tipos y roles: `PACIENTE_CREAR`, `PACIENTE_EDITAR`, `CITA_CREAR`, `CITA_EDITAR`, `CITA_REPROGRAMAR`, `CITA_CONFIRMAR`, `CITA_ATENDER`, `CITA_NO_ASISTIO`, `CITA_CANCELAR`, `CITA_AVISO`, `CITA_REVALIDAR`, `PAGO_REGISTRAR` → **P**; `CITA_CORREGIR_ESTADO`, `CARGO_AJUSTAR`, `CARGO_EXONERAR`, `PAGO_ANULAR`, `BLOQUEO_CREAR`, `BLOQUEO_EDITAR`, `BLOQUEO_ELIMINAR`, `BLOQUEO_REVALIDAR` → **G**. Además de la tabla, las banderas por campo de §5.2 exigen G.
- El servidor procesa en orden y **cada operación en su propia transacción**, con los mismos servicios que la API REST.

Respuesta: `{ "resultados": [ { "opId", "resultado", "codigo"?, "detalle"?, "avisos"?, "entidades": {...} } ], "servidorAhora" }`:

| Situación | `resultado` | `codigo` | Qué hace el teléfono |
|---|---|---|---|
| Todo válido | `APLICADA` | | reemplaza la entidad local por la del servidor y quita "pendiente" |
| Mismo `(usuario, dispositivo, opId)` y mismo hash | el mismo de la vez anterior, `repetida: true` | | igual que la primera vez |
| Mismo `opId` con **otro** hash | `RECHAZADA` | `OP_ID_EN_USO` | conflicto local (error del cliente) |
| `versionEsperada` ≠ actual | `CONFLICTO_VERSION` | `VERSION_DESACTUALIZADA` + `detalle.actual` | guarda lo actual y mueve esta operación y las siguientes de la entidad a conflicto local |
| `CITA_CREAR` o `BLOQUEO_CREAR/EDITAR` con `sinRed` en choque legítimo (§7.4) | `CONFLICTO_HORARIO` | | la cita o el bloqueo quedó guardado con `conflicto`; alerta |
| El mismo choque con `sinRed = false` o no legítimo | `RECHAZADA` | `SOLAPE_DOCTOR`, `SOLAPE_SILLON`, `FUERA_DE_HORARIO`, `BLOQUEO_CON_CITAS` + `detalle` | deshace el cambio local y muestra el diálogo con sugerencias |
| Rol no permitido, validación, 404, transición inválida, etc. | `RECHAZADA` | el código | deshace y mueve a conflicto local |
| El usuario ya tiene ≥ 20 citas o bloqueos en conflicto | `RECHAZADA` | `DEMASIADOS_CONFLICTOS` | conflicto local |
| Cursor de la operación con otra época | `RECHAZADA` | `CURSOR_INVALIDO` | carga inicial |
| Se agotó el presupuesto de tiempo o hubo `REINTENTAR` | `NO_PROCESADA` | `REINTENTAR` | reenvía lo que sobra |

**`realizadaEn`** solo se usa para aceptar **crear o reprogramar** una cita cuyo `inicio` ya pasó por el retraso de la sincronización. Se exigen las cuatro condiciones: `realizadaEn ≤ inicio`; `realizadaEn ≥ último contacto del dispositivo`; `realizadaEn ≥ ahora del servidor − 50 h`; y `realizadaEn ≥` el máximo `realizadaEn` ya aceptado para ese dispositivo (no decreciente). Si no, `RECHAZADA` `CITA_EN_PASADO`. `anticipacionHoras` usa `realizadaEn` solo si pasó esas comprobaciones. `ATENDER` y `NO_ASISTIO` usan siempre la hora del servidor.

**Pagos**: un `PAGO_REGISTRAR` de un `ASISTENTE` con `monto > saldo` → `RECHAZADA` `MONTO_EXCEDE_SALDO` (queda en el conflicto local; una persona G decide). Un paciente creado sin red que resulta posible duplicado **se guarda** y se responde `APLICADA` con `avisos: ["POSIBLE_DUPLICADO"]`. Si dos teléfonos crean la primera cita de un mismo paciente nuevo, solo se genera un anticipo (`avisos: ["ANTICIPO_YA_EXISTENTE"]`). El monto de un cargo generado sin red es el sugerido **vigente en el servidor** al aplicarlo.

**Rechazos repetidos**: la respuesta guardada de una operación rechazada contiene solo el `codigo` (nunca `detalle`: sin nombres, teléfonos ni citas); al repetir el mismo lote el servidor devuelve ese código sin `detalle`. Un teléfono que necesite el `detalle` (sugerencias, `actual`) debe tomarlo de la primera respuesta.

**Incidentes**: `POST /sync/incidentes` admite 5 por hora y usuario (429) y `operacionesPerdidas` ≤ 1000.

**Auditoría**: los rechazos de un lote se registran **agregados** (`SYNC_LOTE_RECHAZOS`, con códigos y conteos, sin datos); cada conflicto de versión, `SYNC_CONFLICTO_VERSION`.

### 9.4 Hash canónico (idempotencia)

`hash = SHA-256 (hex minúsculas)` de la cadena UTF-8 del JSON canónico del objeto `{ tipo, entidadId, versionEsperada, realizadaEn, sinRed, cursorBase, datos }`. Los siete campos siempre están: lo ausente se escribe `null` (`sinRed` ausente = `false`). Serialización: sin espacios; claves de **todos** los objetos ordenadas alfabéticamente (orden de unidades de código UTF-16), recursivamente; los arrays conservan su orden; las claves cuyo valor es "indefinido" (ausentes) se omiten dentro de `datos`; cadenas escapadas como `JSON.stringify` (solo `"`, `\`, controles; el resto, UTF-8 literal); números sin formato especial. Para un comando REST, `realizadaEn`, `cursorBase` = `null` y `sinRed` = `false`, y `datos` = el cuerpo sin `opId`, `id` ni `versionEsperada`. Vector en `docs/agenda/sync-vectores.json`.

### 9.5 `uuidv5(opId, "cargo")`

UUID v5 (RFC 4122): namespace = los 16 bytes del `opId`, nombre = la cadena UTF-8 `cargo`, SHA-1. Dart: `Uuid().v5(opId, 'cargo')`. Vectores en `docs/agenda/sync-vectores.json`.

## 10. Idempotencia (REST y push)

La clave es `(clínica, usuario, dispositivo, opId)` y se guarda con el hash de §9.4. Repetir con el mismo hash devuelve el estado actual con `repetida: true` y no vuelve a aplicar nada; con otro hash → 409 `OP_ID_EN_USO` (`RECHAZADA` en el push). No se purga (un teléfono puede reenviar semanas después). Un `opId` ya usado en otra clínica o por otro usuario no se revela: se trata como nuevo.

## 11. Cuenta desactivada (auth)

Cuando el `JwtAuthGuard` o `POST /auth/refresh` encuentran una sesión revocada con motivo `DESACTIVACION`, o a un usuario con `borradoEn`, responden **401 `CUENTA_DESACTIVADA`** (en lugar de `SESION_INVALIDA`). El móvil, ante ese código, borra los datos locales (llave, store y tokens) sin enviar pendientes. Solo lo ve quien presenta un token o refresh que el servidor emitió: el login de una cuenta desactivada sigue respondiendo el 401 genérico. Cualquier otra causa (sesión vencida, logout, cambio de contraseña…) sigue siendo `SESION_INVALIDA` y **conserva** los datos locales.

## 12. Códigos de error (lista cerrada)

`VERSION_DESACTUALIZADA` (409), `SOLAPE_DOCTOR` (409), `SOLAPE_SILLON` (409), `FUERA_DE_HORARIO` (409), `CITA_EN_PASADO` (422), `TRANSICION_INVALIDA` (409), `DEMASIADO_PRONTO` (409), `CITA_NO_EDITABLE` (409), `ACCION_NO_PERMITIDA` (403), `POSIBLE_DUPLICADO` (409), `BLOQUEO_CON_CITAS` (409), `BLOQUEO_PASADO` (422), `HORARIO_INVALIDO` (422), `MONTO_INVALIDO` (422), `NOMBRE_DUPLICADO` (409), `OTRO_NO_DESACTIVABLE` (422), `DOCTOR_NO_VALIDO` (422), `SILLON_NO_VALIDO` (422), `CATALOGO_NO_VALIDO` (422), `CARGO_NO_EDITABLE` (409), `PAGO_YA_ANULADO` (409), `NO_ENCONTRADO` (404), `OP_ID_EN_USO` (409), `ID_INVALIDO` (422), `MONTO_EXCEDE_SALDO` (422), `FECHA_PAGO_INVALIDA` (422), `REFERENCIA_DUPLICADA` (409), `DEMASIADOS_CONFLICTOS` (422), `CURSOR_INVALIDO` (409), `REINTENTAR` (503), `TELEFONO_INVALIDO` (422), `CONSENTIMIENTO_WHATSAPP_REQUERIDO` (422), `ORDEN_INCOMPLETO` (422), `CUENTA_DESACTIVADA` (401).

Códigos añadidos al implementar (necesarios y sin equivalente en la lista): `TEXTO_REQUERIDO` (422: la entrada de catálogo elegida pide texto y no se envió), `RANGO_INVALIDO` (422: rango de fechas inválido o demasiado largo), `LOTE_INVALIDO` (422: más de 50 operaciones o lote vacío), `VALIDACION` (422, solo en el push: el `datos` de una operación no cumple su DTO), `DEMASIADOS_INTENTOS` (429, límite por usuario), `TIPO_NO_SOPORTADO` (422, push), `FECHA_FUERA_DE_RANGO` (422), `DEMASIADOS_DISPOSITIVOS` (422), `REFERENCIA_REQUERIDA` (422: pago no efectivo sin referencia), `ERROR_INTERNO` (500: cualquier fallo no previsto, en REST o en el push; en el push, además, una operación con un fallo no controlado se devuelve como `RECHAZADA` con este código y no se guarda). `VALIDACION` también lo responde `corregir-estado` (422) cuando falta `canceladaPor` al pasar a `CANCELADA`, y `POST /agenda/citas` si `inicio` trae segundos.

## 13. Variables de entorno nuevas

- `SYNC_TOKEN_SECRET` (obligatoria, base64 de ≥ 32 bytes): clave HMAC del token de página de `/sync/inicial`. Si cambia, los tokens en vuelo dejan de valer (el cliente reinicia la carga inicial).
- `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`, `GOOGLE_RETORNO_WEB`, `GOOGLE_TOKEN_KEY` (opcionales; con `GOOGLE_CLIENT_ID` el resto es obligatorio; sin él Google queda deshabilitado), `GOOGLE_TOKEN_KEY_VERSION`, `GOOGLE_TOKEN_KEY_ANTERIOR`, `GOOGLE_WORKER_ACTIVO`, `GOOGLE_WORKER_INTERVALO_MS`: ver §15.
- `PAGO_MONTO_MAXIMO` (20000): tope en quetzales por pago y por monto de cargo (S14).
- `AGENDA_MAX_CONFLICTOS` (20): citas o bloqueos en conflicto pendientes por usuario (S15).
- `CORS_METHODS` y `CORS_HEADERS`: listas explícitas de CORS (ver §1); `CORS_ORIGINS`, `CORS_METHODS` y `CORS_HEADERS` rechazan `*`.

## 14. Precisiones de la implementación

- **Auditoría**: `limpiarCambio` elimina toda clave que contenga `codigo`, `token`, `hash`, `password` o `secreto` (sin distinguir mayúsculas). Por eso la bitácora de agenda usa `resultadoClave`, `catalogoClave` y `porClave` (el diseño decía `resultadoCodigo` y `porCodigo`, que se habrían eliminado).
- **Pagos y cargos**: un cargo cuyo anticipo tiene `monto` 0 no se genera. El `ASISTENTE` ve `ajusteMotivo`, `exoneradoMotivo`, `anuladoMotivo` y los motivos de la cita en `null`.
- **Sillón en el listado de configuración**: incluye inactivos; los catálogos, también.
- **`sinConsentimientoWhatsapp`** es intencional (aviso asistido con advertencia, S5): no es una omisión de control; queda guardado en la cita y auditado.
- **Cuenta desactivada**: no se implementó `POST /auth/borrado-confirmado` (era opcional).

## 15. Google Calendar: importación única (solo lectura)

**Alcance (decisión de Kevin, 2026-12-17)**: solo se **importan una vez** los eventos que la clínica ya tiene en Google como bloqueos «Ocupado — Google». **No hay espejo DentApp → Google.** Permisos de **solo lectura** (`calendar.calendarlist.readonly`, `calendar.events.readonly`). Al terminar la importación con éxito el servidor **revoca el permiso en Google y borra los tokens**. Rutas bajo `/api/v1/agenda/google`; rol G (DOCTOR, ASISTENTE_ENCARGADA): ASISTENTE, ADMIN_TECNICO y PACIENTE → 403 (excepto el callback, que es público pero revalida la sesión). Todo filtrado por la clínica del actor (una clínica nunca ve la conexión de otra).

| Ruta | Entrada → salida | Errores |
|---|---|---|
| `GET /` | → `EstadoGoogleDto` | — |
| `POST /conexion` | `{}` → 200 `{ url }` (URL de Google) + `Set-Cookie: dentapp_goauth=<nonce>` (HttpOnly, Secure, SameSite=Lax, `Path=/api/v1/agenda/google/callback`, 10 min) y `Cache-Control: no-store` | 503 `GOOGLE_NO_CONFIGURADO`, 409 `GOOGLE_IMPORTACION_YA_REALIZADA` |
| `GET /callback` | público; lo invoca Google → **302** a `GOOGLE_RETORNO_WEB` (nunca JSON) | — |
| `GET /calendarios` | → `{ calendarios: [{ id, nombre, principal }] }` (en vivo, de la cuenta conectada) | 409 `GOOGLE_SIN_CONEXION`, 409 `GOOGLE_PERMISO_CADUCADO`, 503 `GOOGLE_NO_RESPONDE`, 503 `GOOGLE_NO_CONFIGURADO` |
| `PUT /calendarios` | `{ versionEsperada, modo: "POR_DOCTOR"\|"CLINICA", calendarioClinicaId?: string\|null, doctores: [{ doctorId, calendarioId: string\|null }] }` (≤ 50 doctores) → `EstadoGoogleDto`. **Inicia la importación** (en segundo plano) | 409 `VERSION_DESACTUALIZADA` (`detalle.actual.version`), 409 `GOOGLE_SIN_CONEXION`/`GOOGLE_PERMISO_CADUCADO`/`GOOGLE_IMPORTACION_YA_REALIZADA`/`GOOGLE_IMPORTACION_EN_CURSO` (la importación está `EN_CURSO` o procesando una página: esperar o desconectar), 404 (doctor inexistente o de otra clínica), 422 `DOCTOR_NO_VALIDO`, 422 `GOOGLE_CALENDARIO_NO_VALIDO` (no está en la cuenta), 422 `VALIDACION` (nada que importar, doctores repetidos, falta el calendario de la clínica), 503 `GOOGLE_NO_RESPONDE` |
| `POST /importacion/reintentar` | `{}` → 202 `EstadoGoogleDto` (pasa a `PENDIENTE`; conserva el progreso) | 409 `GOOGLE_IMPORTACION_NO_FALLIDA`, 409 `GOOGLE_SIN_CONEXION` |
| `DELETE /conexion` | cancelar/desconectar → 200 `{ revocadoEnGoogle: boolean }`. Borra la conexión, los calendarios elegidos y los tokens, y revoca el permiso en Google (después de borrar). `false` = Google no confirmó la revocación (desconexión parcial: la web avisa «quita también el permiso desde tu cuenta de Google»). Una importación a medias queda `FALLIDA` con `error: "DESCONECTADA"` | 404 `NO_ENCONTRADO` (no hay conexión) |

```ts
EstadoGoogleDto = {
  habilitado: boolean,                       // false si el servidor no tiene Google configurado
  conectado: boolean,                        // hay conexión con tokens (false tras terminar la importación)
  conexion: null | {
    estado: 'ACTIVA' | 'REVOCADA',           // REVOCADA: el permiso caducó o lo revocaron en Google; hay que reconectar
    cuentaCorreo: string,                    // solo gestores
    conectadoEn: string, version: number,
    modo: 'POR_DOCTOR' | 'CLINICA',
    calendarioClinica: null | { id, nombre },
    doctores: [{ doctorId, calendario: null | { id, nombre } }],   // los doctores activos
  },
  importacion: {
    estado: 'NUNCA' | 'PENDIENTE' | 'EN_CURSO' | 'TERMINADA' | 'FALLIDA',
    importados: number, enConflicto: number, omitidos: number,
    truncada: boolean,                       // se llegó al tope de eventos (20 000)
    terminadaEn: string | null,
    error: string | null,                    // solo en FALLIDA: NO_AUTORIZADO, PARAMETROS, SERVIDOR, RED, LIMITE, DESCONECTADA…
  },
}
```
Mientras `importacion.estado ∈ {PENDIENTE, EN_CURSO}` la web consulta `GET /` cada ~5 s.

### 15.1 OAuth
1. `POST /conexion` (con `withCredentials`, solo esta llamada) devuelve la `url` de Google y deja la cookie del nonce. La web hace `window.location = url`.
2. Google vuelve a `GET /callback?code&state` (el `redirect_uri` es el **backend**: el `code` nunca toca la web). El servidor verifica el `state` (firmado, ligado a usuario, sesión y clínica, caduca a los 10 min) contra la cookie (mismo nonce), usa **PKCE S256**, **revalida en la BD** sesión viva, rol G y clínica, intercambia el código, comprueba que se concedieron **ambos** scopes y guarda el refresh token **cifrado**. Luego **siempre** `302` a `GOOGLE_RETORNO_WEB` con `Cache-Control: no-store` y `Referrer-Policy: no-referrer`, y borra la cookie.
3. Redirección (parámetros de listas cerradas; la web debe validarlos y limpiar la URL):

| Caso | Parámetros |
|---|---|
| Éxito (misma cuenta o primera conexión) | `resultado=ok` |
| Éxito con **otra** cuenta distinta a la conectada (se borran los calendarios elegidos y se revoca el token anterior) | `resultado=ok&aviso=OTRA_CUENTA` |
| La persona canceló | `resultado=cancelado` |
| Faltó algún permiso (consentimiento granular); se revoca lo concedido | `resultado=permisos_insuficientes` |
| Error | `resultado=error&motivo=` uno de `GOOGLE_RECHAZO`, `ESTADO_INVALIDO` (state alterado, vencido o sin cookie), `SESION_INVALIDA` (sesión, rol o clínica no válidos), `GOOGLE_NO_RESPONDE`, `SIN_PERMISO_PERMANENTE`, `YA_IMPORTADO` |

### 15.2 Importación
- Se crea al **primer** `PUT /calendarios` y es **única por clínica**: reconectar, cambiar de cuenta o añadir doctores después no reimporta. Si quedó a medias (cancelada o fallida), un nuevo `PUT /calendarios` la reanuda con la nueva configuración y la misma ventana (los ids deterministas evitan duplicados).
- Ventana: desde el momento de guardar hasta 12 meses después. Por cada calendario: eventos únicos (las repeticiones vienen expandidas), sin descargar título ni descripción.
- Se omiten (`omitidos`): cancelados, «Disponible», creados por DentApp, rechazados por la persona y sin fechas válidas. Con hora: `inicio` hacia abajo y `fin` hacia arriba al minuto. Todo el día: [00:00, 00:00) en la zona de la clínica.
- Resultado: un bloqueo por evento, `tipo = GOOGLE`, `origen = GOOGLE`, `motivoTexto = null`, `doctorId` del calendario elegido (o `null` = toda la clínica en modo `CLINICA`), `creadoPorId` = quien guardó los calendarios. Si choca con una cita activa del doctor (de cualquiera con alcance de clínica) se guarda con `conflicto = true` (cuenta en `enConflicto`); **no cuenta** para `AGENDA_MAX_CONFLICTOS`. Llegan al móvil por el pull normal (el móvil reutiliza la alerta de bloqueo en conflicto; el `origen` es `GOOGLE`).
- Fallos: espera creciente (30 s … 1 h) hasta 12 intentos y luego `FALLIDA` (reintento manual). Un fallo definitivo (permiso, parámetros) la deja `FALLIDA` enseguida. Si Google rechaza el permiso (`invalid_grant`), la conexión pasa a `REVOCADA` y la importación espera sin gastar intentos hasta reconectar.
- Al terminar con éxito: revocación en Google, borrado de la conexión y los tokens, y auditoría `GOOGLE_IMPORTACION_TERMINADA` y `GOOGLE_DESCONECTADO` (`{ motivo: "IMPORTACION_TERMINADA", revocadoEnGoogle }`). Si la revocación falla, los tokens se borran igual.

### 15.3 Códigos nuevos
`GOOGLE_NO_CONFIGURADO` (503), `GOOGLE_SIN_CONEXION` (409), `GOOGLE_PERMISO_CADUCADO` (409), `GOOGLE_NO_RESPONDE` (503), `GOOGLE_CALENDARIO_NO_VALIDO` (422), `GOOGLE_IMPORTACION_NO_FALLIDA` (409), `GOOGLE_IMPORTACION_YA_REALIZADA` (409), `GOOGLE_IMPORTACION_EN_CURSO` (409).

### 15.4 Seguridad
Tokens cifrados con AES-256-GCM (AAD ligada a clínica y conexión) con `GOOGLE_TOKEN_KEY`, nunca en logs, errores ni auditoría (la auditoría lleva solo banderas, ids de doctor y contadores; ni el correo de la cuenta). El access token solo vive en memoria. Las pruebas usan una Google simulada. Variables: `GOOGLE_CLIENT_ID` (termina en `.apps.googleusercontent.com`), `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` (https, o `http://localhost` fuera de producción), `GOOGLE_RETORNO_WEB` (URL exacta cuyo origen está en `CORS_ORIGINS`), `GOOGLE_TOKEN_KEY` (32 bytes base64); opcionales `GOOGLE_TOKEN_KEY_VERSION` (1), `GOOGLE_TOKEN_KEY_ANTERIOR` (rotación), `GOOGLE_WORKER_ACTIVO` (true) y `GOOGLE_WORKER_INTERVALO_MS` (10000, mín. 2000).
