import { createClient } from 'npm:@supabase/supabase-js@2'

// Yuyito · v0.2.0 · F8: borrado de cuenta y de sus datos en la nube.
//
// La llama el cliente con `supabase.functions.invoke('delete-account',
// { method: 'POST' })`, que envía el JWT de la sesión en Authorization.
// La función verifica ese JWT con Supabase Auth, borra las filas del usuario
// en public.user_state, public.user_state_backup y public.devices, y recién
// entonces borra el usuario de Auth. La clave de servicio vive solo en los
// secretos de la Edge Function: nunca viaja al cliente ni al repo.

const ALLOWED_ORIGINS = new Set([
  'https://yuyito.app',
  'https://www.yuyito.app',
  'https://yuyito-uy.vercel.app',
  'http://localhost:5173',
])

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  Vary: 'Origin',
}

function corsHeaders(origin: string | null): Record<string, string> {
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    return { ...CORS_HEADERS, 'Access-Control-Allow-Origin': origin }
  }
  return CORS_HEADERS
}

function jsonResponse(body: unknown, status: number, origin: string | null): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders(origin),
      'Content-Type': 'application/json; charset=utf-8',
    },
  })
}

function bearerToken(request: Request): string | null {
  const header = request.headers.get('Authorization')
  if (!header) {
    return null
  }
  const match = /^Bearer\s+(.+)$/i.exec(header.trim())
  const token = match?.[1]?.trim()
  return token && token.length > 0 ? token : null
}

interface AdminKey {
  key: string
  source: 'SUPABASE_SECRET_KEYS' | 'SUPABASE_SERVICE_ROLE_KEY'
}

function jwtRole(key: string): string | null {
  const parts = key.split('.')
  if (parts.length !== 3) {
    return null
  }
  try {
    const payload = parts[1].replace(/-/g, '+').replace(/_/g, '/')
    const padded = payload + '='.repeat((4 - (payload.length % 4)) % 4)
    const decoded = JSON.parse(atob(padded)) as { role?: unknown }
    return typeof decoded.role === 'string' ? decoded.role : null
  } catch {
    return null
  }
}

/**
 * Las claves nuevas `sb_secret_...` no son JWT: el gateway las reconoce por el
 * prefijo y las ejecuta como `service_role`. Una JWT legacy solo sirve si su
 * rol es `service_role`; nunca se usa una publishable/anon para administrar.
 */
function isAdminKey(key: string): boolean {
  if (key.startsWith('sb_publishable_')) {
    return false
  }
  if (key.startsWith('sb_secret_')) {
    return true
  }
  return jwtRole(key) === 'service_role'
}

function keyHint(key: string): string {
  return `${key.slice(0, 12)}… (rol ${jwtRole(key) ?? 'desconocido'})`
}

function secretKeyCandidates(raw: string | undefined): string[] {
  if (!raw) {
    return []
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (parsed && typeof parsed === 'object') {
      const keys = parsed as Record<string, unknown>
      const ordered: string[] = []
      if (typeof keys.default === 'string' && keys.default.trim().length > 0) {
        ordered.push(keys.default.trim())
      }
      for (const value of Object.values(keys)) {
        if (
          typeof value === 'string' &&
          value.trim().length > 0 &&
          !ordered.includes(value.trim())
        ) {
          ordered.push(value.trim())
        }
      }
      return ordered
    }
  } catch {
    return []
  }
  return []
}

/**
 * Clave de administración de la función. En proyectos con las claves nuevas
 * Supabase inyecta `SUPABASE_SECRET_KEYS` (JSON con `sb_secret_...`), que es la
 * que se usa primero; `SUPABASE_SERVICE_ROLE_KEY` queda como respaldo legacy.
 * Se valida el rol para no caer por error en una clave pública/anon.
 */
function serviceRoleKey(): AdminKey | null {
  const secrets = secretKeyCandidates(Deno.env.get('SUPABASE_SECRET_KEYS')?.trim())
  for (const candidate of secrets) {
    if (isAdminKey(candidate)) {
      return { key: candidate, source: 'SUPABASE_SECRET_KEYS' }
    }
    console.error(`delete-account: clave de SUPABASE_SECRET_KEYS ignorada: ${keyHint(candidate)}`)
  }
  const legacy = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')?.trim()
  if (legacy) {
    if (isAdminKey(legacy)) {
      return { key: legacy, source: 'SUPABASE_SERVICE_ROLE_KEY' }
    }
    console.error(`delete-account: SUPABASE_SERVICE_ROLE_KEY ignorada: ${keyHint(legacy)}`)
  }
  return null
}

function isAlreadyDeleted(error: { status?: number; message?: string }): boolean {
  const message = (error.message ?? '').toLowerCase()
  return error.status === 404 || message.includes('not found') || message.includes('user_not_found')
}

Deno.serve(async (request: Request): Promise<Response> => {
  const origin = request.headers.get('Origin')

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders(origin) })
  }

  if (request.method !== 'POST') {
    return jsonResponse({ ok: false, error: 'method_not_allowed' }, 405, origin)
  }

  if (origin && !ALLOWED_ORIGINS.has(origin)) {
    return jsonResponse({ ok: false, error: 'origin_not_allowed' }, 403, origin)
  }

  const token = bearerToken(request)
  if (!token) {
    return jsonResponse({ ok: false, error: 'missing_token' }, 401, origin)
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL')?.trim()
  const adminKey = serviceRoleKey()
  if (!supabaseUrl || !adminKey) {
    console.error('delete-account: falta una clave de administración válida (service_role)')
    return jsonResponse({ ok: false, error: 'server_misconfigured' }, 500, origin)
  }

  const admin = createClient(supabaseUrl, adminKey.key, {
    auth: { persistSession: false, autoRefreshToken: false },
  })

  let userId: string
  try {
    const { data, error } = await admin.auth.getUser(token)
    if (error || !data?.user?.id) {
      return jsonResponse({ ok: false, error: 'invalid_token' }, 401, origin)
    }
    userId = data.user.id
  } catch {
    return jsonResponse({ ok: false, error: 'auth_unavailable' }, 500, origin)
  }

  try {
    // Las tres tablas tienen `on delete cascade` hacia auth.users: borrar el
    // usuario de Auth elimina también sus filas en public. Luego se hace una
    // limpieza explícita por si acaso; si el rol de servicio no tuviera algún
    // permiso de tabla, el borrado de Auth ya arrastró todo y no se rompe la
    // respuesta (se registra el detalle para diagnóstico).
    const { error: authError } = await admin.auth.admin.deleteUser(userId)
    if (authError && !isAlreadyDeleted(authError)) {
      console.error(
        `delete-account: no se pudo borrar el usuario (clave ${adminKey.source}): ${authError.message}`,
      )
      return jsonResponse({ ok: false, error: 'delete_failed' }, 500, origin)
    }

    const tables = ['user_state', 'user_state_backup', 'devices'] as const
    for (const table of tables) {
      const { error } = await admin.from(table).delete().eq('user_id', userId)
      if (error) {
        console.error(
          `delete-account: limpieza posterior de ${table} (clave ${adminKey.source}): ${error.message}${error.code ? ` [${error.code}]` : ''}`,
        )
      }
    }

    return jsonResponse({ ok: true }, 200, origin)
  } catch (error) {
    console.error(
      `delete-account: error inesperado al borrar (clave ${adminKey.source}): ${error instanceof Error ? error.message : String(error)}`,
    )
    return jsonResponse({ ok: false, error: 'delete_failed' }, 500, origin)
  }
})
