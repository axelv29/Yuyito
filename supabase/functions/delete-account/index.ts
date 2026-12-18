import { createClient } from 'npm:@supabase/supabase-js@2'

// Yuyito · v0.2.0 · F8: borrado de cuenta y de sus datos en la nube.
//
// La llama el cliente con `supabase.functions.invoke('delete-account',
// { method: 'POST' })`, que envía el JWT de la sesión en Authorization.
// La función verifica ese JWT con Supabase Auth, borra las filas del usuario
// en public.user_state, public.user_state_backup y public.devices, y recién
// entonces borra el usuario de Auth. La clave de servicio vive solo en los
// secretos de la Edge Function: nunca viaja al cliente ni al repo.

const ALLOWED_ORIGINS = new Set(['https://yuyito-uy.vercel.app', 'http://localhost:5173'])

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

/**
 * Clave de servicio de la función. Supabase inyecta `SUPABASE_URL` y
 * `SUPABASE_SERVICE_ROLE_KEY`; en proyectos con las claves nuevas también
 * existe `SUPABASE_SECRET_KEYS` (JSON), que se usa como respaldo si falta la
 * variable histórica. Si se configura a mano: `supabase secrets set`.
 */
function serviceRoleKey(): string | null {
  const legacy = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')?.trim()
  if (legacy) {
    return legacy
  }
  const raw = Deno.env.get('SUPABASE_SECRET_KEYS')?.trim()
  if (!raw) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (parsed && typeof parsed === 'object') {
      const keys = parsed as Record<string, unknown>
      const preferred = typeof keys.default === 'string' ? keys.default.trim() : ''
      if (preferred) {
        return preferred
      }
      for (const value of Object.values(keys)) {
        if (typeof value === 'string' && value.trim().length > 0) {
          return value.trim()
        }
      }
    }
  } catch {
    return null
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
  const serviceKey = serviceRoleKey()
  if (!supabaseUrl || !serviceKey) {
    return jsonResponse({ ok: false, error: 'server_misconfigured' }, 500, origin)
  }

  const admin = createClient(supabaseUrl, serviceKey, {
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
    const tables = ['user_state', 'user_state_backup', 'devices'] as const
    for (const table of tables) {
      const { error } = await admin.from(table).delete().eq('user_id', userId)
      if (error) {
        console.error(`delete-account: no se pudo limpiar ${table}: ${error.message}`)
        return jsonResponse({ ok: false, error: 'delete_failed' }, 500, origin)
      }
    }

    const { error: authError } = await admin.auth.admin.deleteUser(userId)
    if (authError && !isAlreadyDeleted(authError)) {
      console.error(`delete-account: no se pudo borrar el usuario: ${authError.message}`)
      return jsonResponse({ ok: false, error: 'delete_failed' }, 500, origin)
    }

    return jsonResponse({ ok: true }, 200, origin)
  } catch {
    return jsonResponse({ ok: false, error: 'delete_failed' }, 500, origin)
  }
})
