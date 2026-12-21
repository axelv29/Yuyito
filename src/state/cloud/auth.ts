import type { User } from '@supabase/supabase-js'
import { create } from 'zustand'
import { getSupabase, hasCloudConfig } from './client'
import { initOwnership, refreshOwnershipNow, stopOwnership } from './ownership'
import { resetCloudRead, startCloudRead, useCloudRead } from './read'
import { startCloudSync } from './sync'
import {
  keepAccountProfileAsLocal,
  leaveAccountProfile,
  readAccountActiveUserId,
} from './localProfile'
import { snapshotPersisted } from './state'
import { readLocalSyncMeta } from './syncMeta'
import { useStore } from '@/state/store'

export interface CloudAccount {
  id: string
  email: string | null
  name: string
  avatarUrl: string | null
}

export type CloudAuthStatus = 'disabled' | 'loading' | 'signed-out' | 'signed-in'
export type CloudRowState = 'idle' | 'preparing' | 'ready' | 'error'

/** Qué hacer con los datos del navegador al cerrar sesión. */
export type SignOutChoice = 'restore' | 'keep'

interface CloudAuthState {
  status: CloudAuthStatus
  account: CloudAccount | null
  busy: boolean
  error: string | null
  rowState: CloudRowState
  rowError: string | null
  signInWithGoogle: () => Promise<void>
  signOut: (choice?: SignOutChoice) => Promise<void>
  dismissError: () => void
}

export { hasCloudConfig }

/** Datos visibles de la cuenta a partir del usuario que devuelve Supabase Auth. */
export function accountFromUser(user: Pick<User, 'id' | 'email' | 'user_metadata'>): CloudAccount {
  const meta =
    user.user_metadata && typeof user.user_metadata === 'object'
      ? (user.user_metadata as Record<string, unknown>)
      : {}
  const pick = (key: string): string | null => {
    const value = meta[key]
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null
  }
  const email =
    typeof user.email === 'string' && user.email.trim().length > 0 ? user.email.trim() : null

  return {
    id: user.id,
    email,
    name: pick('full_name') ?? pick('name') ?? email?.split('@')[0] ?? 'Tu cuenta',
    avatarUrl: pick('avatar_url') ?? pick('picture'),
  }
}

export function initialsFor(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) {
    return '?'
  }

  const first = parts[0]?.[0] ?? ''
  const last = parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? '') : ''
  return `${first}${last}`.toUpperCase() || '?'
}

const CALLBACK_MESSAGES: Record<string, string> = {
  access_denied: 'Cancelaste el ingreso con Google.',
  otp_expired: 'El enlace de ingreso venció. Intentá de nuevo.',
  server_error: 'Supabase tuvo un problema al completar el ingreso. Intentá de nuevo.',
  temporarily_unavailable:
    'El servicio de ingreso no está disponible ahora. Intentá de nuevo en un rato.',
}

/** Mensaje legible si Supabase vuelve con un error en la URL de redirección. */
export function authCallbackError(search: string, hash: string): string | null {
  const query = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search)
  const fragment = new URLSearchParams(hash.startsWith('#') ? hash.slice(1) : hash)
  const code =
    query.get('error_code') ??
    fragment.get('error_code') ??
    query.get('error') ??
    fragment.get('error')

  if (!code) {
    return null
  }

  return CALLBACK_MESSAGES[code] ?? 'No pudimos completar el ingreso con Google. Intentá de nuevo.'
}

/** Quita de la query los parámetros de OAuth que ya se usaron (code, state). */
export function withoutAuthParams(search: string): string {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search)
  params.delete('code')
  params.delete('state')
  const rest = params.toString()
  return rest.length > 0 ? `?${rest}` : ''
}

/** Deja la barra de direcciones limpia después de completar el ingreso. */
function clearAuthParamsFromUrl(): void {
  if (typeof window === 'undefined') {
    return
  }

  const url = new URL(window.location.href)
  const cleaned = withoutAuthParams(url.search)

  if (cleaned === url.search) {
    return
  }

  window.history.replaceState({}, document.title, `${url.pathname}${cleaned}${url.hash}`)
}

function errorText(error: unknown): string {
  if (typeof error === 'string') {
    return error
  }

  if (error && typeof error === 'object' && 'message' in error) {
    const message = (error as { message?: unknown }).message
    return typeof message === 'string' ? message : ''
  }

  return ''
}

/** Traduce errores de Auth/red a un texto corto en español. */
export function authErrorMessage(error: unknown): string {
  const message = errorText(error).toLowerCase()

  if (
    message.includes('failed to fetch') ||
    message.includes('network') ||
    message.includes('timeout')
  ) {
    return 'No pudimos conectarnos. Revisá tu conexión e intentá de nuevo.'
  }

  if (message.includes('redirect') || message.includes('not allowed')) {
    return 'La dirección de la app no está habilitada en Supabase (Authentication → URL Configuration).'
  }

  return 'No pudimos completar la operación con Google. Intentá de nuevo.'
}

/** Traduce el error de la RPC que prepara la fila del usuario en la nube. */
export function accountRowErrorMessage(error: unknown): string {
  const message = errorText(error).toLowerCase()

  if (message.includes('could not find the function') || message.includes('schema cache')) {
    return 'Falta aplicar alguna migración SQL en Supabase (supabase/migrations/0001_cloud_foundation.sql y 0002_pomodoro_owner.sql).'
  }

  return authErrorMessage(error)
}

let started = false
let currentUserId: string | null = null

async function prepareUserRow(userId: string): Promise<void> {
  const supabase = getSupabase()
  if (!supabase) {
    return
  }

  useCloudAuth.setState({ rowState: 'preparing', rowError: null })

  try {
    const { data, error } = await supabase.rpc('ensure_user_state')

    if (currentUserId !== userId) {
      return
    }

    if (error) {
      useCloudAuth.setState({
        rowState: 'error',
        rowError: accountRowErrorMessage(error),
      })
      return
    }

    const outcome =
      data && typeof data === 'object' && 'outcome' in data
        ? (data as { outcome?: unknown }).outcome
        : null

    if (outcome === 'ready') {
      useCloudAuth.setState({ rowState: 'ready', rowError: null })
    } else if (outcome === 'unauthenticated') {
      useCloudAuth.setState({ rowState: 'idle', rowError: null })
    } else {
      useCloudAuth.setState({
        rowState: 'error',
        rowError: 'No pudimos preparar tu cuenta en la nube. Intentá de nuevo.',
      })
    }
  } catch (error) {
    if (currentUserId !== userId) {
      return
    }
    useCloudAuth.setState({ rowState: 'error', rowError: accountRowErrorMessage(error) })
  }
}

function applySession(user: User | null): void {
  if (!user) {
    const previous = currentUserId
    currentUserId = null
    stopOwnership()
    resetCloudRead()
    leaveAccountProfile(previous)
    useCloudAuth.setState((state) => ({
      status: 'signed-out',
      account: null,
      rowState: 'idle',
      rowError: null,
      error: state.error,
    }))
    return
  }

  const account = accountFromUser(user)
  const previous = currentUserId
  const isNewAccount = previous !== account.id
  currentUserId = account.id

  useCloudAuth.setState({ status: 'signed-in', account, error: null })
  clearAuthParamsFromUrl()

  if (isNewAccount) {
    resetCloudRead()
    if (previous !== null) {
      // Cambio directo de una cuenta a otra: primero vuelve el perfil local.
      leaveAccountProfile(previous)
    } else {
      // Al recargar con una sesión de otra cuenta, el perfil activo todavía es
      // el de la cuenta anterior; se restaura el perfil local antes de leer.
      const marker = readAccountActiveUserId()
      if (marker !== null && marker !== account.id) {
        leaveAccountProfile(marker)
      }
    }
    // Diferido para no encadenar llamadas de red dentro del callback de Auth.
    setTimeout(() => {
      if (currentUserId !== account.id) {
        return
      }
      startCloudSync(account.id)
      void prepareUserRow(account.id)
      initOwnership(account.id)
      void startCloudRead(account.id).then(() => {
        if (currentUserId === account.id) {
          void refreshOwnershipNow()
        }
      })
    }, 0)
  }
}

/**
 * Arranca el cliente de Auth una sola vez al cargar la app: restaura la sesión
 * guardada por el SDK, completa el ingreso que vuelve de Google y deja todo
 * escuchando cambios. Sin configuración, la app queda en modo local.
 */
export function startCloudAuth(): void {
  if (started || typeof window === 'undefined') {
    return
  }
  started = true

  const supabase = getSupabase()
  if (!supabase) {
    useCloudAuth.setState({ status: 'disabled' })
    return
  }

  const callbackError = authCallbackError(window.location.search, window.location.hash)
  if (callbackError) {
    useCloudAuth.setState({ status: 'signed-out', error: callbackError })
    // Sacar los parámetros de error para que recargar no repita el aviso.
    const url = new URL(window.location.href)
    url.search = ''
    url.hash = ''
    window.history.replaceState({}, document.title, url.toString())
  }

  // Si el usuario vuelve con el botón Atrás después de ir a Google, el botón
  // de ingreso no debe quedar trabado en "Conectando…".
  window.addEventListener('pageshow', () => {
    if (useCloudAuth.getState().busy) {
      useCloudAuth.setState({ busy: false })
    }
  })

  // Si la lectura inicial falló por falta de red, se reintenta al reconectar.
  window.addEventListener('online', () => {
    if (currentUserId && useCloudRead.getState().phase === 'error') {
      void startCloudRead(currentUserId)
    }
  })

  useCloudAuth.setState({ status: 'loading' })

  supabase.auth.onAuthStateChange((_event, session) => {
    applySession(session?.user ?? null)
  })

  void supabase.auth
    .getSession()
    .then(({ data, error }) => {
      if (error) {
        useCloudAuth.setState({ status: 'signed-out', error: authErrorMessage(error) })
        return
      }
      applySession(data.session?.user ?? null)
    })
    .catch(() => {
      useCloudAuth.setState({
        status: 'signed-out',
        error: 'No pudimos conectarnos. Revisá tu conexión e intentá de nuevo.',
      })
    })
}

export const useCloudAuth = create<CloudAuthState>((set) => ({
  status: 'disabled',
  account: null,
  busy: false,
  error: null,
  rowState: 'idle',
  rowError: null,

  signInWithGoogle: async () => {
    const supabase = getSupabase()
    if (!supabase) {
      set({
        status: 'disabled',
        error: 'La cuenta en la nube no está configurada en este entorno.',
      })
      return
    }

    set({ busy: true, error: null })

    try {
      const { error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: window.location.origin,
          queryParams: { prompt: 'select_account' },
        },
      })

      if (error) {
        set({ busy: false, error: authErrorMessage(error) })
      }
    } catch (error) {
      set({ busy: false, error: authErrorMessage(error) })
    }
  },

  signOut: async (choice = 'restore') => {
    const supabase = getSupabase()
    if (!supabase) {
      return
    }

    const previous = currentUserId
    // Se captura antes de cerrar sesión: el callback de Auth puede restaurar
    // el perfil local mientras tanto y «Conservar» debe poder deshacerlo.
    const keepState = choice === 'keep' ? snapshotPersisted(useStore.getState()) : null
    const keepSync = choice === 'keep' ? readLocalSyncMeta() : null
    set({ busy: true, error: null })

    try {
      const { error } = await supabase.auth.signOut()
      if (error) {
        // Sin red o con el token ya vencido, al menos se cierra en este equipo.
        const { error: localError } = await supabase.auth.signOut({ scope: 'local' })
        if (localError) {
          set({ busy: false, error: authErrorMessage(localError) })
          return
        }
      }
    } catch {
      try {
        await supabase.auth.signOut({ scope: 'local' })
      } catch {
        // La sesión local se limpia igual abajo.
      }
    }

    currentUserId = null
    stopOwnership()
    resetCloudRead()
    if (keepState && keepSync) {
      keepAccountProfileAsLocal(keepState, keepSync, previous)
    } else {
      leaveAccountProfile(previous)
    }
    set({
      busy: false,
      status: 'signed-out',
      account: null,
      rowState: 'idle',
      rowError: null,
      error: null,
    })
  },

  dismissError: () => set({ error: null }),
}))
