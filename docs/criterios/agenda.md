# Criterios de aceptación — Agenda (Fase 1)

**Aprobados por Kevin el 2026-12-04**, con las decisiones de la sección E.

Marcas: **[APROBADO]** = sale de `docs/requisitos.md` o de una decisión previa (p. ej. criterios de Auth) · **(Pn)** = remite a la decisión Pn de la sección E. Todo el documento quedó aprobado.

---

## A. Alcance

### A.1 Entra

**Entrega 1a — Agenda base (móvil + API) y su configuración (web de administración):**
- **Móvil** (la agenda es solo móvil en esta fase, P13): pantalla principal con calendario Mes / 2 semanas / Semana y, abajo, las citas del día con los espacios libres [APROBADO].
- Crear, editar, reprogramar y cancelar citas; estados de la cita; asignación a un doctor y, si la clínica tiene sillones configurados, a un sillón opcional (P3).
- Espacios libres calculados con el horario de la clínica, el horario de cada doctor (si existe) y los bloqueos.
- Bloqueos rápidos desde la agenda del móvil, solo DOCTOR/ENCARGADA (P20).
- **Pacientes mínimos** que la agenda necesita: alta rápida y buscador arriba de la agenda [APROBADO: buscador]. El buscador abre una **ficha básica** (datos del alta + historial de citas + cobros pendientes), no el perfil completo (P14).
- Anticipo de paciente nuevo (sugerido Q200, editable, no reembolsable, antes de la cita) [APROBADO] y cobro por cancelación (sugerido Q100, editable; solo DOCTOR o ENCARGADA cancelan sin cobro) [APROBADO]: **solo registro**, sin pasarela de pago (P4).
- Notificación al paciente al cancelar [APROBADO]: **asistida** (la app prepara el mensaje y abre WhatsApp o el marcador del teléfono) (P9).
- Campana con resumen y alertas del día [APROBADO], solo dentro de la app (P11).
- Funcionamiento sin red y sincronización con `version` [APROBADO por reglas del móvil: offline primero, tope 2 días, UX-2/UX-3].
- Datos para BI capturados desde el primer día [APROBADO: requisito 9].
- Auditoría de toda acción sobre citas, cobros y configuración.
- **Web de administración** (solo DOCTOR y ENCARGADA) (P2, P3): horario de atención de la clínica, horario opcional por doctor, bloqueos, catálogo de sillones/consultorios, montos sugeridos de anticipo y cancelación, y catálogos (cómo conoció la clínica, motivos de cancelación).

**Entrega 1b — Google Calendar** [APROBADO que se sincroniza]: una vía DentApp → Google + importación única de eventos futuros como bloqueos (P8).

### A.2 No entra
- Agenda (calendario y citas) en la web (P13). La web de esta fase solo trae la configuración de A.1.
- Perfil completo del paciente (foto, historia clínica, evolución, archivos): módulo 3.
- Recordatorio y confirmación automática por WhatsApp Business [APROBADO como requisito 2]: módulo propio (P9). En 1a la confirmación se registra a mano y el modelo de datos ya la soporta.
- Pasarela de pago, facturación electrónica (FEL) y caja (P4).
- Portal de pacientes [APROBADO: posterior]. Solo se **prepara** (RN-AG-36…39).
- Notificaciones push del sistema operativo (P11).
- Tipos de cita con duración y precio por tratamiento (catálogo): llega con Plan de tratamiento.
- Listas de espera, citas recurrentes, overbooking automático.

---

## B. Criterios (Dado / Cuando / Entonces)

### HU-1 Ver la agenda (móvil)
- **AG-01** Dado un usuario del personal con sesión, cuando abre la app móvil, entonces la pantalla inicial es la Agenda [APROBADO, AU-01] mostrando el día de hoy en la zona de la clínica.
- **AG-02** Dado la Agenda abierta, cuando elige Mes, 2 semanas o Semana [APROBADO], entonces el calendario cambia de vista; la vista elegida se recuerda en el dispositivo.
- **AG-03** Dado cualquier vista, cuando se desliza o usa las flechas, entonces avanza o retrocede un periodo; el botón "Hoy" vuelve al día actual.
- **AG-04** Dado el calendario, entonces cada día muestra un indicador de ocupación (número de citas activas y si quedan espacios libres) que no depende solo del color (texto o icono, WCAG 2.2 AA).
- **AG-05** Dado que se toca un día, entonces debajo del calendario aparece la lista del día en orden de hora: citas (hora inicio–fin, paciente, doctor, sillón si tiene, estado con icono y texto, aviso de anticipo o cobro pendiente) intercaladas con los **espacios libres** [APROBADO].
- **AG-06** Dado el filtro "Doctor", cuando se elige uno, entonces calendario y lista muestran solo sus citas y sus espacios libres; "Todos" muestra la clínica completa. Todo el personal ve toda la clínica; el DOCTOR entra filtrado en su propia agenda (P6).
- **AG-07** Dado un día no laborable o bloqueado (para la clínica o para el doctor filtrado), entonces se muestra como tal con su motivo y sin espacios libres.
- **AG-08** Dado datos locales, la agenda abre desde ObjectBox sin esperar a la red (objetivo: < 1 s en un teléfono de gama media con 1 mes de citas; a medir en QA).
- **AG-09** Dado una cita en la lista, cuando se toca, entonces se abre su detalle con acciones según rol y estado (matriz C).

### HU-2 Buscador de pacientes y alta rápida (móvil)
- **AG-10** Dado el buscador arriba de la agenda [APROBADO], cuando se escriben 2 o más caracteres, entonces busca por nombre, apellido o teléfono, sin distinguir mayúsculas ni tildes, y muestra coincidencias (nombre, teléfono parcialmente oculto, próxima cita).
- **AG-11** Dado un resultado, cuando se toca, entonces abre la **ficha básica** (P14); cuando exista el módulo 3, el perfil completo [APROBADO].
- **AG-12** Dado sin red, el buscador busca en los pacientes guardados en el teléfono y lo indica ("Resultados sin conexión").
- **AG-13** Dado que no hay coincidencias, entonces ofrece "Nuevo paciente".
- **AG-14** Alta rápida: nombre(s), apellido(s), teléfono (Guatemala, 8 dígitos, guardado como +502…) y **cómo conoció la clínica** (catálogo activo de la clínica) son obligatorios; opcionales: fecha de nacimiento, campaña de origen, acepta mensajes por WhatsApp (sí/no), nota corta (P15).
- **AG-15** Dado un teléfono o nombre+apellido ya registrado en la clínica, cuando se guarda el alta, entonces avisa del posible duplicado y muestra el existente; se puede usar el existente o confirmar que es otra persona (p. ej. familiares con el mismo teléfono).
- **AG-16** Dado el alta, el paciente queda como **nuevo** hasta que tenga su primera cita ATENDIDA (RN-AG-17).
- **AG-17** Los datos del paciente de otra clínica nunca aparecen (404) [APROBADO, RN-03 de Auth].

### HU-3 Crear una cita (móvil)
- **AG-18** Dado un espacio libre o el botón "+", cuando se crea una cita, entonces se piden: paciente (buscar o alta rápida), doctor (usuarios activos con rol DOCTOR), fecha, hora de inicio, duración (por defecto 30 min, P1), motivo (texto corto no clínico, opcional, P19) y **sillón (opcional)**. El campo sillón solo aparece si la clínica tiene sillones activos (P3). Por defecto la hora y el doctor son los del espacio tocado.
- **AG-19** Dado que se guarda, entonces la cita queda en estado AGENDADA, con quién la creó, cuándo y el canal (MOVIL; WEB y PORTAL reservados).
- **AG-20** Dado que la cita empieza en el pasado, entonces se rechaza salvo que se registre como cita ya atendida (registro tardío) por DOCTOR o ENCARGADA, auditado.
- **AG-21** Dado que la cita queda total o parcialmente fuera del horario de atención (el del doctor si lo tiene, si no el de la clínica) o en un bloqueo, entonces la app avisa y pide confirmar; solo DOCTOR o ENCARGADA pueden confirmar; a la ASISTENTE se le impide (P2).
- **AG-22** Dado que el paciente es nuevo, entonces la cita se crea con **anticipo pendiente** por el monto sugerido de la clínica [APROBADO], ver HU-8.

### HU-4 Solapamientos y conflictos de horario
- **AG-23** Dado que el doctor ya tiene una cita activa (AGENDADA o CONFIRMADA) que se cruza en el tiempo, cuando se intenta guardar, entonces se impide y se muestran el conflicto y los espacios libres más cercanos del doctor (P7).
- **AG-24** Dado que la cita lleva sillón y ese sillón ya tiene una cita activa que se cruza (de cualquier doctor), entonces se impide y se ofrecen los sillones libres a esa hora o dejarla sin sillón (P3).
- **AG-25** Dado DOCTOR o ENCARGADA, pueden forzar un **sobrecupo** del doctor con motivo obligatorio; queda marcado como "sobrecupo" y auditado. El sobrecupo no aplica al sillón: un sillón ocupado no se puede forzar (P7).
- **AG-26** Dado una cita sin sillón, entonces solo se valida el solapamiento por doctor. Si el catálogo de sillones está vacío, la agenda funciona solo por doctor (P3).
- **AG-27** Dado que el mismo paciente ya tiene otra cita activa que se cruza, entonces se avisa (no bloquea si es con otro doctor).
- **AG-28** Dado citas canceladas, no asistidas o atendidas, entonces no cuentan para el solapamiento.
- **AG-29** El servidor revalida doctor y sillón al recibir la cita (también las creadas sin red); ver HU-11 para el caso de dos teléfonos sin red.

### HU-5 Editar y reprogramar (móvil)
- **AG-30** Dado una cita AGENDADA o CONFIRMADA, cuando se cambia paciente, doctor, sillón, motivo o duración, entonces se guarda con los mismos controles de horario y solapamiento.
- **AG-31** Dado que se cambia fecha u hora (reprogramar), entonces: la cita conserva su identidad, suma 1 a su contador de reprogramaciones, guarda fecha y hora anteriores en la auditoría, vuelve a AGENDADA (la confirmación anterior ya no vale) y se ofrece avisar al paciente (asistido).
- **AG-32** Dado que se reprograma a petición del paciente, entonces **no** se trata como cancelación ni genera cobro, salvo que quien reprograma marque "Cuenta como cancelación"; en ese caso se registra quién lo marcó y se genera el cobro pendiente como en AG-52 (P5). DOCTOR o ENCARGADA pueden exonerarlo.
- **AG-33** Dado una cita ATENDIDA, NO_ASISTIO o CANCELADA, entonces no se puede editar ni reprogramar; se crea una nueva cita (con vínculo "reprogramada desde" si aplica).

### HU-6 Estados de la cita
Estados: **AGENDADA → CONFIRMADA → ATENDIDA**, y antes de atender: **CANCELADA** o **NO_ASISTIO**. **SOLICITADA** queda reservado para el portal (no se usa en Fase 1).
- **AG-34** Confirmar: dado una cita AGENDADA, cuando se marca "Confirmada" indicando el medio (llamada, WhatsApp manual, en persona), entonces pasa a CONFIRMADA con fecha y usuario. Si el paciente dice que no asistirá, se registra su justificación y se ofrece cancelar o reprogramar [APROBADO en esencia por requisito 2, aquí manual].
- **AG-35** Atendida: solo a partir de la hora de inicio de la cita; pasa a ATENDIDA.
- **AG-36** No asistió: solo después de la hora de inicio + 15 min de tolerancia (P1); se pide justificación opcional y se genera el **cobro por cancelación pendiente** (P5). DOCTOR o ENCARGADA pueden exonerarlo con motivo.
- **AG-37** Cancelar: ver HU-9.
- **AG-38** Dado un estado final (ATENDIDA, NO_ASISTIO, CANCELADA), entonces solo DOCTOR o ENCARGADA pueden corregirlo, con motivo obligatorio y auditado. Si la corrección quita un NO_ASISTIO o una CANCELADA, el cobro pendiente asociado queda anulado con el mismo motivo.
- **AG-39** Toda transición no listada (p. ej. CANCELADA → CONFIRMADA) se rechaza en el servidor.
- **AG-40** Cada estado se muestra con icono y texto, no solo color.

### HU-7 Espacios libres y uso de la configuración (móvil)
- **AG-41** Espacios libres = horario aplicable − bloqueos − citas activas del doctor, partidos en tramos de 30 min (P1). Horario aplicable = el del doctor si lo tiene definido; si no, el de la clínica (P3). Un hueco menor que el tramo no se ofrece como libre.
- **AG-42** Con el filtro "Todos", un espacio es libre si al menos un doctor está libre; al tocarlo se elige el doctor entre los disponibles.
- **AG-43** Los espacios libres se calculan igual en el teléfono (sin red) y en el servidor; el servidor manda.
- **AG-44** Dado que cambia el horario en la web, entonces las citas ya existentes no se mueven ni se cancelan; las que queden fuera de horario aparecen en la campana para reprogramarlas.
- **AG-44b** **Bloqueo rápido en el móvil** (P20): dado DOCTOR o ENCARGADA en la agenda, cuando crean un bloqueo desde un espacio libre o desde el menú del día (p. ej. "el doctor sale a las 3"), indicando inicio, fin, alcance (clínica o un doctor) y motivo, entonces el bloqueo se guarda, quita esos espacios libres y se puede editar o eliminar (borrado lógico) desde el móvil o la web. La ASISTENTE no ve la acción y la API responde 403.
- **AG-44c** **Bloqueo sobre citas** (web y móvil, P20): dado que el bloqueo se cruza con citas activas, entonces no se guarda; se listan esas citas para resolverlas antes (reprogramar, cambiar de doctor o cancelar) y luego se puede volver a guardar. Nunca se cancelan solas.
- **AG-44d** **Bloqueo sin red** (P20): se crea, edita y elimina sin red como el resto (AG-63) y queda "pendiente de enviar". Si al sincronizar choca con una cita que llegó antes al servidor, el bloqueo se guarda marcado "conflicto" (no se descarta) y aparece en la campana para resolverlo como en AG-68.

### HU-8 Anticipo de paciente nuevo [APROBADO: editable, sugerido Q200, no reembolsable, antes de la cita]
- **AG-45** Dado una cita de paciente nuevo, entonces muestra "Anticipo pendiente Q…" con el monto de la configuración de la clínica en ese momento.
- **AG-46** Dado DOCTOR o ENCARGADA, cuando editan el monto del anticipo de esa cita o lo exoneran, entonces se pide motivo y queda auditado. La ASISTENTE no cambia el monto (P10).
- **AG-47** Registrar pago: cualquier rol del personal registra el anticipo con monto, fecha, medio (efectivo, transferencia, depósito, tarjeta, otro) y número de referencia o boleta (obligatorio si no es efectivo). La foto del comprobante se adjunta si el módulo de archivos ya está disponible; si no, entra con el portal (P4). Queda "Anticipo pagado".
- **AG-48** Dado una cita con anticipo pendiente para mañana o pasado mañana, entonces aparece en la campana.
- **AG-49** Dado que se marca ATENDIDA una cita con anticipo pendiente, entonces la app avisa y pide confirmar; no lo bloquea (P12).
- **AG-50** Dado que la cita con anticipo pagado se cancela o el paciente no asiste, entonces el anticipo **no se reembolsa** [APROBADO]; si se reprograma, el anticipo pasa a la nueva fecha (P12).
- **AG-51** El anticipo se pide una sola vez por paciente nuevo y se abona a la cuenta del paciente (P12); el abono se aplicará cuando exista el módulo de plan/presupuesto.

### HU-9 Cancelación y cobro por cancelación [APROBADO: sugerido Q100, editable, solo DOCTOR o ENCARGADA cancelan sin cobro, se notifica al paciente]
- **AG-52** Dado una cita AGENDADA o CONFIRMADA, cuando se cancela, entonces se piden quién cancela (paciente o clínica) y el motivo (catálogo de la clínica + texto si es "Otro"); se guarda la anticipación en horas (solo para BI).
- **AG-53** Dado que **el paciente cancela**, entonces **siempre** se genera un cobro por cancelación pendiente por el monto sugerido de la clínica, sin importar la anticipación (P5) [APROBADO el cobro; decisión de Kevin sin ventana de horas]. Queda ligado al paciente y a la cita.
- **AG-54** Dado la ASISTENTE, cuando cancela a petición del paciente, entonces el cobro se genera y ella no puede quitarlo ni bajar el monto [APROBADO: solo DOCTOR/ENCARGADA sin cobro].
- **AG-55** Dado DOCTOR o ENCARGADA, cuando cancelan o revisan un cobro, entonces pueden marcar "sin cobro (fuerza mayor)" o exonerarlo con motivo obligatorio, o editar el monto; queda auditado [APROBADO].
- **AG-56** Dado que la clínica cancela (p. ej. doctor enfermo), entonces no se genera cobro, y solo DOCTOR o ENCARGADA pueden registrar una cancelación "por la clínica".
- **AG-57** Dado la cancelación guardada, entonces se avisa al paciente [APROBADO]: la app muestra un mensaje prellenado (fecha, hora, cobro si aplica) y abre WhatsApp o la llamada; se registra "paciente notificado" con medio y fecha, o "pendiente de notificar" (aparece en la campana) (P9).
- **AG-58** Registrar el pago del cobro por cancelación funciona igual que el del anticipo (AG-47). Un cobro pendiente se muestra en la ficha del paciente y como aviso al agendarle otra cita.

### HU-10 Campana (resumen y alertas del día) [APROBADO: en la campana, no en la pantalla de inicio]
- **AG-59** Dado la campana, entonces muestra el resumen de hoy: número de citas por estado, primer espacio libre y citas sin confirmar de hoy.
- **AG-60** Alertas: citas de mañana y pasado mañana sin confirmar; anticipos pendientes de citas próximas; cobros por cancelación pendientes; pacientes pendientes de notificar; citas fuera de horario o en un bloqueo (AG-44); citas futuras de un doctor desactivado o de un sillón desactivado (AG-79, AG-83); conflictos de sincronización (HU-11); estado de Google Calendar (1b).
- **AG-61** La campana muestra un contador de alertas sin atender; tocar una alerta lleva a la cita o al paciente.
- **AG-62** Las alertas se calculan con los datos locales y funcionan sin red; no contienen datos clínicos. Solo dentro de la app; sin push (P11).

### HU-11 Sin red y sincronización [APROBADO: offline primero, `version`, tope 2 días UX-2, UX-3, P9 de Auth]
- **AG-63** Dado sin red y dentro del tope de 2 días [APROBADO], entonces se puede ver la agenda, buscar pacientes guardados, dar de alta pacientes, crear, editar, reprogramar, confirmar, marcar estados, cancelar, registrar pagos y (DOCTOR/ENCARGADA) gestionar bloqueos; cada cambio queda como "pendiente de enviar" y se ve así en la cita.
- **AG-64** Dado el tope vencido, entonces no se abre la agenda (va a login) y los datos locales se conservan [APROBADO, UX-2/UX-3].
- **AG-65** El teléfono guarda las citas de los últimos 30 días y los próximos 180 días, y los pacientes con cita en esa ventana o buscados recientemente (P16). Fuera de la ventana, sin red, avisa "Necesitas conexión".
- **AG-66** Dado que vuelve la red, entonces se envían los cambios en orden y se descargan los de otros usuarios (por `version`/fecha de cambio); la lista del día se actualiza sola.
- **AG-67** Conflicto de edición: dado que la cita cambió en el servidor después de la versión que tenía el teléfono, entonces gana lo que llegó primero al servidor; la app guarda la versión del servidor y crea una alerta de conflicto mostrando "tu cambio" y "lo actual"; el usuario elige reaplicar su cambio o descartarlo (P17).
- **AG-68** Una cita creada sin red **nunca se descarta en silencio**: si al llegar al servidor se solapa con otra (por doctor o por sillón), se guarda marcada "conflicto de horario" y aparece en la campana para reprogramar una de las dos (P17).
- **AG-69** Dado cambios sin enviar, cuando se cierra sesión, entonces se avisa y se pide confirmación [APROBADO, P9 de Auth].
- **AG-70** Una acción que el rol no permite y que se hizo sin red (p. ej. rol cambiado mientras tanto) la rechaza el servidor al sincronizar y aparece como conflicto; la API siempre revalida [APROBADO, AU-35].
- **AG-71** La configuración (horarios, bloqueos, sillones, montos sugeridos, catálogos) se descarga con la sincronización; sin red se usa la última conocida y el servidor revalida al recibir los cambios.

### HU-12 Zona horaria
- **AG-72** Todas las horas se guardan como instantes UTC y se muestran en la zona de la clínica (`America/Guatemala`, UTC−6, sin horario de verano) [APROBADO: zona de la clínica en el esquema], aunque el teléfono o el navegador tengan otra zona.
- **AG-73** "Hoy", "mañana", los días del calendario, el horario de atención y la anticipación de la cancelación se calculan en la zona de la clínica.
- **AG-74** Formato `es-GT`: fecha dd/mm/aaaa, hora de 12 h con a. m./p. m. (P1), montos "Q 100.00".

### HU-13 Configuración en la web de administración (P2, P3) — solo DOCTOR y ENCARGADA
- **AG-75** Dado DOCTOR o ENCARGADA en la web, cuando entran a Administración › Agenda, entonces ven las secciones Horario, Horario por doctor, Bloqueos, Sillones, Montos y Catálogos. ASISTENTE no ve el menú y la API responde 403 a sus peticiones [APROBADO: ocultar no es control, AU-35].
- **AG-76** **Horario de la clínica:** por cada día de la semana: abierto/cerrado, apertura, cierre y una pausa opcional (inicio–fin). Validaciones: apertura < cierre; la pausa queda dentro del horario. Al crear la clínica se carga un **horario provisional editable** (L–V 08:00–17:00 con pausa 12:00–13:00; sábado y domingo cerrados) que la clínica debe ajustar; mientras no se haya guardado nunca, la campana de DOCTOR/ENCARGADA muestra "Horario provisional: revísalo".
- **AG-77** **Horario por doctor (opcional):** para cada doctor se puede definir su horario semanal con el mismo formato y validaciones. Si no se define, usa el de la clínica. Se puede quitar para volver al de la clínica.
- **AG-78** **Bloqueos:** fecha/hora de inicio y fin, alcance (toda la clínica o un doctor) y motivo (feriado, vacaciones, curso, personal, otro). Si choca con citas activas aplica AG-44c (primero se resuelven). Se pueden editar o eliminar (borrado lógico) bloqueos futuros, incluidos los creados desde el móvil (AG-44b).
- **AG-79** **Doctores:** son los usuarios activos con rol DOCTOR, gestionados en Administración › Usuarios [APROBADO, módulo Auth]. Al desactivar un doctor con citas futuras activas, estas no se cancelan; se listan y quedan en la campana para reasignarlas o reprogramarlas. Un doctor desactivado no aparece para citas nuevas.
- **AG-80** **Sillones/consultorios:** catálogo con nombre (único en la clínica) y activo/inactivo. Se pueden crear, renombrar y desactivar; nunca borrar físicamente. El catálogo puede estar vacío.
- **AG-81** **Montos sugeridos:** anticipo de paciente nuevo (por defecto Q200) y cobro por cancelación (por defecto Q100) [APROBADO]; ≥ 0 con 2 decimales. El cambio aplica solo a anticipos y cobros que se generen después (RN-AG-13).
- **AG-82** **Catálogos:** "Cómo conoció la clínica" y "Motivos de cancelación", cargados con la lista base (P15, P18). Se pueden añadir entradas, renombrarlas y desactivarlas; el código de cada entrada no cambia nunca, y una entrada usada no se borra (solo se desactiva). "Otro" siempre existe y pide texto.
- **AG-83** Dado que se desactiva un sillón con citas futuras activas, entonces las citas conservan el sillón, se listan y se crean alertas para reasignarlas; el sillón no se ofrece en citas nuevas.
- **AG-84** Todo cambio de configuración guarda quién y cuándo, queda auditado con valor anterior y nuevo, sube la `version` y llega a los teléfonos en la siguiente sincronización (AG-71).
- **AG-85** Las pantallas de configuración funcionan desde 360 px de ancho y cumplen el sistema de diseño de la web (`docs/design/design-system.md`) [APROBADO: responsivo, WCAG 2.2 AA].

### HU-14 Google Calendar (Entrega 1b) (P8) — **alcance reducido por decisión de Kevin (2026-12-17): SOLO importación**
**El espejo DentApp → Google queda fuera del lanzamiento** (AG-87, AG-89 y la parte de espejo de AG-86/AG-90 no se implementan). El objetivo es recuperar **una vez** los eventos que la clínica ya tiene en Google. Lo implementado:
- **AG-86 (reducido)** Dado DOCTOR o ENCARGADA en la web de administración, cuando conectan una cuenta de Google (OAuth con permisos de **solo lectura**: `calendar.calendarlist.readonly` y `calendar.events.readonly`) y eligen un calendario por doctor (o uno de la clínica, para toda la clínica), entonces la conexión queda guardada en el servidor con el token **cifrado** (nunca en el teléfono, el navegador ni los logs) y auditada. El calendario elegido decide a quién se asignan los bloqueos importados.
- **AG-88 Importación única** Al guardar los calendarios, los eventos de los siguientes 12 meses de cada calendario elegido se copian **una sola vez** como bloqueos «Ocupado — Google» del doctor (o de toda la clínica). Se omiten: eventos creados por DentApp, eventos marcados «Disponible», cancelados y los que la persona rechazó. Eventos de todo el día → bloqueo de todo el día (en la zona de la clínica); eventos repetidos → cada repetición dentro de la ventana. **No se descarga el título ni la descripción** de los eventos. Un evento que choca con una cita de DentApp se guarda marcado «conflicto» (aparece en la campana del móvil) y **no consume el tope de conflictos** del usuario. La importación corre en segundo plano, es reanudable (no duplica), se reintenta con espera creciente y, si falla del todo, se reintenta a mano; la web muestra cuántos eventos se importaron, cuántos quedaron en conflicto y cuántos se omitieron.
- **Cierre (minimización de datos)** Al terminar la importación **con éxito**, DentApp **revoca el permiso en Google y borra los tokens**: no guardamos acceso permanente a la cuenta de la clínica (por eso tampoco aplica la caducidad de 7 días del modo prueba). Reconectar o reimportar después no hace nada (una sola vez por clínica).
- **AG-90 (reducido)** Desconectar o cancelar antes de terminar: revoca el permiso, borra los tokens y no borra citas, bloqueos ni eventos ya importados; una importación a medias se puede reanudar al volver a conectar y guardar los calendarios.
- **AG-89 (reducido)** Si Google no responde, la agenda sigue igual; la importación espera y reintenta. Google nunca es fuente de verdad: DentApp manda; no hay sincronización posterior.

### HU-15 Auditoría y seguridad
- **AG-91** Se auditan: crear, editar, reprogramar (incluido "cuenta como cancelación"), cambio de estado, corrección de estado final, sobrecupo, bloqueos (web y móvil), cancelar, exonerar o editar anticipo/cobro, registrar o anular pago, toda la configuración de HU-13, alta y edición de paciente, conexión y desconexión de Google, conflictos resueltos [APROBADO: auditoría solo inserción].
- **AG-92** La auditoría y los logs no guardan datos clínicos ni el motivo de la cita en texto libre; los datos personales, lo mínimo (ids) [APROBADO: sin datos de pacientes en logs].
- **AG-93** Todo endpoint de agenda y de su configuración filtra por `clinicaId` del actor; recurso de otra clínica → 404 [APROBADO].
- **AG-94** Los datos de pacientes en ObjectBox van cifrados por campo (AES-GCM) [APROBADO, decisión 2026-12-02].

---

## C. Matriz de permisos — Agenda
Sí = permitido · No = denegado (403 en API) · Canal: M = móvil, W = web de administración

| Acción | Canal | DOCTOR | ASIST. ENCARGADA | ASISTENTE | ADMIN_TECNICO | PACIENTE (después) |
|---|---|---|---|---|---|---|
| Ver agenda de toda la clínica (filtro por doctor) | M | Sí (entra filtrado en la suya) | Sí | Sí | No | Solo sus citas y horarios libres [APROBADO] |
| Buscar paciente / ficha básica | M | Sí | Sí | Sí | No | No |
| Alta rápida y edición de datos básicos del paciente | M | Sí | Sí | Sí | No | No |
| Crear / editar / reprogramar cita (con sillón opcional) | M | Sí | Sí | Sí | No | Solicitar con comprobante (después) [APROBADO] |
| Marcar reprogramación como "cuenta como cancelación" | M | Sí | Sí | Sí | No | No |
| Cita fuera de horario o en bloqueo | M | Sí | Sí | No | No | No |
| Sobrecupo de doctor (sillón nunca) | M | Sí | Sí | No | No | No |
| Confirmar, marcar ATENDIDA / NO_ASISTIO | M | Sí | Sí | Sí | No | No |
| Corregir un estado final | M | Sí | Sí | No | No | No |
| Cancelar con cobro | M | Sí | Sí | Sí [APROBADO] | No | No |
| Cancelar sin cobro (fuerza mayor) / cancelación "por la clínica" / exonerar cobro | M | Sí [APROBADO] | Sí [APROBADO] | No [APROBADO] | No | No |
| Editar o exonerar monto de anticipo/cobro en una cita | M | Sí | Sí | No | No | No |
| Registrar pago de anticipo/cobro | M | Sí | Sí | Sí | No | Sube comprobante (después) [APROBADO] |
| Anular un pago registrado | M | Sí | Sí | No | No | No |
| Validar pago del portal | (después) | — | Sí | Sí [APROBADO] | No | No |
| Horario de la clínica, horario por doctor | W | Sí | Sí | No | No | No |
| Bloqueos (crear, editar, eliminar) | W y M | Sí | Sí | No | No | No |
| Catálogo de sillones | W | Sí | Sí | No | No | No |
| Montos sugeridos (anticipo, cancelación) | W | Sí | Sí | No | No | No |
| Catálogos (origen, motivos de cancelación) | W | Sí | Sí | No | No | No |
| Conectar / desconectar Google Calendar | W | Sí | Sí | No | No | No |
| Resolver conflicto de sincronización de su propio cambio | M | Sí | Sí | Sí | No | No |
| Campana (resumen y alertas) | M | Sí | Sí | Sí | No | No |

ADMIN_TECNICO no está habilitado (P2 de Auth) y nunca ve datos de pacientes [APROBADO]. Gestionar doctores (usuarios) sigue la matriz de Auth [APROBADO].

---

## D. Reglas de negocio (RN-AG)

**Citas, horario y recursos**
- RN-AG-01 Toda cita tiene exactamente un paciente y un doctor (usuario activo con rol DOCTOR de la misma clínica) y, opcionalmente, un sillón activo de la clínica (P3).
- RN-AG-02 Duración: múltiplos de 15 min, entre 15 y 240 min; por defecto 30 min (P1).
- RN-AG-03 Una cita activa (AGENDADA o CONFIRMADA) no se solapa con otra cita activa del **mismo doctor**, salvo sobrecupo de DOCTOR/ENCARGADA con motivo (P7). Si tiene sillón, tampoco se solapa con otra cita activa en el **mismo sillón**, sin excepción (P3). Inicio == fin de otra no es solapamiento.
- RN-AG-04 Si el catálogo de sillones está vacío o no hay sillones activos, la agenda funciona solo por doctor (P3).
- RN-AG-05 Horario aplicable a un doctor = su horario propio si existe; si no, el de la clínica (P3).
- RN-AG-06 Transiciones válidas: AGENDADA→CONFIRMADA; AGENDADA|CONFIRMADA→ATENDIDA (desde la hora de inicio); AGENDADA|CONFIRMADA→NO_ASISTIO (desde inicio + 15 min); AGENDADA|CONFIRMADA→CANCELADA. Corrección de estado final solo DOCTOR/ENCARGADA, con motivo.
- RN-AG-07 Reprogramar = cambiar fecha/hora de una cita activa; incrementa `reprogramaciones` y la devuelve a AGENDADA.
- RN-AG-08 No se crean citas en el pasado salvo registro tardío de cita atendida (DOCTOR/ENCARGADA).
- RN-AG-09 Fuera de horario o en bloqueo solo con confirmación de DOCTOR/ENCARGADA (P2).
- RN-AG-10 Cambiar horarios o desactivar un doctor o un sillón nunca cancela ni mueve citas automáticamente: genera alertas. Un bloqueo no se puede crear sobre citas activas: primero se resuelven (P20); excepciones: bloqueo creado sin red que choca al sincronizar y evento importado de Google, que se guardan marcados "conflicto".
- RN-AG-11 Nunca se borra físicamente una cita, un pago, un paciente, un sillón ni una entrada de catálogo (borrado lógico o inactivo); toda tabla lleva `id`, `clinicaId`, `creadoEn`, `actualizadoEn`, `version`, `borradoEn` [APROBADO, regla del backend].

**Dinero (solo registro, P4)**
- RN-AG-12 Montos en quetzales con 2 decimales, ≥ 0 [APROBADO: Q]. Los sugeridos viven en la clínica (`montoAnticipo` 200, `montoCancelacion` 100, ya en el esquema) y solo los cambian DOCTOR/ENCARGADA desde la web.
- RN-AG-13 El monto se **copia** a la cita al generar el anticipo o el cobro; cambiar después el sugerido no altera lo ya generado.
- RN-AG-14 Solo DOCTOR/ENCARGADA editan o exoneran un anticipo o un cobro, con motivo obligatorio [APROBADO para el cobro; decisión P10 para el anticipo].
- RN-AG-15 Cobro por cancelación: se genera **siempre que el paciente cancela**, sin ventana de horas (P5), y cuando el paciente **no asiste** (P5). Reprogramar a petición del paciente no genera cobro salvo que se marque "cuenta como cancelación". No aplica cuando cancela la clínica.
- RN-AG-16 Anticipo no reembolsable [APROBADO]; se registra antes de la cita [APROBADO]; si falta, se avisa pero no se bloquea la atención; se conserva al reprogramar; se abona a la cuenta del paciente (P12).
- RN-AG-17 Paciente nuevo = paciente sin ninguna cita ATENDIDA en la clínica. El anticipo se pide una sola vez por paciente nuevo (P12).
- RN-AG-18 Un pago registrado guarda: monto, fecha, medio, referencia (obligatoria salvo efectivo), quién registró y comprobante opcional cuando haya almacenamiento de archivos (P4). Un pago no se edita: se anula con motivo (DOCTOR/ENCARGADA) y se registra otro.

**Configuración**
- RN-AG-19 Horarios, sillones, montos sugeridos y catálogos se configuran solo en la web de administración y solo por DOCTOR/ENCARGADA (P2, P3). Los bloqueos los gestionan solo DOCTOR/ENCARGADA, en la web o en el móvil, con las mismas reglas (P20).
- RN-AG-20 La clínica nace con un horario provisional editable (L–V 08:00–17:00, pausa 12:00–13:00) marcado como provisional hasta que se guarde por primera vez.
- RN-AG-21 Nombre de sillón único por clínica (sin distinguir mayúsculas).
- RN-AG-22 Las entradas de catálogo tienen un código fijo; renombrar cambia solo el texto. Una entrada usada no se borra, se desactiva.

**Notificación y confirmación**
- RN-AG-23 Toda cancelación o reprogramación deja el estado de aviso al paciente: NOTIFICADO (medio, fecha, usuario) o PENDIENTE [APROBADO: se notifica].
- RN-AG-24 La confirmación guarda: estado (SIN_RESPUESTA, ASISTIRA, NO_ASISTIRA), medio, fecha y justificación si no asistirá [APROBADO por requisito 2; en Fase 1 se llena a mano].
- RN-AG-25 Solo se enviarán mensajes automáticos a pacientes que aceptaron recibir WhatsApp (cuando entre el módulo WhatsApp).

**Sincronización**
- RN-AG-26 Control de concurrencia optimista por `version`: gana el primer cambio que llega al servidor; uno con versión vieja se rechaza y se resuelve en el teléfono (P17).
- RN-AG-27 Una cita o un bloqueo creado sin red nunca se pierde: si choca (doctor o sillón), se guarda con marca de conflicto.
- RN-AG-28 El servidor es la fuente de verdad; Google Calendar es solo un espejo de una vía (P8).
- RN-AG-29 Horas en UTC; presentación y cálculos de día en la zona de la clínica [APROBADO].

**Datos para BI (capturar desde ya)** [APROBADO: requisitos 8 y 9]
- RN-AG-30 Paciente: **cómo conoció la clínica** (obligatorio al alta; catálogo), campaña de origen (opcional; texto libre hasta que exista el módulo de campañas), fecha de alta.
- RN-AG-31 Cita: doctor, sillón (si tiene), creada por, canal (MOVIL/WEB/PORTAL), fecha de creación, estado final, fecha de cambio de estado, duración, reprogramaciones, "es primera cita", sobrecupo.
- RN-AG-32 Inasistencias: NO_ASISTIO con fecha, día de la semana derivable, justificación y respuesta de confirmación previa.
- RN-AG-33 Cancelaciones: quién canceló (paciente/clínica), motivo (catálogo + texto), horas de anticipación, si vino de una reprogramación marcada como cancelación, cobro generado / exonerado / monto y por quién.
- RN-AG-34 Dinero: anticipos y cobros generados, pagados, exonerados (con motivo) y medio de pago.
- RN-AG-35 Los reportes agrupan por código de catálogo, no por texto.

**Preparación del portal (no se usa aún)** [APROBADO: preparar desde ya]
- RN-AG-36 Estado SOLICITADA y canal PORTAL reservados en el modelo.
- RN-AG-37 El cálculo de espacios libres es un servicio reutilizable que puede responder sin revelar datos de otros pacientes.
- RN-AG-38 El pago admite adjuntar comprobante después de creada la cita [APROBADO].
- RN-AG-39 La cita guarda el paciente como entidad propia (no solo texto), para que un PACIENTE vea "solo sus citas".

---

## E. Decisiones (Kevin, 2026-12-04)
- **P1 Duración:** 30 min por defecto, ajustable por cita en pasos de 15 min (15–240); tolerancia de 15 min para "no asistió"; hora de 12 h con a. m./p. m.
- **P2 Horario de la clínica:** no se fija ahora. Se configura en la **web de administración** (por día, con pausa), con un valor provisional editable (AG-76). Fuera de horario o en bloqueo solo DOCTOR/ENCARGADA con confirmación.
- **P3 Doctores y sillones:** se configuran en administración porque pueden variar. Doctores = usuarios con rol DOCTOR. Sillones/consultorios = catálogo administrable. La cita se agenda por doctor con sillón opcional; el solapamiento se valida por doctor y, si la cita lleva sillón, también por sillón. Catálogo vacío → la agenda funciona solo por doctor. Horario por doctor opcional (sin él, usa el de la clínica).
- **P4 Cobros:** solo registro (monto, medio, referencia/boleta), sin pasarela. Foto del comprobante si el módulo de archivos está listo; si no, con el portal.
- **P5 Cobro por cancelación:** **siempre que el paciente cancele**, sin ventana de horas. Reprogramar a petición del paciente **no** es cancelación salvo que la clínica lo marque así. No asistir también genera el cobro (confirmado por Kevin). DOCTOR/ENCARGADA pueden exonerar con motivo.
- **P6 Visibilidad:** todo el personal ve la agenda de toda la clínica con filtro por doctor; el doctor entra filtrado en la suya.
- **P7 Solapamiento:** no se permite; sobrecupo solo DOCTOR/ENCARGADA con motivo (aplica al doctor; el sillón no se puede forzar, por P3).
- **P8 Google Calendar:** entrega 1b, una vía DentApp → Google, un calendario por doctor (o el de la clínica si hoy usan uno), importación única de eventos futuros como bloqueos; el evento lleva nombre del paciente y "Cita DentApp", sin motivo.
- **P9 WhatsApp:** fuera de la Fase 1a; aviso asistido y confirmación manual mientras tanto.
- **P10 Montos:** la ASISTENTE no cambia montos sugeridos ni montos de una cita; solo DOCTOR y ENCARGADA.
- **P11 Notificaciones:** solo campana dentro de la app; push después.
- **P12 Anticipo:** no bloquea la atención (solo aviso); se abona a la cuenta del paciente; se conserva al reprogramar; se pide una sola vez por paciente nuevo.
- **P13 Web:** la agenda es solo móvil en esta fase; la web trae solo las pantallas de configuración (horario, sillones, montos, catálogos, bloqueos, Google).
- **P14 Ficha básica:** el buscador abre una ficha básica (datos, citas, cobros pendientes) hasta que llegue el perfil completo.
- **P15 Alta rápida:** obligatorios nombre, apellido, teléfono y cómo conoció la clínica; se pide "acepta mensajes por WhatsApp". Lista base de origen: Recomendación de paciente, Facebook, Instagram, TikTok, Google/Maps, Rótulo/pasaba por aquí, Campaña, Otro (texto). Administrable (AG-82).
- **P16 Datos en el teléfono:** últimos 30 días y próximos 180 días de citas, y los pacientes relacionados.
- **P17 Conflictos sin red:** gana lo que llegó primero al servidor; el segundo ve el conflicto y elige reaplicar o descartar; citas nuevas que chocan se guardan marcadas para reprogramar.
- **P18 Motivos de cancelación:** lista base Enfermedad, Trabajo, Económico, Olvido, Transporte, Clima/fuerza mayor, Otro (texto). Administrable (AG-82).
- **P19 Motivo de la cita:** texto corto no clínico, visible a todo el personal; el detalle clínico va en la historia.

- **P20 Bloqueos (Kevin):** se gestionan en la web de administración y también desde la agenda del móvil (bloqueos rápidos, p. ej. "el doctor sale a las 3"), solo DOCTOR/ENCARGADA, con las mismas reglas: no se crean sobre citas activas sin resolverlas antes, y se sincronizan sin red como el resto.

---

## F. Hallazgos técnicos (para arquitectura)
- `Clinica` ya tiene `montoAnticipo` (200), `montoCancelacion` (100) y `zonaHoraria` (`America/Guatemala`): sirven para RN-AG-12 y RN-AG-29 sin migración extra (`DentApp-BackEnd/prisma/schema.prisma`, modelo `Clinica`).
- Faltan las entidades `Paciente`, `Cita`, horario de atención (clínica y por doctor), bloqueo, sillón, entradas de catálogo y pago (o cargo): cada una con su migración y con los campos comunes obligatorios.
- La lista de acciones de auditoría (`DentApp-BackEnd/src/modules/auditoria/acciones.ts`) es la única fuente aceptada: hay que añadir las acciones de agenda y de su configuración.
- El móvil ya tiene puntos de extensión `Sincronizacion` y `LocalDb.borrarTodo()`: cada entidad nueva (incluida la configuración que se descarga) debe añadirse a ambos.
- La web ya tiene `features/administracion`: las pantallas de HU-13 van ahí, con la ruta protegida para DOCTOR y ENCARGADA.
- Inconsistencia en `DentApp-Mobile/CLAUDE.md:56`: dice "Sin decidir (Kevin): tope de días sin red", pero la regla UX-2 del mismo archivo lo da por decidido (2026-12-02). Conviene corregirla.
- Nombre del repo: la carpeta es `DentApp-Mobile`, pero `requisitos.md` y los CLAUDE.md lo llaman `DentApp-Mobil`.
