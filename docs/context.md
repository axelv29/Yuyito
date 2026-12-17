# Contexto — Yuyito

Reglas del proyecto para cualquier persona o agente que trabaje en este repositorio. Leer junto con [`scope-v0.1.md`](./scope-v0.1.md); el plan y la guía de estilo están en [`plan.md`](./plan.md), el sistema visual en [`theming.md`](./theming.md) y el alcance de la próxima versión en [`roadmap-v0.2.md`](./roadmap-v0.2.md).

## Qué es

App web de enfoque con pomodoro y descanso configurables. Cada sesión combina un ritmo (enfoque, pausa y cantidad de bloques) con una cola ordenada de árboles de costo fijo: pino 25 min, abedul 45, roble 60 y ceibo 90. El presupuesto de enfoque es `enfoque × bloques`; los árboles se plantan de a uno y el último puede quedar parcial si el presupuesto no alcanza. Un árbol completado queda adulto; uno abandonado queda marchito. Un bosque representa un objetivo (una materia, un semestre, un examen) y tiene nombre, tamaño de 4×4 a 8×8 y, opcionalmente, descripción, fecha de fin, meta global de horas y meta semanal de horas. Una sesión puede ser un bloque suelto o una serie de hasta 8 con un mismo objetivo; el historial del bosque agrupa los árboles de cada serie. Todo se guarda en el navegador; la v0.2 agrega una cuenta opcional con los datos también en la nube ([`roadmap-v0.2.md`](./roadmap-v0.2.md)).

## Stack

- Vite 8 + React 19 + TypeScript 7 (strict).
- Tailwind CSS v4, CSS-first, con `@tailwindcss/vite`.
- Zustand + `persist` para estado y localStorage.
- Canvas 2D para la pradera. Sin librería de juegos.
- Vitest (entorno `node`) para la lógica pura.
- oxlint + Prettier.
- npm y Node LTS. En Windows, usar `npm.cmd` si PowerShell bloquea `npm.ps1`.
- Deploy estático en Vercel.

## Comandos

```bash
npm run dev
npm run lint
npm test
npm run build
npm run preview
```

Antes de cada commit: `lint`, `test` y `build` en verde.

## Estructura

```
docs/          plan de producto, guía de estilo y sistema de tema
supabase/      migraciones SQL de la nube (v0.2)
src/
  config/      datos del juego: grilla, duraciones, umbrales, zoom y límites de sesión
  state/       tipos, store, persistencia y selectores
    cloud/     cliente de Supabase, sesión, lectura y adopción del estado remoto (v0.2)
  logic/       funciones puras: timer, growth, stats, placement, day, streak, zoom, history
  render/      isometría, atlas y dibujo del canvas
  styles/      tokens del tema visual (colores, fuentes, forma)
  hooks/       enlaces entre React y la lógica
  components/  interfaz
  tests/       pruebas de la lógica
```

Dirección de dependencias: `config` no importa nada; `logic` importa `config` y tipos de `state`; `state` importa `logic` y `config`; `render` y `components` importan `config`, `logic` y `state`. Los imports de tipos no generan ciclos en tiempo de ejecución.

## Convenciones

### Tiempo

- Guardar epoch ms. Nunca guardar `mm:ss` ni restar un contador segundo a segundo.
- El restante es `endsAt - now`; si está pausado, `endsAt - pausedAt`.
- Pausar corre `endsAt` por el tiempo pausado; el tiempo pausado no cuenta como enfoque.
- "Hoy" se calcula con día local (`getFullYear`, `getMonth`, `getDate`), nunca con `toISOString()`.

### Crecimiento

- Cada especie tiene un costo fijo de enfoque: pino 25 min, abedul 45, roble 60 y ceibo 90. La duración del bloque no decide la especie; la sesión elige una cola de árboles y el presupuesto es `focusMin × targetPomodoros`.
- Los árboles se plantan de a uno, en el orden de la cola. Cada uno consume su costo completo; si el presupuesto se termina antes, el último árbol queda en la etapa máxima alcanzada y se guarda como `growing`. No se reparten minutos entre árboles.
- En **Ajustes generales** (la tuerca del timer) quedan el tono de la alarma, el sonido, las notificaciones y los auto-inicios; los tiempos no tienen sección propia porque son los valores con los que arranca cada sesión nueva, y todo se puede cambiar en la card de nueva sesión. El diálogo de sesión permite enfoque de 5 a 120 min en pasos de 5 y pausa de 1 a 30 min; la pausa estricta y su tolerancia viven en el diálogo, no en los ajustes generales.
- Abedul: 5 etapas proporcionales a los 45 minutos (0, 25, 50, 75 y 100 %): brote, plantín, joven, maduro y adulto.
- Pino: 4 etapas proporcionales a los 25 minutos (0, 20, 60 y 100 %): brote, joven, maduro y adulto.
- Roble: 7 etapas proporcionales a los 60 minutos (0, 16, 33, 50, 66, 83 y 100 %): brote, plantín, joven, maduro, grande, muy grande y adulto. Los abandonados usan `roble_muerto_atlas.png` (mismos 7 frames).
- Ceibo: 7 etapas proporcionales a los 90 minutos (0, 16, 33, 50, 66, 83 y 100 %): brote, plantín, joven, maduro, grande, muy grande y adulto. Los abandonados usan `ceibo_muerto_atlas.png` (mismos 7 frames).
- Un árbol completado termina en la última etapa de su especie (5 en abedul, 4 en pino, 7 en roble, 7 en ceibo). Un árbol parcial conserva la etapa alcanzada y queda `growing`.
- Al empezar la sesión se reservan las celdas de toda la cola; solo el árbol actual se dibuja creciendo. Los árboles completados quedan `mature` y los parciales `growing`.
- En modo **con descansos**, dejar la sesión durante una pausa no marchita nada: la sesión queda pendiente y se retoma después. En modo **sin descansos**, salir o abandonar cierra la sesión y marchita el árbol actual; si la cola tiene un solo árbol, se marchita entero. Los árboles anteriores ya completados quedan adultos.
- En **ciclos indefinidos**, cada bloque dura `focusMin` fijo y se planta siempre el mismo árbol elegido al iniciar la sesión, que debe entrar completo en ese bloque (por ejemplo, en 50/10 se pueden plantar pino o abedul, nunca ceibo). El plan no tiene total de bloques: tras cada bloque completado el usuario decide si continuar o terminar la sesión; si continúa, primero corre el descanso y después arranca el siguiente bloque con el mismo árbol. Terminar en un límite de bloque cierra la sesión sin marchitar; abandonar a mitad de bloque sigue marchitando. Si el árbol cuesta menos que el bloque, quedan minutos sin plantar.
- Abandonar un enfoque deja el árbol actual marchito, con el frame marchito de la etapa alcanzada y los minutos de enfoque reales (sin pausas) que corría antes de abandonar; esos minutos se registran en el historial, no en las estadísticas de pomodoros completados.
- La celda se elige aleatoriamente entre las libres, sin espaciamiento mínimo: se pueden ocupar las 64 celdas de la grilla. Si no quedan libres, se reemplaza el marchito más viejo; si solo hay adultos, se bloquea el inicio.

### Datos

- `PersistedV10` es la única forma guardada. Cualquier cambio de forma sube `version` y agrega un caso en `migrate`. La migración V9→V10 agrega `weeklyGoalHours: null` a cada bosque y normaliza `goalHours`/`weeklyGoalHours` (los valores fuera de rango o inválidos pasan a `null` o se recortan a `FOREST_GOAL_HOURS_MAX`); la V8→V9 agrega `openEnded: false` a los planes; la V7→V8 agrega `display.hideTimerCard` (oculto de la card del temporizador, `false` si el guardado no lo trae). `display.hideSessionCard` oculta la card de sesión actual; si falta en un guardado viejo, se toma como `false`.
- `Forest` es el contenedor del objetivo: `id`, `name`, `description`, `size` (4–8), `createdAt`, `endsOn` (clave local `YYYY-MM-DD` o `null`), `goalHours` (meta global en horas o `null`), `weeklyGoalHours` (meta semanal en horas o `null`) y `archivedAt` (o `null`). Los árboles, las sesiones y la sesión activa llevan `forestId`; un descanso no tiene bosque.
- `SessionPlan` agrupa el ritmo y la cosecha de una sesión: `id`, `forestId`, `title`, `description`, `tasks`, `focusMin`, `breakMin`, `mode` (`breaks`/`continuous`), `targetPomodoros` (1–8), `openEnded` (true = ciclos indefinidos, en cuyo caso `targetPomodoros` se ignora), `completedPomodoros`, `planting` (cola de `{ species, cell, treeId }`), `focusElapsedMin`, `createdAt` y `finishedAt` (o `null`). Cada objetivo es `{ id, text, status }` con `status` `neutral`, `done` o `missed`; el estado vive en el plan y se puede cambiar desde la tarjeta de sesión en curso y desde el detalle del historial. Cada `FocusRecord` copia `planId`, `pomoIndex`, `pomoTotal`, `title`, `description`, `tasks` y `credits` (minutos acreditados por árbol). `activePlanId` señala la sesión que se puede continuar.
- `Tree` guarda `requiredFocusMin`, `accumulatedFocusMin` y `planId`; su etapa se deriva del acumulado y su estado puede ser `growing`, `mature` o `withered`.
- Los árboles de una sesión NO son adyacentes: la cola reserva celdas al inicio con la colocación normal. La agrupación es lógica (`planId`) y se refleja en el historial y al seleccionar la sesión.
- Al arrancar sin datos se crea un bosque predeterminado “Mi bosque” de 8×8 y queda activo: la primera pantalla ya muestra la pradera, no el diálogo de creación. Migrar datos viejos también usa ese bosque si no había ninguno y les asigna ese `forestId`. Si se borran todos los bosques, al recargar vuelve a aparecer “Mi bosque”.
- La fecha de fin se guarda como día local, no como epoch: evita corrimientos por zona horaria. El contador se deriva al renderizar con `Date.UTC` y no se persiste.
- El nombre y el contador se pueden ocultar desde Ajustes (`display.showForestName`, `display.showCountdown`); por defecto se muestran ambos.
- Los descansos no se guardan como historial; solo existe el descanso activo.
- El historial por bosque se deriva de `sessions`, `plans` y `trees`; no se guarda una copia. Agrupa por `planId ?? id`, muestra completadas, abandonadas, mixtas y la en curso, e incluye filtros Todas, Hoy, Esta semana, Series y Marchitas. Las sesiones de otro bosque no aparecen. Los abandonos registran los minutos reales enfocados antes de marchitarse; las completadas suman su duración planeada. Un árbol parcial aparece como “En crecimiento”.
- Las estadísticas se derivan; no guardar contadores duplicados. `matureTrees`, `growingTrees` y `witheredTrees` se cuentan por separado.
- Al rehidratar, reconciliar: enfoque vencido → completar; descanso vencido → cerrar; pausado → no completar.
- Datos dañados de la versión actual: rescatar con `migrate()` los elementos válidos, copiar el original a `yuyito.broken` y reescribir el guardado ya sano (aviso “recuperamos lo que se pudo”); si no se rescata nada, copiar y reiniciar. Versión más nueva: avisar y bloquear escrituras sin tocar el original. localStorage bloqueado o lleno: avisar y seguir en memoria.
- Lectura desde la nube (v0.2): al iniciar con sesión, si el dispositivo no tiene progreso local, se lee `user_state`, se valida con `isPersistedState()`, se migra con `migrate()` y se aplica conservando el tema y la racha locales (`display`, `streakIntroShownOn`); después se llama a `reconcile(now)`. Si el documento remoto no valida no se escribe nada y se sigue con lo local; si `schema_version` remota es mayor que la del cliente, se bloquean escrituras y se avisa con botón Recargar.
- Primera subida y adopción (F2, v0.2): cuando el dispositivo y la nube tienen datos distintos se pregunta siempre (Fusionar recomendada con la misma cuenta, Usar los de la nube, Subir los de este dispositivo; si el dispositivo pertenece a otra cuenta se recomienda usar la nube o empezar de cero). Antes de cualquier escritura se guarda una copia local `yuyito.pre-cloud-<fecha ISO>` (mientras exista se puede «Volver atrás» o «Descartar copia»); la copia local no se toca hasta confirmar. La subida es solo por RPC `save_user_state` con control de revisión (`revision`), respaldo remoto previo en `user_state_backup` y tope de 4 MB; un conflicto vuelve a ofrecer opciones con la versión nueva. El dueño del guardado local se anota en `yuyito.cloud-owner` (fuera de `PersistedV10`) y no se borra al cerrar sesión; al entrar con otra cuenta se vuelve a preguntar. La fusión de esta función es provisional por unión; la fusión por entidad con marcas de tiempo y lápidas llega en F5.

### Isometría

- Celda 60×30; grilla máxima 8×8; escena lógica 480×400 (240 de grilla + 128 de margen superior + 32 de tierra). La escala base es la misma para todos los tamaños de bosque: un 8×8 llena la escena y un 4×4 se ve proporcionalmente más chico; la isla se centra verticalmente según su tamaño. La escala base se elige entera según el contenedor (0.5× solo si es más chico que la escena; luego 1×, 2×…). El zoom usa solo escalas pixel-perfect: múltiplos enteros de la escala de origen (0.5× solo como ajuste mínimo), sin medios pasos ni niveles intermedios fraccionarios. El zoom no baja de 1:1 salvo cuando la base ya es menor; el máximo es 2× y se extiende a 4× cuando la base es 1× para no dejar solo dos niveles.
- `x = origenX + (col - row) * 30`
- `y = origenY + (col + row) * 15`
- Orden de dibujo: `col + row` ascendente, desempate por `col`.
- Sprites anclados en la base del tronco; cada especie usa su atlas y sus frames recortados, todos a tamaño nativo. El pino mide 122×92; el abedul vivo y el marchito miden 187×130 cada uno; el roble mide 314×142 y su marchito 278×144; el ceibo mide 389×148 (vivo) y su marchito 350×143, con el adulto en 107×144 y el brote en 7×11. Todos los frames incluyen la sombra pixelada semitransparente, así que el marco llega un poco más abajo que el arte y el anclaje marca la base del tronco; en horizontal apunta al centro de la sombra para que el árbol quede centrado en su celda.
- Aire lateral del canvas (`SCENE_SIDE_AIR`): el canvas del jardín mide 544×400 —la escena de 480×400 centrada, más 30 px de aire por lado y 2 px para la textura del suelo—. La celda de la punta del rombo está a 30 px del borde y el frame adulto del ceibo mide 107×148, así que su copa sobresalía 25 px y se cortaba en las puntas izquierda y derecha. El rombo sigue ocupando la escena de 480×400 y el puntero se mapea con `scenePointFromCanvas`.
- `imageSmoothingEnabled = false` y `image-rendering: pixelated`.
- Luz del bosque (`src/render/sunlight.ts`): tinte uniforme negro por sprite según la profundidad en el rombo. El árbol más de adelante (abajo) queda sin tinte y la oscuridad aumenta linealmente hasta el más de atrás (arriba). El tinte se aplica con `source-atop` sobre un buffer del sprite, así solo afecta al árbol/sombra del sprite y no al pasto. Los bosques chicos se anclan abajo, de modo que el borde delantero recibe siempre la misma luz.
- Sombras proyectadas (prueba, `src/render/shadows.ts`): cada árbol proyecta su propia silueta negra al 70 % en diagonal 295° (atrás-derecha, cerca de las 2) y deformada (largo 0.9, ancho 0.95). La silueta se saca del frame del atlas con umbral de alfa 128, así no copia la sombra horneada; se recorta al rombo del pasto para que no quede flotando fuera del tileset. Las sombras de suelo se dibujan antes que todos los árboles, de modo que el follaje las tapa y ningún árbol queda oscurecido por la sombra de un vecino. El interruptor temporal es `TREE_SHADOWS_ENABLED` y el panel dev tiene «Sombras: on/off».
- Orientación de los árboles (`src/render/orientation.ts`): la mitad de los árboles se dibuja espejada para que no todos se parezcan. La decisión sale de un hash del id (creado al plantar) y no se guarda en el estado, así es estable entre renders, recargas y sesiones. Se hace con `drawAtlasFrame(flipX)` y el rectángulo de doble clic (`atlasFrameBounds`) espeja sobre el ancla del tronco, así el tronco sigue en la base y la selección sigue exacta.
- Redibujar al cambiar etapa, árboles o tamaño/zoom; no en cada tick del timer.

### Interfaz

- Español para la UI; inglés para identificadores, archivos y tipos.
- Tema centralizado: `src/styles/theme.css` es la fuente de verdad; `src/index.css` lo registra en Tailwind y define las clases de componentes. No usar hex, tamaños de fuente ni sombras sueltas en los `.tsx`.
- Tarjetas con `.card` (y `--compact`/`--roomy`); botones con `.btn` y variantes; textos con `.type-*` o `.eyebrow`. Ver `theming.md`.
- La creación de bosque es un diálogo aparte, no la pantalla de cambio de bosque. Se abre desde la vista Bosques (o desde Iniciar cuando todavía no hay bosque) y sigue la misma organización que el diálogo de nueva sesión: card ancha (64rem) de dos columnas con scroll propio: a la izquierda las secciones apiladas —**Datos del bosque** (nombre y descripción con contador), **Tamaño** (selector 4×4–8×8, bloqueado al editar) y **Metas** (card de switches para fecha de finalización con calendario propio, meta global y meta semanal con campos −/+ de horas)—, y a la derecha la **Vista previa**. En pantallas angostas (≤899 px) la vista previa pasa arriba y el formulario abajo. Reutiliza `.session-section`, `.session-settings`, `.session-switch-control`, `.num-field` y `.select--block`. La vista previa usa el atlas real con árboles de ejemplo de distintas especies y etapas al crear, o los árboles reales al editar. El selector de fecha es propio, no el calendario nativo del navegador.
- La vista previa del diálogo (`ForestPreviewCanvas`) no reescala el bosque: recorta la escena completa con margen (`src/render/previewFrame.ts`) y dibuja el recorte al tamaño nativo, ajustando el encuadre a la copa más alta para no cortar nada. El tamaño del bosque determina el ancho del recorte (8×8 llena la escena) y las copas se distribuyen sin solaparse por bandas de profundidad.
- La cabecera muestra el nombre del bosque activo y, si tiene fecha, un chip con “Faltan N días” / “Último día” / “Terminó…”. No se muestra nada si ambos ajustes están ocultos.
- El switch de vistas tiene tres opciones: **Bosque**, **Estadísticas** y **Bosques**. La vista Bosques lista los bosques con su tamaño y estado; elegir uno lo vuelve activo y lleva a la vista Bosque. Desde ahí también se crea un nuevo bosque y se abre el historial de cada uno.
- **Estadísticas** combina el alcance *Este bosque / Todos* (el toggle aparece con más de un bosque) con cuatro indicadores: hoy, total, racha actual y promedio por día estudiado en los últimos 30 días. Los gráficos son propios: mapa de calor de las últimas 53 semanas con una celda por día, barras de los días de la semana o del mes con flechas para navegar, y dos anillos: completados vs. abandonados y reparto de minutos por bosque. Con alcance global se suma el bosque favorito y un ranking de bosques. Cuando el bosque activo tiene meta global o semanal aparece la card **Metas** con una rueda por meta activa (`weekFocusMinutes` y `goalProgress` en `src/logic/stats.ts`): porcentaje en el centro, enfoque acumulado sobre la meta y cuánto falta o “Meta cumplida”. La meta semanal suma solo la semana en curso (lunes a domingo) y se reinicia cada lunes; la global suma todo el bosque. Solo los pomodoros completados suman minutos a las estadísticas; los abandonos no. La racha diaria es la excepción y se explica abajo. Los tokens de los gráficos son `--chart-*` y las clases, `.stats-*`.
- La **racha diaria** se deriva de las sesiones, sin contador duplicado: `src/logic/streak.ts` reutiliza `streakDays` y `studyStreak` y cuenta todos los bosques. Un día cuenta si suma al menos 25 min de enfoque real (el costo del pino), haya un árbol completo o no: los minutos de un árbol marchito también suman, así que abandonar un ceibo casi terminado mantiene la racha igual que un pino completo. El chip (hoja + número) vive en la esquina superior derecha, a la altura del encabezado y pegado al borde derecho, siempre visible (con 0 se ve apagado, `--empty`), y alterna abrir y cerrar la card; abierta desde la hoja queda fija hasta que el usuario la cierre. La card del nuevo día aparece sola una sola vez por día local y se cierra sola a los 8 s (se posterga mientras hay sesión en curso, descanso pendiente o un aviso, no se marca si no se mostró y no se cierra sola con la pestaña oculta), con la tira de 7 días con hoy al centro y un mensaje en voseo. El panel dev trae un simulador de días (`devDayOffset`, no persistido), «Reabrir card» y «Plantar hoy (prueba)» para probar la racha sin esperar. Clases `.streak-*`, animaciones `streak-chip-in` y `streak-leaf-drop`.
- El **Historial** no es una vista más: es una ventana flotante del bosque activo que se abre con el botón discreto de la tarjeta del timer y se apila a la izquierda, debajo de la tarjeta de sesión. Tiene filtros (Todas, Hoy, Esta semana, Series, Marchitas) y una lista con scroll propio. La card se corta antes del borde inferior de la pantalla (la columna no scrollea): lo que queda abajo se ve desplazando solo la lista, con una barra fina y delicada que aparece al acercar el puntero al borde derecho. Cada fila agrupa un pomodoro o una serie, con fecha y hora, minutos de enfoque, estado y cantidad de árboles. Al elegir una sesión con el timer libre, la pradera resalta todos sus árboles y atenúa el resto, y la tarjeta de detalle aparece en la misma columna izquierda. Con un pomodoro en curso también se puede elegir una sesión desde el historial: el detalle reemplaza la tarjeta del timer en la columna derecha, debajo del botón flotante del timer (que se queda en su lugar de siempre), y vuelve solo al cerrar el detalle. Si la sesión elegida es la que está en curso y la card «Sesión en curso» ya está visible, no se abre el detalle: solo se atenúa el resto de la pradera. La sesión en curso también aparece en el historial con su estado "En curso" y los minutos enfocados hasta ahora.
- **Iniciar** abre el diálogo de sesión cuando hay bosque: una card angosta (30rem) con nombre (si se deja vacía se usa “Sesión N” del día), descripción y objetivos sin textos explicativos —la descripción tiene alto fijo, sin tirador, y una scrollbar fina como la de los menús solo cuando el texto se pasa— y, en Objetivos, apretar Enter mientras se escribe un objetivo agrega otro y lo enfoca en vez de empezar la sesión. En Tiempos van un control segmentado de ritmos (25/5, 50/10, 90/20 y **Otro**): al elegir Otro aparecen los campos de enfoque y descanso editables con botones −/+ discretos. Debajo, una card de ajustes reúne los switches **Repetir en ciclos** (apagado = un solo bloque sin pausas) con su stepper de ciclos —visible solo con ciclos—, **Pausas largas** con cada cuántos ciclos va y cuántos minutos dura, y **Pausa estricta** (la tolerancia —en minutos, por defecto 0— aparece solo al activarla y decide cuánto se puede pausar antes de abandonar). El resumen muestra una rueda SVG con el total en el centro, la leyenda de minutos de enfoque y descanso, la duración en formato «H h M min» y una línea de tiempo proporcional con los minutos dentro de cada tramo. Los minutos sobrantes se explican en un tooltip junto a la barra de presupuesto, no en un párrafo. Si la pradera todavía no tiene bosque, primero abre el diálogo de creación y después el de sesión. Una serie pendiente se puede continuar desde el timer; empezar una nueva cierra la anterior, pero si queda una serie a medias el timer pide confirmación antes de abrir el diálogo: avisa que la anterior queda sin terminar (sin árbol marchito) y el historial la muestra como «Sin terminar». El nombre de la sesión se edita directamente desde la tarjeta de sesión activa o desde la del historial.
- Un árbol o una celda se pueden seleccionar con doble clic (también con el historial abierto): se abre la tarjeta de la sesión a la que pertenecen. Si los árboles se superponen, el historial sigue siendo la vía confiable.
- En desktop las tarjetas se anclan a 16 px de los bordes de la ventana con ancho fluido: el timer es la tarjeta principal (350–420 px) y siempre es más ancha que la de sesión (250–340 px, según el ancho de la ventana). Las dos columnas se anclan al alto visible de `main`, no al del canvas, así el historial y el detalle nunca se cortan contra el borde inferior de la pantalla.
- La card del temporizador se puede **ocultar** con un botón discreto junto al engranaje de ajustes. El estado oculto se guarda (`display.hideTimerCard`, persistencia v9) y persiste al recargar. Al colapsar queda un botón flotante que la vuelve a mostrar; durante una sesión en curso muestra la rueda del pomodoro en versión mínima (solo el arco completándose, sin números ni letras, en el tono del tipo de bloque) y se oculta también la card «Sesión en curso»; en reposo muestra un ícono de reloj. Al pasar el cursor o enfocarlo (tooltip tipo pill oscuro, como `.forest-countdown__tip`) dice el tiempo contando en vivo y los pomodoros de la serie (p.ej. `18:42 · 2/3`); sin serie, solo el tiempo. En reposo dice `Listo · N min de enfoque`, o `Sesión pendiente · n/m` si hay una serie sin terminar. En desktop el botón flota arriba a la derecha; en mobile, abajo a la derecha.
- En mobile (≤767 px) la card del temporizador se **auto-oculta** cuando se abre cualquier menú o diálogo flotante (historial, racha diaria, detalle de sesión, diálogo de nueva sesión, diálogo de crear/editar bosque, avisos y confirmaciones), nunca por la card «Sesión en curso». Al cerrar el menú la card vuelve sola solo si estaba abierta antes: si el usuario la había ocultado, sigue oculta. Los botones de zoom de la pradera no se ven en mobile (la rueda con el dedo sigue funcionando).
- Dos fuentes: Nunito (textos, títulos y timer) y Quicksand 600 (botones y controles). Se sirven desde `@fontsource`.
- Forma suave: esquinas de 12 a 16 px, bordes finos translúcidos, sombras muy tenues y sin degradados, salvo el anillo del temporizador. Nada de estética pixel en el DOM.
- La tarjeta de sesión solo aparece mientras corre un enfoque (también en pausa): nombre de la sesión (o el derivado si no tiene), día y hora de inicio, estado del árbol y bosque. En series muestra “Pomodoro N de M · Árbol X de Y”. La línea de etapas resume el crecimiento del árbol actual y el ícono es una miniatura del atlas de su etapa. Se puede minimizar sola, sin ocultar el temporizador, con el botón de su borde superior derecho; queda un botón flotante con ícono de planta y, al hover/foco, un tooltip con el árbol, la etapa y el título.
- Los objetivos de la sesión son checkboxes con tres estados que ciclan al tocarlos: neutral, completado (verde tachado) y no completado (rojo desaturado). Se muestran en la tarjeta de sesión en curso y en el detalle de la sesión terminada; al terminar el tiempo, los que siguen en neutral se quedan así para que el usuario los cierre después.
- Los datos extra de la sesión (sesión, comenzó, bosque en curso; bosque, comenzó, terminó, enfoque, pomodoros, estado y árbol en el historial) se pliegan detrás de “Más datos” y vuelven con “Ocultar datos”. Los objetivos y las etapas de crecimiento siempre se ven.
- La selección de una sesión en la pradera no cambia los datos ni el timer: los árboles de esa sesión se dibujan al final y a opacidad completa, sin marcas en la grilla, y el resto baja a 0.32. Funciona igual con un pomodoro en curso: al elegir otra sesión, el árbol en crecimiento también se atenúa; al elegir la sesión en curso, sus árboles (incluido el que crece) quedan resaltados. El doble clic se detecta manualmente (dos toques en menos de 340 ms y 14 px) porque el canvas cancela el evento nativo.
- Respetar `prefers-reduced-motion`.
- El anillo de foco solo aparece al navegar con teclado (Tab): `useKeyboardFocus` pone `is-keyboard` en `<html>` y cualquier `pointerdown` lo quita, así un clic o un shift+clic no dejan el borde verde.
- Durante una sesión: el selector de vistas se deshabilita y no se puede cambiar de ventana; timer, pausa y abandonar siguen a mano. Con **Pausa estricta** sin tolerancia el botón de pausa/reanudar no aparece durante el enfoque ni durante el descanso; con una tolerancia activada se puede pausar hasta ese tiempo y, si se supera, la sesión se abandona. El abandonar/marchitado sigue disponible cuando corresponde.
- La alarma suena con Web Audio y no depende del permiso de notificaciones. El permiso del navegador se pide al activar el switch de notificaciones en Ajustes y al iniciar o continuar una sesión; si falta o está bloqueado, la alarma igual suena y la app muestra un aviso bajo la cabecera para que se pueda habilitar. Cada notificación se crea sin `tag` y cierra la anterior: Windows trata un reemplazo con el mismo `tag` como una actualización silenciosa (queda en el centro de notificaciones pero no muestra el banner). El toast interno no se auto-descarta mientras la pestaña está en segundo plano.
- Zoom de la pradera: control de vista solo en memoria; se usa con tres botones flotantes (acercar, alejar y restablecer) o con la rueda del mouse; no toca timer, store ni persistencia. Todos los niveles son escalas enteras de origen y por lo tanto pixel-perfect estrictos; no hay niveles intermedios fraccionarios. Con una escala base de 2× o más el rango es 0.5×–2× y los niveles son 50, 100, 150 y 200 %. En pantallas con base 1× (por ejemplo, 1366×768) el rango se extiende hasta 4× para que haya cuatro niveles: 100, 200, 300 y 400 %. La rueda avanza un nivel entero por giro y acumula los deltas chicos de un trackpad. Si la escala base ya entra a 1:1, el mínimo es 1×. No hay slider ni porcentaje visible.

- Arrastre de la pradera: con un clic izquierdo normal se puede mover el mapa desde cualquier zona libre de la página; no cambia el cursor. En desktop el área de arrastre es el alto visible de `main` (la caja del jardín lo llena y el ancho se limita a 1024 px), así que el diorama queda centrado en lo que se ve; en mobile se mantiene la caja 6:5 del flujo. El límite se mide simétricamente desde el centro de la isla y es un porcentaje del trayecto máximo —media pantalla más media isla ya escalada—: `PAN_TRAVEL_RATIO` = 0.8, con al menos 48 px de la isla asomando siempre. Al ser proporcional, una ventana chica recorre menos píxeles que una grande y el zoom agranda el recorrido junto con la isla, manteniendo la misma sensación; en un desktop típico (1440×900), a 100 % y 8×8, el recorrido pasa de unos 150/170 px a unos 790/560 px. La posición se guarda como fracción del límite para que al cambiar de tamaño o de zoom se mantenga proporcional y no salte. El botón de retícula vuelve a la vista inicial y recentra la pradera. El arrastre no cambia el zoom, el timer ni el store.
- El suelo usa el sheet del tamaño de bosque elegido (`tileset4x4.png` … `tileset8x8.png`; todos miden 487×270 con el rombo y la isla anclados abajo-centro, así que se dibujan enteros y la escena sigue siendo 480×400 en cualquier tamaño) y los árboles usan sus atlas; los placeholders de `drawGarden.ts` quedan solo como fallback.
- El árbol que crece se dibuja **una sola vez**: `drawGarden` busca su entrada en `trees` por `treeId` (no por `sessionId`, porque un árbol que acumula varios bloques conserva el de su primer bloque) y le pisa `stage`, `cell` y `state` con la etapa viva de la proyección. El `stage` guardado en el store solo cambia al cerrar el bloque, así que nunca hay que dibujar la entrada del store y el preview activo a la vez: se verían dos frames superpuestos y el sprite quedaría congelado en la etapa vieja.
- Mobile no es parte de la v0.1, pero la app no debe romperse a 360 px.

### Sprites y atlas

- Los atlas definitivos no se retocan a mano ni se reescalan con interpolación suave: se generan desde la imagen de IA con `pixelperfect/pixelperfect_atlas.py`, que vive fuera del repo, en la raíz del workspace. La guía completa, parámetros y verificación están en `../pixelperfect/README.md`; leerla antes de generar o reemplazar un atlas.
- Requisitos: Python 3 con `pillow`, `numpy` y `scipy`.
- Entrada: una sola fila de sprites ordenados de brote a adulto, sin solaparse en x y separados por al menos una columna vacía. Fondo transparente o liso; si queda fondo atrapado entre ramas, `--bg-all`.
- Comando base desde la raíz del workspace:
  `python pixelperfect/pixelperfect_atlas.py <entrada> --ref focus-forest/public/sprites/pino_atlas.png --name <especie> --out pixelperfect/salida_<especie>`
  Sin referencia: `--heights 11,43,54,85`.
- `--ref` mide el arte con alfa > 128, no los `h` del JSON. Con el atlas del pino da `[11,43,54,85]`; pasar `13,46,58,89` agranda los árboles. Las etapas extra usan el factor de la última etapa fijada (`--scale` para forzarlo).
- No cambiar el filtro BOX, el alfa duro 0/255, la semilla 1 del k-means ni el redondeo: son la parte determinista. Nunca LANCZOS ni BICUBIC; las previews y la página escalan solo con NEAREST/`image-rendering: pixelated` y factores enteros. Las vistas previas se dibujan 1:1 a partir del recorte nativo (`src/render/previewFrame.ts`), sin reescalar ni ampliar el pixel art.
- El script no escribe JSON. Después de generar `atlas.png` hay que crear el `.json` con `x/y/w/h` y `anchor` (fórmulas y snippet en la guía). Sin JSON válido, `loadAtlas()` devuelve `null` y el render usa placeholders.
- Nombres: vivos `^pino_([1-5])_` / `^abedul_([1-5])_` / `^roble_([1-7])_` / `^ceibo_([1-7])_`, marchitos `^pino_muerto_([1-5])_` / `^abedul_muerto_([1-5])_` / `^roble_muerto_([1-7])_` / `^ceibo_muerto_([1-7])_`; cada atlas vivo o marchito se carga por separado y el loader exige al menos los 4 frames del pino. La especie se guarda en `Tree.kind`; las sesiones sin especie se leen como pino.
- Antes de dar por bueno un atlas: revisar `preview_x6.png`, comprobar alfa 0/255, base alineada y paleta común, y verlo en la app a tamaño nativo y en los zoom enteros.

### Código

- TypeScript strict; evitar `any`.
- Componentes chicos; lógica fuera de los componentes.
- Sin `console.log` de depuración.
- No agregar dependencias sin consultarlo.
- No implementar funciones fuera del alcance acordado (`scope-v0.1.md` y `scope-v2.md`).

### SEO

- La URL canónica es `https://yuyito-uy.vercel.app/`. Vive en cinco lugares que se cambian juntos si algún día hay dominio propio: `canonical`, `og:url`, `og:image`, `twitter:image` y el JSON-LD de `index.html`, más `public/robots.txt` y `public/sitemap.xml`. Después de cambiarla, volver a enviar el sitemap en Search Console.
- `index.html` es la única superficie que lee el buscador: la pradera es canvas, así que el `title`, la `description`, el JSON-LD `WebApplication` y el bloque `<noscript>` son todo el texto indexable. El `<noscript>` no se vacía: nombra la app y explica las cuatro especies y el guardado local.
- El `h1` real de la app es el del encabezado (`app-title`); no agregar títulos ocultos para posicionar.
- `public/og-image.png` (1200×630) es la vista previa al compartir. La ilustración es la pradera real que dibuja `drawGarden` a 2× —con sombras proyectadas y luz por profundidad—, no sprites armados a mano: `scripts/og-garden.html` la dibuja con un bosque de ejemplo y `scripts/og-render.png` guarda esa captura de 960×800. `python scripts/og-image.py` compone la imagen final con el favicon (brote de roble) a la izquierda del nombre, el eslogan debajo y el arte recortado al costado. Pasos completos en la cabecera del script; no se retoca a mano.
- `robots.txt` deja pasar todo y apunta al sitemap; el sitemap tiene una sola URL, la portada. No hay rutas propias: todo es estado en el navegador, así que no hay más páginas que indexar.

## Definición de terminado

- Criterios de `scope-v0.1.md` cumplidos.
- Tests de la lógica pura.
- `lint`, `test` y `build` verdes.
- Sin errores de consola.
- Si cambió un atlas: `.json` actualizado, 8 frames cargando (sin placeholders) y revisado en la app a tamaño nativo y en los zoom enteros.
- Documentación actualizada si cambió una decisión.
