# Criterios de aceptación — Auth y usuarios

**Aprobados por Kevin el 2026-12-02**, con las decisiones de la sección E.

Marcas: **[APROBADO]** = sale de requisitos.md o de una decisión previa · **(Pn)** = remite a la decisión Pn de la sección E. Todo el documento quedó aprobado.

## A. Alcance
**Entra:** login correo+contraseña del personal (web y móvil) · MFA obligatorio (P1, P3) · token de acceso corto + refresh token rotado con detección de reutilización [APROBADO] · cierre de sesión en el dispositivo y en todos · bloqueo por intentos · alta/edición/desactivación/reactivación de usuarios por rol · cambio, contraseña temporal y recuperación (P6) · auditoría de accesos y gestión de usuarios (solo inserción) [APROBADO] · autorización por rol, denegar por defecto, filtro por `clinicaId` [APROBADO].

**No entra:** portal y login de pacientes (el rol PACIENTE existe pero no puede entrar) [APROBADO] · login social/SSO · autoregistro · biometría/PIN móvil (P8) · permisos configurables por usuario (solo roles fijos) · varias clínicas por usuario (P5) · permisos finos de cada módulo funcional (van en sus propios criterios).

## B. Criterios (Dado / Cuando / Entonces)

### HU-1 Inicio de sesión
- **AU-01** Credenciales válidas → pide segundo factor; tras él emite tokens y lleva a la pantalla inicial (Agenda en móvil [APROBADO]).
- **AU-02** Correo inexistente o contraseña mala → mismo mensaje genérico y mismo tiempo de respuesta.
- **AU-03** Usuario desactivado → acceso negado con mensaje genérico, intento auditado.
- **AU-04** Rol PACIENTE → acceso negado en esta fase.
- **AU-05** Contraseñas solo como hash Argon2 [APROBADO]; nunca en logs/respuestas/auditoría; mínimo 12 caracteres, sin reglas de composición, rechazo de contraseñas comunes.
- **AU-06** Fuera de localhost solo HTTPS [APROBADO].

### HU-2 MFA
- **AU-07** Sin MFA configurado → obligado a configurarlo (QR TOTP si P1=TOTP) antes de ver cualquier dato; queda activo al validar un código.
- **AU-08** Al activarlo, 10 códigos de recuperación de un solo uso, mostrados una vez, guardados como hash.
- **AU-09** Código válido → tokens; inválido → cuenta para el bloqueo; un código no se reutiliza.
- **AU-10** Pérdida del dispositivo → solo un usuario autorizado (RN-07) restablece el MFA; auditado.

### HU-3 Sesión
- **AU-11** Renovar → nuevo token de acceso y nuevo refresh token; el anterior queda inválido [APROBADO].
- **AU-12** Refresh token reutilizado → se revoca toda la familia de sesiones del dispositivo; evento sospechoso auditado.
  - *Decisión (Kevin, 2026-12-02): período de gracia.* Si el refresh ya usado llega dentro de `REFRESH_GRACIA_S` (30 s por defecto; 0 lo desactiva) de su uso, con la sesión vigente, el usuario activo, el canal correcto y sin que ningún sucesor se haya usado, no se revoca: se invalidan los sucesores aún no usados, se emite un par nuevo y se audita `REFRESH_REUTILIZADO_EN_GRACIA`. Motivo: una respuesta de rotación perdida por mala red (móvil) o una doble petición no deben cerrar la sesión. Dos reenvíos simultáneos: gana uno y el otro recibe 401 sin revocar. Fuera de la gracia, o incumpliendo cualquier condición, se revoca como antes (`REFRESH_REUTILIZADO`). Endurecimientos tras la auditoría: la rotación se serializa por sesión; un sucesor invalidado por la gracia que se presenta sin usar es reuso real (se revoca); el audit en gracia señala si la IP o el user-agent difieren de los de la sesión (sin bloquear); el perdedor de una carrera recibe 401 `REFRESH_CONCURRENTE` (auditado) sin revocar y sin que la web pierda su cookie; la gracia admite como máximo 120 s.
- **AU-13** Token de acceso 15 min; refresh según P4.
- **AU-14** Cerrar sesión revoca en servidor y borra tokens (Keychain/Keystore en móvil [APROBADO]); opción "cerrar en todos los dispositivos". Datos sin sincronizar: P9.
- **AU-14b** Desactivar, cambiar contraseña o rol → revoca al instante todas las sesiones.

### HU-4 Bloqueo
- **AU-15** 5 fallos seguidos (contraseña o MFA) → bloqueo 15 min, mensaje genérico, auditado (P10).
- **AU-16** Desbloqueo manual por usuario autorizado (RN-07), auditado.
- **AU-17** Límite de peticiones de login (y de MFA) por IP (throttler): 10 por minuto. **`POST /auth/refresh` tiene su propio límite por IP, `REFRESH_LIMITE_POR_MIN` (30 por defecto, 1–600), separado del login**: la web hace un refresh en cada carga completa y con el tope del login (10/min) unas 10 recargas por minuto la dejaban «sin conexión» (429). El refresh sigue exigiendo un token opaco válido, así que no debilita la protección del login. Un 429 responde `{statusCode, codigo: 'DEMASIADOS_INTENTOS', mensaje}` con `Retry-After`.

### HU-5 Gestión de usuarios
- **AU-18** Alta (nombre, correo, rol, colegiado si DOCTOR) en la misma clínica, con contraseña temporal o enlace (P6); primer ingreso obliga a cambiar contraseña y configurar MFA.
- **AU-19** Correo duplicado en la clínica → rechazo claro [APROBADO].
- **AU-20** Gestionar un rol no permitido → 403 auditado.
- **AU-21** Desactivar = borrado lógico, revoca sesiones, conserva historial; reactivar auditado.
- **AU-22** No se puede desactivar al último usuario capaz de gestionar usuarios.
- **AU-23** Nadie cambia su propio rol ni se desactiva a sí mismo.
- **AU-24** Usuarios de otra clínica: nunca visibles (404/403) [APROBADO].
- **AU-25** "Mis datos": ver perfil y editar solo su nombre (y firma si P11).

### HU-6 Contraseñas
- **AU-26** Cambio voluntario con la actual → revoca las demás sesiones, auditado.
- **AU-27** Con contraseña temporal solo puede cambiarla; todo lo demás 403.
- **AU-28** (si P6 = correo) Respuesta idéntica exista o no el correo; enlace de un solo uso, 30 min; revoca sesiones; el MFA se sigue exigiendo.
- **AU-29** (si P6 = asistida) Un usuario autorizado asigna contraseña temporal, auditado.

### HU-7 Auditoría
- **AU-30** Se registran con usuario, fecha, IP y cliente: logins correctos/fallidos, bloqueos, eventos MFA, reutilización de token, cierres de sesión, cambios/recuperaciones de contraseña, altas, ediciones, cambios de rol, desactivaciones y reactivaciones.
- **AU-31** Nunca se guardan contraseñas, hashes, tokens, códigos ni enlaces [APROBADO].
- **AU-32** Ninguna ruta edita ni borra auditoría [APROBADO].
- **AU-33** Consulta de la bitácora en web, solo lectura, filtros por fecha, usuario y evento (RN-08, P12).

### HU-8 Autorización
- **AU-34** Endpoint sin roles declarados → 403; todo exige sesión salvo health, login, renovación y recuperación.
- **AU-35** La API siempre revalida rol y clínica; ocultar en la interfaz no cuenta como control.

## C. Matriz de permisos (alto nivel; el detalle se aprueba con cada módulo)
G = gestiona · L = lectura · — = sin acceso · ? = depende de pregunta

| Módulo | DOCTOR | ASIST. ENCARGADA | ASISTENTE | ADMIN_TECNICO | PACIENTE (después) |
|---|---|---|---|---|---|
| Usuarios | G (P7) | G (solo asistentes) | — (su perfil) | ? (P2) | — |
| Agenda | G | G | G | — | Sus citas y horarios libres [APROBADO] |
| Cancelar sin cobro | Sí [APROBADO] | Sí [APROBADO] | No [APROBADO] | — | — |
| Montos sugeridos (anticipo, cancelación) | G | G | ? | — | — |
| Datos personales del paciente | G | G | G | — | después |
| Historia clínica y evolución | G | L ? | L ? (P13) | — | — |
| Plan y presupuesto | G | G | G ? | — | — |
| Consentimientos | G | G | G | — | Firma (después) |
| Laboratorio · Archivos | G | G | G | — | — |
| Campañas | L ? | G | — ? | — | — |
| Reportes BI | G ? | L ? | — | — | — |
| Validar pago del portal | — ? | G | G [APROBADO] | — | Sube comprobante |
| Bitácora de auditoría | L | L ? | — | L ? | — |

ADMIN_TECNICO nunca ve datos clínicos ni personales de pacientes.

## D. Reglas de negocio
- RN-01 Argon2 [APROBADO] · RN-02 acceso corto + refresh rotado [APROBADO] · RN-03 todo filtrado por `clinicaId` [APROBADO] · RN-04 auditoría solo inserción [APROBADO] · RN-05 nunca borrado físico de usuarios [APROBADO].
- RN-06 DOCTOR gestiona a todo el personal; ENCARGADA solo a ASISTENTES; ASISTENTE a nadie; nadie crea PACIENTES aún (P7).
- RN-07 Solo quien gestiona a un usuario puede desbloquearlo, restablecer su MFA o darle contraseña temporal.
- RN-08 Bitácora: DOCTOR (y ENCARGADA si se aprueba).
- RN-09 5 fallos → 15 min. RN-10 cambio de contraseña/rol o desactivación revoca sesiones. RN-11 siempre al menos un gestor activo por clínica.
- RN-12 El primer DOCTOR se crea con un comando de inicialización del despliegue, no con una pantalla pública.
- RN-13 PACIENTE existe en el modelo pero no inicia sesión hasta aprobar el portal.

## E. Decisiones (2026-12-02)
- **P1 MFA:** TOTP con app autenticadora (Google/Microsoft Authenticator).
- **P2 ADMIN_TECNICO:** no se habilita en esta entrega. Cuando se habilite será soporte externo sin acceso a datos de pacientes.
- **P3:** MFA obligatorio para todo el personal.
- **P4 Sesión:** token de acceso 15 min; web: cierre a los 30 min de inactividad y máximo 12 h; móvil: refresh de 30 días renovable con el uso.
- **P5 Clínicas:** DentApp se ofrecerá a **varias clínicas**. El correo de login es **único en todo el sistema** (no por clínica). Cada usuario pertenece a una sola clínica en esta entrega.
- **P6 Recuperación:** asistida (AU-29): el doctor o la encargada asignan una contraseña temporal. AU-28 (enlace por correo) no se implementa. El MFA también se restablece de forma asistida.
- **P7:** RN-06 tal cual.
- **P8:** biometría con PIN de respaldo en el móvil, en la entrega siguiente.
- **P9:** al cerrar sesión con datos sin sincronizar se avisa y se impide salvo confirmación; al cerrar se borran los datos locales.
- **P10:** 5 intentos / 15 min + desbloqueo manual.
- **P11:** cada usuario sube su firma desde su perfil; queda auditado.
- **P12:** la bitácora no se borra; retención final pendiente de asesor legal.
- **P13:** se decide en el módulo de historia clínica (propuesta: lectura de lo necesario, edición solo DOCTOR).
- **P14:** sesiones simultáneas, una por dispositivo, visibles y cerrables.

## Hallazgos técnicos (para el diseño)
- El modelo `Usuario` no tiene aún estado, bloqueo, MFA, sesiones ni tokens de restablecimiento: hará falta una migración nueva.
- `Auditoria.clinicaId` es obligatorio: no permite auditar un login con correo inexistente; el diseño debe resolverlo.
- El correo hoy es único por clínica (`@@unique([clinicaId, correo])`): por P5 debe pasar a único global.
