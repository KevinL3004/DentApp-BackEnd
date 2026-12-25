# Criterios de aceptación — Lanzamiento esencial

**Aprobados por Kevin el 2026-12-17**, con las decisiones de la sección I (D1–D6) y las decisiones del CTO anotadas allí. Sigue el formato de `docs/criterios/agenda.md` y `docs/criterios/auth-usuarios.md`.

**Decisión de partida (Kevin, 2026-12-17):** lanzar a clientes en web y en Android (Play Store) con Agenda (ya hecha) + Perfil e historia clínica + Plan/presupuesto y estado de cuenta + Portal de pacientes (web y móvil) + diseño minimalista con tema claro/oscuro/sistema + despliegue. Google Calendar: solo la importación única de eventos (aprobada aparte).

Marcas: **[APROBADO]** = sale de `requisitos.md` o de criterios aprobados antes · **(Dn)** = aplica la decisión Dn de la sección I · **(CTO)** = decisión del CTO del 2026-12-17. Todo el documento quedó aprobado.

---

## A. Alcance del lanzamiento

| Módulo | Entra | No entra (después) |
|---|---|---|
| **Perfil del paciente** (PE) | Foto, datos personales (nombre, fecha de nacimiento → edad, ocupación, estado civil, municipio, cómo conoció la clínica) [APROBADO], DPI (para enlazar el portal), tutor de menores, citas y planes del paciente, perfil completo en lugar de la ficha básica de AG-11 | Radiografías, archivos, CBCT (módulo 7), consentimientos (módulo 5) |
| **Historia clínica** (PE) | Historia clínica dental estándar (D2): motivo de consulta, antecedentes médicos, alergias, medicamentos, antecedentes odontológicos y hábitos, con alertas médicas visibles; notas de evolución con fecha y comentario [APROBADO], visibilidad por nota, adendas, auditoría de lecturas | Odontograma gráfico, dictado por voz e IA, plantillas por especialidad, ajuste al formulario propio de la clínica (después, sin perder datos) |
| **Plan y presupuesto** (PT) | Tratamientos hechos y por hacer con fecha programada, fecha de realización, precio, descuento y monto [APROBADO]; totales y saldo automáticos [APROBADO]; edición en cualquier momento [APROBADO]; vencimiento a 6 meses [APROBADO]; motivo de rechazo [APROBADO]; catálogo de tratamientos; PDF con paciente, doctor, firma de la asistente, nombre y logo [APROBADO] | Dictado por voz y sugerencias con IA; envío automático del PDF por correo o WhatsApp desde el servidor (se comparte a mano desde el teléfono o se descarga en el portal) |
| **Estado de cuenta** (PT) | Movimientos y saldo del paciente reutilizando `Cargo` y `Pago`: anticipos, reservas del portal, cobros por cancelación, tratamientos realizados, pagos y abonos | Pasarela de pago, facturación electrónica (FEL), caja |
| **Portal de pacientes** (PP) web y Android | Registro con aprobación del personal en todos los casos (sugerencia de paciente existente por DPI o celular); ver sus citas y horarios libres; **apartar** cita sin pagar y confirmarla pagando la reserva con comprobante (D3); medios de pago y botón Llamar [APROBADO]; validación por el personal con notificación [APROBADO]; ver su información, evolución compartida, antecedentes, plan y estado de cuenta (D1); tutor de menores; varias clínicas; borrado de la cuenta; avisos al paciente dentro del portal (y por correo solo si lo tiene, opcional) | Verificación por SMS o WhatsApp y cualquier proveedor de mensajes (D5); recuperación de contraseña por autoservicio; cancelar o reprogramar desde el portal (botón Llamar); pagos en línea; chat; notificaciones push; recordatorios y confirmación automática por WhatsApp (módulo 2) |
| **App Android** | **Una sola app en Play Store para personal y pacientes; la navegación depende del rol** (CTO) | App separada para pacientes |
| **Diseño y temas** (TE) | Estilo minimalista con paleta dental en claro y oscuro, selector Claro / Oscuro / Sistema en web del personal, portal web y app | Colores por clínica (marca blanca) |
| **Despliegue** (DE) | Entorno de pruebas y de producción, HTTPS, respaldos probados, ficha de Play Store, política de privacidad | Alta disponibilidad multi-región |

**Fuera del lanzamiento (Kevin, 2026-12-17):** WhatsApp automático del módulo 2 (recordatorios y confirmación), consentimientos, laboratorio, archivos/CBCT, campañas, BI (los datos se siguen capturando), dictado por voz/IA, y toda verificación o mensaje automático por SMS/WhatsApp (D5). Los avisos al paciente por WhatsApp siguen siendo **asistidos** como en la agenda (AG-57: la app prepara el mensaje y abre WhatsApp o la llamada).

---

## B. Perfil del paciente e historia clínica (PE)

### HU-PE-1 Perfil completo
- **PE-01** Dado un usuario del personal, cuando abre un paciente desde el buscador o desde una cita, entonces ve el perfil completo (sustituye la ficha básica de AG-11 [APROBADO]) con pestañas: Datos, Historia, Citas, Plan, Estado de cuenta.
- **PE-02** Datos personales: los del alta rápida (AG-14) más foto, ocupación, estado civil, municipio (catálogo fijo de municipios de Guatemala por departamento), correo opcional y DPI opcional. La edad se calcula de la fecha de nacimiento en la zona de la clínica.
- **PE-03** DPI: 13 dígitos; único por clínica (409 `DPI_DUPLICADO` mostrando el paciente que ya lo tiene); en listas y búsquedas se muestra parcialmente oculto (`**** ***** 0101`); completo solo en el perfil.
- **PE-04** Foto: JPG o PNG de hasta 5 MB, tomada con la cámara o elegida de la galería; se guarda en el almacenamiento privado del servidor (NFR-02) y solo se sirve a usuarios autorizados de esa clínica, nunca por URL pública.
- **PE-05** Menor de edad (menos de 18 años según la fecha de nacimiento): se exige al menos un tutor con nombre, parentesco, celular y DPI opcional. Un paciente sin fecha de nacimiento se trata como adulto y el perfil avisa "Falta la fecha de nacimiento".
- **PE-06** Todo cambio de datos personales sube la `version`, queda auditado (solo ids y nombres de campo, nunca valores, AG-92) y respeta el conflicto por versión (409 `VERSION_DESACTUALIZADA`).
- **PE-07** El perfil muestra arriba una **franja de alertas médicas** (PE-08c) visible para todo el personal, con icono y texto.

### HU-PE-2 Historia clínica dental estándar (D2)
- **PE-08** Dado un DOCTOR, cuando completa o edita la historia clínica, entonces registra estas secciones; todo es opcional salvo indicación, y cada antecedente admite "Sí / No / No sabe" y un detalle de texto:
  - **a. Motivo de consulta** (texto, ≤ 500) y **médico de cabecera** (nombre y teléfono, opcional).
  - **b. Antecedentes médicos:** hipertensión; diabetes; enfermedad del corazón o soplo; marcapasos o válvula; trastorno de la coagulación o sangrado prolongado; asma u otra enfermedad respiratoria; epilepsia o convulsiones; enfermedad del hígado (hepatitis); enfermedad del riñón; tiroides; VIH u otra inmunosupresión; cáncer, radioterapia o quimioterapia (cabeza y cuello: indicar); osteoporosis; trastorno psiquiátrico o neurológico; otra (texto). Además: cirugías u hospitalizaciones previas (texto); **embarazo** (sí/no/no aplica y semanas) y **lactancia**, solo si aplica.
  - **c. Alergias:** penicilina u otros antibióticos; analgésicos/antiinflamatorios (aspirina, ibuprofeno); anestesia local; látex; otras (texto). Con detalle de la reacción.
  - **d. Medicamentos actuales:** lista de nombre, dosis y frecuencia (texto), con marcas rápidas para anticoagulantes/antiagregantes, bifosfonatos o antirresortivos, corticoides e insulina.
  - **e. Antecedentes odontológicos:** fecha aproximada de la última visita; problemas previos con la anestesia; complicaciones en extracciones u otros tratamientos; sangrado de encías; sensibilidad dental; dolor o ruidos en la mandíbula (ATM); ortodoncia previa; prótesis actuales.
  - **f. Hábitos:** tabaco (no / sí, cantidad por día / exfumador); alcohol (frecuencia); bruxismo (rechinar o apretar); morder uñas u objetos; respiración bucal; succión del dedo o chupón (menores); cepillados por día; uso de hilo dental; consumo frecuente de azúcares o bebidas azucaradas.
- **PE-08b** La historia tiene una **versión de formulario**: ajustarlo después al formulario propio de la clínica (agregar, renombrar u ocultar campos) no borra ni cambia lo ya registrado.
- **PE-08c** **Alertas médicas**: se marcan solas toda alergia en "Sí", trastorno de la coagulación, anticoagulantes/antiagregantes, bifosfonatos o antirresortivos, enfermedad del corazón, marcapasos o válvula, diabetes, embarazo y epilepsia; el DOCTOR puede marcar como alerta cualquier otro antecedente o quitar la marca manual.
- **PE-09** Cada edición de la historia guarda versión anterior, autor y fecha (historial consultable por DOCTOR); nunca se borra.
- **PE-10** ENCARGADA y ASISTENTE ven la historia en solo lectura; la API responde 403 a sus escrituras (P13 de Auth).

### HU-PE-3 Notas de evolución
- **PE-11** Dado un DOCTOR, cuando agrega una nota de evolución, entonces se guardan fecha de atención (por defecto hoy; puede ligarse a una cita ATENDIDA), comentario (hasta 4 000 caracteres), pieza(s) opcional(es) en notación FDI, presión arterial y pulso opcionales, autor y visibilidad [APROBADO: fecha y comentario].
- **PE-12** Visibilidad por nota: **Equipo** (todo el personal; valor por defecto), **Solo doctores**, o **Compartida con el paciente** (personal + portal) (D1). Cambiarla queda auditado.
- **PE-13** El autor puede editar su nota durante 24 h (cada versión queda guardada); después solo puede agregar una **adenda** fechada. Nadie borra notas.
- **PE-14** Las notas se listan de la más reciente a la más antigua, con filtro por pieza y por doctor.
- **PE-15** ASISTENTE y ENCARGADA leen las notas **Equipo** y **Compartida**; nunca las **Solo doctores** (la API no las devuelve).

### HU-PE-4 Seguridad de la historia
- **PE-16** Toda **lectura** de la historia o de notas queda en la bitácora (quién, qué paciente, cuándo, canal), además de las escrituras.
- **PE-17** Historia clínica, notas, plan y estado de cuenta **no se guardan en el teléfono** (D6): se consultan en línea; sin red, el perfil muestra los datos personales en caché y "Necesitas conexión para ver la historia". La agenda sigue funcionando sin red como hoy.
- **PE-18** Ni la auditoría ni los logs ni los mensajes de error llevan texto clínico [APROBADO, regla del backend].
- **PE-19** Paciente de otra clínica → 404 [APROBADO, RN-03].

---

## C. Plan de tratamiento, presupuesto y estado de cuenta (PT)

### HU-PT-1 Catálogo de tratamientos (web de administración)
- **PT-01** DOCTOR y ENCARGADA gestionan el catálogo: nombre (único por clínica), precio sugerido en Q (≥ 0, 2 decimales) y activo/inactivo; nunca se borra un tratamiento usado. Cambiar el precio no altera planes ya creados (se copia, como RN-AG-13).
- **PT-02** La clínica empieza con el catálogo vacío y lo carga ella.

### HU-PT-2 Crear y editar el plan
- **PT-03** Dado el perfil de un paciente, cuando el personal crea un plan, entonces elige doctor tratante y agrega tratamientos por búsqueda en el catálogo [APROBADO: búsqueda manual]; cada línea lleva pieza(s) FDI opcional, fecha programada, precio (copiado del catálogo), descuento y **monto a cobrar** (= "monto cobrado" del requisito 4: precio − descuento, editable; editar uno recalcula el otro). **Lo pagado sale de los pagos registrados, nunca se escribe a mano** (CTO).
- **PT-04** Los totales del plan (total, descuento, realizado, pendiente por realizar, pagado y saldo) se recalculan solos al cambiar cualquier línea [APROBADO]; dinero en centavos, nunca float [APROBADO, regla del backend].
- **PT-05** El plan se edita mientras esté PROPUESTO o ACEPTADO [APROBADO; decisión del CTO]: agregar, quitar (borrado lógico con motivo) o cambiar líneas no realizadas. Cada cambio guarda versión, autor y fecha.
- **PT-06** Precio distinto al del catálogo o descuento: solo DOCTOR y ENCARGADA, con motivo (coherente con P10 de Agenda). La ASISTENTE arma el plan con precios de catálogo.
- **PT-07** Un paciente puede tener varios planes; solo uno en estado PROPUESTO o ACEPTADO a la vez por doctor tratante.

### HU-PT-3 Estados del plan
Estados: **PROPUESTO → ACEPTADO → COMPLETADO**; **PROPUESTO → RECHAZADO**; **PROPUESTO | ACEPTADO → VENCIDO**.
- **PT-08** Aceptar: se registra quién y cuándo y el medio (en persona, por teléfono).
- **PT-09** Rechazar: motivo obligatorio (catálogo base: Precio, Lo pensará, Segunda opinión, Otro con texto; administrable como AG-82) [APROBADO: se registra el motivo].
- **PT-10** Vencimiento [APROBADO: 6 meses]: un plan PROPUESTO o ACEPTADO con líneas pendientes pasa a VENCIDO a los 6 meses contados **desde la última cita ATENDIDA del paciente o, si no hubo ninguna, desde la creación del plan** (CTO). Aparece en la campana. DOCTOR o ENCARGADA pueden reactivarlo (vuelve a PROPUESTO con los precios revisables).
- **PT-11** COMPLETADO cuando todas las líneas activas están realizadas.

### HU-PT-4 Realizar tratamientos y estado de cuenta
- **PT-12** Marcar una línea como realizada pide fecha de realización y doctor que la hizo (por defecto el tratante); genera un **cargo `TRATAMIENTO`** por el monto a cobrar, ligado a la línea y al paciente. Corregir una línea realizada: solo DOCTOR o ENCARGADA, con motivo; anula ese cargo (si no tiene pagos) y genera otro **solo si cambia el monto** (si solo cambia la fecha, el cargo no se toca) [decisión del CTO].
- **PT-13** Pagos: se registran como hoy (AG-47, `POST /cargos/:id/pagos`, mismas validaciones y topes [APROBADO]). Además se permite un **abono a cuenta** sin cargo concreto (pago por adelantado del plan); el abono se aplica solo a los cargos pendientes más antiguos.
- **PT-14** El anticipo o la reserva del portal pagados de una cita ATENDIDA cuentan como abono a la cuenta del paciente [APROBADO, P12 de Agenda; D3]. Un anticipo o reserva `RETENIDO` no es abono [APROBADO].
- **PT-15** **Estado de cuenta**: lista cronológica de cargos (tratamientos, anticipos, reservas, cobros por cancelación) y pagos/abonos con saldo acumulado; saldo final con la convención existente (positivo = debe, negativo = a favor) [APROBADO, §5.4 del contrato]. Los cargos `ANULADO`, `EXONERADO` y `RETENIDO` se muestran tachados y no suman.
- **PT-16** El saldo del estado de cuenta y el `saldo` de la ficha (§5.4) dan siempre el mismo valor (prueba automática obligatoria).

### HU-PT-5 Reporte del plan
- **PT-17** Dado un plan, cuando se pide el reporte, entonces se genera un PDF con nombre y logo de la clínica, paciente, doctor tratante, líneas, totales, saldo, fecha, vigencia (6 meses) y firma de la asistente que lo emite (firma de su perfil, P11 de Auth) [APROBADO].
- **PT-18** El PDF se imprime o descarga en la web, se comparte con la hoja de compartir de Android (el usuario elige WhatsApp o correo) y queda disponible en el portal del paciente. No lleva historia clínica ni notas.

---

## D. Portal de pacientes (PP) — web y Android

### HU-PP-1 Solicitud de cuenta (Kevin, 2026-12-17: toda cuenta la aprueba el personal)
- **PP-01** El paciente entra al portal (web, o la misma app de Android, que le muestra la navegación de paciente) desde el enlace o código QR de su clínica (el portal siempre sabe de qué clínica es la solicitud) y llena: nombres, apellidos, fecha de nacimiento, celular (+502, 8 dígitos), DPI (opcional), correo (opcional) y contraseña (mínimo 12, sin reglas de composición, rechazo de comunes, AU-05), y acepta términos y aviso de privacidad (versión guardada).
- **PP-02** **Ninguna cuenta se activa sola**: toda solicitud queda PENDIENTE hasta que el personal la apruebe (PP-08). No hay códigos por SMS ni WhatsApp (D5).
- **PP-03** Si el DPI o el celular coinciden con pacientes de esa clínica, el sistema los muestra al personal **solo como sugerencia** de enlace (marcando por qué coinciden: DPI, celular o ambos, y si hay varias coincidencias, p. ej. teléfono familiar, AG-15). Nunca enlaza por sí mismo.
- **PP-04** El solicitante recibe **siempre la misma respuesta**, haya o no coincidencia: "Tu solicitud está en revisión. La clínica te avisará cuando puedas entrar." Nunca se le muestra si sus datos existen ni el número registrado.
- **PP-05** Límites contra abuso: máx. 3 solicitudes por celular por día y límite por IP (como AU-17); una solicitud pendiente por celular y clínica (la repetida responde igual que PP-04 sin crear otra).
- **PP-06** Celular y correo de acceso son únicos entre cuentas de paciente; si ya existen, la respuesta es la misma de PP-04 y la solicitud llega al personal marcada "ya tiene cuenta".
- **PP-07** Una cuenta enlazada solo ve al paciente o pacientes enlazados.

### HU-PP-2 Aprobación por el personal
- **PP-08** Una solicitud pendiente aparece en la **campana** (web y móvil) y en la bandeja "Solicitudes del portal" para DOCTOR, ENCARGADA y ASISTENTE, con las sugerencias de PP-03.
- **PP-09** Aprobar exige: **confirmar** el paciente sugerido, **elegir otro** o **crear uno nuevo** con esos datos, y registrar **cómo se verificó la identidad** (en persona con DPI, llamada al celular registrado en la clínica, otro con texto). Denegar exige motivo. Ambos quedan auditados. Un menor solo se enlaza a la cuenta de su tutor (PP-37).
- **PP-10** Resultado al paciente: lo ve **en el portal al intentar entrar** (aprobada: entra; pendiente: "Tu solicitud sigue en revisión"; denegada: mensaje neutro con botón Llamar). Si dejó correo, además se le envía un correo opcional; si el correo falla no bloquea nada. El motivo interno de la denegación no se le muestra.
- **PP-11** Solicitud sin atender 72 h → recordatorio en la campana; a los 30 días vence (al intentar entrar ve "Tu solicitud venció; vuelve a enviarla o llama a la clínica").

### HU-PP-3 Acceso y sesión (D4)
- **PP-12** Inicio de sesión con **celular o correo** y contraseña. Sin segundo factor, sin código por dispositivo nuevo y sin app autenticadora (Kevin, 2026-12-17). El personal sigue con correo + TOTP.
- **PP-13** Bloqueo y límites como el personal: 5 fallos → 15 min (AU-15), 10 intentos/min por IP (AU-17), mensaje genérico (AU-02) y mismo tiempo de respuesta exista o no la cuenta.
- **PP-14** Recuperación **asistida** (como P6 del personal): el paciente llama o va a la clínica; DOCTOR, ENCARGADA o ASISTENTE verifican su identidad, registran cómo, y le asignan una **contraseña temporal** (caduca a las 72 h, `PASSWORD_TEMPORAL_HORAS`); al entrar solo puede cambiarla (AU-27). Revoca todas sus sesiones. Auditado. En la misma acción el personal puede corregir el celular o el correo de acceso.
- **PP-15** Sesión: web 30 min de inactividad y máximo 12 h; Android refresh de 30 días con rotación y detección de reuso (como P4 y AU-11/12 [APROBADO]). Cambiar la contraseña revoca las demás sesiones (AU-26).
- **PP-16** El rol PACIENTE solo llega a rutas `/portal/*` de la API y a la navegación de paciente de la app; cualquier otra ruta → 403 [APROBADO: denegar por defecto, AU-34]. Toda consulta filtra por los pacientes enlazados a la cuenta además de `clinicaId` (fail secure).
- **PP-16b** En la app, una sesión de paciente no descarga datos al teléfono (sin ObjectBox, sin sincronización; todo en línea) y no se le exige el PIN obligatorio del personal. Si en el mismo teléfono entra otra persona, se aplican las reglas de borrado de datos locales del personal (UX-3).
- **PP-17** "Eliminar mi cuenta" en la app y en la web (exigido por Play Store): desactiva el acceso y desenlaza; el expediente clínico queda en la clínica (aviso explícito). Auditado.

### HU-PP-4 Apartar una cita (D3)
- **PP-18** El paciente ve sus citas futuras y pasadas (fecha, hora, doctor, estado, cobros pendientes) y nunca datos de otros pacientes.
- **PP-19** Horarios libres: los próximos 30 días, por doctor o "Cualquiera", en tramos de la duración por defecto (30 min, P1 de Agenda), con el mismo servicio que la agenda y sin datos de pacientes [APROBADO, RN-AG-37]. Se ofrecen tramos que empiezan al menos **2 h** después de ahora (valor por defecto, configurable en PP-43).
- **PP-20** Al elegir un horario, el paciente puede **apartarlo sin pagar**. Antes de confirmar ve, de forma destacada: "Tu cita queda **apartada, no confirmada**. Para confirmarla paga la reserva de **Q 200.00** y sube tu comprobante. La reserva no se devuelve si cancelas o no te presentas; si asistes, se abona a tu cuenta." (monto de la configuración; en paciente nuevo dice "anticipo" y explica que no se cobra dos veces), los **medios de pago** de la clínica y el botón **Llamar** [APROBADO]. Motivo corto no clínico opcional (≤ 120).
- **PP-21** La cita nace **SOLICITADA**, canal PORTAL [APROBADO: reservados, RN-AG-36] y **ocupa el horario** (cuenta para el solapamiento). En el portal se muestra como "Apartada — pago pendiente" o "Apartada — pago en revisión"; en la agenda del personal, con icono y texto propios.
- **PP-22** Al apartar se genera el cargo de la reserva, `PENDIENTE`, por el monto configurado (copiado, RN-AG-13). **Paciente nuevo:** ese cargo es su **anticipo** (si ya tiene anticipo vigente no se genera otro); nunca hay reserva y anticipo a la vez.
- **PP-23** Subir comprobante: desde la confirmación o después en "Mis citas", con foto o PDF (≤ 5 MB), monto, fecha y número de referencia [APROBADO: sube comprobante]. Puede volver a subirlo si se lo rechazan.
- **PP-24** Máximo 1 cita SOLICITADA y 3 citas futuras activas por paciente; si no, se muestra Llamar. Cancelar o cambiar una cita no se hace desde el portal: "Para cambiar o cancelar, llama a la clínica" con Llamar.

### HU-PP-5 Validación del pago y citas sin pagar (D3) [APROBADO: el personal valida y confirma con notificación]
- **PP-25** Un comprobante subido aparece en la campana y en la bandeja "Pagos por validar" para DOCTOR, ENCARGADA y ASISTENTE [APROBADO: ASISTENTE y ENCARGADA validan].
- **PP-26** Validar: el personal ve el comprobante, ajusta los datos del pago si hace falta y confirma; se registra el pago contra el cargo de la reserva (o anticipo) con el comprobante adjunto (`comprobanteArchivoId`) y la cita pasa a **CONFIRMADA**. Aplican las validaciones de pagos existentes (referencia duplicada → 409 `REFERENCIA_DUPLICADA`).
- **PP-27** Rechazar el comprobante: motivo de catálogo (ilegible, monto incorrecto, depósito no encontrado, otro); **la cita sigue apartada** (SOLICITADA) y se avisa al paciente para que suba otro.
- **PP-28** **Aviso de cita sin pagar**: si a **24 h** del inicio la cita sigue SOLICITADA sin pago validado —o **de inmediato** si se apartó con menos de 24 h— se notifica a la clínica en la campana ("Reserva sin pagar" o "Comprobante por validar").
- **PP-29** Ante ese aviso, el personal puede **aceptar la cita sin pago** (pasa a CONFIRMADA; el cargo de la reserva queda pendiente en el estado de cuenta y solo DOCTOR o ENCARGADA pueden exonerarlo) o **cancelarla** (CANCELADA por la clínica, sin cobro, reserva sin pagar anulada), notificando al paciente. **La cita nunca se cancela sola**: si llega su hora sin resolver, sigue SOLICITADA con la alerta destacada hasta que el personal decida.
- **PP-30** El paciente ve en el portal ("Mis citas" y un aviso al entrar) los cambios de su cita: apartada (con el monto y cómo pagar), comprobante rechazado, confirmada y cancelada; si tiene correo, además se le envía un correo opcional que no bloquea nada. Para una cita cancelada por la clínica, el personal además le avisa de forma **asistida** como en la agenda (AG-57: mensaje prellenado con nombre de la clínica, fecha y hora, **sin motivo ni nombre del paciente**, y abre WhatsApp o la llamada).
- **PP-30b** El personal puede crear citas sin comprobante (como hoy) y **adjuntar el comprobante después** a cualquier pago [APROBADO, RN-AG-38].
- **PP-30c** Reserva pagada y cita después cancelada por el paciente o no asistida: la reserva pasa a `RETENIDO` (no se devuelve) igual que el anticipo [APROBADO para el anticipo; D3]. Cancelar una cita SOLICITADA sin pago anula la reserva.

### HU-PP-6 Su información, evolución y cuenta (D1)
- **PP-31** Mis datos: datos personales en solo lectura; para corregirlos, botón Llamar.
- **PP-32** Mi evolución: solo las notas marcadas **Compartida con el paciente** (PE-12), con fecha, doctor y pieza.
- **PP-33** Mi historia: antecedentes, alergias, medicamentos y alertas médicas en solo lectura.
- **PP-34** Mi plan: líneas, estados, montos y PDF del plan (PT-17).
- **PP-35** Mi estado de cuenta: el mismo de PT-15, sin motivos internos (ajuste, exoneración, anulación).
- **PP-36** Toda lectura del paciente queda auditada como la del personal (PE-16).

### HU-PP-7 Tutor y varias clínicas (D4)
- **PP-37** Un tutor con cuenta ve al menor enlazado con el selector "Ver: Yo / [nombre del menor]". El enlace tutor–menor lo aprueba siempre el personal (PP-09), comprobando que el tutor figura en el perfil del menor (PE-05).
- **PP-38** El acceso del tutor termina solo cuando el menor cumple 18 años; se avisa al tutor 30 días antes.
- **PP-39** Una misma persona puede ser paciente de varias clínicas con **una sola cuenta**: cada clínica tiene su propio expediente y enlace; el portal muestra un selector de clínica; una clínica nunca ve que la persona es paciente de otra.

### HU-PP-8 Avisos al paciente (D5)
- **PP-40** Los avisos al paciente se muestran **dentro del portal** (al entrar y en "Mis citas"). No hay SMS ni WhatsApp automáticos ni proveedor de mensajes en el lanzamiento.
- **PP-41** Correo opcional: si el paciente dejó correo, se le envía también el aviso; un correo fallido se reintenta y nunca bloquea la solicitud, la cita ni el pago. Si la clínica aún no tiene envío de correo configurado, simplemente no se envía.
- **PP-42** Ningún aviso (portal, correo o mensaje asistido) lleva datos clínicos ni el motivo de la cita; las credenciales del correo viven solo en el servidor (variables de entorno, nunca en el repo).

### HU-PP-9 Configuración del portal (web de administración, DOCTOR y ENCARGADA)
- **PP-43** Activar/desactivar el portal de la clínica, ver su enlace/QR, editar medios de pago (texto), teléfono para Llamar, **monto de la reserva** (por defecto Q200, ≥ 0, 2 decimales; cambiarlo no altera reservas ya generadas) y anticipación mínima para apartar (por defecto 2 h). Auditado.

---

## E. Diseño minimalista y temas (TE)
- **TE-01** Selector **Claro / Oscuro / Sistema** en web del personal, portal web y app Android; por defecto Sistema; se recuerda en el dispositivo.
- **TE-02** Ambos temas usan solo los tokens de color (`var(--dentapp-*)` en web, `core/theme/` en Flutter) con la paleta dental [APROBADO]; contraste WCAG 2.2 AA verificado en los dos.
- **TE-03** Ninguna pantalla cambia de estructura entre temas; el estado nunca depende solo del color [APROBADO].
- **TE-04** Logos, imágenes de comprobantes y PDF se ven legibles en tema oscuro (el PDF siempre se genera en claro).
- **TE-05** Responsivo desde 360 px [APROBADO].

## F. Despliegue (DE)
- **DE-01** Dos entornos: pruebas y producción, con datos separados; nunca datos reales en pruebas.
- **DE-02** Solo HTTPS [APROBADO, AU-06]; cabeceras de seguridad del README de la web; secretos fuera del repo.
- **DE-03** Respaldo diario cifrado de la base y de los archivos (fotos y comprobantes), con una restauración de prueba documentada antes de lanzar (incluye `sync:nueva-epoca` [APROBADO, runbook]).
- **DE-04** Monitoreo de errores y de disponibilidad con alertas, sin datos de pacientes.
- **DE-05** Play Store: **una sola app** para personal y pacientes (CTO), con identificador definitivo antes de la primera subida (hoy `com.dentapp.dentapp_mobile`, no se puede cambiar después), nombre y ficha pensados para ambos públicos, pista de pruebas internas antes de producción, formulario de seguridad de datos, política de privacidad pública y URL de borrado de cuenta (PP-17).
- **DE-06** Migraciones de producción sin pérdida de datos; todo despliegue a producción lo autoriza Kevin [APROBADO].

---

## G. Matriz de permisos (lanzamiento)
Sí = permitido · No = 403 en la API · L = solo lectura · Propias = solo del paciente o los pacientes enlazados

| Acción | DOCTOR | ENCARGADA | ASISTENTE | PACIENTE (titular o tutor) |
|---|---|---|---|---|
| Ver perfil y datos personales | Sí | Sí | Sí | L propias |
| Editar datos personales, foto, DPI, tutor | Sí | Sí | Sí | No (Llamar) |
| Ver historia clínica y alertas médicas | Sí | L | L | L propias (D1) |
| Editar historia clínica | Sí | No | No | No |
| Crear nota de evolución / adenda | Sí | No | No | No |
| Ver notas "Equipo" | Sí | L | L | No |
| Ver notas "Solo doctores" | Sí | No | No | No |
| Ver notas "Compartida" | Sí | L | L | L propias |
| Catálogo de tratamientos (web) | Sí | Sí | No | No |
| Crear y editar plan con precios de catálogo | Sí | Sí | Sí | No |
| Precio distinto o descuento | Sí | Sí | No | No |
| Aceptar / rechazar plan | Sí | Sí | Sí | No |
| Marcar realizado | Sí | Sí | Sí | No |
| Corregir línea realizada, reactivar plan vencido | Sí | Sí | No | No |
| Ver plan, estado de cuenta, PDF | Sí | Sí | Sí | L propias (sin motivos internos) |
| Registrar pago o abono | Sí | Sí | Sí | No |
| Anular pago | Sí | Sí | No | No |
| Aprobar / denegar cuenta del portal (confirmar sugerencia o crear paciente) | Sí | Sí | Sí | No |
| Asignar contraseña temporal a un paciente; corregir su celular o correo de acceso | Sí | Sí | Sí | No |
| Apartar cita en horario libre | — | — | — | Sí (propias) |
| Subir comprobante de la reserva | — | — | — | Sí (propias) |
| Validar / rechazar comprobante | Sí | Sí | Sí [APROBADO] | No |
| Aceptar cita apartada sin pago / cancelarla | Sí | Sí | Sí | No |
| Exonerar la reserva | Sí | Sí | No | No |
| Adjuntar comprobante a un pago | Sí | Sí | Sí | Solo el de su reserva |
| Ver horarios libres | Sí | Sí | Sí | Sí, sin datos de otros |
| Configuración del portal | Sí | Sí | No | No |
| Bitácora (incluye lecturas de historia) | L | No (RN-08) | No | No |
| Eliminar su cuenta del portal | — | — | — | Sí |

ADMIN_TECNICO sigue sin habilitar y nunca ve datos de pacientes [APROBADO].

---

## H. Reglas de negocio

**Perfil e historia (RN-PE)**
- RN-PE-01 DPI de 13 dígitos, único por clínica, opcional (necesario solo para el enlace automático por DPI).
- RN-PE-02 Menor = menos de 18 años en la zona de la clínica; requiere tutor.
- RN-PE-03 Solo DOCTOR escribe historia clínica (P13 de Auth). Las notas no se borran; se editan solo 24 h por su autor y después con adenda.
- RN-PE-04 Visibilidad de nota: EQUIPO (defecto), SOLO_DOCTORES, COMPARTIDA.
- RN-PE-05 Se auditan lecturas y escrituras de historia; la auditoría nunca guarda texto clínico.
- RN-PE-06 Historia, plan y estado de cuenta no se guardan en el teléfono (D6).
- RN-PE-07 La historia tiene versión de formulario; cambiar el formulario nunca altera lo registrado (D2).

**Plan y cuenta (RN-PT)**
- RN-PT-01 Precio y descuento se copian a la línea; el catálogo no altera planes existentes.
- RN-PT-02 Solo DOCTOR y ENCARGADA cambian precios o aplican descuentos, con motivo.
- RN-PT-03 "Monto cobrado" = monto a cobrar de la línea; lo pagado sale de los pagos (CTO).
- RN-PT-04 El plan vence a los 6 meses desde la última cita ATENDIDA o, si no hubo, desde su creación (CTO), y si el plan se reactivó, desde la reactivación (`base = max(última ATENDIDA, creación, reactivadoEn)`) [decisión del CTO]; rechazo con motivo [APROBADO].
- RN-PT-05 Una línea realizada genera exactamente un cargo `TRATAMIENTO`; el estado de cuenta = cargos vigentes − pagos/abonos vigentes, con la convención de signo existente.
- RN-PT-06 Anticipo o reserva pagados de una cita atendida = abono; `RETENIDO` nunca es abono.
- RN-PT-07 Un pago nunca se edita: se anula con motivo y se registra otro [APROBADO, RN-AG-18].

**Portal (RN-PP)**
- RN-PP-01 **Toda** cuenta de paciente la aprueba el personal; la coincidencia por DPI o celular solo sugiere con qué paciente enlazar; el personal confirma o crea uno nuevo y registra cómo verificó la identidad (Kevin, 2026-12-17).
- RN-PP-02 El solicitante recibe siempre "Tu solicitud está en revisión", haya o no coincidencia; nunca se revela si sus datos existen.
- RN-PP-03 Acceso con celular o correo + contraseña, sin segundo factor; bloqueo 5 fallos/15 min; recuperación solo asistida con contraseña temporal de 72 h.
- RN-PP-04 PACIENTE solo ve los pacientes enlazados a su cuenta, en la clínica elegida; denegar por defecto.
- RN-PP-05 Cita del portal: nace SOLICITADA y ocupa el horario sin pagar; pasa a CONFIRMADA al validar el pago o cuando el personal la acepta sin pago; a CANCELADA solo por decisión del personal. **Nunca se cancela sola** (D3).
- RN-PP-06 Aviso a la clínica a 24 h del inicio si no hay pago validado, o de inmediato si se apartó con menos de 24 h (D3).
- RN-PP-07 Reserva: monto configurable (Q200 por defecto), no reembolsable si el paciente cancela o no asiste, abonada si asiste; en paciente nuevo es el anticipo, sin cobro doble (D3).
- RN-PP-08 Sin SMS ni WhatsApp automáticos: avisos en el portal, correo opcional no bloqueante y aviso asistido del personal (D5); nunca con datos clínicos ni motivo de la cita.
- RN-PP-09 Borrar la cuenta del portal no borra el expediente clínico.

**No funcionales del lanzamiento**
- NFR-01 OWASP Top 10 y MASVS; ISO 27001/27799 aplicables [APROBADO]; sin afirmación de cumplimiento normativo sin asesor legal (retención: P12 de Auth).
- NFR-02 Fotos y comprobantes en almacenamiento privado, cifrado en reposo, servidos con autorización por petición; tipos permitidos verificados por contenido, no por extensión; ≤ 5 MB.
- NFR-03 Portal: objetivo p95 < 1 s en lecturas con 4G (a medir en QA, no comprometido).
- NFR-04 Accesibilidad WCAG 2.2 AA en el portal web y la app [APROBADO].
- NFR-05 Textos del portal en español simple, sin jerga clínica en los mensajes.

---

## I. Decisiones (2026-12-17)

**Kevin**
- **D1 Qué ve el paciente:** datos, historia (antecedentes, alergias, medicamentos y alertas) en solo lectura, plan, estado de cuenta y **solo las notas "Compartida"**.
- **D2 Historia clínica:** historia clínica dental estándar propuesta por el equipo (PE-08), ajustable después al formulario de la clínica sin perder datos. Odontograma gráfico fuera del lanzamiento; las piezas se anotan en FDI.
- **D3 Reserva desde el portal:** el paciente **aparta** el horario sin pagar (SOLICITADA, ocupa el horario) y se le indica que para confirmarla debe pagar la reserva configurable (Q200 por defecto; no reembolsable si cancela o no asiste; abonada si asiste; en paciente nuevo es su anticipo, sin cobro doble) subiendo el comprobante. Sin pago a 24 h del inicio (o de inmediato si se apartó con menos de 24 h) se avisa a la clínica, que acepta la cita sin pago o la cancela avisando al paciente. Nunca se cancela sola.
- **D4 Acceso del paciente (cambiado por Kevin el 2026-12-17):** **toda** cuenta nueva la aprueba el personal (la coincidencia por DPI o celular solo es sugerencia; el personal confirma o crea paciente y registra cómo verificó la identidad; el solicitante siempre ve "Tu solicitud está en revisión"). Acceso con celular o correo + contraseña, sin segundo factor; bloqueo y límites como el personal; recuperación asistida con contraseña temporal (como P6). Una cuenta por persona enlazable con varias clínicas; menores por su tutor.
- **D5 Mensajería (cambiado por Kevin el 2026-12-17):** **se omite toda verificación y mensaje por SMS/WhatsApp**; sin proveedor de mensajes en el lanzamiento. Avisos dentro del portal, correo opcional no bloqueante y aviso asistido del personal (AG-57).
- **D6 Teléfono del personal:** historia, plan y estado de cuenta solo en línea; la agenda sigue sin red.

**CTO**
- Una sola app en Play Store para personal y pacientes, con navegación según el rol.
- "Monto cobrado" = monto a cobrar; lo pagado sale de los pagos (antes S3).
- Vencimiento del plan: 6 meses desde la última cita atendida o, si no hubo, desde la creación del plan (antes S4).

**Valores por defecto añadidos al aplicar D3 (configurables, a confirmar por el CTO):** anticipación mínima para apartar desde el portal: 2 h (PP-19).

**Punto abierto para el CTO:** si un paciente con reserva pagada cancela una cita CONFIRMADA, hoy la regla de agenda (AG-53) generaría además el cobro por cancelación (Q100) junto con la reserva retenida (Q200), igual que pasa hoy con el anticipo. Confirmar con Kevin si se aplican ambos o solo la retención.

---

## J. Hallazgos técnicos (para arquitectura)
- `Paciente` no tiene DPI, foto, ocupación, estado civil, municipio, correo ni tutor (`DentApp-BackEnd/prisma/schema.prisma`, modelo `Paciente`): migración nueva. Para buscar por DPI sin exponerlo conviene un índice ciego (HMAC). La historia clínica es una entidad nueva con versión de formulario.
- `Paciente.usuarioId` es `@unique` (1 cuenta ↔ 1 paciente) y `Usuario.clinicaId` es obligatorio con correo obligatorio y único global: no admite tutor con varios menores, cuenta en varias clínicas ni login por celular (D4). Probable tabla de enlace cuenta–paciente–clínica con relación TITULAR/TUTOR.
- `Pago.cargoId` es obligatorio: los abonos a cuenta (PT-13) necesitan pago sin cargo o un mecanismo de aplicación. Faltan `TipoCargo.TRATAMIENTO` y `RESERVA` (con su `OrigenCargo`), y `Clinica` necesita monto de reserva y anticipación mínima del portal. El índice `anticipo_unico_por_paciente` ya sirve para que el paciente nuevo no pague reserva y anticipo a la vez.
- Las exclusion constraints de solape consideran hoy solo AGENDADA/CONFIRMADA: `SOLICITADA` debe ocupar horario (PP-21). Hay que añadir las transiciones SOLICITADA → CONFIRMADA / CANCELADA a `transiciones-casos.json` (compartido con el móvil). `MedioContacto` no tiene `PORTAL`.
- `Pago.comprobanteArchivoId` existe pero no hay almacenamiento de archivos: el lanzamiento necesita uno mínimo y privado para fotos y comprobantes (no el módulo 7 completo).
- La web del personal no tiene campana ni perfil de paciente (la agenda es solo móvil, P13 de Agenda); las bandejas de solicitudes y pagos por validar, y el perfil completo, deben existir en web y móvil.
- Misma app para personal y pacientes: el router (`decidirRedireccion`), el PIN obligatorio, ObjectBox y la sincronización hoy suponen personal; el paciente debe quedar fuera de todo eso (PP-16b).
- Login de paciente por celular **o** correo: hoy el correo es obligatorio y el único identificador de `Usuario`; hacen falta celular único entre cuentas de paciente y correo opcional. Las solicitudes de cuenta son una entidad nueva (PENDIENTE / APROBADA / DENEGADA / VENCIDA). El correo opcional (PP-41) necesita un servicio de envío; si no está listo al lanzar, PP-41 simplemente no envía.
- **Riesgo residual aceptado por decisión de Kevin:** datos de salud protegidos solo con contraseña (sin segundo factor) en el portal; lo mitigan la aprobación manual de cada cuenta, el bloqueo por intentos, los límites por IP y la auditoría de lecturas. Conviene revisarlo cuando haya canal de mensajes.
- `DentApp-FrontEnd/docs/design/design-system.md:39` declara el modo oscuro fuera de alcance: hay que actualizarlo con TE.
- App Android: `targetSdk = 36` y `compileSdk = 36` con AGP 8.3.2 y Flutter 3.22.3 fijos (`DentApp-Mobile/android/app/build.gradle`); **no verificado** que el build de release firmado pase las exigencias actuales de Play Store con esa combinación.

## Decisiones finales (2026-12-17)
- Kevin: si el paciente pagó la reserva y cancela o no asiste, la reserva retenida reemplaza el cargo de cancelación (no se cobra doble); sin reserva pagada aplica el cargo de cancelación normal.
- CTO: anticipación mínima de 2 h para apartar desde el portal (configurable).

- Corrección (CTO, 2026-12-18, por seguridad A1): aprobar/denegar solicitudes, emitir contraseña temporal, reactivar y revocar enlaces: solo DOCTOR y ENCARGADA; la ASISTENTE solo lee la bandeja. Prevalece sobre la matriz.
