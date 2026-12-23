# Sistema de diseño v2 — DentApp (web Angular Material 22 + móvil Flutter 3.22.3 / Material 3)

Pedido de Kevin (2026-12-17): minimalista, botones outline, pantallas despejadas, temas claro / oscuro / sistema. Aplica también al futuro portal de pacientes (web y móvil): todo lo de aquí es de marca, no de rol.
Solo especificación; no se editó ningún repo. Contrastes calculados con un script (fórmula WCAG 2.x de luminancia relativa) el 2026-12-17: Verificado. Lo demás (capturas, lectores de pantalla) No verificado.

## 1. Decisiones de identidad
- Se conserva Roboto, radio 12 y el primario #0B7480 en **claro** (5,49:1 sobre blanco, 5,13:1 sobre el fondo).
- **Ajuste justificado en oscuro:** #0B7480 sobre superficie oscura da poco contraste como texto/borde, así que en oscuro el primario pasa a **#5CC0CD** (7,36:1 sobre la superficie). Es la misma familia (tono 190° de la paleta ya generada, entre los tonos 60 y 70 de `styles_theme-colors.scss`), no una marca nueva.
- Oscuro **no es negro puro** (menos fatiga, sin halo): fondo #0D1B1F (azul-verdoso muy oscuro), superficie #14262B.
- Alerta ámbar-naranja se conserva (#B4530A claro, #F0A15F oscuro). Error rojo se mantiene separado de alerta (en el repo ya existen ambos: error #A3262A, alerta #B4530A).

## 2. Tokens semánticos (nombres iguales en web y móvil)
Web: variables CSS `--dentapp-*` (ya existen; se añaden nuevas). Móvil: `ColorScheme` + extensión `DentappColors` (ThemeExtension). Los componentes solo usan el nombre semántico, nunca el hex.

| Token | Claro | Oscuro | Uso |
|---|---|---|---|
| `bg` (fondo) | #F4F8F8 | #0D1B1F | Fondo de página |
| `surface` | #FFFFFF | #14262B | Tarjetas, diálogos, campos |
| `surface-alt` (primary-container) | #E3F2F3 | #0F3A41 | Avisos info, fila seleccionada |
| `text` (tinta) | #10303A | #E4EEF0 | Texto principal |
| `text-muted` | #48606A | #A9BEC3 | Texto secundario, ayudas |
| `border` (control) | #6B8189 | #7F989E | Borde de campos, casillas, botón outline neutro (≥3:1) |
| `divider` (decorativo) | #D5E0E2 | #2C4248 | Línea de tarjeta y separadores (no son controles) |
| `primary` | #0B7480 | #5CC0CD | Texto/enlace/borde de botón primario, icono activo |
| `on-primary` | #FFFFFF | #00262B | Texto sobre relleno primario |
| `success` / `success-bg` | #1E6B3C / #E7F4EC | #6FD08F / #12301F | Éxito |
| `warning` / `warning-bg` | #B4530A / #FFF6EE | #F0A15F / #33200F | Alerta, atención |
| `error` / `error-bg` | #A3262A / #FDECEC | #FF9A9D / #3A1618 | Error, acción destructiva |
| `focus` | #0B7480 | #7DD4E0 | Anillo de foco 3 px, offset 2 px |

### Contrastes WCAG 2.2 AA (calculados)
Umbral: texto normal 4,5:1; texto grande y componentes de interfaz/foco 3:1.

| Par | Claro | Oscuro |
|---|---|---|
| text / bg | 13,03 | 14,90 |
| text / surface | 13,95 | 13,26 |
| text-muted / bg | 6,22 | 9,08 |
| text-muted / surface | 6,65 | 8,08 |
| primary (texto) / surface | 5,49 | 7,36 |
| primary (texto) / bg | 5,13 | 8,27 |
| on-primary / primary (relleno) | 5,49 | 7,53 |
| border / surface | 4,10 | 5,13 |
| border / bg | 3,83 | 5,77 |
| focus / bg (surface en oscuro) | 5,13 | 10,36 (9,22 sobre surface) |
| success / surface · success / success-bg | 6,51 · 5,75 | 8,27 · 7,56 |
| warning / surface · warning / warning-bg | 5,02 · 4,70 | 7,43 · 7,36 |
| error / surface · error / error-bg | 7,32 · 6,41 | 7,72 · 7,92 |
| text / surface-alt | 12,13 | 10,45 |
| text / warning-bg | 13,06 | 13,13 |
| divider / bg (decorativo, sin requisito) | 1,26 | 1,66 |

Todos cumplen. Regla: el divisor de tarjeta es decorativo y puede ser tenue; **todo borde de un control** (campo, casilla, botón neutro) usa `border`. Texto sobre fondos de aviso: siempre `text`, el color semántico solo en icono y borde (así se conserva ≥4,5:1).

## 3. Jerarquía de botones (outline por defecto)
1. **Outline (predeterminado):** borde 1 px `primary`, texto `primary`, fondo transparente, radio 12, alto mín. 44 px web / 48 px móvil. Es la acción normal de cada pantalla (Agregar, Guardar calendarios, Reconectar, Reintentar).
2. **Relleno (`primary` + `on-primary`):** solo **una acción principal por pantalla o diálogo**, la que completa la tarea (Conectar con Google, Confirmar cita, Iniciar sesión). Nunca dos rellenos juntos.
3. **Texto (sin borde):** acciones terciarias y cancelar (Cancelar, Cerrar, Ver bloqueos, Actualizar lista). Mínimo 44 px de área táctil aunque no se vea el borde.
4. **Destructivo:** outline con borde y texto `error` para la acción en la pantalla; **relleno `error`** solo dentro del diálogo de confirmación (Desconectar, Desactivar).
5. **Neutral outline** (borde `border`, texto `text`) para acciones secundarias de tabla (Renombrar). Evita llenar la tabla de botones teal: máximo 2 por fila; si hay más, menú «Más acciones» (`mat-menu` / `PopupMenuButton`).
Estados: hover/pressed = capa de 8 % / 12 % del color de texto; deshabilitado = `aria-disabled` + texto 60 % opacidad, sigue legible (en AA no se exige contraste, pero se mantiene ≥3:1). Foco: anillo `focus` visible siempre.
Iconos en botones: solo si aportan (añadir, descargar); un botón = texto claro primero.

## 4. Densidad, espaciado y pantallas despejadas
Escala de 4 px: 4, 8, 12, 16, 24, 32, 48 (tokens `space-1…space-12`; añadir 48).
- **Un objetivo por pantalla.** Máximo un `h1`, 1 acción rellena, y ≤ 3 bloques (tarjetas) visibles sin desplazarse en 360 px; el resto colapsado (`<details>` / `ExpansionTile`) o en una pestaña.
- Margen de página: 16 px (360), 24 px (768), 32 px (1280). Separación entre tarjetas 16–24 px. Padding interno de tarjeta 16 px (móvil) / 24 px (tablet+). Ancho máximo de lectura 960 px (formularios 560 px).
- Densidad web: pasar de `density: -1` a `0` (más aire; el −1 es lo que hoy se siente apretado) manteniendo 44 px táctil.
- Menos líneas y color: una sola capa visual por zona; sin tarjetas dentro de tarjetas; tablas con filas de 56 px y sin cebra; textos de ayuda cortos (≤ 2 líneas), lo largo va en «Más información».
- Chips y avisos: solo para estados que requieren atención; el estado «normal» se muestra como texto suave, no como chip lleno.

## 5. Tarjetas y elevación
- **Sin sombra.** Superficie `surface` + borde 1 px `divider` + radio 12. En oscuro la diferencia bg/surface (#0D1B1F / #14262B) más el borde basta.
- Diálogos y menús: única excepción, con sombra nivel 1 de Material (o `scrim` al 40 %) para separarlos del contenido.
- Tarjeta clicable: borde pasa a `primary` en hover/foco (no solo cambio de sombra).
- Aviso (`dentapp-aviso`): fondo semántico `-bg`, borde 1 px semántico, icono semántico, texto `text`. Se mantiene el patrón icono+texto.

## 6. Tipografía (Roboto, local, sin CDN)
| Rol | Tamaño / interlineado | Peso |
|---|---|---|
| Título pantalla (h1) | 24 / 32 (móvil), 28 / 36 (≥768) | 500 |
| Sección (h2) | 18 / 26 | 500 |
| Cuerpo | 16 / 24 | 400 |
| Secundario / etiqueta | 14 / 20 | 400 (etiqueta 500) |
| Botón | 16 / 24 | 500, sin mayúsculas |
Mínimo 14 px en todo texto; cuerpo 16 px. No usar peso 300. Respetar el tamaño de texto del sistema (móvil: sin tope de `textScaler` menor a 1.3; probar a 200 % en web).

## 7. Iconografía
Un solo set empaquetado (offline): Material Symbols **outlined**, trazo regular, 24 px (20 px dentro de chips/botones). Nunca solo icono para estados: siempre con texto o `aria-label`/`Semantics`. Color: `text-muted` por defecto, `primary` para activo, semántico para estados. Web: los iconos SVG propios de `dentapp-icon`; móvil: `Icons.*_outlined`.

## 8. Estados (vacío, carga, error, éxito)
Patrón único (ya existe `dentapp-state` en web; crear su equivalente móvil `EstadoVista`):
- **Vacío:** icono outline 40 px `text-muted`, una frase de qué falta + una acción outline (ej. «Todavía no hay sillones»). Sin ilustraciones pesadas.
- **Carga:** indicador lineal o circular `primary` + «Cargando…» (`role=status` / `Semantics(liveRegion)`); esqueleto solo en listas largas. Sin parpadeos: si carga < 300 ms no se muestra.
- **Error:** aviso `error-bg` con icono, frase humana y botón «Reintentar» (outline). `role=alert`.
- **Éxito:** snackbar 5 s (web) / SnackBar (móvil) con texto corto; en oscuro usa `surface-alt` con texto `text` (no el snackbar invertido por defecto, que cambia de contraste).

## 9. Tema: claro, oscuro, sistema
- Preferencia del usuario: **Sistema (por defecto) / Claro / Oscuro**, guardada **en el dispositivo** (no en el servidor; no es un dato sensible, `localStorage` en web con el patrón try/catch, `shared_preferences` en móvil).
- Dónde se elige: web, `Cuenta` → «Apariencia» con `mat-radio-group` de tres opciones y etiqueta «Tema» («Igual que el dispositivo», «Claro», «Oscuro»). Móvil: Ajustes / Cuenta → misma sección y mismos textos. En el portal de pacientes: mismo lugar (perfil). Cambio inmediato, sin botón «Guardar»; el lector anuncia «Tema oscuro activado.»
- Persistencia: clave `dentapp.tema` = `sistema | claro | oscuro`. Es de dispositivo, no de cuenta: **nunca** se envía al servidor; no se borra al cerrar sesión (la pantalla de login también respeta el tema).
- Sin parpadeo web: un script pequeño externo (no inline: CSP `script-src 'self'`) `public/tema.js` cargado antes de la hoja de estilos que pone `data-tema` en `<html>` según la preferencia o `matchMedia('(prefers-color-scheme: dark)')`. En modo sistema se escucha el cambio en vivo.
- Web: `html[data-tema='oscuro']` redefine los tokens; `color-scheme: light dark` (con `light` o `dark` forzado por preferencia) para scrollbars y controles nativos.
- Móvil: `MaterialApp(theme: AppTheme.light(), darkTheme: AppTheme.dark(), themeMode: ThemeMode.system|light|dark)`.
- Cuidado con imágenes/logos: dar versión que funcione sobre ambos fondos (el logotipo usa `text`/`primary`, no negro fijo). Gráficas y radiografías (futuro): fondo propio, no invertido.

## 10. Guía de migración — Web (`/Users/kevinlacan/Desktop/Proyectos /DentApp/DentApp-FrontEnd`)
Verificado por lectura: `src/styles.scss` define tokens `--dentapp-*` en `:root`, tema Material en `html` con `color-scheme: light` y `theme-type: light`, botones con `--mat-button-*-container-shape`, tarjetas con `--mat-card-outlined-*`. `src/styles_theme-colors.scss` tiene paletas generadas. Aún no hay lógica de tema.
Pasos:
1. `src/styles.scss`
   - Mantener los tokens actuales y añadir `--dentapp-surface-alt`, `--dentapp-text`, `--dentapp-text-muted`, `--dentapp-border-control` (alias de los existentes: `ink`, `ink-muted`, `border`).
   - Añadir bloque `html[data-tema='oscuro']` con los valores de §2. Cambiar `color-scheme` a `light dark` y en `html[data-tema]` fijarlo.
   - En `mat.theme(...)` usar `theme-type: color-scheme` (Material 22 admite `light-dark()`) o declarar un segundo `@include mat.theme` dentro del selector oscuro. **Verificar la API en el 22.3 con la skill/Context7 antes de implementar (No verificado).**
   - `density: -1` → `0`.
   - Botones: por defecto `mat-stroked-button`; reglas globales `--mat-button-outlined-outline-color: var(--dentapp-primary)`, `--mat-button-outlined-label-text-color: var(--dentapp-primary)`. El relleno solo con `mat-flat-button` explícito. Texto con `mat-button`.
   - Anillo de foco ya usa `--dentapp-focus`: añadir su valor oscuro.
   - Tarjetas: `--mat-card-outlined-outline-color: var(--dentapp-divider)`, sin sombra.
   - Auditar valores sueltos (CLAUDE.md prohíbe colores sueltos): `grep -rn '#[0-9a-fA-F]\{6\}' src/app` y reemplazar por tokens.
2. `src/styles_theme-colors.scss`: no cambiar paleta; si se usa `theme-type: color-scheme` basta con lo existente.
3. `src/index.html`: cargar `tema.js` (externo) antes de los estilos; `<meta name="color-scheme" content="light dark">` y `theme-color` por esquema.
4. `public/tema.js` (nuevo, ~10 líneas) y un servicio `core/tema/tema.service.ts` (signal `preferencia`, `aplicar()`, persistencia con try/catch, escucha `matchMedia`). Pruebas con Vitest.
5. Componentes compartidos a ajustar: `shared/aviso/aviso.ts` (usa tokens `-bg`, ya compatible; revisar `dentapp-primary-container` → `surface-alt`), `shared/state/state.scss`, `shared/dialogos/confirmar.ts` (`.destructiva` → relleno `error` solo aquí; botón «Cancelar» a `mat-button`), `shared/campo/campo.ts` (borde de campo = `border-control`), y la barra de pestañas/`mat-tab-nav-bar` en `agenda-shell.ts` (indicador `primary`).
6. Recorrer cada `button[mat-flat-button]` del código y bajar a `mat-stroked-button` salvo la acción principal (una por pantalla). Es el grueso del trabajo: lista en `grep -rn 'mat-flat-button' src/app`.
7. Nueva pantalla «Apariencia» en `features/cuenta` (radio de tres opciones).
8. Pruebas visuales (Playwright 360/768/1280, claro y oscuro) y revisión de contraste automática (axe) por QA.
Orden recomendado: tokens + tema (PR 1), botones outline y densidad (PR 2), pantalla Apariencia (PR 3).

## 11. Guía de migración — Móvil (`/Users/kevinlacan/Desktop/Proyectos /DentApp/DentApp-Mobile`)
Verificado por lectura: `lib/core/theme/app_colors.dart` (constantes de la paleta clara) y `app_theme.dart` (solo `AppTheme.light()`, con `filledButtonTheme` de 48 px y radio 12). `lib/app.dart:71` usa `theme: AppTheme.light()` sin `darkTheme` ni `themeMode`; también `lib/main.dart:78` y `lib/features/agenda/presentation/pantalla_descarte.dart:42` crean `MaterialApp` con `AppTheme.light()`.
Pasos:
1. `lib/core/theme/app_colors.dart`: convertir en dos conjuntos (`Light`/`Dark`) o, mejor, una `ThemeExtension<DentappColors>` con los tokens de §2 (bg, surface, surfaceAlt, text, textMuted, border, divider, primary, success…, focus). **Los widgets dejan de usar `AppColors.primary` directo** y leen `Theme.of(context).extension<DentappColors>()!` o `colorScheme`. (Hoy `alertas_page.dart` usa `AppColors.alert`, `AppColors.primary` e `inkMuted`: hay que migrarlos.)
2. `lib/core/theme/app_theme.dart`: `light()` y `dark()` con `ColorScheme` explícito (no solo `fromSeed`; fijar `primary`, `onPrimary`, `surface`, `onSurface`, `outline` = `border`, `outlineVariant` = `divider`, `error`), `useMaterial3: true`. Añadir `outlinedButtonTheme` (borde `primary`, 48 px, radio 12) como botón por defecto, `filledButtonTheme` solo para la acción principal, `textButtonTheme`, `cardTheme` (elevation 0, borde `divider`, radio 12), `inputDecorationTheme` (borde `border`), `appBarTheme` (fondo `bg`, sin elevación), `snackBarTheme`, `dialogTheme`. Foco: `focusColor` y `Semantics`.
3. `lib/app.dart`: `theme: AppTheme.light(), darkTheme: AppTheme.dark(), themeMode: ref.watch(temaProvider)`. Mismo cambio en `main.dart:78` y `pantalla_descarte.dart:42` (que hoy ignoraría el modo oscuro, pantalla de error de arranque incluida: debe leer la preferencia guardada de forma síncrona o usar `ThemeMode.system`).
4. Nuevo `lib/core/theme/tema_provider.dart` (Riverpod `StateNotifier<ThemeMode>`, guarda `dentapp.tema` en `shared_preferences`; **comprobar que la versión del paquete es compatible con Dart 3.4.4**, No verificado) y pantalla «Apariencia».
5. Revisar los widgets que fijan color: `grep -rn 'AppColors\.\|Colors\.white\|Color(0x' lib` y sustituir por tokens. Botones: `FilledButton` → `OutlinedButton` salvo la acción principal.
6. Barra de estado/sistema: `SystemUiOverlayStyle` según el brillo.
7. Pruebas: golden o capturas en ambos temas en 360×800; verificación de contraste y `Semantics`.

## 12. Portal de pacientes (futuro)
- Mismos tokens y el mismo selector de tema. Se recomienda que el sistema de tokens salga a un paquete/archivo único compartido por las dos apps web (carpeta `design-tokens` con JSON → SCSS y Dart) cuando exista el portal; hasta entonces, duplicar con los valores de este documento.
- Lenguaje más sencillo y tipografía de cuerpo de 16–18 px por defecto (pacientes sin experiencia técnica), botones outline igual, 1 acción rellena. Nada de términos clínicos innecesarios.
- Aislamiento visual del rol: el portal de pacientes lleva su propio encabezado, no el de administración; mismos tokens, otra navegación.

## 13. Alineación de la especificación de la pestaña Google con el estilo v2
Cambios sobre `ui-google.md` (ya aplicados como §16 de ese archivo):
- Botones: «Conectar con Google» sigue siendo la acción rellena única de la pantalla sin conectar; **«Reconectar»** pasa a ser rellena solo cuando el permiso está caducado (única acción principal), y outline cuando es «por caducar». «Desconectar», «Guardar calendarios» y «Actualizar lista» son outline / texto. En el diálogo «Desconectar», el botón rojo relleno se mantiene (destructivo).
- Despejar: Tarjeta C (Importación) y Tarjeta D (Qué se comparte) pasan a un acordeón (`mat-expansion-panel` / `<details>`) cerrado una vez conectado y con importación terminada sin conflictos; abierta si hay conflictos o está en curso. Resultado: en 360 px se ven solo «Conexión» y «Calendarios» sin desplazarse mucho.
- Estados normales sin chip lleno: «Conectado» y «Al día» se muestran como texto con icono `check_circle` en `success`, no como chip relleno; los chips quedan para «Con retraso», «Con error», «Permiso caducado».
- Todos los colores: solo tokens (`success`, `warning`, `error`, `surface-alt`), por lo que la pantalla funciona en oscuro sin cambios. Los banners usan los `-bg` oscuros de §2.
- Campana móvil: los iconos de las alertas Google usan `warning`/`error`/`primary` del tema (no `AppColors` fijos) para verse bien en oscuro.
