# 🌱 Yuyito

**Un pomodoro que planta árboles.**

Cada bloque de enfoque se convierte en un árbol: nace cuando empezás, crece mientras trabajás y queda marchito si lo abandonás. Sin cuentas obligatorias y sin distracciones: tu bosque vive en tu navegador. La v0.2 suma una cuenta opcional con Google para tener los datos también en la nube y usarlos en otros dispositivos.

**Probalo en [yuyito-uy.vercel.app](https://yuyito-uy.vercel.app/).**

![React](https://img.shields.io/badge/React-19-61dafb?logo=react&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6?logo=typescript&logoColor=white)
![Vite](https://img.shields.io/badge/Vite-8-646cff?logo=vite&logoColor=white)
![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-4-06b6d4?logo=tailwindcss&logoColor=white)

## Qué es

Yuyito es una app de enfoque con pomodoro y descansos configurables. En lugar de mostrar solo un cronómetro, te deja ver el resultado de tu trabajo: una pradera isométrica que se llena de árboles a medida que completás tus sesiones.

Cada **bosque** representa un objetivo: una materia, un semestre, un examen. Adentro hay árboles de cuatro especies, y cada una cuesta una cantidad fija de minutos de enfoque:

| Especie | Minutos de enfoque | Etapas |
| --- | ---: | ---: |
| 🌲 Pino | 25 | 4 |
| 🌳 Abedul | 45 | 5 |
| 🌳 Roble | 60 | 7 |
| 🌺 Ceibo | 90 | 7 |

## Cómo funciona

1. **Elegís un bosque** y creás una sesión: cuánto querés enfocar, cuánto descansar, cuántos bloques y qué árboles querés plantar.
2. **La app reserva las celdas** de esos árboles en la pradera y planta el primero.
3. **Mientras el tiempo corre, el árbol crece** con los minutos reales de enfoque. Las pausas no cuentan.
4. **Al terminar el bloque**, el árbol queda adulto y arranca el descanso. Si abandonás, queda marchito.
5. **Si cerrás la pestaña**, al volver todo sigue donde lo dejaste: la app recalcula el tiempo con la hora real, no con un contador.

## Funcionalidades

**Enfoque**

- Pomodoro de 5 a 120 minutos (en pasos de 5) y descansos de 1 a 30.
- Modo con descansos o continuo, pausas largas cada cierta cantidad de ciclos y pausa estricta.
- Alarma con tres tonos y notificación del navegador cuando termina un bloque.
- Pausar, reanudar, abandonar y continuar una serie aunque recargues la página.

**Bosques**

- Varios bosques a la vez, de 4×4 a 8×8 celdas, con descripción opcional.
- Fecha límite con contador de días y meta de horas de enfoque.
- Nombre y contador que se pueden ocultar.

**Árboles**

- Cuatro especies con etapas de crecimiento propias y una versión marchita para cada una.
- Un árbol completado queda adulto; uno abandonado queda marchito en la etapa que alcanzó.
- Orientación espejada por árbol y luz según la profundidad, para que la pradera no se vea repetida.

**Sesiones e historial**

- Título, descripción y objetivos con tres estados: pendiente, logrado y no logrado.
- Series de hasta 8 bloques, que se pueden retomar o cerrar antes de terminar.
- Historial por bosque con filtros (todas, hoy, esta semana, series, marchitas), detalle de cada sesión y resaltado de sus árboles en la pradera.

**Estadísticas**

- Enfoque de hoy, total acumulado, racha actual y promedio de los últimos 30 días.
- Mapa de calor de las últimas 53 semanas, barras por semana o por mes y dos anillos: completados contra abandonados y reparto de minutos por bosque.
- Vista por bosque o global, con bosque favorito y ranking.
- Racha diaria: un día cuenta cuando suma al menos 25 minutos reales de enfoque, aunque el árbol haya quedado marchito.

**Pradera**

- Zoom pixel-perfect de 0.5× a 2× y arrastre acotado para recorrer el bosque.
- Doble clic en un árbol o una celda para ver la sesión a la que pertenece.
- Tarjeta del temporizador que se puede ocultar y queda como botón flotante.

**Cuenta opcional (v0.2)**

- **Entrar con Google** desde Ajustes → Cuenta para sincronizar el progreso entre dispositivos; sin cuenta, la app funciona igual y todo queda en el navegador.
- Estado de subida, última subida confirmada y nombre del dispositivo editable en Ajustes → Cuenta.
- Borrar la cuenta y todos los datos en la nube desde Ajustes → Cuenta (no borra la cuenta de Google ni el progreso local de este dispositivo).
- [Privacidad y datos](https://yuyito-uy.vercel.app/privacidad.html): qué se guarda, dónde, para qué y cómo exportarlo o borrarlo.
- [Condiciones del servicio](https://yuyito-uy.vercel.app/terminos.html): cómo usar Yuyito, cuenta opcional, datos, disponibilidad y cierre de cuenta.

## Modos de uso

| | Modo local (por defecto) | Modo cuenta (opcional) |
| --- | --- | --- |
| Cómo se activa | No hace falta configurar nada | Botón **Entrar con Google** en Ajustes → Cuenta, con Supabase configurado |
| Dónde viven los datos | `localStorage` de este navegador (`yuyito`, `yuyito.device`, `yuyito.sync`) | En este navegador **y** en Supabase (`user_state`, `user_state_backup` y `devices`; solo el usuario puede acceder a sus filas) |
| Uso sin red | La app sigue funcionando; los cambios se guardan localmente | Los cambios se guardan localmente y se suben al reconectar |
| Cerrar sesión | No aplica | El progreso local queda en este dispositivo; la copia en la nube no se borra |
| Borrar todo | Borrar los datos del sitio en el navegador | Papelera en Ajustes → Cuenta: borra la cuenta de Supabase y sus datos en la nube; después, borrar los datos del sitio si también se quiere el progreso local |

No hay analítica, publicidad ni rastreadores. El detalle de qué se guarda y cómo exportarlo hoy (copiar `yuyito` desde DevTools) está en [`public/privacidad.html`](./public/privacidad.html); las reglas de uso están en [`public/terminos.html`](./public/terminos.html).

## 🚀 Empezar

Requisitos: Node.js LTS (probado con Node 24) y npm.

```bash
npm install
npm run dev
```

En Windows, si PowerShell bloquea `npm.ps1`, usá `npm.cmd` (`npm.cmd install`, `npm.cmd run dev`).

| Comando | Qué hace |
| --- | --- |
| `npm run dev` | Servidor de desarrollo con recarga en caliente |
| `npm run build` | Chequeo de tipos y build de producción |
| `npm run preview` | Sirve el build localmente |
| `npm run lint` | oxlint |
| `npm test` | Vitest |
| `npm run test:watch` | Vitest en modo watch |
| `npm run format` | Prettier |

El build es estático: se publica en Vercel con el preset de Vite (build `npm run build`, salida `dist`). Sin variables de entorno la app funciona en modo local igual que la v0.1; para habilitar la cuenta en la nube (v0.2) se configuran `VITE_SUPABASE_URL` y `VITE_SUPABASE_ANON_KEY`, se aplican las migraciones SQL y se despliega la Edge Function `delete-account` (`npx supabase functions deploy delete-account`), todo paso a paso en [`docs/cloud-setup.md`](./docs/cloud-setup.md). La clave de servicio de Supabase vive solo en los secretos de esa función, nunca en Vercel, en `.env.local` ni en el repo.

## 🛠️ Stack y arquitectura

- **React 19 + TypeScript 7 (strict)** sobre **Vite 8**.
- **Tailwind CSS v4** en modo CSS-first: los tokens viven en `src/styles/theme.css`.
- **Zustand** con `persist` para el estado y el guardado local versionado.
- **Supabase** (Postgres + Auth con Google) solo en la v0.2 y de forma opcional; la app sigue funcionando sin cuenta ni red.
- **Canvas 2D** para la pradera, sin librería de juegos.
- **Vitest** para la lógica pura, **oxlint** y **Prettier** para el código.

La regla que ordena el proyecto es simple: la lógica no sabe dibujar y el dibujo no sabe calcular. `config` no importa nada; `logic` importa `config`; `state` importa `logic`; `render` y `components` consumen todo lo anterior. Por eso el timer, el crecimiento y las estadísticas se prueban sin navegador.

## Estructura

```
docs/          plan, contexto, alcance, tema, recuperación y roadmap v0.2
public/        sprites, tilesets, favicon, og-image, robots, sitemap, privacidad.html y terminos.html
supabase/      migraciones SQL y Edge Function delete-account (v0.2)
src/
  config/      grilla, duraciones, especies, umbrales y límites
  state/       tipos, store, persistencia y migraciones
    cloud/     cliente de Supabase, sesión, sincronización, borrado de cuenta y metadata de fusión (v0.2)
  logic/       timer, crecimiento, sesiones, estadísticas, racha y dibujo lógico
  render/      isometría, atlas, luz, orientación y dibujo del canvas
  styles/      tokens del tema visual
  hooks/       enlaces entre React y la lógica
  components/  interfaz
  tests/       pruebas de la lógica
```

## 📚 Documentación

| Documento | Para qué sirve |
| --- | --- |
| [`docs/plan.md`](./docs/plan.md) | Plan de producto, decisiones y guía de estilo. |
| [`docs/scope-v0.1.md`](./docs/scope-v0.1.md) | Alcance y criterios de aceptación de la primera versión. |
| [`docs/scope-v2.md`](./docs/scope-v2.md) | Alcance de la segunda versión. |
| [`docs/theming.md`](./docs/theming.md) | Paleta, tipografías, tarjetas y botones. |
| [`docs/context.md`](./docs/context.md) | Reglas para trabajar en el repositorio. |
| [`docs/roadmap-v0.2.md`](./docs/roadmap-v0.2.md) | Alcance, decisiones y orden de implementación de la v0.2. |
| [`docs/cloud-setup.md`](./docs/cloud-setup.md) | Pasos manuales para Supabase, Google Cloud, Vercel y la Edge Function de borrado de cuenta. |
| [`docs/recovery.md`](./docs/recovery.md) | Cómo recuperar un guardado dañado. |
| [`public/privacidad.html`](./public/privacidad.html) | Texto de privacidad y datos que se publica en `/privacidad.html`. |
| [`public/terminos.html`](./public/terminos.html) | Condiciones del servicio que se publican en `/terminos.html`. |
| [`LICENSES.md`](./LICENSES.md) | Licencias de fuentes y arte. |
| [`public/sprites/README.md`](./public/sprites/README.md) | Formato de los atlas de sprites. |

## Hoja de ruta

- **v0.2.0** — cuenta opcional con Google, datos en la nube, pomodoro único entre dispositivos y fusión sin perder progreso ([`docs/roadmap-v0.2.md`](./docs/roadmap-v0.2.md)).
- **v0.2.1** — bosques compartidos con edición entre varias personas y comparación opt-in.
- **Ideas sin concretar** — economía, semillas, calendario de planificación, álbum y PWA quedaron como ideas en [`docs/scope-v2.md`](./docs/scope-v2.md).

La versión para celular está planificada para más adelante; hoy la app está pensada para escritorio y no se rompe en pantallas de 360 px.

## Desarrollo

Antes de cada commit, los tres comandos tienen que estar en verde:

```bash
npm run lint
npm test
npm run build
```

Las reglas de tiempo, crecimiento, datos e interfaz están en [`docs/context.md`](./docs/context.md); leelas antes de tocar el código.

## 📄 Licencia

**Propietaria.** Todos los derechos reservados; ver [`LICENSE`](./LICENSE). El código fuente, el arte y la documentación son propiedad de su autor.

Las fuentes y los recursos de terceros conservan sus licencias originales: ver [`LICENSES.md`](./LICENSES.md).
