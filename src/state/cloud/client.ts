import { createClient, type SupabaseClient } from '@supabase/supabase-js'

/** Indica si hay credenciales públicas de Supabase configuradas en el entorno. */
export function hasCloudConfig(url: unknown, anonKey: unknown): boolean {
  return (
    typeof url === 'string' &&
    url.trim().length > 0 &&
    typeof anonKey === 'string' &&
    anonKey.trim().length > 0
  )
}

const rawUrl: unknown = import.meta.env.VITE_SUPABASE_URL
const rawAnonKey: unknown = import.meta.env.VITE_SUPABASE_ANON_KEY

const config = hasCloudConfig(rawUrl, rawAnonKey)
  ? { url: (rawUrl as string).trim(), anonKey: (rawAnonKey as string).trim() }
  : null

let client: SupabaseClient | null = null

/**
 * Cliente único de Supabase. Devuelve `null` si el entorno no tiene las
 * variables o si la URL no es válida: la app sigue funcionando en modo local.
 */
export function getSupabase(): SupabaseClient | null {
  if (!config) {
    return null
  }

  if (!client) {
    try {
      client = createClient(config.url, config.anonKey, {
        auth: {
          flowType: 'pkce',
          persistSession: true,
          autoRefreshToken: true,
          detectSessionInUrl: true,
          storageKey: 'yuyito.auth',
        },
      })
    } catch {
      client = null
    }
  }

  return client
}
