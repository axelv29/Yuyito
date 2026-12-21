import { CLOUD_OWNER_KEY } from './adopt'
import { useCloudAuth } from './auth'
import { getSupabase } from './client'
import { clearLastUpload, clearPendingWrite } from './syncCore'

/**
 * Borrado de cuenta (F8, v0.2): llama a la Edge Function `delete-account` con
 * la sesión actual. La función verifica el JWT, borra las filas de la nube y el
 * usuario de Auth; el cliente no tiene la clave de servicio.
 *
 * Claves locales que se limpian al borrar la cuenta (fuera de PersistedV10):
 * `yuyito.cloud-owner`, `yuyito.pending` y `yuyito.last-sync`. El progreso
 * local (`yuyito`), el perfil local guardado (`yuyito.local`), la identidad
 * del dispositivo (`yuyito.device`), los metadatos de fusión (`yuyito.sync`) y
 * las copias `yuyito.pre-cloud-*` quedan intactos en el dispositivo; cerrar
 * sesión devuelve el navegador a su perfil local.
 */

export const DELETE_ACCOUNT_FUNCTION = 'delete-account'

export type DeleteAccountErrorKind = 'network' | 'session' | 'not_deployed' | 'generic'

export const DELETE_ACCOUNT_ERROR_MESSAGES: Record<DeleteAccountErrorKind, string> = {
  network: 'No pudimos conectarnos. Revisá tu conexión e intentá de nuevo.',
  session: 'Tu sesión venció. Volvé a entrar con Google y probá de nuevo.',
  not_deployed:
    'La función de borrado todavía no está desplegada en Supabase. Avisale a quien administra el proyecto o probá más tarde.',
  generic:
    'No pudimos borrar tu cuenta. Tu sesión y tus datos locales siguen intactos; intentá de nuevo en un rato.',
}

export const CLOUD_NOT_CONFIGURED_ERROR =
  'La cuenta en la nube no está configurada en este entorno.'

export type DeleteAccountResult = { ok: true } | { ok: false; error: string }

function browserStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

interface ErrorDetails {
  name: string
  message: string
  status: number | null
  code: string | null
}

function errorDetails(error: unknown, data?: unknown): ErrorDetails {
  let name = ''
  let message = ''
  let status: number | null = null
  let code: string | null = null

  if (typeof error === 'string') {
    message = error
  } else if (error && typeof error === 'object') {
    const record = error as Record<string, unknown>
    if (typeof record.name === 'string') {
      name = record.name
    }
    if (typeof record.message === 'string') {
      message = record.message
    }
    if (typeof record.status === 'number' && Number.isFinite(record.status)) {
      status = record.status
    }
    if (typeof record.error === 'string') {
      code = record.error
    }
    const context = record.context
    if (context && typeof context === 'object') {
      const contextStatus = (context as { status?: unknown }).status
      if (typeof contextStatus === 'number' && Number.isFinite(contextStatus)) {
        status = contextStatus
      }
    }
  }

  if (!code && data && typeof data === 'object') {
    const body = data as Record<string, unknown>
    if (typeof body.error === 'string') {
      code = body.error
    }
  }

  return { name, message, status, code }
}

/** Clasifica el fallo de la Edge Function o de la red para mostrar un texto claro. */
export function classifyDeleteAccountError(error: unknown, data?: unknown): DeleteAccountErrorKind {
  const details = errorDetails(error, data)
  const name = details.name.toLowerCase()
  const message = details.message.toLowerCase()
  const code = (details.code ?? '').toLowerCase()

  if (
    code === 'invalid_token' ||
    code === 'missing_token' ||
    code === 'unauthorized' ||
    code === 'session_expired'
  ) {
    return 'session'
  }

  if (
    name === 'functionsfetcherror' ||
    message.includes('failed to send a request to the edge function') ||
    message.includes('failed to fetch') ||
    message.includes('networkerror') ||
    message.includes('network request failed') ||
    message.includes('timeout') ||
    message.includes('aborted') ||
    message.includes('offline')
  ) {
    return 'network'
  }

  if (
    details.status === 404 ||
    code === 'not_found' ||
    message.includes('not found') ||
    message.includes('not deployed') ||
    message.includes('no such function')
  ) {
    return 'not_deployed'
  }

  if (
    details.status === 401 ||
    message.includes('jwt') ||
    message.includes('unauthorized') ||
    message.includes('invalid token') ||
    message.includes('session')
  ) {
    return 'session'
  }

  return 'generic'
}

/** Traduce el error de la Edge Function (o de red) a un mensaje en español. */
export function deleteAccountErrorMessage(error: unknown, data?: unknown): string {
  return DELETE_ACCOUNT_ERROR_MESSAGES[classifyDeleteAccountError(error, data)]
}

function isOkResponse(data: unknown): boolean {
  return typeof data === 'object' && data !== null && (data as { ok?: unknown }).ok === true
}

/**
 * Quita las claves locales de sincronización de la cuenta. No toca `yuyito`,
 * `yuyito.device`, `yuyito.sync` ni las copias `yuyito.pre-cloud-*`.
 */
export function clearAccountSyncKeys(storage: Storage | null = browserStorage()): void {
  if (!storage) {
    return
  }
  clearPendingWrite(storage)
  clearLastUpload(storage)
  try {
    if (storage.getItem(CLOUD_OWNER_KEY) !== null) {
      storage.removeItem(CLOUD_OWNER_KEY)
    }
  } catch {
    // Si el almacenamiento no deja borrar, se ignora: la cuenta ya no existe.
  }
}

/**
 * Borra la cuenta en la nube y cierra la sesión. Si falla (sin red, sesión
 * vencida, función no desplegada…), devuelve un mensaje en español y no toca
 * la sesión ni las claves locales.
 */
export async function deleteCloudAccount(
  storage: Storage | null = browserStorage(),
): Promise<DeleteAccountResult> {
  const supabase = getSupabase()
  if (!supabase) {
    return { ok: false, error: CLOUD_NOT_CONFIGURED_ERROR }
  }

  let data: unknown = null
  let error: unknown = null
  try {
    const response = await supabase.functions.invoke(DELETE_ACCOUNT_FUNCTION, { method: 'POST' })
    data = response.data
    error = response.error
  } catch (caught) {
    return { ok: false, error: deleteAccountErrorMessage(caught) }
  }

  if (error) {
    return { ok: false, error: deleteAccountErrorMessage(error, data) }
  }
  if (!isOkResponse(data)) {
    return { ok: false, error: deleteAccountErrorMessage(null, data) }
  }

  try {
    await useCloudAuth.getState().signOut()
  } catch {
    // La cuenta ya se borró en la nube: las claves locales se limpian igual.
  }
  clearAccountSyncKeys(storage)
  return { ok: true }
}
