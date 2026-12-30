# Contrato REST — Lanzamiento esencial (perfil, historia, plan, portal)

Fuente única: `DentApp-BackEnd/docs/api/lanzamiento.md` (se copia a web y móvil). Prefijo `/api/v1`.
Complementa `docs/api/agenda.md` (§1 convenciones: errores `{statusCode, codigo, mensaje, detalle?}`, 404 uniforme,
dinero como string `"200.00"`, `versionEsperada`, `opId` UUID en comandos que escriben entidades de negocio,
lista blanca estricta de campos, instantes UTC ISO-8601 con `Z`, fechas `YYYY-MM-DD` en la zona de la clínica).
Estado: **contrato de B0**; las rutas las implementan B1–B5 (ver «Propietarios»). Lo no listado aquí no existe.

Roles: **P** = personal (DOCTOR, ASISTENTE_ENCARGADA, ASISTENTE) · **G** = DOCTOR + ENCARGADA · **D** = DOCTOR ·
**PAC** = cuenta de paciente (`@Portal`, token del portal). Una ruta lleva exactamente una marca (personal o `@Portal`);
un token del portal en una ruta del personal (o al revés) responde 403 `ACCESO_DENEGADO`.

## 0. Decisiones vigentes (diseño §2.7 y §10; prevalecen)

1. `RESERVA` **pagada** y la cita se cancela, no asiste o se reprograma como cancelación → el cargo `RETENIDO`
   **reemplaza** el `CANCELACION` (no se genera). Aplica **solo a `RESERVA`** (diseño §1.5, criterios H.7). Sin pago vigente → se anula y se genera `CANCELACION` como hoy.
   El `ANTICIPO` de paciente nuevo conserva la regla de la agenda (`docs/api/agenda.md` §5.4): cancelar o no asistir → `ANULADO` sin pagos o `RETENIDO` con pagos, **y** siempre `CANCELACION`; reprogramar (también como cancelación) → el anticipo sigue en la cita, con `CANCELACION` si cuenta como cancelación.
2. La **clínica** cancela una cita con `RESERVA` pagada → el pago queda como saldo a favor (`aplicadoComoAbonoEn`); sin pagar → `ANULADO`. El `ANTICIPO` no se toca (sigue `PENDIENTE`/`PAGADO`, sin `aplicadoComoAbonoEn`, y sirve para la siguiente cita).
3. El autor cambia la visibilidad de su nota después de 24 h (a `EQUIPO`/`SOLO_DOCTORES`; auditado). `COMPARTIDA` solo con el comando explícito.
4. Tope de pago Q 20,000 **por pago** (`PAGO_MONTO_MAXIMO`); cargos `TRATAMIENTO` tope propio `CARGO_TRATAMIENTO_MAXIMO` (Q 150,000).
5. Correo opcional con adaptador nulo (`BREVO_API_KEY` vacía; desde 2026-12-30 por la API HTTPS de Brevo, no SMTP); nada depende de él.
6. `JWT_PORTAL_SECRET` obligatoria y distinta de `JWT_SECRET`. MP-1…MP-11 aprobadas.
7. Sin SMS/WhatsApp: **toda cuenta de paciente la aprueba el personal G**; `metodoVerificacion` ∈ `LLAMADA_NUMERO_FICHA | PRESENCIAL_DPI`.
   Aprobar, denegar, reactivar enlaces y emitir contraseña temporal: solo G (la ASISTENTE ve la bandeja).

## 1. Modelo de datos (resumen; ver `prisma/schema.prisma`)

Tablas nuevas (todas con `id uuid`, `creadoEn`, `actualizadoEn`, `version`, `borradoEn`; las clínicas llevan `clinicaId`):
`archivos`, `tutores_paciente`, `historias_clinicas`, `historias_versiones`*, `notas_evolucion`, `notas_versiones`*,
`notas_adendas`, `catalogo_tratamientos`, `planes_tratamiento`, `planes_lineas`, `planes_versiones`*,
`cuentas_paciente` (global, sin `clinicaId`), `enlaces_portal`, `solicitudes_portal`, `solicitudes_borrado_portal`,
`sesiones_portal`, `refresh_tokens_portal`, `bloqueos_ip_portal`, `comprobantes_portal`, `notificaciones_paciente`.
(* solo inserción, con trigger.) Ninguna lleva `cambioSeq`: **no entran en la sincronización**.

Columnas nuevas: `pacientes` (`dpiHmac`, `dpiCifrado`, `dpiFinal`, `correo`, `ocupacion`, `estadoCivil`, `municipioCodigo`, `fotoArchivoId`),
`clinicas` (`portalActivo`, `portalSlug`, `portalMediosPago`, `portalTelefono`, `montoReserva` = 200, `portalAnticipacionMinHoras` = 2, `logoArchivoId`),
`usuarios.firmaArchivoId`, `cargos` (`planLineaId`, `aplicadoComoAbonoEn`), `pagos.cargoId` ahora **nullable** (abono a cuenta),
`auditoria.cuentaPacienteId`. Enums ampliados: `TipoCargo` +`TRATAMIENTO`,`RESERVA`; `OrigenCargo` +`PLAN_TRATAMIENTO`,`RESERVA_PORTAL`;
`TipoCatalogo` +`MOTIVO_RECHAZO_PLAN`; `MedioContacto` +`PORTAL`.

Invariantes en la base (CHECK/únicos/triggers): un DPI por clínica (`paciente_dpi_unico`); una `RESERVA` vigente por cita; un cargo vigente por línea de plan;
un plan PROPUESTO/ACEPTADO por (paciente, doctor); un titular vigente por paciente; una solicitud TITULAR pendiente por (clínica, cuenta) — **no hay unicidad por celular**: que el celular/correo ya pertenezca a otra cuenta (`identificadorEnUso`) se calcula **al leer** la bandeja, para que nadie bloquee un celular ajeno registrándolo; un comprobante PENDIENTE por cita;
`piezas` FDI válidas; `montoCobrar = precio − descuento`; archivos solo `image/jpeg|png` ≤ 5 MB; versiones y notas sin UPDATE/DELETE; adendas solo cambian visibilidad;
`solape` de doctor y sillón cuenta `SOLICITADA`.
Archivos: `usuarios.firmaArchivoId`, `pacientes.fotoArchivoId`, `pagos.comprobanteArchivoId` y `comprobantes_portal.archivoId` son **FK compuestas** a `archivos(id, clinicaId)`: el archivo es siempre de la misma clínica. `clinicas.logoArchivoId` es FK simple (Prisma no admite una compuesta que use la PK de la propia clínica) con el trigger `clinicas_logo_coherente` que exige archivo `LOGO_CLINICA` de la misma clínica. Propósito coherente: FOTO/COMPROBANTE llevan `pacienteId`; LOGO/FIRMA no lo llevan y los sube solo el personal. `enlaces_portal.solicitudId` es FK compuesta `(solicitudId, clinicaId)`.
`cuentas_paciente` no tiene `borradoEn`: borrar la cuenta **elimina la fila** (cascada a enlaces, sesiones, notificaciones y solicitudes; comprobantes, archivos y auditoría conservan el id sin FK).
Privacidad de red: `sesiones_portal.ip` guarda la IP **truncada** (/24 IPv4, /48 IPv6) y `bloqueos_ip_portal.ipHash` = `HMAC-SHA256(DPI_HMAC_KEY, "ip:" + IP)` en hex (nunca la IP ni un hash sin clave).

## 2. Convenciones del lanzamiento

- **Sin sincronización**: perfil, historia, notas, planes, cargos `TRATAMIENTO`, abonos, catálogo `MOTIVO_RECHAZO_PLAN` y todo el portal son **solo en línea**.
  El pull/push de sync ignora `MOTIVO_RECHAZO_PLAN` (ya filtrado en `pull.service.ts`); B4 debe excluir también cargos `TRATAMIENTO`, abonos (`cargoId` null) y sus pagos.
  `RESERVA` y citas `SOLICITADA` **sí** viajan (son de la agenda).
- `Cache-Control: no-store` en todas las respuestas `/portal/*` y `/admin-portal/*` (incluidos errores y PDF); `Referrer-Policy: no-referrer`.
- **404 uniforme** para cualquier recurso de otra clínica, de otro paciente o de un enlace revocado. Los DTO del portal son de lista blanca propia (sin motivos internos, sin `creadoPorId`, sin notas no compartidas).
- Auditoría de lecturas: una fila por petición (`HISTORIA_LEIDA`, `NOTAS_LEIDAS`, `PLAN_LEIDO`, `ESTADO_CUENTA_LEIDO`, `PACIENTE_PERFIL_LEIDO`, `ARCHIVO_URL_EMITIDA`), actor `usuarioId` o `cuentaPacienteId`. Sin texto clínico.
- Todo `opId`/`id` de entidad nueva lo genera el cliente (UUID v4); reenviar el mismo `opId` devuelve el resultado original.

## 3. Pacientes (perfil) — B1

| Ruta | Rol | Cuerpo / respuesta |
|---|---|---|
| `GET /pacientes/:id/perfil` | P | `PerfilDto { paciente { …, dpi (completo solo para DOCTOR y ENCARGADA; ASISTENTE recibe `•••• •••• •1234`, solo los 4 últimos), correo, ocupacion, estadoCivil, municipioCodigo, fotoArchivoId, edad, esMenor }, tutores[], alertas[] (claves), resumen { saldo, planesActivos } }` · auditado |
| `PATCH /pacientes/:id` (amplía el actual) | P | + `dpi?` (13 dígitos; `null` lo quita), `correo?`, `ocupacion?`, `estadoCivil?`, `municipioCodigo?` · 409 `DPI_DUPLICADO` (`detalle.paciente {id, nombres, apellidos}`) · 422 `DPI_INVALIDO`, `MUNICIPIO_INVALIDO`, `TUTOR_REQUERIDO` (al poner una `fechaNacimiento` de menor sin tutor registrado: primero `PUT /tutores`, luego el `PATCH`). El alta rápida no exige tutor. El `opId` no guarda el DPI en claro (se hashea el HMAC) |
| `PUT /pacientes/:id/tutores` | P | `{ versionEsperada, tutores: [{ id?, nombre, parentesco: MADRE\|PADRE\|TUTOR_LEGAL\|OTRO, celular, dpi? }] }` (≤ 3) → `{ version, tutores[] }`. Reemplaza la lista (los ausentes se dan de baja lógica); `id` ajeno → 404; vaciar la lista de un menor → 422 `TUTOR_REQUERIDO`; sube `version` del paciente |
| `POST /pacientes/:id/foto` | P | multipart `archivo` (JPEG/PNG ≤ 5 MB) → `{ archivoId, version }` · 422 `ARCHIVO_TIPO_NO_PERMITIDO`, 413 `ARCHIVO_MUY_GRANDE`, 429 (cola de imágenes llena), 503 si R2 no está configurado |
| `GET /archivos/:id/url` | P | `{ url, expiraEn }` (prefirmada 5 min; `Cache-Control: no-store`; auditado `ARCHIVO_URL_EMITIDA`). 404 uniforme si es de otra clínica, no está LISTO o fue reemplazado |
| `GET /archivos/:id/contenido` | P | **Respaldo B1**: la API lee el objeto completo (≤ 5 MB) y lo envía; si el almacén falla o no devuelve cuerpo responde 503 `ARCHIVO_NO_DISPONIBLE` sin datos. Envía la imagen con `Cache-Control: private, no-store` y `Referrer-Policy: no-referrer`. Úsese en lugar de la URL prefirmada si la prueba contra R2 real muestra que no devuelve `no-store` (*No verificado*: sin credenciales de R2 en B1) |
| `GET /catalogos/municipios` | P (y público para el portal) | `[{ codigo (DDMM), nombre, departamento, departamentoCodigo }]`, lista fija de código propio. **B1 solo lo expone al personal**; abrirlo al portal lo hace B3/B4 con la marca de ruta del portal |

La ficha de la agenda (`PacienteDto` de sync) **no cambia**: DPI, correo y foto no viajan al móvil.

## 4. Historia clínica y notas — B1

| Ruta | Rol | Notas |
|---|---|---|
| `GET /pacientes/:id/historia` | P | `{ formularioVersion, datos, alertas, version, actualizadoEn, actualizadoPor }` o el JSON `null` · auditado `HISTORIA_LEIDA` |
| `PUT /pacientes/:id/historia` | D | `{ versionEsperada (0 si no existe), formularioVersion: 1, datos: HistoriaV1, alertasManuales: { agregar: [{ clave, visiblePaciente }], quitar: [clave] } }` · 403 ENCARGADA/ASISTENTE · 409 `VERSION_DESACTUALIZADA` · 422 `FORMULARIO_INVALIDO`. `alertas` = `[{ clave, origen: AUTO\|MANUAL, visiblePaciente }]` calculado por el servidor |
| `GET /pacientes/:id/historia/versiones` · `/:v` | D | lista y snapshot |
| `GET /pacientes/:id/notas?pieza&doctorId&cursor` | P | **Cambio de forma (B1)**: `{ items: [{ nota, adendas[] }], siguienteCursor }` (cursor opaco; `null` al final), páginas de 20, 422 `CURSOR_INVALIDO`; `SOLO_DOCTORES` (notas y adendas) solo para D · auditado `NOTAS_LEIDAS` |
| `POST /pacientes/:id/notas` | D | `{ id, fechaAtencion, citaId?, piezas?, presion?{sistolica,diastolica}, pulso?, comentario, visibilidad?: EQUIPO\|SOLO_DOCTORES }` (defecto `EQUIPO`; `COMPARTIDA` → 422 `VISIBILIDAD_INVALIDA`) · 422 `PIEZA_INVALIDA`, `CITA_NO_VALIDA` |
| `PATCH /notas/:id` | D (autor) | `{ versionEsperada, comentario?, piezas?, visibilidad?: EQUIPO\|SOLO_DOCTORES }` · el texto y las piezas solo ≤ 24 h (`editableHasta`): después 409 `NOTA_NO_EDITABLE`; **la visibilidad sí se cambia siempre** (auditado `NOTA_VISIBILIDAD_CAMBIADA`) |
| `POST /notas/:id/compartir` · `/dejar-de-compartir` | D (autor; otro doctor → 403) | `{ versionEsperada, confirmado: true }` · auditado `NOTA_COMPARTIDA` / `NOTA_DESCOMPARTIDA` · 409 `YA_COMPARTIDA` / `NO_COMPARTIDA`. `dejar-de-compartir` deja la nota en `SOLO_DOCTORES` (lo más restrictivo). Una nota `COMPARTIDA` no admite editar texto ni visibilidad por `PATCH` (409 `NOTA_NO_EDITABLE`, `detalle.motivo = COMPARTIDA`): primero se deja de compartir |
| `POST /notas/:id/adendas` | D | `{ id?, texto, visibilidad?: EQUIPO\|SOLO_DOCTORES }` (si falta `id` lo genera el servidor; reintento con el mismo `id` es idempotente) |
| `POST /adendas/:id/compartir` · `/dejar-de-compartir` | D (autor) | `{ confirmado: true }` (las adendas no llevan versión); auditado `ADENDA_COMPARTIDA`/`ADENDA_DESCOMPARTIDA`; en el portal solo se ve si la nota también es `COMPARTIDA` |

## 5. Plan de tratamiento, cargos y estado de cuenta — B2

| Ruta | Rol | Notas |
|---|---|---|
| `GET/POST /tratamientos` · `PATCH /tratamientos/:id` | G (GET: P) | `{ nombre, precioSugerido, activo }` · 409 `NOMBRE_DUPLICADO` · GET `no-store` (lleva precios) |
| `GET/POST /agenda/catalogos/MOTIVO_RECHAZO_PLAN` (y `orden`, `PATCH` de entradas) | G | mismo mecanismo AG-82; siembra: PRECIO, LO_PENSARA, SEGUNDA_OPINION, OTRO |
| `GET /planes/opciones` | P | `{ doctores: [{ id, nombre }], motivosRechazo: [{ id, nombre, pideTexto }] }`: doctores activos y motivos `MOTIVO_RECHAZO_PLAN` activos de la clínica de la sesión, sin datos de contacto · `no-store` (B2-ajustes) |
| `GET /pacientes/:id/planes` | P | lista con totales · `no-store` |
| `GET /planes/:id` | P | `PlanDto { estado, doctorTratante, lineas[], totales { total, descuento, realizado, pendientePorRealizar, pagado, saldo }, venceEn }` · auditado · `no-store` |
| `POST /pacientes/:id/planes` | P | `{ opId, id, doctorTratanteId, lineas: LineaIn[] }` · 409 `PLAN_ACTIVO_EXISTE` |
| `POST /planes/:id/lineas` · `PATCH …/lineas/:lineaId` · `POST …/lineas/:lineaId/quitar` | P (precio ≠ catálogo o descuento: G) | `LineaIn { catalogoId, piezas?, fechaProgramada?, precio?, descuento?, montoCobrar?, precioMotivo? }` · 403 `ACCION_NO_PERMITIDA` · 409 `LINEA_NO_EDITABLE` |
| `POST /planes/:id/aceptar` | P | `{ opId, versionEsperada, medio: EN_PERSONA\|LLAMADA }` |
| `POST /planes/:id/rechazar` | P | `{ opId, versionEsperada, motivoId, motivoTexto? }` |
| `POST /planes/:id/reactivar` | G | VENCIDO → PROPUESTO |
| `POST /planes/:id/lineas/:lineaId/realizar` | P | `{ opId, versionEsperada, realizadaEn, realizadaPorId? }` → cargo `TRATAMIENTO` (`id = uuidv5(opId,"cargo")`, tope `CARGO_TRATAMIENTO_MAXIMO`); si todas realizadas → COMPLETADO |
| `POST /planes/:id/lineas/:lineaId/corregir` | G | `{ opId, versionEsperada, motivo, realizadaEn?, montoCobrar? }` · 409 `CARGO_CON_PAGOS` |
| `GET /planes/:id/pdf` | P | `application/pdf` generado al vuelo, tema claro, `no-store` |
| `POST /pacientes/:id/abonos` | P | `{ opId, id, monto, pagadoEn, medio, referencia? }` → `Pago` con `cargoId` null (tope `PAGO_MONTO_MAXIMO` por pago) |
| `GET /pacientes/:id/estado-cuenta` | P | `{ movimientos [{ fecha, tipo: CARGO\|PAGO\|ABONO, cargoTipo?, estado, monto, cubiertoPorAbono?, saldoAcumulado, motivos? (solo G), pagoId?, pagoVersion?, tieneComprobante?, comprobanteArchivoId? }], saldo, retenido? (G) }` · auditado |
| `POST /pagos/:id/comprobante` | P | multipart JPEG/PNG; adjunta comprobante a un pago existente |

**Vencimiento**: `base = max(última cita ATENDIDA, plan.creadoEn)`; a los 6 meses con líneas PENDIENTES → `VENCIDO` (worker, actor sistema).

**Saldo (única fórmula, `src/modules/pagos/saldo.ts`)**
```
vigente(c)   = c.estado ∈ {PENDIENTE, PAGADO} y c.aplicadoComoAbonoEn = null
creditoLibre = Σ pagos vigentes con cargoId null
             + Σ pagos vigentes de cargos con aplicadoComoAbonoEn ≠ null y estado ∈ {PENDIENTE, PAGADO}
saldo        = Σ_{vigente(c)} (c.monto − pagos vigentes de c) − creditoLibre
```
`aplicarCreditosFifo` reparte el crédito del más antiguo al más nuevo (`cubiertoPorAbono`). `RETENIDO` nunca es abono. `ficha.saldo == estadoCuenta.saldo` (prueba de propiedad).
**Formatos del estado de cuenta (B2)**: `movimientos` va en orden cronológico (cargo antes que pago, luego id) y el último `saldoAcumulado` es `saldo`. `estado`: del cargo (`PENDIENTE|PAGADO|ANULADO|EXONERADO|RETENIDO`) o `APLICADO_COMO_ABONO` (anticipo/reserva aplicado); de un pago/abono: `VIGENTE|ANULADO` (el estado del cargo si éste no es vigente). Los pagos de un anticipo aplicado salen como `tipo: ABONO` con `cargoTipo`; los abonos sin cargo, `ABONO` sin `cargoTipo`. `motivos` (solo G) es un objeto `{ ajuste?, exoneracion?, anulacion? }`. `cubiertoPorAbono` solo en cargos con crédito FIFO > 0. Las filas `PAGO`/`ABONO` (nunca las `CARGO`) llevan `pagoId`, `pagoVersion` y `tieneComprobante`, y `comprobanteArchivoId` solo si lo tiene: con ellos la UI adjunta (`POST /pagos/:id/comprobante`), ve (`GET /archivos/:id/url`) y anula (`POST /pagos/:id/anular`, G, `versionEsperada = pagoVersion`) con las rutas y roles de siempre; la clave del objeto en el almacén nunca se expone (B2-ajustes). Los abonos solo se crean por REST: el push de sync los rechaza. `POST /pagos/:id/comprobante` no borra el comprobante anterior (evidencia); bitácora `PAGO_COMPROBANTE_ADJUNTADO` con `archivoAnteriorId`.

`aplicadoComoAbonoEn` se fija al ATENDER una cita con `ANTICIPO`/`RESERVA` con pagos, o cuando la **clínica** cancela una cita con `RESERVA` pagada; se limpia si `corregir-estado` saca la cita de ese estado.

## 6. Agenda: SOLICITADA, reserva y cancelación — B4

- `SOLICITADA` **ocupa horario** (doctor y sillón): constraints y espacios la cuentan como activa. Casos compartidos: `docs/agenda/espacios-casos.json` (caso P). El móvil debe sumar `SOLICITADA` a `activa` en `espacios.dart`.
- Transiciones: `(portal) → SOLICITADA`; `SOLICITADA → CONFIRMADA` (validar comprobante o aceptar sin pago); `SOLICITADA → CANCELADA` (clínica, sin cobro). Desde SOLICITADA: `atender`, `no-asistio`, `confirmar`, `reprogramar` → 409 `TRANSICION_INVALIDA`; `PATCH` de sillón/doctor/motivo sí. **Nunca cambia sola** (ni por pasar la hora).
- `canal = PORTAL`; `creadoPorId = estadoCambiadoPorId = cuentaPacienteId` (sin FK; la UI distingue por `canal`).
- **Cobro al apartar**: paciente nuevo sin anticipo vigente → `ANTICIPO/PACIENTE_NUEVO` por `montoAnticipo`; nuevo con anticipo vigente (vivo y **sin** `aplicadoComoAbonoEn`) → nada; nuevo cuyo anticipo ya se aplicó como abono, o existente → `RESERVA/RESERVA_PORTAL` por `montoReserva` (copia). Monto 0 → sin cargo.
- **Cancelación** (regla única de agenda, usada por REST y push; el móvil debe reproducirla igual):

| Cargo RESERVA de la cita | Paciente cancela / NO_ASISTIO / reprogramar-como-cancelación | Clínica cancela |
|---|---|---|
| Sin pagos vigentes | → `ANULADO` y se genera `CANCELACION` normal (`sinCobro` solo G) | → `ANULADO`, sin cargo |
| Con pago vigente | → `RETENIDO` y **no** se genera `CANCELACION` | → `aplicadoComoAbonoEn` (saldo a favor) |

| Cargo ANTICIPO de la cita | Paciente cancela / NO_ASISTIO | Reprogramar como cancelación | Clínica cancela |
|---|---|---|---|
| Sin pagos vigentes | → `ANULADO` + `CANCELACION` | sin cambio + `CANCELACION` | sin cambio, sin cargo |
| Con pago vigente | → `RETENIDO` + `CANCELACION` | sin cambio + `CANCELACION` | sin cambio, sin cargo |

  Casos compartidos: `docs/agenda/cobros-casos.json`. Corregir el estado saliendo de CANCELADA/NO_ASISTIO: el cargo `RETENIDO`, o el `ANULADO` por perderse la cita (columna `cargos.anuladoPorCita`, no el texto del motivo), vuelve a `PAGADO`/`PENDIENTE`; la `CANCELACION` pendiente se anula.
- El aviso `ANTICIPO_PENDIENTE` (al ATENDER) **no se renombra** (lo usa el móvil): también se emite cuando la cita tiene una `RESERVA` pendiente.
- Comandos solo REST (no van al push): `POST /agenda/citas/:id/aceptar-sin-pago` `{ opId, versionEsperada }` (SOLICITADA → CONFIRMADA, reserva PENDIENTE; con un comprobante PENDIENTE → 409 `COMPROBANTE_PENDIENTE`: validarlo o rechazarlo antes) y `POST /agenda/citas/:id/rechazar-solicitud` `{ opId, versionEsperada, motivoCancelacionId }` (P; SOLICITADA → CANCELADA por CLINICA, sin cobro; `RESERVA` sin pago → ANULADO, con pago → abono; `ANTICIPO` sin cambio). Roles P.
- Pendiente de B4: `evaluar-agendamiento.ts`, `horario-contexto.ts`, `bloqueos.service.ts`, `configuracion.service.ts` y `pacientes.service.ts` filtran `estado IN ('AGENDADA','CONFIRMADA')`: deben incluir `SOLICITADA`.

## 7. Portal — gestión por el personal (`/admin-portal`) — B3/B4/B5

| Ruta | Rol | Notas |
|---|---|---|
| `GET/PUT /admin-portal/configuracion` | G | GET → `{ portalActivo, portalSlug, portalMediosPago, portalTelefono, montoReserva: "200.00", portalAnticipacionMinHoras, version }`. PUT (reemplazo completo, todos los campos; `null` vacía slug/medios/teléfono) `{ versionEsperada, portalActivo, portalSlug (3–40, `[a-z0-9-]`, sin guion en los extremos; obligatorio si `portalActivo`), portalMediosPago (≤ 500, texto plano: sin `<` `>` ni caracteres de control salvo saltos de línea), portalTelefono (`+502` + 8 dígitos u 8 dígitos; se guarda `+502…`), montoReserva (≥ 0, 2 decimales, tope `PAGO_MONTO_MAXIMO`), portalAnticipacionMinHoras (0–168) }` → la misma forma que GET · sin cambios no escribe ni sube `version` · 409 `VERSION_DESACTUALIZADA` (con `detalle.actual`), `SLUG_EN_USO` · 422 `MONTO_INVALIDO` · 400 forma · 10/min por usuario. Usa `clinicas.version` (la comparte con `PUT /agenda/configuracion/montos`). Auditoría `PORTAL_CONFIGURACION_EDITADA` sin textos libres. Cambiar `montoReserva` no altera reservas ya generadas (B5) |
| `GET /admin-portal/solicitudes?estado` | P (lectura) | `[{ id, tipo, declarado { nombres, apellidos, fechaNacimiento, dpiFinal, celularParcial }, identificadorEnUso (calculado al leer: el celular/correo ya pertenece a otra cuenta), creadoEn, sugerencias [{ pacienteId, ficha {…}, coincidePor: DPI\|CELULAR\|AMBOS, coincideFechaNacimiento }] }]` |
| `POST /admin-portal/solicitudes/:id/aprobar` | **G** | `{ versionEsperada, pacienteId?, crearPaciente?{ opId, id, origenId, … }, metodoVerificacion: LLAMADA_NUMERO_FICHA\|PRESENCIAL_DPI, dpiFicha? }` · enlazar a paciente existente exige DPI y fecha de nacimiento coincidentes · 409 `PACIENTE_YA_ENLAZADO`, `SOLICITUD_RESUELTA` · 422 `IDENTIDAD_NO_COINCIDE`, `TUTOR_NO_REGISTRADO`, `CUENTA_NO_DISPONIBLE` · 429 (5 acciones/h por actor) |
| `POST /admin-portal/solicitudes/:id/denegar` | **G** | `{ versionEsperada, motivo }` (motivo interno; nunca al paciente) |
| `GET /admin-portal/pacientes/:id/accesos` | P | `[{ enlaceId, relacion, cuenta { id, nombres, celularParcial }, aprobadoEn, suspendido }]` (solo de esta clínica; paciente ajeno o inexistente → 404 uniforme). `cuenta.id` es el `:cuentaId` de `POST /admin-portal/cuentas/:cuentaId/password-temporal`; de la cuenta no sale nada más |
| `POST /admin-portal/enlaces/:id/revocar` · `/reactivar` | G | `{ motivo }` (PERSONAL\|TUTOR_REVOCADO) / `{ metodoVerificacion }` · reactivar → 409 `CAMBIO_PASSWORD_PENDIENTE` |
| `POST /admin-portal/cuentas/:cuentaId/password-temporal` | **G** | `{ metodoVerificacion, celular?, correo? }` → `{ passwordTemporal (generada por el servidor, 14 caracteres CSPRNG), expiraEn }` (`no-store`); cierra todas las sesiones y **suspende los enlaces de las demás clínicas**; 404 si la cuenta no tiene enlace vigente en la clínica del actor · 429 |
| `GET /admin-portal/solicitudes-borrado` · `POST …/:id/ejecutar` · `/descartar` | G | borrado pedido por la web pública; `ejecutar` `{ cuentaId, metodoVerificacion }` |
| `GET /admin-portal/comprobantes?estado=PENDIENTE` | P | `[{ id, cita {id, inicio, doctorId}, paciente {id, nombres, apellidos}, monto, pagadoEn, medio, referencia, archivoId }]` |
| `POST /admin-portal/comprobantes/:id/validar` | P | `{ opId, versionEsperada, monto, pagadoEn, medio, referencia }` → `Pago` con `comprobanteArchivoId` + cita CONFIRMADA + notificación · 409 `REFERENCIA_DUPLICADA` |
| `POST /admin-portal/comprobantes/:id/rechazar` | P | `{ versionEsperada, motivo: ILEGIBLE\|MONTO_INCORRECTO\|DEPOSITO_NO_ENCONTRADO\|OTRO }` → la cita sigue SOLICITADA |
| `GET /avisos` | P | calculado en vivo (B5), una foto REPEATABLE READ, `no-store`, 30/min por usuario; máx. 100 por sección; sin «leído»: cada aviso desaparece al resolverse. `{ generadoEn, solicitudesPortal [{ id, tipo, nombres, apellidos, creadoEn, vencida72h }], comprobantesPorValidar [{ id, citaId, inicio, paciente, creadoEn }], citasSinPago [{ citaId, inicio, doctorId, paciente, comprobantePendiente }] (SOLICITADA con `inicio ≤ now + 24 h`, incluidas las pasadas: primero las próximas 24 h por `inicio` ascendente (hasta 100) y luego las pasadas, más recientes primero (hasta 100); `comprobantePendiente` distingue «Comprobante por validar» de «Reserva sin pagar»), planesVencidos [{ planId, vencidoEn, doctorTratanteId, paciente }] (últimos 7 días), solicitudesBorrado [{ id, creadoEn }], reactivacionesPendientes [{ enlaceId, relacion, suspendidoEn, paciente }] (suspendido por restablecimiento y la cuenta ya cambió la contraseña), cambiosDeCredenciales [{ tipo: PASSWORD\|IDENTIFICADOR\|CUENTA_ELIMINADA, creadoEn, pacientes[] }] (7 días), accesosFallidosRepetidos [{ bloqueos, ultimoEn, pacientes[] }] (solo DOCTOR; cuenta bloqueada ≥ 3 veces/24 h con enlace vigente aquí; las más recientes primero), actividadInusual [{ usuarioId, nombre, eventos, ultimoEn }] (solo DOCTOR; `[]` para los demás) }`. `paciente` = `{ id, nombres, apellidos }`. Nunca celular, correo ni id de cuenta. **Secciones por rol** (las claves salen siempre; a quien no le toca recibe `[]` y el servidor no consulta): `solicitudesPortal`, `comprobantesPorValidar`, `citasSinPago`, `planesVencidos` → DOCTOR, ENCARGADA y ASISTENTE; `solicitudesBorrado`, `reactivacionesPendientes`, `cambiosDeCredenciales` → DOCTOR y ENCARGADA; `accesosFallidosRepetidos`, `actividadInusual` → solo DOCTOR |

**Worker `TareasWorker` (B5)**: cada `TAREAS_INTERVALO_MS` (5 min), apagado con `TAREAS_WORKER_ACTIVO=false`. Una pasada por vez entre instancias (`pg_try_advisory_xact_lock` en una conexión propia) y cada cambio idempotente por sí solo (UPDATE condicionado + `claveDedupe`). (1) planes PROPUESTO/ACEPTADO con líneas pendientes → `VENCIDO` con `calcularVencimiento` (snapshot con `autorId` NULL, bitácora `PLAN_VENCIDO`); (2) solicitudes PENDIENTE de más de 30 días → `VENCIDA` (`PORTAL_SOLICITUD_VENCIDA`; sin notificación: el enum de tipos es cerrado y la cuenta lo ve en `GET /portal/cuenta`); (3) enlace TUTOR a ≤ 30 días de los 18 → `TUTOR_ACCESO_POR_TERMINAR` (`claveDedupe = TUTOR18:<enlaceId>`) y, al cumplirlos, `revocadoMotivo = MAYORIA_EDAD` (`PORTAL_ENLACE_REVOCADO`). **No toca citas** (una SOLICITADA nunca cambia sola: el aviso de 24 h es la consulta de `/avisos`). No purga archivos: no existen filas `PENDIENTE` (B1 las crea `LISTO` y borra el objeto si falla) y borrar `LISTO` sin referencia eliminaría comprobantes reemplazados que se conservan como evidencia.

Si una pasada supera el `timeout` de 10 min de su transacción, el candado se libera y otra instancia puede empezar; se acepta porque cada elemento se confirma aparte y es idempotente.

**Decisiones de B5 (no implementado a propósito)**:
1. **Solicitud vencida sin aviso al paciente**: al pasar a `VENCIDA` a los 30 días no se crea notificación (el enum `TipoNotificacionPaciente` es cerrado y no tiene ese tipo); la persona lo ve en `GET /portal/cuenta` y puede volver a registrarse.
2. **Correo con adaptador nulo**: no hay SMTP ni `nodemailer` (desde 2026-12-30 `CorreoService` envía por la API HTTPS de Brevo, solo para el restablecimiento de contraseña del personal); con `BREVO_API_KEY` vacía no se envía ningún correo (PP-41/MP-5 quedan pendientes, nada depende de ellos).
3. **Sin purga de archivos (diseño §4.4)**: no existen filas `PENDIENTE` que purgar, y borrar archivos `LISTO` sin referencia eliminaría comprobantes reemplazados que se conservan como evidencia.

## 8. Portal — paciente (`/portal`, `@Portal`) — B3/B4/B5

Públicas (sin token): `GET /portal/clinicas/:slug`, `POST /portal/registro`, `POST /portal/solicitar-borrado`, `POST /portal/auth/login`, `/refresh`.

| Ruta | Notas |
|---|---|
| `GET /portal/clinicas/:slug` | `{ nombre, logoUrl? }` o 404 uniforme (inactivo o inexistente) |
| `POST /portal/registro` | `{ clinicaSlug, nombres, apellidos, fechaNacimiento, celular?, correo?, dpi?, password, terminosVersion, privacidadVersion }` → **siempre 202** `{ estado: "EN_REVISION" }` (cuota superada, slug inexistente, identificador en uso, duplicado). 422 solo de forma: `MENOR_DE_EDAD`, `PASSWORD_DEBIL`, `TERMINOS_DESACTUALIZADOS`. 429 solo por el semáforo de Argon2 (`DEMASIADOS_INTENTOS`). Cuota: 5/h por IP; 3/día por (celular, IP) |
| `POST /portal/solicitar-borrado` | `{ clinicaSlug, identificador }` → 202 siempre; crea `solicitudes_borrado_portal` y un aviso al personal |
| `POST /portal/auth/login` | `{ identificador (celular +502… u 8 dígitos, o correo), password, dispositivoId, cliente: WEB\|MOVIL }` → `{ accessToken, refreshToken? (MOVIL), debeCambiarPassword }`. Todo fallo: 401 `CREDENCIALES_INVALIDAS` (nunca «bloqueada»). 5 fallos → 15 min; progresivo desde el 3.er bloqueo en 24 h: 1 h, luego 24 h; límites 10/min por IP e identificador |
| `POST /portal/auth/refresh` · `/logout` | igual que el personal (rotación, reuso, gracia). Web: cookie `dentapp_prt` (HttpOnly, Secure, SameSite=Strict, `Path=/api/v1/portal/auth`). Móvil: en el cuerpo. 401 `SESION_INVALIDA` también por inactividad (30 min sin uso, comprobada en el servidor en web y en móvil; revoca la sesión con `INACTIVIDAD`) o tope absoluto (móvil 90 d). Cuenta como actividad cualquier petición autenticada del portal, incluido el latido del móvil `GET /portal/cuenta` (como máx. cada 5 min) |
| `POST /portal/auth/password` | `{ passwordActual, passwordNueva }`; revoca las demás sesiones; avisa al personal y a las clínicas suspendidas |
| `GET/PATCH/DELETE /portal/cuenta` | `CuentaDto { nombres, apellidos, celular, correo, enlaces [{ enlaceId, clinica{nombre, telefono}, relacion, paciente{nombres}, suspendido }], solicitudes [{ clinicaNombre, estado }] }` · PATCH `{ passwordActual, celular?, correo? }` (3/día) · DELETE `{ password }` elimina cuenta, enlaces, sesiones, notificaciones y solicitudes; la clínica conserva el expediente. Con contraseña temporal → 403 `CAMBIO_PASSWORD_REQUERIDO` (solo `/portal/auth/password` y logout) |
| `GET /portal/auth/sesiones` · `DELETE /portal/auth/sesiones/:id` | sesiones propias; cerrar una o todas |
| `POST /portal/solicitudes` | `{ clinicaSlug, tipo: TITULAR\|TUTOR, menor? }` → 202 (5/día) |
| `GET /portal/enlaces/:e/configuracion` | `{ montoReserva, esNuevo, montoAnticipo, mediosPago, telefono, anticipacionMinHoras }` |
| `GET /portal/enlaces/:e/doctores` | `[{ id, nombre }]` |
| `GET /portal/enlaces/:e/espacios?desde&hasta&doctorId?` | ≤ 30 días, desde `now + anticipación`; `{ dias [{ fecha, tramos [{ inicio, doctorIds }] }] }`, sin datos de pacientes |
| `GET /portal/enlaces/:e/citas` | `[{ id, inicio, fin, doctor, estado, estadoPortal: APARTADA_PAGO_PENDIENTE\|APARTADA_EN_REVISION\|CONFIRMADA\|…, cobroPendiente? }]` |
| `POST /portal/enlaces/:e/citas` | `{ opId, id, inicio, doctorId? (null = cualquiera), motivo? }` → `{ cita, cargo? }` · 409 `HORARIO_NO_DISPONIBLE` (un solo código para solape/bloqueo/fuera de horario/anticipación), `LIMITE_CITAS` (1 SOLICITADA y 3 futuras por paciente; 2 SOLICITADA por cuenta en la clínica sumando todos sus enlaces, sin autoexpiración) · 5/h por cuenta (reenviar el mismo `opId` no gasta cupo) y 30/h por IP |
| `POST /portal/enlaces/:e/citas/:id/comprobantes` | multipart `archivo` (**solo JPEG/PNG**) + `monto, pagadoEn, medio, referencia` · 409 `COMPROBANTE_EN_REVISION`, `CITA_NO_ADMITE_COMPROBANTE`, `COMPROBANTE_RECHAZOS_AGOTADOS` (5 rechazados en la cita) · 10/h por cuenta y 30/h por IP |
| `GET /portal/enlaces/:e/perfil` | datos personales con `dpiFinal` |
| `GET /portal/enlaces/:e/historia` | antecedentes, alergias, medicamentos y alertas con `visiblePaciente` |
| `GET /portal/enlaces/:e/notas` | solo `COMPARTIDA` (+ adendas compartidas): `{ fechaAtencion, doctor, piezas, comentario }` |
| `GET /portal/enlaces/:e/planes` · `/planes/:id` · `/planes/:id/pdf` | sin `precioMotivo` ni motivos internos |
| `GET /portal/enlaces/:e/estado-cuenta` | sin motivos |
| `GET /portal/enlaces/:e/archivos/:id/url` | solo comprobantes propios y su foto |
| `GET /portal/notificaciones` · `POST /portal/notificaciones/leidas` | GET → las 100 más recientes `[{ id, tipo, clinicaId, enlaceId, citaId, sesionPortalId, creadoEn, leidaEn }]` (campos `null` si no aplican; sin texto: el cliente lo compone). Solo se ven las de cuenta (sin enlace) y las de enlaces que hoy darían acceso (mismas reglas que `contextoPortal`: vigente, portal activo, tutor de un menor). POST `{ ids[] }` (1–100 UUID) → 204 siempre: ids ajenos, inexistentes o ya leídos se ignoran. 30/min por cuenta cada una. Con contraseña temporal → 403 `CAMBIO_PASSWORD_REQUERIDO` (B5) |

`:e` = `enlaceId` activo (el servidor lo revalida en cada petición con `contextoPortal`; revocado, de otra cuenta o tutor de un menor ya adulto → 404). Tipos de notificación: `SOLICITUD_APROBADA`, `SOLICITUD_DENEGADA`, `CITA_APARTADA`, `COMPROBANTE_RECIBIDO`, `COMPROBANTE_RECHAZADO`, `CITA_CONFIRMADA`, `CITA_CANCELADA`, `TUTOR_ACCESO_POR_TERMINAR`, `NUEVO_INICIO_SESION`, `PASSWORD_CAMBIADA`, `PASSWORD_TEMPORAL_ASIGNADA`.

## 9. Errores nuevos (lista cerrada)

`DPI_DUPLICADO`, `DPI_INVALIDO`, `MUNICIPIO_INVALIDO`, `TUTOR_REQUERIDO`, `TUTOR_NO_REGISTRADO`, `FORMULARIO_INVALIDO`, `PIEZA_INVALIDA`, `CITA_NO_VALIDA`, `NOTA_NO_EDITABLE`, `VISIBILIDAD_INVALIDA`, `PLAN_ACTIVO_EXISTE`, `LINEA_NO_EDITABLE`, `CARGO_CON_PAGOS`, `SLUG_EN_USO`, `PACIENTE_YA_ENLAZADO`, `SOLICITUD_RESUELTA`, `CUENTA_NO_DISPONIBLE`, `IDENTIDAD_NO_COINCIDE`, `MENOR_DE_EDAD`, `PASSWORD_DEBIL`, `TERMINOS_DESACTUALIZADOS`, `IDENTIFICADOR_NO_DISPONIBLE`, `CAMBIO_PASSWORD_PENDIENTE`, `HORARIO_NO_DISPONIBLE`, `LIMITE_CITAS`, `COMPROBANTE_EN_REVISION`, `CITA_NO_ADMITE_COMPROBANTE`, `COMPROBANTE_PENDIENTE`, `COMPROBANTE_RECHAZOS_AGOTADOS`, `REFERENCIA_DUPLICADA`, `ARCHIVO_TIPO_NO_PERMITIDO` (422), `ARCHIVO_MUY_GRANDE` (413). Se reutilizan: `CREDENCIALES_INVALIDAS`, `SESION_INVALIDA`, `CAMBIO_PASSWORD_REQUERIDO` (403), `DEMASIADOS_INTENTOS` (429), `VERSION_DESACTUALIZADA`, `ACCESO_DENEGADO`, `TRANSICION_INVALIDA`.

## 10. Variables de entorno nuevas

Obligatorias: `JWT_PORTAL_SECRET` (≠ `JWT_SECRET`), `DPI_HMAC_KEY`, `DATOS_PERSONALES_KEY` (AES-256: 32 bytes exactos). Con defecto: `CARGO_TRATAMIENTO_MAXIMO=150000`, `PORTAL_TERMINOS_VERSION`, `PORTAL_PRIVACIDAD_VERSION`, `PORTAL_WEB_INACTIVIDAD_MIN=30`, `PORTAL_WEB_SESION_MAX_H=12`, `PORTAL_MOVIL_INACTIVIDAD_MIN=30`, `PORTAL_MOVIL_REFRESH_DIAS=30`, `PORTAL_MOVIL_TOPE_DIAS=90`, `ARGON2_MAX_CONCURRENTES=3`, `TAREAS_WORKER_ACTIVO`, `TAREAS_INTERVALO_MS`, `ARCHIVOS_URL_TTL_S=300`. Opcionales: `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` (todas o ninguna), `BREVO_API_KEY`, `CORREO_REMITENTE`.

## 11. Cambios que afectan a la agenda móvil existente

1. Citas `SOLICITADA` pueden llegar por pull: son **activas** (ocupan espacio; `espacios.dart` debe incluirlas) y no admiten atender/no-asistió/confirmar/reprogramar.
2. `RESERVA` aparece como cargo (`tipo`, `origen = RESERVA_PORTAL`): `cobros.dart` la trata como `ANTICIPO` y debe conocer los enums nuevos de `TipoCargo`/`OrigenCargo`/`MedioContacto` sin fallar con valores desconocidos.
3. Cargos con `aplicadoComoAbonoEn` (y sus pagos) se ignoran en el saldo local de agenda («Cobros de agenda»); el saldo total es en línea.
4. Regla de cancelación (sección 6): la reserva **o el anticipo** pagados ya **no** generan `CANCELACION` al cancelar el paciente, no asistir o reprogramar como cancelación (cambia la regla actual del anticipo). Casos compartidos nuevos en B4.
5. `pagos.cargoId` puede ser null (abono): no viaja por pull; el modelo móvil no debe asumirlo no nulo si lo recibiera.
6. El catálogo `MOTIVO_RECHAZO_PLAN` no viaja (filtrado en pull); `TipoCatalogo` en el móvil debe ignorar valores desconocidos.
7. `espacios-casos.json` suma el caso `P` (SOLICITADA ocupa): el móvil debe copiarlo y pasar la prueba Dart.
8. `X-Dispositivo-Id` en CORS sin cambios; el móvil de paciente usa tokens del portal (otra audiencia) y nunca abre sync.

## 12. Validaciones obligatorias de B4 (la base no las puede expresar)

La coherencia entre filas la fuerza el servicio, siempre con `clinicaId` y `pacienteId` del contexto del enlace:
- `comprobantes_portal`: la `cita`, el `cargo` (de esa cita, tipo `ANTICIPO`/`RESERVA`), el `archivo` (`COMPROBANTE`, `subidoPorCuentaId` = la cuenta) y el `paciente` son **del mismo paciente y clínica**; la cita está `SOLICITADA`.
- `notas_evolucion.citaId`: cita `ATENDIDA` del mismo paciente. `planes_lineas`/`cargos.planLineaId`: línea del mismo paciente. `pagos.comprobanteArchivoId`: archivo de la misma clínica y del mismo paciente.
- Todo subrecurso se busca con `WHERE id = :id AND clinicaId = ctx.clinicaId AND pacienteId = ctx.pacienteId` (404 uniforme).

## 13. Propietarios

B1 perfil, historia, archivos · B2 plan, pagos, PDF · B3 auth del portal y guards (`jwt-auth.guard.ts`, `roles.guard.ts`, marca `@Portal()`) · B4 agenda SOLICITADA, citas y comprobantes del portal, lecturas · B5 `/avisos` y `TareasWorker`. `AuditoriaService.registrar` debe aceptar `cuentaPacienteId` y `clinicaId` nulo para eventos de cuenta (B3).
