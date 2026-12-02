# Requisitos aprobados — DentApp

Aprobados por el cliente con el prototipo del **2026-11-26**. Registrados en el repo el 2026-12-02.
Este archivo es idéntico en `DentApp-BackEnd`, `DentApp-FrontEnd` y `DentApp-Mobil`: si cambia, actualízalo en los tres.

- País: Guatemala. Moneda: quetzales (Q).
- Roles: doctor(es), asistente encargada (PO), asistentes a cargo y paciente.
- Referencias (solo registro, no están en el repo): prototipo visual y arquitectura v0.1.

## Proceso

Antes de programar cada módulo se proponen sus **criterios de aceptación** y se espera la aprobación de Kevin. Lo que no esté aquí ni en criterios aprobados no se programa: se pregunta.

## 1. Agenda (prioridad en móvil, Fase 1)

- Es la pantalla principal: calendario por Mes, 2 semanas o Semana, y abajo las citas del día con los espacios libres.
- Hoy usan Google Calendar, así que se sincroniza con él.
- Arriba va un buscador de pacientes que abre el perfil completo.
- El resumen o las alertas del día van en la campana de notificaciones, no en la pantalla de inicio.
- Cobro por cancelación editable (sugerido Q100). Solo el doctor o la asistente encargada pueden cancelar sin cobro (fuerza mayor). Se notifica al paciente.
- Paciente nuevo: anticipo editable (sugerido Q200), no reembolsable, que se paga antes de la cita.

## 2. Confirmación por WhatsApp Business

- Recordatorio automático 2 días antes con las opciones "Sí asistiré" y "No asistiré".
- Si responde Sí, se le envía la confirmación. Si responde No, se le pide la justificación y se registra.

## 3. Perfil del paciente

- Foto, datos personales (nombre, edad, ocupación, estado civil, municipio, cómo conoció la clínica) e historia clínica.
- Notas de evolución con fecha y comentario.
- Citas, planes, fotos, radiografías y archivos.

## 4. Plan de tratamiento / presupuesto

- Tratamientos hechos y por hacer. Cada uno con fecha programada, fecha de realización, precio, descuento y monto cobrado, todos editables. Los totales y el saldo se recalculan solos.
- El plan se puede editar en cualquier momento (complicaciones o cambios). Vence a los 6 meses si el paciente no se presenta. Se registra el motivo si rechaza el plan.
- Durante la cita, los tratamientos se agregan por dictado de voz o por búsqueda manual, con sugerencias inteligentes (IA).
- El reporte se imprime o se envía por correo o WhatsApp. Lleva paciente, doctor tratante, firma de la asistente, nombre y logo de la clínica.

## 5. Consentimiento informado (separado del plan)

- Se genera cuando se necesite: paciente nuevo, cirugía, etc.
- Tipos: general, por procedimiento, cirugía, ortodoncia/estética y odontopediatría. Según el tipo se marcan solos los riesgos que aplican.
- Usa la plantilla de la clínica. Incluye opción de menor con tutor y cláusula de fotos y radiografías.
- Se firma en pantalla y se imprime o se envía por correo o WhatsApp.

## 6. Laboratorio (prioridad en web)

- Órdenes de trabajo con el formato propio de cada laboratorio. Se envían por correo o se imprimen.
- Bandeja de correos entrantes de laboratorios: los adjuntos y enlaces se asocian automáticamente al paciente.

## 7. Archivos (web)

- PDF, fotos, radiografías y CBCT 3D con un visor interactivo, todo por paciente y por pieza.

## 8. Campañas

- Promociones masivas por WhatsApp o SMS a los pacientes registrados, más publicidad en redes.
- Se registra la campaña de origen de cada paciente.

## 9. Reportes BI (web)

- Ingresos por mes y por tratamiento, origen de pacientes nuevos, inasistencias por día, productividad por doctor y resultados de campañas.
- Desde el inicio se capturan datos de calidad para estos reportes.

## 10. Portal de pacientes (después, pero preparar desde ya)

- El paciente ve solo sus citas y los horarios libres.
- Para agendar debe subir el comprobante de pago. Se le muestran las cuentas o medios de pago y un botón Llamar.
- La asistente valida el pago y confirma la cita, con notificación. La asistente puede crear citas sin comprobante y adjuntarlo después.

## No funcionales

KISS, OWASP Top 10, ISO aplicables (27001/27799, datos de salud), estilo minimalista con paleta dental, muy intuitivo y responsivo.
