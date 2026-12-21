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
import { cloudDocumentBytes } from './size'
import { canonicalStringify, composeAdoptedState, snapshotPersisted, syncableState } from './state'
import {
  currentLocalSyncData,
  emptyLocalSyncData,
  readLocalSyncMeta,
  writeLocalSyncMeta,
  writeMergedLocalSyncMeta,
} from './syncMeta'
import {
  readAccountActiveUserId,
  readLocalProfile,
  takeOverAccountProfile,
} from './localProfile'
import { broadcastTabMessage, initTabSync, isTabLeader, stopTabSync } from './tabSync'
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
import { isPersistedState, PERSIST_VERSION, STORAGE_KEY } from '@/state/persist'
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
let applyingSharedState = false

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

function updateDocumentBytes(state: PersistedV10 = localSnapshot()): void {
  const bytes = cloudDocumentBytes(state)
  if (useCloudSync.getState().documentBytes !== bytes) {
    useCloudSync.setState({ documentBytes: bytes })
  }
}

/**
 * Última versión persistida en `localStorage` (la comparten todas las
 * pestañas del navegador). Si no se puede leer, cae al estado en memoria.
 */
function sharedLocalSnapshot(): PersistedV10 {
  try {
    if (typeof localStorage === 'undefined') {
      return localSnapshot()
    }
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) {
      return localSnapshot()
    }
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null) {
      return localSnapshot()
    }
    const envelope = parsed as { state?: unknown; version?: unknown }
    if (envelope.version !== PERSIST_VERSION) {
      return localSnapshot()
    }
    if (!isPersistedState(envelope.state)) {
      return localSnapshot()
    }
    return snapshotPersisted(envelope.state)
  } catch {
    return localSnapshot()
  }
}

/**
 * Relee el guardado compartido cuando otra pestaña cambia algo. Se hace en
 * silencio: la pestaña que originó el cambio ya dejó su escritura pendiente.
 */
function adoptSharedLocalState(): void {
  if (applyingSharedState) {
    return
  }
  applyingSharedState = true
  let result: Promise<void> | void
  try {
    result = useStore.persist.rehydrate()
  } catch {
    applyingSharedState = false
    return
  }
  void Promise.resolve(result).then(
    () => {
      applyingSharedState = false
      updateDocumentBytes()
    },
    () => {
      applyingSharedState = false
    },
  )
}

function applySyncedStateSilently(state: PersistedV10): void {
  const current = snapshotPersisted(useStore.getState())
  if (canonicalStringify(current) === canonicalStringify(state)) {
    return
  }
  const live = useStore.getState()
  runCloudSilent(() => {
    useStore.setState({
      ...snapshotPersisted(state),
      pendingBreak: live.pendingBreak,
      pendingOpenContinue: live.pendingOpenContinue,
      notice: live.notice,
    })
  })
}

function handleTabUploaded(message: {
  userId: string
  revision: number
  state: PersistedV10
  forceSync?: boolean
}): void {
  if (activeUserId !== message.userId) {
    return
  }
  const base = getCloudBaseline()
  if (base.userId !== null && base.userId !== message.userId) {
    return
  }
  if (useCloudRead.getState().writesBlocked) {
    return
  }
  if (!message.forceSync && base.revision !== null && message.revision <= base.revision) {
    return
  }

  if (message.forceSync) {
    // Resolución de un conflicto o adopción explícita: la líder ya decidió el
    // estado común, así que las seguidoras lo adoptan aunque su copia local
    // fuera distinta.
    setCloudBaseline(message.userId, message.revision, message.state)
    applySyncedStateSilently(message.state)
    clearPendingWrite()
    useCloudSync.setState({
      lastUpload: readLastUploadForUser(message.userId),
      documentBytes: cloudDocumentBytes(message.state),
    })
    setCloudSyncStatus(isBrowserOffline() ? 'offline' : 'saved', null)
    return
  }

  const uploadedJson = localSyncJson(message.state)
  const latest = sharedLocalSnapshot()
  setCloudBaseline(message.userId, message.revision, message.state)
  useCloudSync.setState({ lastUpload: readLastUploadForUser(message.userId) })
  if (localSyncJson(latest) !== uploadedJson) {
    // Otra pestaña cambió algo mientras la líder subía: queda pendiente sobre
    // la revisión nueva y se pide otra subida.
    writePendingWrite(message.userId, latest, message.revision)
    updateDocumentBytes(latest)
    if (isBrowserOffline()) {
      setCloudSyncStatus('offline', null)
    } else {
      setCloudSyncStatus('syncing', null)
      scheduleDebounce()
    }
    return
  }

  applySyncedStateSilently(message.state)
  const pending = readPendingWrite()
  if (
    pending &&
    pending.userId === message.userId &&
    localSyncJson(pending.state) !== uploadedJson
  ) {
    writePendingWrite(message.userId, pending.state, message.revision)
    updateDocumentBytes(pending.state)
    if (isBrowserOffline()) {
      setCloudSyncStatus('offline', null)
    } else {
      setCloudSyncStatus('syncing', null)
      scheduleDebounce()
    }
    return
  }
  clearPendingWrite()
  updateDocumentBytes(message.state)
  setCloudSyncStatus(isBrowserOffline() ? 'offline' : 'saved', null)
}

function handleTabConflict(userId: string): void {
  if (activeUserId !== userId) {
    return
  }
  clearTimers()
  clearPendingWrite()
  clearCloudBaseline()
  setCloudSyncStatus('conflict', CONFLICT_MESSAGE)
}

function handleStoreChange(state: ReturnType<typeof useStore.getState>): void {
  updateDocumentBytes(snapshotPersisted(state))
  if (silentLocalChange || applyingSharedState) {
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
  broadcastTabMessage({ type: 'local-change' })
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
    takeOverAccountProfile(userId, local, readLocalSyncMeta())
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
    broadcastTabMessage({
      type: 'uploaded',
      userId,
      revision: result.revision,
      state: plan.state,
      forceSync: true,
    })
    return
  }
  takeOverAccountProfile(userId, local, readLocalSyncMeta())
  if (plan.markOwner) {
    writeCloudOwnerId(userId)
  }
  writeMergedLocalSyncMeta(
    { entityMeta: result.entityMeta, tombstones: result.tombstones },
    Date.now(),
  )
  setCloudBaseline(userId, result.revision, result.state)
  setCloudSyncStatus('saved', null)
  broadcastTabMessage({
    type: 'uploaded',
    userId,
    revision: result.revision,
    state: result.state,
    forceSync: true,
  })
}

async function flushPending(): Promise<void> {
  const base = getCloudBaseline()
  if (!base.userId || uploading) {
    return
  }
  if (!isTabLeader()) {
    // Una sola pestaña sube: la seguidora le pide a la líder que lo haga.
    broadcastTabMessage({ type: 'pending', userId: base.userId })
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
    let message = 'El pomodoro siguió en otro dispositivo.'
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
    broadcastTabMessage({
      type: 'uploaded',
      userId,
      revision: result.revision,
      state: pending.state,
    })
    const uploadedJson = localSyncJson(pending.state)
    // Se mira el guardado compartido: otra pestaña pudo cambiar mientras la
    // líder esperaba la respuesta.
    const latest = sharedLocalSnapshot()
    const latestPending = readPendingWrite()
    let newer: PersistedV10 | null = null
    if (localSyncJson(latest) !== uploadedJson) {
      newer = latest
    } else if (
      latestPending &&
      latestPending.userId === userId &&
      localSyncJson(latestPending.state) !== uploadedJson
    ) {
      newer = latestPending.state
    }
    if (newer) {
      writePendingWrite(userId, newer, result.revision)
      updateDocumentBytes(newer)
      if (isBrowserOffline()) {
        setCloudSyncStatus('offline', null)
      } else {
        setCloudSyncStatus('syncing', null)
        scheduleDebounce()
      }
      return
    }
    clearPendingWrite()
    updateDocumentBytes(pending.state)
    setCloudSyncStatus(isBrowserOffline() ? 'offline' : 'saved', null)
    return
  }

  if (result.kind === 'conflict') {
    retryAttempt = 0
    clearTimers()
    clearPendingWrite()
    clearCloudBaseline()
    setCloudSyncStatus('conflict', CONFLICT_MESSAGE)
    broadcastTabMessage({ type: 'conflict', userId })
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

  // Al volver a entrar con una escritura pendiente, el navegador puede estar
  // en su perfil local: se guarda ese perfil y la cuenta recupera el suyo.
  const wasAccountActive = readAccountActiveUserId() !== null
  const hadLocalProfile = readLocalProfile() !== null
  const ownerId = readCloudOwnerId()
  const activeBefore = localSnapshot()
  const activeSyncBefore = readLocalSyncMeta()
  if (!wasAccountActive) {
    takeOverAccountProfile(userId, activeBefore, activeSyncBefore)
  }
  if (pending.sync) {
    writeLocalSyncMeta(pending.sync)
  } else if (!wasAccountActive && !(!hadLocalProfile && ownerId === userId)) {
    writeLocalSyncMeta(emptyLocalSyncData())
  }
  if (canonicalStringify(activeBefore) !== canonicalStringify(pending.state)) {
    const next = composeAdoptedState(pending.state, activeBefore)
    useStore.setState({
      ...next,
      pendingBreak: false,
      pendingOpenContinue: false,
      notice: null,
    })
    useStore.getState().reconcile(Date.now())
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
  updateDocumentBytes(pending.state)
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
    updateDocumentBytes(snapshot)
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
  applyingSharedState = false
  retryAttempt = 0
  clearCloudBaseline()
  activeUserId = userId
  updateDocumentBytes()
  useCloudSync.setState({ lastUpload: readLastUploadForUser(userId) })
  initTabSync({
    onFlushRequested: (requestedUserId) => {
      if (activeUserId === requestedUserId && getCloudBaseline().userId === requestedUserId) {
        void flushPending()
      }
    },
    onUploaded: (message) => handleTabUploaded(message),
    onConflict: (conflictUserId) => handleTabConflict(conflictUserId),
    onLocalChange: () => adoptSharedLocalState(),
    onBecameLeader: () => {
      if (
        activeUserId !== null &&
        getCloudBaseline().userId === activeUserId &&
        readPendingWrite()?.userId === activeUserId
      ) {
        void flushPending()
      }
    },
  })
  setCloudSyncStatus(isBrowserOffline() ? 'offline' : 'idle', null)
}

/** Detiene la sincronización sin borrar la escritura pendiente. */
export function stopCloudSync(): void {
  activeUserId = null
  syncRun += 1
  clearTimers()
  uploading = false
  applyingSharedState = false
  retryAttempt = 0
  clearCloudBaseline()
  stopTabSync()
  useCloudSync.setState({ lastUpload: null, documentBytes: 0 })
  setCloudSyncStatus('idle', null)
}
