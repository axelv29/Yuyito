import {
  CONFLICT_MESSAGE,
  openCloudAdoption,
  planAdoption,
  readCloudOwnerId,
  saveStateToCloud,
  useCloudAdopt,
  writeCloudOwnerId,
  type SaveResult,
} from './adopt'
import { useCloudRead } from './readStatus'
import { getOwnershipSyncBridge } from './ownershipCore'
import { canonicalStringify, composeAdoptedState, snapshotPersisted, syncableState } from './state'
import { currentLocalSyncData, writeMergedLocalSyncMeta } from './syncMeta'
import {
  clearCloudBaseline,
  clearPendingWrite,
  getCloudBaseline,
  isBrowserOffline,
  readLastUploadForUser,
  readPendingWrite,
  recordCloudUpload,
  setCloudBaseline,
  setCloudBaselineRaw,
  setCloudSyncStatus,
  useCloudSync,
  writePendingWrite,
  type CloudBaseline,
} from './syncCore'
import { useStore } from '@/state/store'
import type { PersistedV10 } from '@/state/types'

export const CLOUD_SYNC_DEBOUNCE_MS = 1500
export const CLOUD_SYNC_RETRY_BASE_MS = 2000
export const CLOUD_SYNC_RETRY_MAX_MS = 30000

const CONNECTION_ERROR =
  'No pudimos conectarnos con la nube. Tus datos siguen intactos en este dispositivo; probá de nuevo cuando vuelva la conexión.'

let activeUserId: string | null = null
let listenersStarted = false
let debounceTimer: ReturnType<typeof setTimeout> | null = null
let retryTimer: ReturnType<typeof setTimeout> | null = null
let retryAttempt = 0
let uploading = false
let syncRun = 0
let silentLocalChange = false

/**
 * Aplica un cambio local que no debe generar subida pendiente (por ejemplo,
 * soltar el active al perder el control o adoptar un snapshot remoto limpio).
 */
export function runCloudSilent(fn: () => void): void {
  const previous = silentLocalChange
  silentLocalChange = true
  try {
    fn()
  } finally {
    silentLocalChange = previous
  }
}

function clearDebounceTimer(): void {
  if (debounceTimer !== null) {
    clearTimeout(debounceTimer)
    debounceTimer = null
  }
}

function clearRetryTimer(): void {
  if (retryTimer !== null) {
    clearTimeout(retryTimer)
    retryTimer = null
  }
}

function clearTimers(): void {
  clearDebounceTimer()
  clearRetryTimer()
}

function scheduleDebounce(): void {
  clearDebounceTimer()
  debounceTimer = setTimeout(() => {
    debounceTimer = null
    void flushPending()
  }, CLOUD_SYNC_DEBOUNCE_MS)
}

function scheduleRetry(): void {
  clearRetryTimer()
  retryAttempt += 1
  const delay = Math.min(
    CLOUD_SYNC_RETRY_BASE_MS * 2 ** (retryAttempt - 1),
    CLOUD_SYNC_RETRY_MAX_MS,
  )
  retryTimer = setTimeout(() => {
    retryTimer = null
    if (getCloudBaseline().userId) {
      void flushPending()
    }
  }, delay)
}

function localSnapshot(): PersistedV10 {
  return snapshotPersisted(useStore.getState())
}

function localSyncJson(state: PersistedV10): string {
  return canonicalStringify(syncableState(state))
}

function handleStoreChange(state: ReturnType<typeof useStore.getState>): void {
  if (silentLocalChange) {
    return
  }
  const base = getCloudBaseline()
  if (!base.userId) {
    return
  }
  const snapshot = snapshotPersisted(state)
  const json = localSyncJson(snapshot)
  if (json === base.syncedJson) {
    if (uploading) {
      return
    }
    clearTimers()
    clearPendingWrite()
    setCloudSyncStatus(isBrowserOffline() ? 'offline' : 'saved', null)
    return
  }

  writePendingWrite(base.userId, snapshot, base.revision)
  if (isBrowserOffline()) {
    clearDebounceTimer()
    setCloudSyncStatus('offline', null)
    return
  }
  if (!uploading) {
    setCloudSyncStatus('syncing', null)
  }
  scheduleDebounce()
}

function reofferAfterConflict(
  userId: string,
  result: Extract<SaveResult, { kind: 'conflict' }>,
): void {
  const local = localSnapshot()
  const plan = planAdoption({
    local,
    remote: { kind: 'valid', state: result.state },
    revision: result.revision,
    schemaVersion: result.schemaVersion,
    ownerId: readCloudOwnerId(),
    userId,
    remoteMeta: result.entityMeta,
    remoteTombstones: result.tombstones,
  })
  if (plan.action === 'ask') {
    openCloudAdoption(plan.offer, userId)
    useCloudAdopt.setState({ error: CONFLICT_MESSAGE })
    return
  }
  if (plan.action === 'adopt') {
    writeCloudOwnerId(userId)
    writeMergedLocalSyncMeta(
      { entityMeta: result.entityMeta, tombstones: result.tombstones },
      Date.now(),
    )
    setCloudBaseline(userId, result.revision, plan.state)
    useStore.setState({
      ...composeAdoptedState(plan.state, useStore.getState()),
      pendingBreak: false,
      pendingOpenContinue: false,
      notice: null,
    })
    useStore.getState().reconcile(Date.now())
    setCloudSyncStatus('saved', null)
    return
  }
  if (plan.markOwner) {
    writeCloudOwnerId(userId)
  }
  writeMergedLocalSyncMeta(
    { entityMeta: result.entityMeta, tombstones: result.tombstones },
    Date.now(),
  )
  setCloudBaseline(userId, result.revision, result.state)
  setCloudSyncStatus('saved', null)
}

async function flushPending(): Promise<void> {
  const base = getCloudBaseline()
  if (!base.userId || uploading) {
    return
  }
  const pending = readPendingWrite()
  if (!pending || pending.userId !== base.userId) {
    const snapshot = localSnapshot()
    const json = localSyncJson(snapshot)
    if (json === base.syncedJson) {
      clearPendingWrite()
      setCloudSyncStatus(isBrowserOffline() ? 'offline' : 'saved', null)
    } else {
      writePendingWrite(base.userId, snapshot, base.revision)
      if (isBrowserOffline()) {
        setCloudSyncStatus('offline', null)
      } else {
        scheduleDebounce()
      }
    }
    return
  }

  if (isBrowserOffline()) {
    setCloudSyncStatus('offline', null)
    return
  }

  const run = syncRun
  const userId = base.userId

  // F6: antes de subir un pomodoro activo, reclamar el contrato con CAS.
  const bridge = getOwnershipSyncBridge()
  if (bridge && pending.state.active !== null) {
    let verdict
    try {
      verdict = await bridge.beforeActiveSave(pending.state)
    } catch {
      verdict = { action: 'proceed' as const }
    }
    if (run !== syncRun || getCloudBaseline().userId !== userId) {
      return
    }
    if (verdict.action === 'abort') {
      if (verdict.clearPending) {
        clearPendingWrite()
      }
      setCloudSyncStatus(verdict.status, verdict.message)
      return
    }
    if (verdict.action === 'retry') {
      setCloudSyncStatus('offline', verdict.message)
      scheduleRetry()
      return
    }
  }

  uploading = true
  clearTimers()
  setCloudSyncStatus('syncing', null)

  let result: SaveResult
  try {
    const syncData = currentLocalSyncData(Date.now())
    result = await saveStateToCloud(pending.revision ?? base.revision, pending.state, syncData)
  } catch {
    result = { kind: 'failed', message: CONNECTION_ERROR, reason: 'offline' }
  }

  // Si cambió la cuenta o se detuvo la sincronización, la respuesta vieja se ignora.
  if (run !== syncRun || getCloudBaseline().userId !== userId) {
    return
  }
  uploading = false

  if (result.kind === 'owner_lost') {
    let message = 'El pomodoro sigui? en otro dispositivo.'
    if (bridge) {
      try {
        message = await bridge.onOwnerLost(result.payload)
      } catch {
        // El aviso genérico alcanza; el estado local ya se soltó.
      }
    }
    clearPendingWrite()
    setCloudSyncStatus('error', message)
    return
  }

  if (result.kind === 'saved') {
    retryAttempt = 0
    setCloudBaseline(userId, result.revision, pending.state)
    recordCloudUpload(userId)
    if (bridge) {
      // Late o libera el contrato sin bloquear el indicador de subida.
      void bridge.afterSave(pending.state).catch(() => {})
    }
    const uploadedJson = localSyncJson(pending.state)
    const snapshot = localSnapshot()
    if (localSyncJson(snapshot) !== uploadedJson) {
      writePendingWrite(userId, snapshot, result.revision)
      if (isBrowserOffline()) {
        setCloudSyncStatus('offline', null)
      } else {
        setCloudSyncStatus('syncing', null)
        scheduleDebounce()
      }
      return
    }
    clearPendingWrite()
    setCloudSyncStatus(isBrowserOffline() ? 'offline' : 'saved', null)
    return
  }

  if (result.kind === 'conflict') {
    retryAttempt = 0
    clearTimers()
    clearPendingWrite()
    clearCloudBaseline()
    setCloudSyncStatus('conflict', CONFLICT_MESSAGE)
    reofferAfterConflict(userId, result)
    return
  }

  if (result.kind === 'future') {
    retryAttempt = 0
    clearTimers()
    clearPendingWrite()
    clearCloudBaseline()
    useCloudRead.setState({
      phase: 'done',
      writesBlocked: true,
      notice: { kind: 'future', version: result.version },
    })
    setCloudSyncStatus('idle', null)
    return
  }

  // Falló la subida: la escritura pendiente se conserva para reintentar.
  const offline = result.reason === 'offline' || isBrowserOffline()
  setCloudSyncStatus(offline ? 'offline' : 'error', result.message)
  if (result.reason === 'offline' || result.reason === 'generic') {
    scheduleRetry()
  }
}

/** Fuerza un intento inmediato de subir lo pendiente (F6 tras reclamar control). */
export async function flushCloudPending(userId: string): Promise<void> {
  if (getCloudBaseline().userId !== userId) {
    return
  }
  await flushPending()
}

/** Reanuda una escritura pendiente guardada en una sesión anterior (F4). */
export function resumePendingCloudUpload(userId: string): boolean {
  const pending = readPendingWrite()
  if (!pending || pending.userId !== userId) {
    return false
  }
  ensureListeners()
  activeUserId = userId
  clearTimers()
  retryAttempt = 0
  const restored: CloudBaseline = {
    userId,
    revision: pending.revision,
    syncedJson: null,
  }
  setCloudBaselineRaw(restored)
  if (isBrowserOffline()) {
    setCloudSyncStatus('offline', null)
    return true
  }
  setCloudSyncStatus('syncing', null)
  void flushPending()
  return true
}

function handleOnline(): void {
  retryAttempt = 0
  clearRetryTimer()
  const base = getCloudBaseline()
  if (base.userId) {
    const snapshot = localSnapshot()
    if (localSyncJson(snapshot) !== base.syncedJson) {
      writePendingWrite(base.userId, snapshot, base.revision)
    }
    if (readPendingWrite()) {
      void flushPending()
    } else if (useCloudSync.getState().status === 'offline') {
      setCloudSyncStatus('saved', null)
    }
    return
  }
  if (activeUserId && resumePendingCloudUpload(activeUserId)) {
    return
  }
  if (useCloudSync.getState().status === 'offline') {
    setCloudSyncStatus('saved', null)
  }
}

function handleOffline(): void {
  if (getCloudBaseline().userId || activeUserId) {
    clearRetryTimer()
    setCloudSyncStatus('offline', null)
  }
}

function ensureListeners(): void {
  if (!listenersStarted) {
    listenersStarted = true
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('online', handleOnline)
      window.addEventListener('offline', handleOffline)
    }
    useStore.subscribe((state) => {
      handleStoreChange(state)
    })
  }
}

/** Arma la sincronización automática al iniciar sesión con la cuenta indicada. */
export function startCloudSync(userId: string): void {
  ensureListeners()
  syncRun += 1
  clearTimers()
  uploading = false
  retryAttempt = 0
  clearCloudBaseline()
  activeUserId = userId
  useCloudSync.setState({ lastUpload: readLastUploadForUser(userId) })
  setCloudSyncStatus(isBrowserOffline() ? 'offline' : 'idle', null)
}

/** Detiene la sincronización sin borrar la escritura pendiente. */
export function stopCloudSync(): void {
  activeUserId = null
  syncRun += 1
  clearTimers()
  uploading = false
  retryAttempt = 0
  clearCloudBaseline()
  useCloudSync.setState({ lastUpload: null })
  setCloudSyncStatus('idle', null)
}
