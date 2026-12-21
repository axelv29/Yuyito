# Configurar la cuenta en la nube (v0.2.0)

Pasos manuales, una sola vez, para que funcione **Entrar con Google** (F1 del
[`roadmap-v0.2.md`](./roadmap-v0.2.md)), quede lista la base de datos de §6 y
se pueda **borrar la cuenta** desde la app (F8, sección 6). La app sin estas
variables sigue funcionando en modo local igual que antes.

Hace falta: una cuenta de Google y una cuenta de Supabase (plan gratuito).

## 1. Proyecto en Supabase y base de datos

1. Entrar a <https://supabase.com/dashboard> → **New project**.
   Nombre `yuyito`, una contraseña de base de datos cualquiera (la app no la
   usa) y una región cercana. Esperar a que termine de crearse y abrir el
   proyecto (entrar a `yuyito` en la lista).
2. **Dónde está el Project URL.** En el dashboard de Supabase ya no existe
   "Settings → API". Ahora hay tres caminos, todos muestran lo mismo:
   - **Botón «Connect»** de la barra superior del proyecto (o ir directo a
     `https://supabase.com/dashboard/project/_?showConnect=true`): arriba
     muestra **Project URL** y **Publishable key**; si elegís la pestaña de tu
     framework (Vite/React/Next.js), también te da el `.env` armado.
   - **Integrations → Data API** (`/dashboard/project/_/integrations/data_api/overview`):
     ahí está el **Project URL**.
   - **Project Settings → General**: el **Project ID** es el *project ref*,
     o sea la parte `<project-ref>` de `https://<project-ref>.supabase.co`.

   Copiá el **Project URL** completo, por ejemplo
   `https://abcdefghijkl.supabase.co`.
3. **Dónde está la clave pública.** Ir a **Project Settings → API Keys**
   (`/dashboard/project/_/settings/api-keys`). Hay dos pestañas:
   - **Publishable key**: una clave que empieza con `sb_publishable_...`.
     Es la recomendada hoy. Copiala.
   - **Legacy anon, service_role** (pestaña Legacy): si tu proyecto es más
     viejo, ahí está la **anon public** key que empieza con `eyJ...`. Sirve
     igual para la app.

   Cualquiera de las dos (publishable **o** anon legacy) va en
   `VITE_SUPABASE_ANON_KEY`. **No** copies la `service_role` ni la
   `sb_secret_...`.
4. Abrir **SQL Editor → New query**, pegar todo el contenido de
   [`supabase/migrations/0001_cloud_foundation.sql`](../supabase/migrations/0001_cloud_foundation.sql)
   y apretar **Run**.
   Debe decir "Success. No rows returned".
   Eso crea `user_state`, `user_state_backup`, `devices`, las políticas RLS y las
   funciones `ensure_user_state`, `register_device` y `save_user_state`.
   El archivo es idempotente: si hay que corregir algo, se puede volver a correr.
5. Para la función F6 (dueño del pomodoro), repetir con
   [`supabase/migrations/0002_pomodoro_owner.sql`](../supabase/migrations/0002_pomodoro_owner.sql):
   **SQL Editor → New query**, pegar todo el contenido y apretar **Run**.
   Debe decir "Success. No rows returned". Requiere haber aplicado `0001` primero;
   no modifica `0001` y también es idempotente. Agrega `active_owner` y
   `active_heartbeat_at` a `user_state`, las RPC del contrato del pomodoro y
   actualiza `save_user_state` para que no se pueda pisar un `active` ajeno.
6. Para la fusión por entidad (F5), repetir con
   [`supabase/migrations/0003_entity_meta_conflict.sql`](../supabase/migrations/0003_entity_meta_conflict.sql):
   **SQL Editor → New query**, pegar todo el contenido y apretar **Run**.
   Debe decir "Success. No rows returned". Requiere `0001` y `0002` aplicadas;
   no modifica las anteriores y también es idempotente. Actualiza
   `save_user_state` para que, ante un `conflict` o `version_too_old`, devuelva
   también `entity_meta` y `tombstones` de la fila vigente. La app funciona
   igual si esta migración todavía no está aplicada (fusiona con el respaldo
   local), pero conviene aplicarla para resolver por marcas de tiempo y lápidas.
7. Comprobar en **Table Editor** que aparecen las tres tablas.

### Qué es cada cosa y para qué sirve

| Dato / clave | Dónde se consigue | Para qué sirve | ¿Va en la app? |
| --- | --- | --- | --- |
| **Project URL** (`https://<project-ref>.supabase.co`) | Connect, Integrations → Data API o Project Settings → General (Project ID) | Es la dirección de tu proyecto. El cliente la usa para hablar con Supabase Auth (login con Google) y con la API de la base (leer/escribir tu estado y llamar a las RPC). | Sí: `VITE_SUPABASE_URL` (pública, no es secreta) |
| **Publishable key** (`sb_publishable_...`) | Project Settings → API Keys → Publishable key | Clave pública de bajo privilegio que identifica al proyecto desde el navegador. Sin sesión actúa como rol `anon`; con sesión iniciada, como `authenticated`. Siempre pasa por RLS, así que solo permite ver/tocar las filas propias. Es segura de exponer en el build. | Sí: `VITE_SUPABASE_ANON_KEY` |
| **Legacy anon public key** (`eyJ...`) | Project Settings → API Keys → pestaña Legacy | Es la versión anterior de la clave pública; hace exactamente lo mismo que la publishable. Cualquiera de las dos sirve. | Sí: `VITE_SUPABASE_ANON_KEY` (alternativa a la publishable) |
| **Secret key** (`sb_secret_...`) o **service_role** legacy | Project Settings → API Keys → Secret keys / Legacy | Clave de privilegio alto: salta RLS y puede leer/escribir todo. Solo para backend (Edge Functions, servidores). | **No.** Nunca en el cliente, en `.env.local`, en Vercel como `VITE_*` ni en el repo |
| **Project ID / project ref** (`abcdefghijkl`) | Project Settings → General, o la parte del medio del Project URL | Identifica el proyecto. Se usa para armar el callback de Google: `https://<project-ref>.supabase.co/auth/v1/callback`. | Solo para configurar Google Cloud y Supabase |
| **Client ID y Client secret de Google** | Google Cloud → Google Auth Platform → Clients | Le dicen a Google que la app "Yuyito" (vía Supabase) puede pedir el login de tu cuenta. El Client secret es privado y se guarda **solo** en Supabase (Authentication → Providers → Google). | **No.** No van en `.env.local` ni en el repo |
| **Database password** | La que definiste al crear el proyecto | Solo para conectarte directo a Postgres por consola. La app no la usa. | **No** |

## 2. Login con Google en Google Cloud

1. Entrar a <https://console.cloud.google.com/> y crear (o elegir) un proyecto,
   por ejemplo `yuyito`.
2. **Google Auth Platform → Branding** (o *APIs y servicios → Pantalla de
   consentimiento de OAuth*):
   - Tipo de usuario: **Externo**.
   - Nombre de la app: `Yuyito`; correo de asistencia: tu Gmail.
   - Guardar.
3. **Google Auth Platform → Audience** (o *Usuarios de prueba*): con la app en
   modo **Testing**, agregar tu propio correo a **Test users**. Alcanza para
   entrar vos mientras la app no se publique.
4. **Google Auth Platform → Clients → Create client** (o *Credenciales → ID de
   cliente de OAuth → Aplicación web*):
   - Nombre: `Yuyito web`.
   - **Authorized JavaScript origins**:
     - `http://localhost:5173`
     - `https://yuyito.app`
     - `https://www.yuyito.app` (si se usa `www`; redirige al dominio raíz)
   - **Authorized redirect URIs** (uno solo, el de Supabase):
     - `https://<project-ref>.supabase.co/auth/v1/callback`
   - Crear y copiar el **Client ID** y el **Client secret**.

## 3. Conectar Google con Supabase Auth

1. Supabase Dashboard → **Authentication → Providers → Google**:
   activarlo, pegar **Client ID** y **Client secret**, guardar.
2. **Authentication → URL Configuration**:
   - **Site URL**: `https://yuyito.app`
   - **Redirect URLs**: agregar
     - `https://yuyito.app`
     - `https://yuyito.app/**`
     - `https://www.yuyito.app`
     - `https://www.yuyito.app/**` (si se usa `www`)
     - `http://localhost:5173`
     - `http://localhost:5173/**`
     - `https://yuyito-uy.vercel.app` y `https://yuyito-uy.vercel.app/**` solo mientras dure la transición del dominio anterior
   - Guardar.

   **Importante para probar en local:** `http://localhost:5173` (exacto, sin
   barra final) tiene que estar en **Redirect URLs**. Si falta, Supabase ignora
   el `redirectTo` que manda la app y redirige a la **Site URL** (producción).
   El servidor de desarrollo tiene que correr en el puerto 5173; si Vite usa
   otro puerto, agregá también esa URL.

## 4. Probar en local

> **No hace falta instalar nada más.** `@supabase/supabase-js` ya está en
> `package.json`. El botón **Connect** de Supabase propone un `npm install`
> (a veces con `@supabase/ssr`): ese paquete es para apps con servidor
> (Next.js), Yuyito es un Vite estático y **no** lo usa. Del panel Connect solo
> se copian los valores, sin ejecutar el comando que muestra.

1. En la carpeta `focus-forest/` (donde está `package.json`), crear
   `.env.local` a partir de `.env.example`. El archivo no existe hasta que se
   crea; `.gitignore` ya ignora `*.local` y `.env.*`, así que no se sube al
   repo. Desde PowerShell:

   ```powershell
   cd "C:\Users\axelv\Desktop\Focus Forest\focus-forest"
   Copy-Item .env.example .env.local
   notepad .env.local
   ```

   También se puede crear a mano con el editor: archivo nuevo llamado
   exactamente `.env.local` en `focus-forest/` (al lado de `package.json`).

2. Reemplazar las dos líneas por los valores reales y guardar:

   ```env
   VITE_SUPABASE_URL=https://<project-ref>.supabase.co
   VITE_SUPABASE_ANON_KEY=sb_publishable_...
   ```

   Usá el Project URL exacto (con `https://` y sin barra final) y la
   publishable key o la anon legacy (`eyJ...`); nunca la secret/service_role.
   Sin comillas ni espacios alrededor del `=`.
3. Reiniciar `npm run dev` (Vite lee las variables al arrancar; si ya estaba
   corriendo, cortalo con Ctrl+C y volvé a levantarlo).
4. Abrir la app → tuerca de **Ajustes generales** → sección **Cuenta**.
   Ahí aparece **Entrar con Google**.
5. Entrar con la cuenta de prueba que se agregó en Google Cloud.
   Debe volver a la app, mostrar nombre, avatar y correo, y ofrecer **Cerrar
   sesión**.
6. Comprobar en Supabase:
   - **Authentication → Users**: aparece el usuario.
   - **Table Editor → user_state**: hay una fila con su `user_id`,
     `schema_version = 0` y `revision = 1` (fila reservada, todavía sin datos).
   La URL `?code=...` con la que vuelve Google es el código de un solo uso del
   flujo PKCE; la app lo canjea sola por la sesión y lo borra de la barra de
   direcciones al quedar la sesión iniciada.
7. Recargar la app: la sesión sigue iniciada.
8. **Cerrar sesión**: aparece la card para elegir entre volver a tus datos
   anteriores (recomendada) o conservar los datos actuales como bosque local;
   luego vuelve el botón **Entrar con Google**.

## 5. Producción (Vercel)

1. Vercel → proyecto de Yuyito → **Settings → Environment Variables** →
   **Add New** (o **Create New**). Cargar dos variables, una por una:

   | Campo | Variable 1 | Variable 2 |
   | --- | --- | --- |
   | **Key** | `VITE_SUPABASE_URL` | `VITE_SUPABASE_ANON_KEY` |
   | **Value** | `https://<project-ref>.supabase.co` (igual que en `.env.local`, sin barra final ni comillas) | `sb_publishable_...` o la anon legacy `eyJ...` (igual que en `.env.local`) |
   | **Environments** | Production y Preview (Development es opcional, para `vercel dev`) | Production y Preview (Development es opcional) |
   | **Tipo** | **Plain** (o el valor por defecto; no hace falta Sensitive) | **Plain** (no hace falta Sensitive) |

   Las dos son públicas y terminan incrustadas en el JS del build; por eso van
   como **Config** (o Plain/Encrypted), no como Secret/Sensitive. Si Vercel
   avisa "Remove the public framework prefix… / change the variable to Config",
   es porque se eligió Secret/Sensitive: cambiar el tipo a **Config** y **no**
   sacar el prefijo `VITE_` (Vite solo expone al navegador las variables con
   ese prefijo). Nunca cargar `sb_secret_...` ni `service_role`.

2. Guardar cada una. Si ya existía un deploy anterior, hacer un **Redeploy**
   desde **Deployments → ⋯ → Redeploy** (Vite incrusta las variables en el
   build; las que se agregan después no entran solas). Si se cargan antes del
   primer push con el código nuevo, el deploy de ese push ya las incluye.
3. Probar el ingreso en `https://yuyito.app` en una ventana de
   incógnito.

## 6. Edge Function para borrar la cuenta (F8)

El ícono de papelera de Ajustes → Cuenta llama a la Edge Function
[`delete-account`](../supabase/functions/delete-account/index.ts). El cliente
solo manda la sesión (JWT) con la clave pública; la función verifica el JWT con
Supabase Auth, borra el usuario de Auth (las tablas `public.user_state`,
`public.user_state_backup` y `public.devices` tienen `on delete cascade`, así
que sus filas se eliminan con él) y hace una limpieza explícita posterior. La
clave de servicio nunca sale del servidor.

Requisitos: Supabase CLI (con `npx supabase` alcanza) y estar en la carpeta
`focus-forest/`.

1. Iniciar sesión y vincular el proyecto (una sola vez):

   ```powershell
   npx supabase login
   npx supabase link --project-ref <project-ref>
   ```

   `<project-ref>` es la parte del medio de `https://<project-ref>.supabase.co`.

2. Desplegar la función desde `focus-forest/`:

   ```powershell
   npx supabase functions deploy delete-account
   ```

   No hace falta crear `supabase/config.toml`: se despliega con `verify_jwt`
   activado por defecto y la función además verifica el token a mano con
   `auth.getUser`. No usar `--no-verify-jwt`.

3. **Secretos.** Supabase inyecta solo `SUPABASE_URL` y las claves de servidor
   (`SUPABASE_SECRET_KEYS` con las claves nuevas `sb_secret_...` o
   `SUPABASE_SERVICE_ROLE_KEY` legacy). La función usa primero la clave
   `default` de `SUPABASE_SECRET_KEYS`, valida que sea de administración
   (prefijo `sb_secret_` o JWT con rol `service_role`) y solo si no existe usa
   `SUPABASE_SERVICE_ROLE_KEY`; cualquier clave pública/anon se rechaza y se
   registra el motivo. Si en tu proyecto no aparece ninguna, cargala como
   secreto de la función (nunca en `.env.local`, Vercel ni el repo):

   ```powershell
   npx supabase secrets set SUPABASE_SERVICE_ROLE_KEY=<service_role_o_secret>
   ```

   Si cambiás secretos o el código de la función, volvé a ejecutar
   `npx supabase functions deploy delete-account`.

4. **Orígenes permitidos.** La función responde CORS solo a
   `https://yuyito.app`, `https://www.yuyito.app`, `http://localhost:5173` y,
   durante la transición, el dominio anterior `https://yuyito-uy.vercel.app`
   (los mismos que Google OAuth). Si probás el borrado en una URL de Preview de Vercel, agregala
   a `ALLOWED_ORIGINS` en `index.ts` y volvé a desplegar; hasta entonces un
   Preview recibe el error genérico y no borra nada.

5. **Probar con una cuenta de prueba** (no con la cuenta personal):

   - Entrá con Google en `http://localhost:5173` o en producción.
   - Ajustes → Cuenta → ícono de papelera → **Borrar cuenta**. Debe mostrar
     «Borrando…» y volver a la card sin sesión con el aviso de confirmación.
   - En DevTools → Application → Local Storage: desaparecen
     `yuyito.cloud-owner`, `yuyito.pending`, `yuyito.last-sync` y la sesión de
     `yuyito.auth`; siguen `yuyito`, `yuyito.device`, `yuyito.sync` y las
     copias `yuyito.pre-cloud-*`.
   - En Supabase → **Table Editor**: no quedan filas de ese usuario en
     `user_state`, `user_state_backup` ni `devices`. En **Authentication →
     Users**: el usuario ya no está. Tu cuenta de Google sigue existiendo.
   - Probá un fallo (por ejemplo, sin red): aparece un mensaje en español, la
     sesión sigue abierta y no se borra ninguna clave local. Al reintentar con
     red, el borrado se completa.
   - Si algo falla, revisá los logs en Supabase → **Edge Functions** →
     `delete-account` → **Logs**.

## 7. Probar RLS con dos cuentas (F9)

La seguridad de la nube descansa en RLS: cada usuario autenticado solo puede
leer su propia fila de `user_state`/`user_state_backup`, administrar sus propios
`devices`, y las escrituras de `user_state` pasan únicamente por
`save_user_state` (que usa `auth.uid()`). Para comprobarlo a mano hacen falta
**dos cuentas de prueba** (no la personal): A y B, cada una con su sesión
iniciada en un navegador o perfil distinto de `http://localhost:5173`.

En la consola de DevTools de cada navegador se puede hablar con la API REST de
Supabase usando el token de la sesión actual:

```js
const session = JSON.parse(localStorage.getItem('yuyito.auth'))
const url = 'https://<project-ref>.supabase.co'
const apikey = 'sb_publishable_...' // la misma VITE_SUPABASE_ANON_KEY de .env.local
const headers = {
  apikey,
  Authorization: `Bearer ${session.access_token}`,
  'Content-Type': 'application/json',
}
const get = (path) => fetch(`${url}/rest/v1/${path}`, { headers }).then((r) => r.json())
```

Repetir con la cuenta A y la cuenta B. El token se renueva al recargar la app
si pasó más de una hora.

1. **Lectura propia.** Con la cuenta A:

   ```js
   await get('user_state?select=user_id,revision')
   await get('user_state_backup?select=user_id,revision')
   await get('devices?select=user_id,device_id,label')
   ```

   Debe devolver solo filas con el `user_id` de A. Con la cuenta B, las mismas
   consultas deben devolver solo las filas de B; en particular, pedir la fila
   de A por id (`user_state?user_id=eq.<id-de-A>&select=*`) debe devolver `[]`.

2. **Escritura directa bloqueada en `user_state` y `user_state_backup`.**
   Con cualquiera de las dos cuentas:

   ```js
   await fetch(`${url}/rest/v1/user_state?user_id=eq.<id-propio>`, {
     method: 'PATCH',
     headers,
     body: JSON.stringify({ revision: 999 }),
   }).then((r) => [r.status, r.statusText])
   await fetch(`${url}/rest/v1/user_state`, {
     method: 'POST',
     headers: { ...headers, Prefer: 'return=representation' },
     body: JSON.stringify({ user_id: session.user.id, schema_version: 0 }),
   }).then((r) => [r.status, r.statusText])
   await fetch(`${url}/rest/v1/user_state_backup?user_id=eq.<id-propio>`, {
     method: 'DELETE',
     headers,
   }).then((r) => [r.status, r.statusText])
   ```

   Las tres deben rechazarse con `401`/`403` (permiso denegado): el rol
   `authenticated` solo tiene `SELECT` en esas dos tablas, y el RLS solo deja
   ver la fila propia. Si alguna responde `200`/`204`, la escritura directa
   quedó habilitada y hay que cerrarla con una migración `0004_...sql`.

3. **`devices` solo propias.** Con la cuenta B, obtener el `device_id` de un
   dispositivo de A y probar:

   ```js
   await fetch(`${url}/rest/v1/devices?device_id=eq.<device-de-A>`, {
     method: 'PATCH',
     headers,
     body: JSON.stringify({ label: 'prueba' }),
   }).then((r) => [r.status, r.statusText])
   await fetch(`${url}/rest/v1/devices?device_id=eq.<device-de-A>`, {
     method: 'DELETE',
     headers,
   }).then((r) => [r.status, r.statusText])
   await fetch(`${url}/rest/v1/devices`, {
     method: 'POST',
     headers: { ...headers, Prefer: 'return=representation' },
     body: JSON.stringify({ user_id: '<id-de-A>', device_id: 'prueba-b', label: 'prueba' }),
   }).then((r) => [r.status, r.statusText])
   ```

   El `PATCH` y el `DELETE` deben afectar `0` filas (A conserva su
   dispositivo) y el `POST` con `user_id` ajeno debe fallar por RLS (`403`,
   `new row violates row-level security policy`). Con `user_id` propio debe
   funcionar.

4. **RPC autenticadas.** Con la cuenta B:

   - `rpc/get_pomodoro_contract` debe devolver el contrato de B (o vacío),
     nunca el de A.
   - `rpc/save_user_state` con la `revision` de la fila de A no puede tocar la
     fila de A: devuelve conflicto/error de versión sobre la fila de B o deja
     intacta la de A.
   - `rpc/register_device` con un `device_id` nuevo debe crear la fila con
     `user_id = auth.uid()` (el de B), no con otro.
   - Llamar cualquier RPC como `anon` (sin `Authorization` o con la clave
     pública sola) debe fallar con permiso denegado: las funciones están
     revocadas para `public` y `anon`.

5. **Comprobar en Table Editor.** Supabase → **Table Editor**: la fila de A y
   su respaldo siguen intactos después de todas las tentativas de B.

**Si aparece un agujero real:** no editar `0001`, `0002` ni `0003`. Crear
`supabase/migrations/0004_<descripcion>.sql`, idempotente (pensada para correrse
más de una vez), aplicarla en SQL Editor y repetir esta sección. Si todo pasa,
anotar la prueba en la tabla de §18.5 de `docs/roadmap-v0.2.md`.

## 8. Probar F9 a mano (endurecimiento)

- **Dos pestañas.** Abrir la app en dos pestañas del mismo navegador con la
  misma cuenta: en una crear/editar algo y comprobar en DevTools → Network que
  hay **una sola** llamada a `save_user_state` y que la otra pestaña refresca el
  estado sin duplicar datos.
- **Doble cierre.** Dejar un pomodoro por vencer con dos pestañas abiertas:
  debe aparecer **un solo** árbol y **un solo** registro de sesión. Repetir con
  dos dispositivos/navegadores distintos.
- **Sin red al iniciar.** DevTools → Network → Offline, recargar la app: debe
  abrir al instante con los datos locales (sin spinner infinito) y al volver
  Online subir lo pendiente y sincronizar.
- **Reloj.** Adelantar el reloj de un dispositivo no debe declarar vencido el
  pomodoro del otro: la frescura se decide con la hora del servidor.
- **Tamaño.** En Ajustes → Cuenta debe verse el aviso al acercarse a 4 MB
  (≈3,2 MB) y, si se supera, un mensaje claro de que no se subió nada y que los
  datos locales se conservan.

## Si algo falla

| Síntoma | Causa probable |
| --- | --- |
| Al entrar vuelve a `https://yuyito.app` en vez de a `http://localhost:5173` | Falta `http://localhost:5173` (exacto) en **Authentication → URL Configuration → Redirect URLs**; sin eso Supabase ignora el `redirectTo` y usa la Site URL. Verificar también que Vite corra en el puerto 5173 |
| La pantalla de Google muestra una URL larga en vez de "Yuyito" | En Google Cloud → **Google Auth Platform → Branding**, poner **App name** = `Yuyito` y guardar; Google puede tardar un rato en reflejar el cambio de marca |
| Google muestra `Error 400: redirect_uri_mismatch` | El **Authorized redirect URI** de Google Cloud no coincide exactamente con el callback de Supabase. En Supabase → Authentication → Providers → Google copiá el campo **Callback URL (for OAuth)** (con el botón de copiar) y pegalo en Google Cloud → Google Auth Platform → Clients → tu cliente OAuth → **Authorized redirect URIs**. Debe ser `https://<project-ref>.supabase.co/auth/v1/callback`, sin barra final y con el mismo project ref que `VITE_SUPABASE_URL`. Guardar y esperar unos minutos. Las URLs `http://localhost:5173` y `https://yuyito.app` van en **Authorized JavaScript origins**, no en redirect URIs |
| "La dirección de la app no está habilitada en Supabase" | Falta el origen en **Authentication → Redirect URLs** o el Site URL no coincide |
| "Falta aplicar alguna migración SQL en Supabase" | Falta correr `0001_cloud_foundation.sql`, `0002_pomodoro_owner.sql`, `0003_entity_meta_conflict.sql` o alguna falló: correr la que falte en SQL Editor (la app sigue funcionando sin `0003`, pero la fusión usa el respaldo local sin metadatos) |
| "Cancelaste el ingreso con Google" | Se cerró la ventana de Google o se apretó Cancelar; con la app en Testing, revisar que tu correo esté en Test users |
| Ajustes dice "La cuenta en la nube no está configurada en este entorno" | Faltan las variables en `.env.local` o no se reinició el servidor / no se redeployó |
| "No pudimos conectarnos" | Sin internet o el proyecto de Supabase está pausado (el plan gratuito lo pausa tras una semana sin uso; se reactiva desde el dashboard) |
| "La función de borrado todavía no está desplegada en Supabase…" | Falta desplegar `delete-account` en el proyecto (`npx supabase functions deploy delete-account`) o `VITE_SUPABASE_URL` apunta a otro proyecto |
| "Tu sesión venció. Volvé a entrar con Google y probá de nuevo." | El JWT venció o no es válido (401). Cerrar sesión, entrar de nuevo con Google y reintentar; verificar que la función esté desplegada en el mismo proyecto que `VITE_SUPABASE_URL` |
| "No pudimos borrar tu cuenta. Tu sesión y tus datos locales siguen intactos…" | Error 500, 403 o inesperado de la función (revisar los logs de Edge Functions y que exista la clave de servicio; si es un Preview de Vercel, agregarlo a `ALLOWED_ORIGINS`). La sesión y las claves locales no se tocaron; reintentar es seguro porque el borrado es idempotente |

Los logs de Auth están en Supabase → **Authentication → Logs**.
