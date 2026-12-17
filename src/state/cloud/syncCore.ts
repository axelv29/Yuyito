import { create } from 'zustand'
import { canonicalStringify, snapshotPersisted, syncableState } from './state'
import { isPersistedState } from '@/state/persist'
import type { PersistedV10 } from '@/state/types'

/** Estado visible y discreto de la subida automática (F4). */
export type CloudSyncStatus = 'idle' | 'saved' | 'syncing' | 'offline' | 'error' | 'conflict'

export interface CloudSyncState {
  status: CloudSyncStatus
  message: string | null
}

export function initialCloudSyncState(): CloudSyncState {
  return { status: 'idle', message: null }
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
/* Escritura pendiente (una sola, el último estado sin subir)                 */
/* -------------------------------------------------------------------------- */

export const PENDING_KEY = 'yuyito.pending'

export interface PendingWrite {
  userId: string
  state: PersistedV10
  revision: number | null
}

function browserStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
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
  return { userId: record.userId, state: record.state, revision }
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
  setCloudSyncStatus(isBrowserOffline() ? 'offline' : 'saved', null)
}
