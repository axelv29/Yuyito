# Roadmap v0.2.0 — Yuyito en la nube

> **Estado:** propuesta de alcance. Nada de este documento está implementado todavía.
>
> **Objetivo de la v0.2.0:** cuenta opcional con Google, datos de cada usuario guardados en la nube, la misma información en cualquier dispositivo y **un solo pomodoro corriendo a la vez** aunque la cuenta esté abierta en dos lados.
>
> **Para la v0.2.1:** bosques compartidos y comparación con otras personas (§15).
>
> Este documento no tiene fechas a propósito. Se trabaja por funciones, cuando haya tiempo y tokens; cada función se cierra cuando cumple sus criterios de aceptación, no cuando pasa un plazo.

## 1. Cómo se lee

- **F1–F9** son las funciones de la v0.2.0. Cada una trae objetivo, qué toca, criterios de aceptación y casos borde.
- La etiqueta **MVP** marca lo mínimo para que la v0.2.0 sea usable y no pierda datos. **Después** marca mejoras que pueden esperar sin romper nada.
- Las decisiones ya tomadas están en §4; las seis preguntas que estaban abiertas se resolvieron el 2026-12-16 y su detalle quedó en §17.
- El orden sugerido está en §10; las dependencias mandan más que el número de la función.
- Las reglas para la IA que implemente (objetivos, herramientas, qué no hacer, cuándo parar y plantilla de pedido) están en §18.

## 2. Punto de partida (lo que ya existe y sirve)

La app está bien preparada para esto, y conviene aprovecharlo en vez de reescribir:

- **Un solo documento de estado.** `PersistedV10` es la única forma guardada (`src/state/types.ts`), con `STORAGE_KEY = 'yuyito'`, `PERSIST_VERSION = 10` y el `persist` de Zustand con `partialize` (`src/state/store.ts`).
- **Validación y migración del lado del cliente.** `isPersistedState()`, `migrate()` y `recoverState()` en `src/state/persist.ts` ya saben leer cualquier versión y descartar lo inválido. El servidor puede guardar el documento tal cual, sin duplicar el modelo.
- **Guardado defensivo.** `createSafeStorage()` ya cubre datos dañados, versión futura (bloquea escrituras) y almacenamiento lleno o bloqueado, con avisos vía `src/state/storageStatus.ts` y `StorageNotice.tsx`. El aviso de sincronización puede seguir ese mismo patrón.
- **Reconciliación al rehidratar.** `reconcile(now)` (`src/state/store.ts`) completa un enfoque vencido o cierra un descanso vencido. **Bajar datos de la nube tiene que pasar por el mismo camino**, o un dispositivo que estuvo cerrado se queda con un `active` ya vencido.
- **Casi todo el modelo es monótono.** Los árboles pasan de `growing` a `mature`/`withered` y no vuelven; los planes solo suman `completedPomodoros` y `focusElapsedMin`; las sesiones se agregan y casi no se editan. Eso permite fusionar por reglas en vez de depender de relojes.
- **El registro de un bloque ya es idempotente:** `FocusRecord.id = active.id` en todos los caminos de cierre (`store.ts`, completar y abandonar). Dos dispositivos que cierran el mismo bloque generan el mismo id y la unión no duplica.
- **Lo que hoy no es idempotente:** los árboles se crean con `makeId()` aleatorio (`treeFromProjection`). Dos cierres simultáneos del mismo bloque sí podrían duplicar el árbol. Se resuelve en F5.

## 3. Principios

1. **Sin cuenta, la app funciona igual.** localStorage sigue siendo la fuente de verdad inmediata; la nube es un espejo reconciliable. Nada de bloquear la pradera esperando red.
2. **Nunca perder datos por una decisión automática.** Toda escritura que reemplace datos existentes deja una copia y pide confirmación.
3. **El servidor no inventa.** Valida tamaño, versión de esquema y permisos; el contenido lo valida el cliente con el mismo código que ya usa.
4. **Una sesión de enfoque tiene un dueño.** El reloj corre en un solo dispositivo; el resto mira o pide el control.
5. **Los errores se ven.** Estado de sincronización visible, sin `console.log` de depuración y sin fallar en silencio.

## 4. Decisiones tomadas

| Tema | Decisión | Por qué |
| --- | --- | --- |
| Backend | **Supabase** (Postgres + RLS + Auth) | Google OAuth incluido, sin servidor propio, RLS por fila y SQL disponible para compartir y comparar en v0.2.1 |
| Login | **Solo Google OAuth** en la v0.2.0; la app sigue usable sin cuenta | Es lo que se pidió, evita manejar contraseñas y no depende de correos; el enlace mágico queda para después |
| Transporte | Una fila por usuario con el documento `jsonb` completo | El modelo ya está versionado y validado en el cliente; normalizar ahora suma trabajo sin beneficio |
| Fusión | **Por entidad** (`id`) con reglas por colección (§8); documento completo solo como transporte | Con "gana el último documento" se pierden árboles al usar PC y celular el mismo día |
| Pomodoro | Un dispositivo **dueño** con latido; aviso y decisión del usuario al abrir en otro (§9) | Evita dos pomodoros superpuestos y dobles cierres |
| Metadatos de sync | En un **sidecar** local (`yuyito.sync`) y en columnas de la fila, **no** dentro de `PersistedV10` | No obliga a subir la versión del guardado ni ensucia el modelo del juego |
| Versión de esquema | El servidor **rechaza** una subida con `schema_version` menor a la guardada | Una pestaña vieja no puede pisar datos de una versión nueva |
| Ajustes | `settings` se sincroniza; `display` y `streakIntroShownOn` quedan locales | Tema, tarjetas ocultas y la card de racha son de cada pantalla |
| Identidad del dispositivo | `deviceId` en `localStorage` (`yuyito.device`) con nombre automático (navegador + sistema) y **editable** | Es lo que permite decir "hay un pomodoro corriendo en «Notebook»" sin obligar a escribir un nombre al entrar |
| Primera conexión con datos en ambos lados | **Siempre se pregunta**: Fusionar (recomendada), Usar los de la nube o Subir los de este dispositivo | El usuario ve qué hay en cada lado; nunca se mezcla ni se pisa en silencio |
| Cierre de sesión y perfil local | Mientras hay sesión, el bosque local del navegador se guarda en `yuyito.local`. Al cerrar sesión desde Ajustes se pregunta si volver a los datos anteriores (recomendado) o conservar los datos actuales como bosque local; si se elige Fusionar al entrar, el perfil local pasa a ser el fusionado | Cerrar sesión devuelve el navegador a su propio bosque en vez de dejar el de la última cuenta, y el usuario decide si prefiere quedarse con el de la cuenta |
| Pomodoro vencido sin dueño | Se **completa igual** que hoy al recargar (`reconcile`) | Coherente con el comportamiento local actual; sin pantallas nuevas |
| Lápidas (borrados) | Se conservan **90 días** y después se purgan | Cubre un trimestre sin abrir la app sin inflar el documento |
| v0.2.1 Social | **Edición compartida** de bosques desde el inicio (§15), no solo lectura | Es lo que se quiere de verdad; obliga a diseñar permisos y escritura entre personas desde el principio |

## 5. Qué se sincroniza y qué no

| Dato | Nube | Local | Nota |
| --- | --- | --- | --- |
| `forests`, `trees`, `sessions`, `plans` | Sí | Caché | El contenido real |
| `activeForestId` | Sí | Caché | Cambiar de bosque se ve en el otro dispositivo |
| `active` | Sí | Caché | Con dueño y latido (§9) |
| `activePlanId` | Sí | Caché | Serie en curso |
| `settings` | Sí | Caché | Ritmo, alarma y auto-inicios son del usuario |
| `display` | No | Sí | Tema, tarjetas ocultas, contador |
| `streakIntroShownOn` | No | Sí | "Ya se mostró hoy" es de cada pantalla |
| `deviceId`, `deviceLabel` | En `devices` | Sí | Identidad del dispositivo |
| Cola de subida pendiente | No | Sí | `yuyito.pending` (con metadata de la cuenta en `sync` si se cerró sesión) |
| Metadatos de fusión (marcas de tiempo, lápidas) | Sí | Sí | `yuyito.sync` + columnas |
| Perfil local del navegador | No | Sí | `yuyito.local` mientras hay sesión; al cerrar sesión se elige volver a él o conservar los datos actuales |

## 6. Modelo en la nube

Esquema mínimo, sin tablas por entidad:

```sql
create table public.user_state (
  user_id uuid primary key references auth.users (id) on delete cascade,
  state jsonb not null,            -- el PersistedV10 tal cual lo escribe partialize
  schema_version int not null,     -- PERSIST_VERSION del cliente que escribió
  revision bigint not null default 1,
  updated_at timestamptz not null default now(),
  updated_by_device text,
  -- contrato del pomodoro (§9)
  active_owner text,
  active_heartbeat_at timestamptz,
  -- metadatos de fusión (§8)
  entity_meta jsonb not null default '{}'::jsonb,
  tombstones jsonb not null default '{}'::jsonb
);

create table public.devices (
  user_id uuid not null references auth.users (id) on delete cascade,
  device_id text not null,
  label text,
  last_seen_at timestamptz not null default now(),
  primary key (user_id, device_id)
);
```

- **RLS** en las dos tablas: `user_id = auth.uid()` para `select`, `insert`, `update` y `delete`. Sin políticas de lectura pública en la v0.2.0.
- **Escritura con compare-and-swap.** El cliente manda la `revision` que leyó; la función RPC actualiza solo si coincide y devuelve la revisión nueva o un conflicto. Ante conflicto: bajar, fusionar (§8), reintentar. Sin esto, dos dispositivos se pisan aunque haya fusión.
- **Guardia de versión.** La misma función rechaza `schema_version` menor a `schema_version` guardada y devuelve el estado vigente para que el cliente avise "actualizá la página".
- **Límite de tamaño.** Rechazar documentos por encima de un tope (p. ej. 4 MB) con aviso claro; es el seguro contra un bug que infle el estado.
- **Respaldo.** Antes de reemplazar datos, guardar la versión anterior en una fila `user_state_backup` (o en `entity_meta`) para poder volver atrás durante la migración inicial.

## 7. Funciones

### F1 — Cuenta y sesión con Google · **MVP**

**Objetivo:** poder entrar y salir sin que la app deje de funcionar sin cuenta.

- Cliente de Supabase en `src/state/cloud/client.ts`, con `VITE_SUPABASE_URL` y `VITE_SUPABASE_ANON_KEY`.
- Card de cuenta en Ajustes: "Entrar con Google" (único método de ingreso en la v0.2.0), avatar y correo cuando hay sesión, "Cerrar sesión", "Borrar mi cuenta y mis datos".
- Sesión persistida por el SDK y refrescada sola; si el token vence sin red, la app sigue en modo local.
- **Sin cuenta:** todo igual que hoy, con un texto discreto ("Se guarda en este dispositivo") en Ajustes.

**Aceptación:** entrar con Google crea (o reusa) la fila del usuario; cerrar sesión no borra nada local; recargar mantiene la sesión; la app sin cuenta pasa `lint`, `test` y `build` como hoy.

**Borde:** Google bloqueado por el navegador o por una extensión; ventana de OAuth cerrada sin terminar; usuario que entra con otra cuenta de Google en el mismo navegador (F2 lo resuelve).

### F2 — Primera subida y adopción de los datos locales · **MVP**

**Objetivo:** que entrar no cueste progreso, ni el de este dispositivo ni el de la nube.

Al entrar, comparar lo local con lo remoto y ofrecer, con nombres claros:

| Situación | Qué pasa |
| --- | --- |
| No hay fila remota | "Subir mis datos de este dispositivo" (una opción, recomendada) |
| Hay fila remota y lo local está vacío o es un bosque recién creado | Bajar sin preguntar |
| Las dos partes tienen datos | Tres opciones: **Fusionar** (recomendada), **Usar los de la nube** y **Subir los de este dispositivo** |

- Antes de cualquier escritura, copiar el guardado local a `yuyito.pre-cloud-<fecha>` y mostrar "podés volver atrás" hasta que se descarte.
- Al reemplazar datos de la nube, guardar el respaldo remoto (§6) antes de pisarlo.
- Cuando hay datos en los dos lados **siempre se pregunta**; Fusionar es la opción recomendada y preseleccionada, nunca la única. Solo se baja sin preguntar si lo local está vacío o es un bosque recién creado.
- Cerrar sesión y entrar con **otra** cuenta vuelve a preguntar, porque el guardado local es de la cuenta anterior.

**Aceptación:** los tres caminos se pueden recorrer sin perder el bosque; el respaldo local existe antes de la primera subida; elegir "usar los de la nube" deja la copia local intacta hasta confirmar.

**Borde:** subida interrumpida a mitad; dos pestañas entrando a la vez; cuenta nueva sobre un navegador con datos de otra persona.

### F3 — Leer los datos en otro dispositivo · **MVP**

**Objetivo:** abrir en el celular y ver el mismo bosque.

- Al iniciar con sesión: leer la fila, validar con `isPersistedState()`, migrar con `migrate()` y pasar por `reconcile(now)` antes de mostrar la pradera.
- Si la validación falla: **no escribir nada**, usar el guardado local y avisar ("no pudimos leer tus datos de la nube").
- Si `schema_version` remota es mayor que la del cliente: bloquear escrituras, avisar y ofrecer recargar (mismo criterio que ya usa `createSafeStorage` con versión futura).
- Reconciliar después de cada bajada, no solo al rehidratar: un `active` vencido que llega de la nube se cierra igual que uno local.

**Aceptación:** un dispositivo nuevo con la misma cuenta muestra bosques, árboles, historial y estadísticas idénticos; un enfoque vencido que llega de la nube se completa en vez de quedar colgado.

**Borde:** documento remoto enorme; documento remoto con un elemento inválido (se rescata lo válido, igual que hoy); reloj del dispositivo adelantado o atrasado.

### F4 — Subir cambios y funcionar sin red · **MVP**

**Objetivo:** que guardar sea invisible y que no se pierda nada si se corta internet.

- Subida con debounce (p. ej. 1,5 s después del último cambio) para no escribir en cada `set` del store.
- Una sola escritura pendiente (el estado completo), no un registro de eventos: `yuyito.pending` guarda el último estado sin subir.
- Reintentos con espera creciente; al volver la conexión (`online`) se reintenta solo.
- Estado visible y discreto: `guardado`, `sincronizando`, `sin conexión`, `error`, `conflicto`.
- Nunca bloquear la interfaz esperando la red; el timer sigue con su reloj local.

**Aceptación:** con la pestaña cerrada después de un cambio y sin red, al volver a abrir se sube lo pendiente; el indicador dice la verdad en cada estado; apagar la red no rompe el timer.

**Borde:** cierre de pestaña durante una subida; dos pestañas del mismo dispositivo subiendo a la vez (ver F9); token vencido a mitad de subida.

### F5 — Fusión por entidad y conflictos · **MVP**

**Objetivo:** que usar PC y celular el mismo día no borre árboles.

La fusión es una función pura en `src/logic/merge.ts`, con tests en `src/tests/merge.test.ts`. Reglas por colección:

| Colección | Regla |
| --- | --- |
| `forests` | Unión por `id`. Campos editables (nombre, descripción, metas, fecha) resueltos por marca de tiempo; el borrado deja lápida en `tombstones.forests` |
| `trees` | Unión por `id`. `mature` o `withered` gana sobre `growing`; entre dos `growing`, gana el mayor `accumulatedFocusMin` y la etapa mayor. La celda no cambia |
| `sessions` | Unión por `id`, sin conflicto. `title`, `description` y `tasks` se resuelven por marca de tiempo |
| `plans` | Unión por `id`. Contadores monótonos al máximo (`completedPomodoros`, `focusElapsedMin`); `planting` se une por celda prefiriendo el `treeId` no nulo; `finishedAt` toma el primer valor no nulo; el texto se resuelve por marca de tiempo |
| `active` | **No se fusiona:** es un contrato de alquiler del dispositivo dueño (§9) |
| `settings` | Por campo, con marca de tiempo por campo |
| `display`, `streakIntroShownOn` | No viajan |

- Las marcas de tiempo viven en `entity_meta` (nube) y `yuyito.sync` (local), no dentro de `PersistedV10`.
- **Deduplicación de árboles:** derivar `Tree.id` de forma determinista al cerrar un bloque (p. ej. `active.id` + índice o celda) en lugar de `makeId()`, para que dos cierres simultáneos converjan en un árbol. Si no se quiere tocar la creación, deduplicar en la fusión por `(sessionId, cell)`.
- **Conflictos visibles:** si dos ediciones del mismo texto no se pueden ordenar (mismo milisegundo) o si se borra un bosque que la otra parte modificó, registrar el caso y mostrar un aviso con la versión que quedó, no resolver en silencio.
- Las lápidas se conservan **90 días** y después se purgan, para no arrastrarlas para siempre.

**Aceptación:** con dos dispositivos offline que plantan árboles distintos, al sincronizar aparecen los dos y ninguno se pierde; un árbol adulto en un lado y en crecimiento en el otro termina adulto; borrar un bosque en un lado no lo resucita al fusionar.

**Borde:** borrar un bosque en un dispositivo mientras el otro planta en él; editar el título de la misma sesión en los dos; dos árboles en la misma celda por un bug de colocación (la fusión debe dejar uno y avisar).

### F6 — Dueño del pomodoro y aviso de sesión en curso · **MVP**

**Objetivo:** un solo pomodoro a la vez, con decisión explícita del usuario.

- Al abrir con sesión activa en otro dispositivo:

  > **Ya hay un pomodoro corriendo en «Notebook»** · *Enfoque · quedan 12 min*
  > [Seguir acá] [Dejar que siga allá] — y, si el otro dejó de responder, [Tomar el control] / [Abandonarlo]

- Mientras el otro es dueño y está vivo: la app se puede usar para mirar bosque, historial y estadísticas, pero **no se puede iniciar otro enfoque**; el botón de iniciar muestra la misma card.
- El protocolo completo (latido, vencimiento del contrato, traspaso) está en §9.
- El dispositivo que pierde el control no abandona ni registra nada: muestra "el pomodoro siguió en «Celular»" y vuelve al estado libre.

**Aceptación:** nunca hay dos `active` válidos a la vez; iniciar en B con A corriendo pide decisión; elegir "seguir acá" traspasa el reloj sin perder minutos; abandonar en el dueño se refleja en el otro.

**Borde:** el dueño cierra la pestaña a mitad del enfoque (contrato vencido → se puede tomar o abandonar); el dueño está en pausa; los dos piden el control al mismo tiempo (compare-and-swap: uno gana, el otro recibe aviso).

### F7 — Panel de cuenta y sincronización · **MVP hecho (2026-12-17)**

**Objetivo:** que el usuario pueda entender y forzar lo que pasa con sus datos.

- **MVP:** estado de sincronización, última subida, dispositivo actual con su nombre (automático desde navegador + sistema, por ejemplo "Chrome en Windows", y editable con un lápiz), entrar/salir. El nombre se guarda en `yuyito.device` y como mucho en `public.devices`, no en el documento de estado.
- **Después:** exportar e importar JSON a mano, "forzar subida", "volver a bajar", lista de dispositivos con último acceso y botón para quitar uno.
- El export sirve además como red de seguridad antes de cada hito (§11).

### F8 — Textos, privacidad y SEO · **MVP hecho (2026-12-18)**

**Objetivo:** que la app no mienta sobre dónde están los datos.

- `context.md` §Qué es ("Todo se guarda en el navegador") pasa a "se guarda en el navegador; con cuenta, también en la nube".
- `index.html`: `description`, JSON-LD y `<noscript>` dejan de decir que todo es local; agregar que la cuenta es opcional.
- `public/privacidad.html` (estática, sin router): qué se guarda, dónde, para qué, cómo exportar y cómo borrar la cuenta. Enlazada desde el panel de cuenta.
- `public/terminos.html` (estática, sin router): condiciones del servicio para publicar la app en Google Auth Platform; enlazada desde el panel de cuenta, `privacidad.html`, `index.html`, `README.md` y `sitemap.xml`.
- `README.md` con el modo local y el modo cuenta.
- Borrar cuenta: Edge Function mínima que borra la fila y el usuario de Auth (el cliente no puede hacerlo con la clave anónima).

### F9 — Endurecimiento · **MVP**

**Objetivo:** cerrar los agujeros que aparecen recién cuando hay más de una pestaña y más de un dispositivo.

- **Dos pestañas del mismo dispositivo:** `BroadcastChannel('yuyito')` para que una sola suba y las demás se enteren; evita dos `reconcile` completando el mismo bloque.
- **Idempotencia de cierre:** probar explícitamente el doble cierre (dos pestañas, dos dispositivos) y verificar que queda un árbol y un registro.
- **RLS probada:** un usuario no puede leer ni escribir la fila de otro (test manual con dos cuentas y la consola del navegador).
- **Tamaño y límites:** tope de documento, aviso al acercarse, y qué hacer si se supera.
- **Reloj:** tolerar diferencias de hora entre dispositivos (nunca comparar marcas de tiempo de máquinas distintas para decidir un pomodoro; el reloj del pomodoro es el del dueño).
- **Sin red al iniciar:** la app abre con lo local y sincroniza después.

## 8. Reglas de fusión en una frase

Lo que solo avanza (árboles, contadores de un plan) se fusiona **por regla**; lo que el usuario escribe (nombres, descripciones, objetivos) se fusiona **por marca de tiempo**; lo que es un contrato (el pomodoro en curso) **no se fusiona**.

## 9. Protocolo del pomodoro y del dispositivo dueño

1. **Identidad.** `deviceId` (uuid) en `localStorage`, con nombre automático a partir del navegador y el sistema ("Chrome en Windows", "Safari en iPhone") y editable en el panel ("Notebook", "Celular").
2. **Latido.** Mientras corre un enfoque o un descanso, el dueño actualiza `active_heartbeat_at` cada 30 s si la pestaña está visible, y en cada subida de estado.
3. **Contrato.** El pomodoro es del dispositivo dueño mientras el latido sea fresco (< 3 min). Pasado ese tiempo, el contrato está vencido y cualquier dispositivo puede tomarlo o abandonarlo.
4. **Al abrir con un pomodoro ajeno vivo:** card de decisión (§F6). "Dejar que siga allá" deja la app en modo lectura de timer.
5. **Traspaso.** "Seguir acá" escribe `active_owner = deviceId` con compare-and-swap; el nuevo dueño retoma el reloj desde `endsAt` (el tiempo no se pierde). El anterior, en su próximo latido, ve que ya no es dueño y suelta el pomodoro sin abandonar ni registrar.
6. **Cierre.** Solo el dueño ejecuta `reconcile` sobre su `active`. Los demás reciben el estado ya cerrado al sincronizar.
7. **Dos pestañas del mismo dispositivo** comparten `deviceId`: se coordinan por `BroadcastChannel`, no compiten por el contrato.
8. **Pausa.** Pausar es del dueño; `pausedAt` viaja en `active`, así que el otro dispositivo muestra la pausa aunque no pueda tocarla.

**Alcance de esta parte:** la v0.2.0 resuelve **una cuenta en varios dispositivos**. Dos cuentas distintas no comparten estado y por eso no pueden pisarse; lo que las vincula —compartir un bosque, comparar rachas— es la v0.2.1 (§15).

## 10. Orden sugerido y dependencias

```
F1 ──> F3 ──> F2 ──> F4 ──> F6 ──> F5 ──> F7 ──> F8 ──> F9
```

- **F1** es la puerta de todo lo demás.
- **F3** (leer) antes que **F2** (adoptar): con la lectura andando se puede probar sin riesgo de pisar datos.
- **F2** hace una subida puntual y confirmada; **F4** recién después la vuelve continua.
- **F6** antes que **F5** si se va a usar en dos dispositivos en seguida; **F5** puede esperar si durante un tiempo se usa un solo dispositivo por vez (es el riesgo que se acepta al postergarlo).
- **F8** y **F9** cierran la versión; no se publica la v0.2.0 sin ellas.

## 11. Pruebas

**Unitarias (Vitest, `src/tests/`):**

- `merge.test.ts`: cada regla de §8, incluidos lápidas, empates y árboles duplicados por celda.
- `ownership.test.ts`: contrato fresco, vencido, traspaso, dos pedidos simultáneos, pausa.
- `sync.test.ts`: compare-and-swap con conflicto, guardia de `schema_version`, cola pendiente, reintentos.
- `persist.test.ts`: sigue pasando sin cuenta (no debe cambiar de comportamiento).

**Manual, con dos dispositivos o dos navegadores:**

| Escenario | Resultado esperado |
| --- | --- |
| A inicia enfoque; B abre la app | B muestra la card de decisión y no puede iniciar otro |
| B elige "seguir acá" | El reloj sigue en B; A suelta el pomodoro sin abandonar |
| A cierra la pestaña a mitad | Pasado el contrato, B puede tomarlo o abandonarlo |
| Los dos offline plantan árboles distintos | Al sincronizar aparecen los dos |
| Un árbol adulto en A y en crecimiento en B | Queda adulto |
| Borrar un bosque en A mientras B planta en él | No revive; el árbol huérfano se avisa |
| Entrar en un dispositivo nuevo con la cuenta | Mismo bosque, historial y estadísticas |
| Entrar en un navegador con datos locales y cuenta con datos | Se ofrece fusionar y queda respaldo local |
| Sin red al iniciar | Abre con lo local y sincroniza al volver |
| App vieja abierta con datos nuevos en la nube | Aviso de actualizar; no pisa |

**Antes de cada hito:** exportar el estado real a JSON (§F7) y usar una cuenta de prueba; la cuenta personal es la única con progreso real y no debe ser el campo de pruebas.

## 12. Requisitos externos

- **Google Cloud:** proyecto, pantalla de consentimiento OAuth (Externo, tu correo como usuario de prueba), cliente de tipo "Web" con orígenes JavaScript `http://localhost:5173` y `https://yuyito.app`, y redirect URI `https://<project-ref>.supabase.co/auth/v1/callback`.
- **Supabase:** proyecto, tablas y políticas de §6, RPC de escritura con compare-and-swap, Edge Function de borrado de cuenta. La base de F1/F2 ya vive en `supabase/migrations/0001_cloud_foundation.sql`.
- **Vercel:** variables `VITE_SUPABASE_URL` y `VITE_SUPABASE_ANON_KEY` (producción y preview), `.env.example` en el repo y `.env*` en `.gitignore`.
- **Guía paso a paso:** [`cloud-setup.md`](./cloud-setup.md) (Supabase, Google Cloud, `.env.local`, Vercel y pruebas de F1).
- **Costo:** el plan gratuito de Supabase alcanza de sobra para uso personal; anotar qué pasa si se supera (la app debe seguir funcionando en modo local).

## 13. Riesgos y mitigaciones

| Riesgo | Mitigación |
| --- | --- |
| Perder datos en la primera subida | Respaldo local y remoto antes de escribir; "fusionar" por defecto |
| Doble pomodoro o doble cierre | Dueño con latido + `FocusRecord.id = active.id` + árbol con id determinista |
| El documento crece sin límite | Tope de tamaño con aviso; a futuro, normalizar `sessions` en tabla |
| Pestaña vieja pisa datos nuevos | `schema_version` guardada en el servidor + aviso de recargar |
| Dependencia de Google | Decidido: solo Google en la v0.2.0; si Google falla o alguien no tiene cuenta, la app sigue en modo local. El enlace mágico queda anotado para después (§17) |
| El estado local y la nube divergen sin que se note | Indicador de sincronización siempre visible en Ajustes |
| Complejidad de la fusión | Funciones puras con tests, sin acceso a red ni a localStorage |

## 14. Fuera del alcance de la v0.2.0

- Bosques compartidos y comparación con otras personas (v0.2.1).
- Amigos, comentarios, "visitar" el bosque de otro.
- Sincronización en tiempo real (Realtime). Se evalúa recién después de F5; el debounce y el refresco al enfocar la pestaña alcanzan para el uso previsto.
- Tablas normalizadas por entidad.
- PWA instalable y layout mobile completo.
- Tienda, monedas, economía.

## 15. v0.2.1 — borrador (bosques compartidos con edición desde el inicio)

Decisión tomada (§17): la parte social arranca con **edición compartida**, no con bosques de solo lectura. Por eso esta versión no es un agregado chico de la v0.2.0: el modelo de "un documento por usuario" no sirve para que dos personas escriban en el mismo bosque y necesita tablas propias.

- **Modelo.** El bosque compartido sale de `user_state` y pasa a tablas propias: `shared_forests` (nombre, descripción, dueño, configuración) y `shared_trees` (una fila por árbol, con `forest_id`, `cell`, `stage`, `session_id`, `planted_by`). Los bosques personales siguen igual.
- **Miembros y permisos.** `forest_members` (`forest_id`, `user_id`, `role` `owner`/`editor`, `joined_at`). Invitación por link con token que vence (`forest_invites`) o por correo; el dueño puede quitar editores y borrar el bosque. RLS por membresía en las dos tablas nuevas.
- **Cómo se comparte.** Desde el panel de un bosque propio: "Compartir" lo convierte en compartido (copia su contenido a las tablas nuevas y lo mantiene enlazado o lo mueve; decidir al empezar la v0.2.1) y genera el link.
- **Escritura entre personas.** El servidor es la autoridad de la celda: `plant_tree` (RPC) elige la primera celda libre o rechaza si está ocupada, con restricción única `(forest_id, cell)`. Los árboles son monótonos (un adulto no vuelve a crecer), así que los conflictos se reducen a inserción de árboles y edición de nombre/descripción por marca de tiempo. No se usa el merge de §8 entre personas.
- **Pomodoros.** Cada persona conserva su propio `active` y su contrato (§9); el contrato protege al pomodoro, no al bosque. Al cerrar un enfoque en un bosque compartido se planta con `sessionId` + celda elegida por el servidor, idempotente.
- **Límites y moderación mínima.** Tope de árboles por bosque y de miembros; poder salir de un bosque compartido; aviso al borrar un bosque con otros miembros; el dueño es el único que borra.
- **Comparación.** Opt-in y solo con agregados (minutos de la semana, racha, árboles): ranking entre cuentas que aceptaron, sin exponer bosques ni títulos. Requiere decidir qué se publica y qué no.
- **Pruebas.** Dos cuentas editando el mismo bosque a la vez, plantar en la misma celda, quitar un miembro, salir, borrar el bosque, RLS probada con una cuenta ajena.
- Depende de F5 y del modelo de §6; conviene escribirlo como documento propio antes de tocar código.

## 16. Definición de terminado de la v0.2.0

- F1–F6 y F8–F9 cumplidas; F7 al menos en su parte MVP.
- `npm run lint`, `npm test` y `npm run build` en verde, con los tests nuevos de §11.
- La app sin cuenta y sin red funciona igual que la v0.1.1.
- Ningún escenario de §11 termina con dos pomodoros activos o con un árbol duplicado.
- `context.md`, `README.md`, `index.html` y `privacidad.html` actualizados.
- Versión de `package.json` a `0.2.0` y despliegue probado con el dominio real.

## 17. Decisiones resueltas (2026-12-16)

Las seis preguntas que estaban abiertas quedaron así:

| # | Pregunta | Decisión | Consecuencia |
| --- | --- | --- | --- |
| 1 | Métodos de ingreso | **Solo Google** en la v0.2.0 | Un solo botón; no se configura proveedor de correo ni recuperación de contraseña. Enlace mágico anotado para después |
| 2 | Primera conexión con datos en ambos lados | **Preguntar siempre**, con Fusionar como recomendada | Tres opciones visibles (Fusionar / Usar los de la nube / Subir los de este dispositivo); nunca decide solo |
| 3 | Pomodoro vencido sin dueño | **Completar igual** (`reconcile`) | Sin pantalla nueva; `F3` ya lo exige |
| 4 | Nombre de dispositivos | **Automático y editable** | Nombre por navegador + sistema, editable con un lápiz en el panel (F7) |
| 5 | Retención de lápidas | **90 días** | Se purgan pasados los 90 días; ver §8 y F5 |
| 6 | Bosques compartidos (v0.2.1) | **Edición compartida desde el inicio** | La v0.2.1 necesita tablas propias por bosque y permisos por miembro (§15); nada de esto entra en la v0.2.0 |

Queda una decisión para más adelante, ya anotada en §13: si algún día se suma **enlace mágico por correo**, hace falta configurar un proveedor de correo propio (el de Supabase tiene un límite diario bajo). No bloquea nada de la v0.2.0.

## 18. Instrucciones para la IA (y para quien la dirija)

Esta sección existe para que una sesión de trabajo no divague: un solo objetivo por vez, herramientas acotadas y una lista clara de lo que no se hace.

### 18.1 Objetivo único

Dejar la v0.2.0 terminada según §16: cuenta opcional con Google, datos en la nube, **un solo pomodoro activo entre dispositivos** y la app sin cuenta igual que hoy. Nada más. Todo lo que no esté en §7 (F1–F9) o en §4/§17 es fuera de alcance; si aparece una idea buena, se anota para v0.2.1 o después y no se implementa.

### 18.2 Reglas de trabajo

1. **Una función a la vez, en el orden de §10** (respetando dependencias). No se empieza la siguiente hasta que la actual cumple todos sus criterios de aceptación y `npm run lint`, `npm test` y `npm run build` están en verde.
2. **Leer antes de escribir:** `docs/context.md` (reglas del proyecto), esta sección, la función de §7 que toque y `§11` para sus pruebas. Tocar solo los archivos que la función necesita; no refactorizar de paso código ajeno.
3. **No romper lo que existe:** la app sin cuenta, sin red y con datos solo locales tiene que seguir funcionando igual. No se cambia la forma de `PersistedV10` salvo que la función lo justifique; si sube la versión, se actualizan `migrate`, validadores, tests y `context.md` en el mismo cambio.
4. **Dependencias:** la única dependencia nueva aprobada para la v0.2.0 es `@supabase/supabase-js`. Cualquier otra se pregunta antes (regla de `context.md`).
5. **Datos reales primero:** antes de probar migraciones o fusión, exportar el estado real a JSON (F7) o copiar el bloque `yuyito` de `localStorage`. Las pruebas de escritura se hacen con una cuenta y datos de prueba; la cuenta personal se usa recién en la prueba final de §11.
6. **Secretos:** `VITE_SUPABASE_URL` y `VITE_SUPABASE_ANON_KEY` van en `.env.local` (ignorado por git) y en Vercel; nunca en el repo. La `service_role` no se usa en el cliente.
7. **Al cerrar cada función:** marcar su estado en la tabla de §18.5, anotar en una línea qué quedó y qué pruebas pasaron, y actualizar los documentos que la función afecte.
8. **No adelantar v0.2.1** (§15) ni tocar `scope-v2.md` salvo para tachar una idea que pasó a v0.2.1.

### 18.3 Herramientas

| Herramienta | Para qué | Cuándo |
| --- | --- | --- |
| `npm run lint`, `npm test`, `npm run build` | Verificación obligatoria de cada cambio | Antes de cerrar cualquier tarea |
| Vitest | Tests unitarios (`merge.test.ts`, `ownership.test.ts`, `sync.test.ts`, `persist.test.ts`) | Al implementar F5, F6, F4 y F9 |
| `@supabase/supabase-js` | Único cliente de la nube en la app (login, lectura y escritura del estado) | F1 en adelante |
| Supabase Dashboard → SQL Editor (o el MCP de Supabase si está conectado) | Crear `user_state`, `devices`, RLS, RPC de compare-and-swap, backups, Edge Function de borrado | F1, F2, F5, F8 |
| Supabase Dashboard → Authentication → Logs | Ver si el login con Google falla y por qué (URL de redirección, proveedor) | Al depurar F1 |
| Google Cloud Console → Credenciales OAuth | Cliente OAuth con los dos orígenes de §12 | Una vez, antes de F1 |
| Vercel → Environment Variables | `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` en producción y preview | Antes de F2 |
| Navegador + ventana de incógnito o segundo navegador + teléfono | Pruebas de dos dispositivos y del aviso de pomodoro en curso | Por cada función con flujo cruzado |
| DevTools → Network → Offline | Probar guardado sin red, cola `yuyito.pending` y reconexión | F4 y F9 |
| DevTools → Application → Local Storage | Inspeccionar `yuyito`, `yuyito.sync`, `yuyito.device`, `yuyito.last-sync`, `yuyito.pending` | Al depurar cualquier función |
| Exportar / importar JSON | Respaldo antes de cada prueba destructiva y recuperación manual | F7 en adelante; mientras tanto, copiar el JSON a mano |

### 18.4 Qué no usar

- **Otro backend o auth:** nada de Firebase, Auth0, servidor propio ni Vercel Functions (salvo la Edge Function de Supabase para borrar la cuenta).
- **Realtime / websockets:** el estado se lee al abrir, al volver a la pestaña y al reconectar; no hay suscripción en vivo.
- **Librerías de sincronización genéricas** (Yjs, Automerge, CRDTs): la fusión es a mano en `src/logic/merge.ts` según §8.
- **Router o rediseño:** no hace falta para la v0.2.0; no se reorganiza la UI existente más allá de lo que pide la función.
- **Retirar el modo local:** no se obliga a iniciar sesión ni se borran datos locales por iniciar sesión.

### 18.5 Estado de avance

Se actualiza al cerrar cada función (no antes).

| Función | Estado |
| --- | --- |
| F1 Cuenta y sesión con Google | Hecho (2026-12-16): login con Google, fila en `user_state` (`schema_version = 0`), RLS/RPC en `0001_cloud_foundation.sql`, card en Ajustes y tests. Probado a mano en local y en producción (commit `342bba7`). Configuración en [`cloud-setup.md`](./cloud-setup.md) |
| F2 Primera subida y adopción de datos locales | Hecho (2026-12-17): `src/state/cloud/adopt.ts` + `state.ts` + `CloudAdoptDialog`/`PreCloudBackupNotice`. Con sesión, un dispositivo sin progreso baja la nube sin preguntar; con datos en los dos lados (o fila vacía/otra cuenta) se pregunta con 1–3 opciones: Fusionar (recomendada y preseleccionada si la cuenta es la misma), Usar los de la nube, Subir los de este dispositivo; si el dispositivo era de otra cuenta, Empezar de cero o usar la nube (recomendada). Antes de cualquier escritura copia `yuyito` a `yuyito.pre-cloud-<fecha>` y muestra «Volver atrás / Descartar»; dueño local en `yuyito.cloud-owner`. Subida puntual por RPC `save_user_state` con CAS por `revision` y respaldo remoto automático; conflicto reofrece opciones; `too_large`, sesión vencida o red caída no tocan los locales; fila futura bloquea escrituras. Tests en `src/tests/cloudAdopt.test.ts` (39) y `cloudRead.test.ts` (16); `lint`, `test` (332) y `build` en verde. Falta prueba manual con cuenta de prueba y un segundo dispositivo |
| F3 Leer en otro dispositivo | Hecho (2026-12-17): `src/state/cloud/read.ts` lee `user_state` al iniciar con sesión en un dispositivo sin progreso local, valida/migra/rescata el documento, conserva tema y racha locales, aplica y llama a `reconcile(now)` (completa un enfoque vencido que llega de la nube). Si no valida no escribe nada y avisa; si `schema_version` remota es mayor bloquea escrituras con aviso y botón Recargar (`CloudNotice`). Gate en `App.tsx` solo mientras el dispositivo está vacío y la lectura está en curso (timeout 8 s). Tests en `src/tests/cloudRead.test.ts`; `lint`, `test` (293) y `build` en verde. Falta verificación manual cruzada en un segundo dispositivo (requiere datos reales en la nube; se puede hacer al cerrar F2, que es la que sube) |
| F4 Subir cambios y funcionar sin red | Hecho (2026-12-17): `src/state/cloud/sync.ts` + `syncCore.ts`. Al iniciar con sesión se arma la línea base (revisión y estado confirmado); cada cambio del guardado deja una sola escritura pendiente en `yuyito.pending` al instante y sube por `save_user_state` tras 1,5 s de debounce (no sube cambios que solo afectan `display` o `streakIntroShownOn`). Sin red guarda pendiente y sube al volver `online`; los fallos de red/red caída reintentan con espera creciente (2 s, 4 s… hasta 30 s); token vencido, `too_large` o `invalid` no reintentan solos y conservan pendiente. Los cambios hechos durante una subida se encolan con la revisión nueva. Un conflicto abre `CloudAdoptDialog` con la versión nueva y mensaje de conflicto; una versión futura bloquea escrituras y muestra el aviso con Recargar. Al reabrir con `yuyito.pending` se sube sin releer la fila; una respuesta que llega tras cerrar sesión se ignora. Indicador discreto en Ajustes → Cuenta (`Guardado en la nube`, `Sincronizando…`, `Sin conexión…`, `No se pudo subir…`, `Conflicto…`). Tests en `src/tests/cloudSync.test.ts` (12); `lint`, `test` (344) y `build` en verde. Falta prueba manual con DevTools Offline, cierre de pestaña y reconexión |
| F5 Fusión por entidad y conflictos | Hecho (2026-12-17): `src/logic/merge.ts` (función pura `mergeStates`, más `mergeSyncMetadata`/`formatMergeNotice`/normalizadores) y `src/state/cloud/syncMeta.ts` con el sidecar local `yuyito.sync` (`{ version: 1, entityMeta, tombstones }`, fuera de `PersistedV10`). Reglas: bosques por unión de `id`, campos editables por marca de tiempo (el store solo marca los campos que cambiaron) y borrado con lápida en `tombstones.forests`; árboles por unión de `id`, `mature`/`withered` gana a `growing`, entre `growing` gana mayor `accumulatedFocusMin` y luego etapa, celda intacta, y dos árboles en la misma celda del bosque convergen en uno (desempate determinista, se reasignan referencias en sesiones/planes y se avisa); sesiones por unión de `id` con `title`/`description`/`tasks` por marca de tiempo; planes con contadores al máximo, `planting` unido por celda prefiriendo `treeId` no nulo, `finishedAt` primero no nulo y texto por marca de tiempo; ajustes por campo con marca de tiempo; `active` no se fusiona (regla F6: un solo pomodoro, si es ajeno vivo queda el remoto); `display` y `streakIntroShownOn` quedan locales. Empates en el mismo milisegundo se resuelven de forma determinista comparando el valor y se registran como conflicto con la versión que quedó; borrar un bosque gana sobre modificar/plantar y avisa huérfanos descartados; las lápidas duran 90 días y se purgan. El store registra marcas al crear/editar/archivar/borrar bosques, crear/renombrar/cambiar objetivos de planes, cerrar enfoques, cambiar objetivos de sesiones y cambiar ajustes. Lectura, oferta de adopción, conflicto y subida automática leen/guardan/envían `entity_meta` y `tombstones`; la migración [`supabase/migrations/0003_entity_meta_conflict.sql`](../supabase/migrations/0003_entity_meta_conflict.sql) (manual, idempotente, requiere 0001 y 0002) actualiza `save_user_state` para devolver `entity_meta`/`tombstones` en `conflict` y `version_too_old`; con el servidor anterior la fusión sigue funcionando con el respaldo local. Los conflictos se muestran en `notice` (`warning`, hasta 3 avisos y «(y N más)»). Tests en `src/tests/merge.test.ts` (30) y `src/tests/cloudAdopt.test.ts`; `lint`, `test` (390) y `build` en verde. Falta aplicar `0003` y probar a mano con dos dispositivos que fusionan sin perder árboles |
| F6 Dueño del pomodoro y aviso de sesión en curso | Hecho (2026-12-17): `src/state/cloud/ownershipCore.ts` + `ownership.ts` + `contract.ts` + `device.ts`, `PomodoroOwnerCard`/`OwnershipNotice` y modo lectura en `TimerPanel`. Cada dispositivo tiene uuid y etiqueta automática en `yuyito.device` (fuera de `PersistedV10`) y se registra en `devices`. La migración [`supabase/migrations/0002_pomodoro_owner.sql`](../supabase/migrations/0002_pomodoro_owner.sql) (manual, idempotente, requiere 0001) agrega `active_owner`/`active_heartbeat_at` y las RPC `get_pomodoro_contract`, `claim_pomodoro_owner` (CAS), `heartbeat_pomodoro`, `release_pomodoro`, `abandon_pomodoro` y un `save_user_state` que rechaza pisar un `active` ajeno (`owner_lost`). El dueño late cada 30 s con la pestaña visible y en cada subida; el contrato vale 3 min según el reloj del servidor. Con un pomodoro ajeno vivo se bloquea iniciar y se muestra la card [Seguir acá]/[Dejar que siga allá] (o [Tomar el control]/[Abandonarlo] si venció); «Dejar que siga allá» deja el timer en modo lectura sin reconciliar ni completar el pomodoro ajeno. El traspaso es CAS sobre `active_owner` y retoma el reloj desde `endsAt`; el dueño anterior suelta su `active` sin abandonar ni registrar nada y ve «El pomodoro siguió en «X»». El seguidor refresca contrato y fila cada 20 s, al volver el foco o la visibilidad y al reconectar; el abandono/cierre del dueño se refleja al refrescar. Subida local y fusión en conflicto reclaman el contrato antes de pisar la nube y la fusión conserva un solo pomodoro (regla que mantiene F5). Tests en `src/tests/cloudOwnership.test.ts` (16); `lint`, `test` (360) y `build` en verde. Falta prueba manual con dos navegadores y cuenta de prueba después de aplicar `0002_pomodoro_owner.sql` |
| F7 Panel de cuenta y sincronización | Hecho (2026-12-17, MVP): `AccountSection.tsx` + `cloud/accountPanel.ts` (+ `device.ts`/`ownership.ts`/`syncCore.ts`/`sync.ts`/`adopt.ts`). Ajustes → Cuenta muestra el avatar/correo y las acciones de sesión existentes, el estado de subida visible (`Guardado en la nube`, `Sincronizando…`, `Sin conexión · tus cambios se guardan en este dispositivo`, `No se pudo subir · tus datos siguen en este dispositivo`, `Conflicto con los datos de la nube`) y la última subida confirmada de la cuenta en español (`Última subida: hoy a las 14:32`, `ayer…`, `10 de diciembre…`; `Todavía no se subió` si nunca hubo). La última subida vive en `yuyito.last-sync` (`{ userId, at }`, hora local), fuera de `PersistedV10`, se anota solo cuando `save_user_state` confirma (subida automática y subidas/fusión de adopción) y se refleja en `useCloudSync.lastUpload`; `stopCloudSync` limpia el visible. El dispositivo actual se ve también sin sesión: nombre automático («Chrome en Windows») en `yuyito.device`, editable con lápiz (input con Guardar/Cancelar, Enter/Escape, máximo 100 caracteres, foco y error accesibles) conservando el uuid y actualizando `useOwnership`/`ownerLabel`; con sesión se sincroniza a `public.devices` con la RPC existente `register_device(p_device_id, p_label)` de `0001_cloud_foundation.sql` (sin migración nueva) y un fallo de red no rompe ni bloquea la UI. No cambia `PersistedV10` ni se agregaron dependencias. Tests en `src/tests/accountPanel.test.ts` (11) y `src/tests/cloudSync.test.ts` (14); `lint` (solo el warning previo de `InfoTip.tsx`), `test` (403, 29 archivos) y `build` en verde. Después (fuera de este MVP): exportar/importar JSON a mano, forzar subida, volver a bajar, lista de dispositivos con último acceso y botón para quitar uno |
| F8 Textos, privacidad y SEO | Hecho (2026-12-18, ampliado 2026-12-19 con `public/terminos.html` y enlaces «Condiciones del servicio»): textos honestos en `docs/context.md` §Qué es, `index.html` (`description`, Open Graph, Twitter, JSON-LD y `<noscript>`) y `README.md` con modo local y modo cuenta; `public/privacidad.html` estática en español, tema claro/oscuro (`prefers-color-scheme` y tema guardado si existe), con claves locales (`yuyito`, `yuyito.device`, `yuyito.sync`, `yuyito.pending`, `yuyito.cloud-owner`, `yuyito.last-sync`, `yuyito.pre-cloud-*`, `yuyito.auth`, `yuyito.broken`), tablas de la nube (`user_state`, `user_state_backup` y `devices`), fines, ausencia de analítica/publicidad/rastreadores, exportación manual por DevTools (el botón exportar/importar JSON queda para después), borrado, cierre de sesión y fecha; enlazada desde `AccountSection` («Privacidad y datos», pestaña nueva) y agregada a `sitemap.xml`. `DeleteAccountDialog` propio (Cancelar / Borrar cuenta, «Borrando…», Escape, foco inicial, error `role="alert"` con reintento) reemplaza la papelera deshabilitada; al confirmar, la card queda sin sesión con aviso de confirmación. `src/state/cloud/deleteAccount.ts` invoca `delete-account` con POST, traduce errores a español (red, sesión vencida, función no desplegada, genérico) sin tocar sesión ni claves locales y, si sale bien, cierra sesión y limpia `yuyito.cloud-owner`, `yuyito.pending` y `yuyito.last-sync`; conserva `yuyito`, `yuyito.device`, `yuyito.sync` y `yuyito.pre-cloud-*`. `supabase/functions/delete-account/index.ts` (Deno, `verify_jwt` por defecto y verificación explícita con `auth.getUser`) acepta POST/OPTIONS con CORS para producción y `localhost:5173`, borra `user_state`, `user_state_backup`, `devices` y el usuario de Auth (idempotente si ya no existe) y responde JSON `{ ok }` / `{ ok: false, error }` con 401/405/500; la clave de servicio vive solo en los secretos de la función. Despliegue, secretos, prueba manual y tabla de errores en `docs/cloud-setup.md`. Tests en `src/tests/deleteAccount.test.ts` (11); `lint` (solo el warning previo de `InfoTip.tsx`), `test` (414, 30 archivos) y `build` en verde. Falta desplegar `delete-account` y probar el borrado a mano con una cuenta de prueba |
| F9 Endurecimiento | Hecho (2026-12-19): `src/state/cloud/tabSync.ts` coordina pestañas con `BroadcastChannel('yuyito')` y lock de líder en `localStorage` (`yuyito.tab-leader`, TTL 6 s/latido 1,5 s): una sola pestaña sube, las seguidoras dejan `yuyito.pending` y piden subida (`pending`); la líder difunde `uploaded` (con `forceSync` tras adopción/conflicto), `local-change` y `conflict`; si la líder cae, una seguidora toma el liderazgo y sube lo pendiente; sin canal funciona como pestaña única. Cierre idempotente con `yuyito.close-lock` exclusivo por sesión en `store.ts` (`reconcile`/`completeFocus`): si la sesión ya existe en memoria o en el guardado compartido no se planta ni registra dos veces; la fusión de F5 converge dos dispositivos en un árbol y un registro. `cloud/size.ts` mide el documento UTF-8 contra 4 MB, `saveStateToCloud` corta antes de red si se supera, `too_large` no reintenta y explica qué hacer; Ajustes → Cuenta muestra aviso al 80 % (≈3,2 MB) y error al superarlo. `applyRowOwnership` ya no compara latidos con el reloj local: usa la hora del servidor de la fila o asume fresco; el reloj del pomodoro es el del dueño. Sin red al iniciar, `startCloudRead` falla rápido y `App.tsx` abre con lo local; al volver `online` se reintenta lectura y subida. Claves efímeras fuera de `PersistedV10`; sin dependencias nuevas ni cambios en `0001`–`0003` (auditoría de RLS sin agujeros). Prueba RLS con dos cuentas y pasos manuales de F9 documentados en `docs/cloud-setup.md` §7 y §8. Tests nuevos/ampliados en `src/tests/tabSync.test.ts`, `cloudSize.test.ts`, `cloudHardening.test.ts` y `cloudOwnership.test.ts`; `lint` (solo el warning previo de `InfoTip.tsx`), `test` (440, 33 archivos) y `build` en verde. Falta la prueba manual de RLS con dos cuentas, aplicar `0002`/`0003` y desplegar `delete-account` si aún no se hizo |
| Perfil local y cierre de sesión (corrección, 2026-12-20) | Hecho: `src/state/cloud/localProfile.ts` separa el perfil local del navegador (`yuyito.local` + marca `yuyito.account-active`) del estado de la cuenta en `yuyito`/`yuyito.sync`. Al cerrar sesión desde Ajustes → Cuenta se abre `SignOutDialog` (misma card que `CloudAdoptDialog`) para elegir entre Volver a mis datos anteriores (recomendada; restaura el perfil local en `yuyito`, `yuyito.sync` y el store) o Conservar los datos actuales (deja el estado de la cuenta como perfil local; `keepAccountProfileAsLocal`). Al cambiar de cuenta o si la sesión se cierra sola se restaura el perfil local sin preguntar; Fusionar actualiza el perfil local al estado fusionado; Usar los de la nube, Subir los de este dispositivo y Empezar de cero conservan el local original. `yuyito.pending.sync` conserva la metadata de la cuenta al cerrar sesión con cambios sin subir y se restaura y aplica al reingresar. Dispositivos ya conectados migran con `yuyito.pre-cloud-*` o estado limpio. Tests en `src/tests/localProfile.test.ts` (11); sin cambios en `PersistedV10` ni dependencias |

### 18.6 Cuándo parar y preguntar

Parar y preguntar (no asumir) si:

- Hay que tomar una decisión que no está en §4 ni en §17 resuelto.
- Hay que cambiar la forma de `PersistedV10`, agregar una dependencia que no sea `@supabase/supabase-js`, o tocar algo fuera de los archivos de la función.
- Un criterio de aceptación no se puede cumplir como está escrito, o aparece un caso borde que contradice §8 o §9.
- Falla la verificación (lint/test/build) y la solución no es evidente.

Al parar, decir qué se intentó, qué decisión hace falta y cuál es la propuesta. Si algo es una preferencia técnica menor (nombre de un archivo, cómo se escribe un test), se decide y se sigue.

### 18.7 Plantilla de pedido para cada sesión

```text
Leé docs/context.md y docs/roadmap-v0.2.md (§18 y la función <F#>).
Implementá <F#>: <objetivo en una frase>.
Alcance: solo lo listado en §7 <F#>. No empieces otras funciones.
Criterios de aceptación y pruebas: los de §7 <F#> y §11 que apliquen;
terminá con lint, test y build en verde.
Si hace falta decidir algo fuera de §4/§17, cambiar PersistedV10 o agregar
una dependencia, pará y preguntá.
Al cerrar: actualizá §18.5 y decime qué quedó, qué se probó y qué falta.
```
