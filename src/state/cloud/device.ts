import { getSupabase } from './client'

/**
 * Identidad del dispositivo (F6, §9.1): un uuid estable y una etiqueta
 * automática según navegador + sistema ("Chrome en Windows", "Safari en
 * iPhone"). Vive en `yuyito.device` (localStorage), fuera de PersistedV10.
 * El nombre se puede editar desde Ajustes → Cuenta (F7).
 */

export const DEVICE_KEY = 'yuyito.device'
export const DEVICE_LABEL_MAX_LENGTH = 100

export interface DeviceIdentity {
  id: string
  label: string
}

function browserStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

/** Navegador legible a partir del User-Agent (sin dependencias). */
export function detectBrowser(userAgent: string): string {
  const ua = userAgent || ''
  if (/Edg\//i.test(ua) || /\bEdge\//i.test(ua)) {
    return 'Edge'
  }
  if (/OPR\/|Opera/i.test(ua)) {
    return 'Opera'
  }
  if (/Firefox\/|FxiOS/i.test(ua)) {
    return 'Firefox'
  }
  if (/Chrome\/|CriOS/i.test(ua)) {
    return 'Chrome'
  }
  if (/Safari\//i.test(ua)) {
    return 'Safari'
  }
  return 'Navegador'
}

/** Sistema legible a partir del User-Agent. */
export function detectSystem(userAgent: string): string {
  const ua = userAgent || ''
  if (/iPhone/i.test(ua)) {
    return 'iPhone'
  }
  if (/iPad/i.test(ua)) {
    return 'iPad'
  }
  if (/Android/i.test(ua)) {
    return 'Android'
  }
  if (/Windows/i.test(ua)) {
    return 'Windows'
  }
  if (/Macintosh|Mac OS X/i.test(ua)) {
    return 'macOS'
  }
  if (/CrOS/i.test(ua)) {
    return 'ChromeOS'
  }
  if (/Linux/i.test(ua)) {
    return 'Linux'
  }
  return 'este dispositivo'
}

/** Etiqueta automática del dispositivo, por ejemplo "Chrome en Windows". */
export function autoDeviceLabel(userAgent: string): string {
  const browser = detectBrowser(userAgent)
  const system = detectSystem(userAgent)
  if (system === 'este dispositivo') {
    return browser
  }
  return `${browser} en ${system}`
}

function newDeviceId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID()
    }
  } catch {
    // Sigue con el id por tiempo/aleatorio.
  }
  return `dev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

function cleanLabel(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }
  const trimmed = value.trim().slice(0, DEVICE_LABEL_MAX_LENGTH)
  return trimmed.length > 0 ? trimmed : null
}

export function validateDeviceIdentity(value: unknown): DeviceIdentity | null {
  if (typeof value !== 'object' || value === null) {
    return null
  }
  const record = value as Record<string, unknown>
  const id = typeof record.id === 'string' ? record.id.trim() : ''
  const label = cleanLabel(record.label)
  if (!id || !label) {
    return null
  }
  return { id: id.slice(0, DEVICE_LABEL_MAX_LENGTH), label }
}

export function readStoredDeviceIdentity(storage: Storage | null): DeviceIdentity | null {
  if (!storage) {
    return null
  }
  try {
    const raw = storage.getItem(DEVICE_KEY)
    if (!raw) {
      return null
    }
    return validateDeviceIdentity(JSON.parse(raw))
  } catch {
    return null
  }
}

export function writeStoredDeviceIdentity(
  identity: DeviceIdentity,
  storage: Storage | null,
): boolean {
  if (!storage) {
    return false
  }
  try {
    storage.setItem(DEVICE_KEY, JSON.stringify({ id: identity.id, label: identity.label }))
    return true
  } catch {
    return false
  }
}

let cached: DeviceIdentity | null = null

/**
 * Devuelve la identidad estable del dispositivo creándola y guardándola en
 * `yuyito.device` si todavía no existe o está dañada. Si localStorage no está
 * disponible, la mantiene en memoria para que la sesión igual funcione.
 */
export function ensureDeviceIdentity(
  storage: Storage | null = browserStorage(),
  userAgent: string | null = typeof navigator === 'undefined' ? '' : (navigator.userAgent ?? ''),
): DeviceIdentity {
  const stored = readStoredDeviceIdentity(storage)
  if (stored) {
    cached = stored
    return stored
  }
  if (cached) {
    // localStorage bloqueado o lleno: reusar la identidad de esta pestaña.
    writeStoredDeviceIdentity(cached, storage)
    return cached
  }
  const identity: DeviceIdentity = {
    id: newDeviceId(),
    label: autoDeviceLabel(userAgent ?? ''),
  }
  cached = identity
  writeStoredDeviceIdentity(identity, storage)
  return identity
}

/** Limpia un nombre de dispositivo (recorta espacios y limita el largo). */
export function normalizeDeviceLabel(value: unknown): string | null {
  return cleanLabel(value)
}

/**
 * Cambia el nombre del dispositivo local conservando su uuid y sin tocar
 * `yuyito` (PersistedV10). Devuelve la identidad nueva o `null` si el nombre
 * queda vacío.
 */
export function setStoredDeviceLabel(
  label: string,
  storage: Storage | null = browserStorage(),
  userAgent: string | null = typeof navigator === 'undefined' ? '' : (navigator.userAgent ?? ''),
): DeviceIdentity | null {
  const cleaned = cleanLabel(label)
  if (!cleaned) {
    return null
  }
  const current = ensureDeviceIdentity(storage, userAgent ?? '')
  if (current.label === cleaned) {
    return current
  }
  const next: DeviceIdentity = { id: current.id, label: cleaned }
  cached = next
  writeStoredDeviceIdentity(next, storage)
  return next
}

/** Solo para tests: olvida la identidad en memoria. */
export function resetDeviceIdentityCache(): void {
  cached = null
}

/**
 * Upsert del dispositivo en `public.devices` con `register_device` (0001).
 * Nunca bloquea ni rompe el guardado local: si no hay red o sesión, el
 * nombre queda igual en `yuyito.device`.
 */
export function registerDeviceInCloud(
  identity: DeviceIdentity,
  supabase: ReturnType<typeof getSupabase> = getSupabase(),
): void {
  if (!supabase) {
    return
  }
  try {
    const result: unknown = supabase.rpc('register_device', {
      p_device_id: identity.id,
      p_label: identity.label,
    })
    // El builder de PostgREST es un thenable perezoso y no tiene `.catch`:
    // hay que encadenar `.then` (o envolverlo en Promise.resolve) para que
    // el pedido se envíe de verdad.
    void Promise.resolve(result as PromiseLike<unknown>).then(
      () => {},
      () => {},
    )
  } catch {
    // El nombre en la nube es cosmético: el local ya quedó guardado.
  }
}
