import { create } from 'zustand'
import { normalizeEntityMeta, normalizeTombstones } from '@/logic/merge'
import { canonicalStringify, snapshotPersisted, syncableState } from './state'
import { cloudDocumentBytes } from './size'
import { isPersistedState } from '@/state/persist'
import type { LocalSyncData } from './syncMeta'
import type { PersistedV10 } from '@/state/types'

/** Estado visible y discreto de la subida automática (F4). */
export type CloudSyncStatus = 'idle' | 'saved' | 'syncing' | 'offline' | 'error' | 'conflict'

/** Última subida confirmada (F7), en `yuyito.last-sync`, fuera de PersistedV10. */
export interface LastUploadRecord {
  userId: string
  at: number
}

export interface CloudSyncState {
  status: CloudSyncStatus
  message: string | null
  lastUpload: LastUploadRecord | null
  /** Tamaño estimado del último documento sincronizable (F9). */
  documentBytes: number
}

export function initialCloudSyncState(): CloudSyncState {
  return { status: 'idle', message: null, lastUpload: null, documentBytes: 0 }
}

export const useCloudSync = create<CloudSyncState>(() => initialCloudSyncState())

export function setCloudSyncStatus(status: CloudSyncStatus, message: string | null = null): void {
  const current = useCloudSync.getState()
  if (current.status === status && current.message === message) {
    return
  }
  useCloudSync.setState({ status, message })
}

/* -------------------------------------------------------------------------- */
/* Última subida (F7)                                                         */
/* -------------------------------------------------------------------------- */

export const LAST_UPLOAD_KEY = 'yuyito.last-sync'

function browserStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

export function validateLastUpload(value: unknown): LastUploadRecord | null {
  if (typeof value !== 'object' || value === null) {
    return null
  }
  const record = value as Record<string, unknown>
  if (typeof record.userId !== 'string' || record.userId.length === 0) {
    return null
  }
  if (typeof record.at !== 'number' || !Number.isFinite(record.at) || record.at <= 0) {
    return null
  }
  return { userId: record.userId, at: Math.trunc(record.at) }
}

export function readLastUpload(
  storage: Storage | null = browserStorage(),
): LastUploadRecord | null {
  if (!storage) {
    return null
  }
  try {
    const raw = storage.getItem(LAST_UPLOAD_KEY)
    if (!raw) {
      return null
    }
    return validateLastUpload(JSON.parse(raw))
  } catch {
    return null
  }
}

export function readLastUploadForUser(
  userId: string | null,
  storage: Storage | null = browserStorage(),
): LastUploadRecord | null {
  if (!userId) {
    return null
  }
  const record = readLastUpload(storage)
  return record && record.userId === userId ? record : null
}

export function writeLastUpload(
  record: LastUploadRecord,
  storage: Storage | null = browserStorage(),
): boolean {
  if (!storage) {
    return false
  }
  try {
    storage.setItem(LAST_UPLOAD_KEY, JSON.stringify({ userId: record.userId, at: record.at }))
    return true
  } catch {
    return false
  }
}

export function clearLastUpload(storage: Storage | null = browserStorage()): void {
  if (!storage) {
    return
  }
  try {
    if (storage.getItem(LAST_UPLOAD_KEY) !== null) {
      storage.removeItem(LAST_UPLOAD_KEY)
    }
  } catch {
    // Si no se puede borrar, el registro viejo se ignora al no coincidir la cuenta.
  }
}

/**
 * Anota una subida confirmada (hora local del dispositivo, por usuario) y la
 * refleja en el store para que Ajustes la muestre sin recargar.
 */
export function recordCloudUpload(
  userId: string,
  at: number = Date.now(),
  storage: Storage | null = browserStorage(),
): LastUploadRecord {
  const record: LastUploadRecord = { userId, at: Math.trunc(at) }
  writeLastUpload(record, storage)
  useCloudSync.setState({ lastUpload: record })
  return record
}

/* -------------------------------------------------------------------------- */
/* Escritura pendiente (una sola, el último estado sin subir)                 */
/* -------------------------------------------------------------------------- */

export const PENDING_KEY = 'yuyito.pending'

export interface PendingWrite {
  userId: string
  state: PersistedV10
  revision: number | null
  /** Metadata de fusión de la cuenta, para retomarla tras cerrar sesión (F5). */
  sync?: LocalSyncData
}

function normalizePendingSync(value: unknown): LocalSyncData | undefined {
  if (typeof value !== 'object' || value === null) {
    return undefined
  }
  const record = value as Record<string, unknown>
  return {
    entityMeta: normalizeEntityMeta(record.entityMeta),
    tombstones: normalizeTombstones(record.tombstones),
  }
}

function validRevision(value: unknown): number | null | undefined {
  if (value === null) {
    return null
  }
  if (typeof value === 'number' && Number.isInteger(value) && value >= 1) {
    return value
  }
  return undefined
}

export function validatePending(value: unknown): PendingWrite | null {
  if (typeof value !== 'object' || value === null) {
    return null
  }
  const record = value as Record<string, unknown>
  if (typeof record.userId !== 'string' || record.userId.length === 0) {
    return null
  }
  const revision = validRevision(record.revision)
  if (revision === undefined) {
    return null
  }
  if (!isPersistedState(record.state)) {
    return null
  }
  const sync = normalizePendingSync(record.sync)
  return sync
    ? { userId: record.userId, state: record.state, revision, sync }
    : { userId: record.userId, state: record.state, revision }
}

/**
 * Adjunta la metadata de fusión actual a una escritura pendiente existente,
 * para no perderla cuando el navegador vuelve a su perfil local al salir.
 */
export function attachPendingSync(
  sync: LocalSyncData,
  storage: Storage | null = browserStorage(),
): boolean {
  if (!storage) {
    return false
  }
  try {
    const raw = storage.getItem(PENDING_KEY)
    if (!raw) {
      return false
    }
    const pending = validatePending(JSON.parse(raw))
    if (!pending) {
      return false
    }
    storage.setItem(
      PENDING_KEY,
      JSON.stringify({
        userId: pending.userId,
        state: pending.state,
        revision: pending.revision,
        sync: {
          entityMeta: normalizeEntityMeta(sync.entityMeta),
          tombstones: normalizeTombstones(sync.tombstones),
        },
      }),
    )
    return true
  } catch {
    return false
  }
}

export function readPendingWrite(storage: Storage | null = browserStorage()): PendingWrite | null {
  if (!storage) {
    return null
  }
  try {
    const raw = storage.getItem(PENDING_KEY)
    if (!raw) {
      return null
    }
    return validatePending(JSON.parse(raw))
  } catch {
    return null
  }
}

export function writePendingWrite(
  userId: string,
  state: PersistedV10,
  revision: number | null,
  storage: Storage | null = browserStorage(),
): boolean {
  if (!storage) {
    return false
  }
  try {
    storage.setItem(
      PENDING_KEY,
      JSON.stringify({ userId, state: snapshotPersisted(state), revision }),
    )
    return true
  } catch {
    return false
  }
}

export function clearPendingWrite(storage: Storage | null = browserStorage()): void {
  if (!storage) {
    return
  }
  try {
    if (storage.getItem(PENDING_KEY) !== null) {
      storage.removeItem(PENDING_KEY)
    }
  } catch {
    // Si no se puede borrar, la escritura pendiente se reintenta o se ignora.
  }
}

/* -------------------------------------------------------------------------- */
/* Última versión confirmada en la nube                                       */
/* -------------------------------------------------------------------------- */

export interface CloudBaseline {
  userId: string | null
  revision: number | null
  syncedJson: string | null
}

let baseline: CloudBaseline = { userId: null, revision: null, syncedJson: null }

export function getCloudBaseline(): CloudBaseline {
  return baseline
}

export function setCloudBaseline(
  userId: string,
  revision: number | null,
  state: PersistedV10,
): void {
  baseline = {
    userId,
    revision,
    syncedJson: canonicalStringify(syncableState(state)),
  }
}

export function setCloudBaselineRaw(next: CloudBaseline): void {
  baseline = next
}

export function clearCloudBaseline(): void {
  baseline = { userId: null, revision: null, syncedJson: null }
}

export function isBrowserOffline(): boolean {
  try {
    return typeof navigator !== 'undefined' && navigator.onLine === false
  } catch {
    return false
  }
}

/**
 * Deja la sincronización armada tras una lectura, una decisión de F2 o una
 * subida confirmada: el estado local actual se considera igual al de la nube.
 */
export function armCloudSync(userId: string, revision: number | null, state: PersistedV10): void {
  setCloudBaseline(userId, revision, state)
  clearPendingWrite()
  useCloudSync.setState({
    lastUpload: readLastUploadForUser(userId),
    documentBytes: cloudDocumentBytes(state),
  })
  setCloudSyncStatus(isBrowserOffline() ? 'offline' : 'saved', null)
}
