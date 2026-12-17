import {
  abandonPomodoro,
  claimPomodoroOwner,
  fetchPomodoroContract,
  heartbeatPomodoro,
  releasePomodoro,
  type ContractPayload,
  type RpcProblem,
} from './contract'
import {
  ensureDeviceIdentity,
  registerDeviceInCloud,
  setStoredDeviceLabel,
  type DeviceIdentity,
} from './device'
import {
  FOLLOWER_REFRESH_MS,
  HEARTBEAT_INTERVAL_MS,
  isFollowerMode,
  modeFromOwnership,
  ownerDisplayLabel,
  promptKey,
  setOwnershipSyncBridge,
  useOwnership,
  type OwnershipContract,
} from './ownershipCore'
import { refreshRemoteRow } from './read'
import {
  canonicalStringify,
  composeAdoptedState,
  interpretRemoteRow,
  snapshotPersisted,
  syncableState,
} from './state'
import { flushCloudPending, runCloudSilent } from './sync'
import {
  armCloudSync,
  clearPendingWrite,
  getCloudBaseline,
  readPendingWrite,
  writePendingWrite,
} from './syncCore'
import { useStore } from '@/state/store'
import type { PersistedV10 } from '@/state/types'

/**
 * Orquestador del dueño del pomodoro (F6, §9):
 * - registra el dispositivo al iniciar sesión y mantiene su contrato;
 * - late cada 30 s mientras hay un pomodoro propio y la pestaña está visible,
 *   y en cada subida confirmada;
 * - como seguidor refresca el contrato cada 20 s, al volver el foco o la
 *   visibilidad y al reconectar;
 * - traspasa, abandona y suelta el control con compare-and-swap en el servidor.
 */

let currentUserId: string | null = null
let heartbeatTimer: ReturnType<typeof setInterval> | null = null
let refreshTimer: ReturnType<typeof setInterval> | null = null
let listenersAttached = false
let heartbeatBusy = false
let refreshBusy = false

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

function normalizeContract(
  contract: OwnershipContract,
  previous: OwnershipContract,
): OwnershipContract {
  if (!contract.hasRemoteActive) {
    return {
      ...contract,
      ownerDeviceId: null,
      ownerLabel: null,
      remoteActiveId: null,
      fresh: false,
      heartbeatAtMs: null,
    }
  }
  const sameOwner = previous.ownerDeviceId === contract.ownerDeviceId
  return {
    ...contract,
    ownerLabel: contract.ownerLabel ?? (sameOwner ? previous.ownerLabel : null),
    remoteActiveId: contract.remoteActiveId ?? (sameOwner ? previous.remoteActiveId : null),
  }
}

function applyPayload(payload: ContractPayload): void {
  const core = useOwnership.getState()
  const normalized = normalizeContract(payload.contract, core.contract)
  core.applyContract({ ...normalized, loaded: true })
  if (!normalized.hasRemoteActive) {
    useOwnership.setState({ remoteActive: null })
  }
}

function markUnavailable(problem: RpcProblem, showNotice: boolean): void {
  if (problem.reason !== 'unavailable') {
    return
  }
  const core = useOwnership.getState()
  core.applyContract({ unavailable: true })
  if (showNotice) {
    core.setNotice({ kind: 'warning', text: problem.message })
  }
}

function isDocumentVisible(): boolean {
  if (typeof document === 'undefined') {
    return true
  }
  return document.visibilityState !== 'hidden'
}

function currentMode(active = useStore.getState().active) {
  return modeFromOwnership(useOwnership.getState(), active)
}

function isOwnerNow(): boolean {
  const active = useStore.getState().active
  return active !== null && currentMode(active) === 'owner'
}

function dropActiveSilently(): void {
  runCloudSilent(() => {
    useStore.setState({
      active: null,
      pendingBreak: false,
      pendingOpenContinue: false,
    })
  })
}

function lostMessage(contract: OwnershipContract, previous: OwnershipContract): string {
  const label = ownerDisplayLabel(
    contract.ownerLabel ??
      (previous.ownerDeviceId === contract.ownerDeviceId ? previous.ownerLabel : null),
    contract.ownerDeviceId,
  )
  return `El pomodoro siguió en «${label}».`
}

/**
 * El dispositivo perdió el control (otro reclamó el contrato o el servidor ya
 * no lo reconoce como dueño). Suelta el `active` local sin registrar nada ni
 * subirlo, guarda el aviso y queda libre.
 */
function handleLostOwner(payload: { contract: OwnershipContract }): string {
  const core = useOwnership.getState()
  const previous = core.contract
  const contract = normalizeContract(payload.contract, previous)
  const localActive = useStore.getState().active
  const cached = core.remoteActive
  const remoteOwnerActive =
    contract.hasRemoteActive &&
    contract.ownerDeviceId !== null &&
    contract.ownerDeviceId !== core.device.id
  const remoteActive = remoteOwnerActive
    ? localActive !== null &&
      (contract.remoteActiveId === null || localActive.id === contract.remoteActiveId)
      ? localActive
      : cached !== null &&
          (contract.remoteActiveId === null || cached.id === contract.remoteActiveId)
        ? cached
        : null
    : null
  const message = lostMessage(contract, previous)
  core.applyContract({ ...contract, loaded: true })
  useOwnership.setState({
    remoteActive,
    detached: remoteOwnerActive,
    dismissedKey: null,
    busy: null,
    error: null,
  })
  clearPendingWrite()
  dropActiveSilently()
  core.setNotice({ kind: 'warning', text: message })
  if (remoteOwnerActive && remoteActive === null && currentUserId) {
    // No teníamos el active remoto en memoria (por ejemplo al perder una
    // carrera al iniciar): traemos la fila para mostrar la card y el resumen.
    void refreshRemoteRow(currentUserId, Date.now()).catch(() => {})
  }
  return message
}

/** El servidor dice que ya no hay pomodoro activo: se cerró en otro lado. */
function handleInactiveWhileOwner(): void {
  // Si hay una subida pendiente con el active, el reclamo ya se hizo con
  // p_new_active y el servidor devuelve inactive hasta que la fila se guarde:
  // no hay que soltar el pomodoro local, se reintenta la subida.
  if (readPendingWrite()?.state.active != null) {
    return
  }
  const core = useOwnership.getState()
  dropActiveSilently()
  clearPendingWrite()
  core.applyContract({
    hasRemoteActive: false,
    ownerDeviceId: null,
    ownerLabel: null,
    remoteActiveId: null,
    fresh: false,
    heartbeatAtMs: null,
  })
  useOwnership.setState({
    remoteActive: null,
    detached: false,
    dismissedKey: null,
    busy: null,
    error: null,
  })
  core.setNotice({ kind: 'warning', text: 'El pomodoro se cerró en otro dispositivo.' })
}

/* -------------------------------------------------------------------------- */
/* Registro del dispositivo al iniciar sesión                                 */
/* -------------------------------------------------------------------------- */

export interface UpdateDeviceLabelOptions {
  /** Fuerza o evita el upsert en `public.devices`; por defecto, solo con sesión. */
  syncToCloud?: boolean
}

/**
 * Cambia el nombre del dispositivo actual (F7): conserva el uuid, actualiza
 * `yuyito.device` y el store de identidad (`useOwnership`), y con sesión
 * actualiza `public.devices` por `register_device` sin bloquear la UI ni
 * romper si falla la red. Devuelve `null` si el nombre queda vacío.
 */
export function updateDeviceLabel(
  label: string,
  options: UpdateDeviceLabelOptions = {},
): DeviceIdentity | null {
  const identity = setStoredDeviceLabel(label)
  if (!identity) {
    return null
  }
  const core = useOwnership.getState()
  core.setDevice(identity)
  if (core.contract.ownerDeviceId === identity.id) {
    core.applyContract({ ownerLabel: identity.label })
  }
  const syncToCloud = options.syncToCloud ?? currentUserId !== null
  if (syncToCloud) {
    registerDeviceInCloud(identity)
  }
  return identity
}

/* -------------------------------------------------------------------------- */
/* Latido del dueño                                                           */
/* -------------------------------------------------------------------------- */

async function heartbeatTick(): Promise<void> {
  const userId = currentUserId
  if (!userId || heartbeatBusy || !isDocumentVisible()) {
    return
  }
  const core = useOwnership.getState()
  if (core.contract.unavailable || core.device.id.length === 0) {
    return
  }
  if (!isOwnerNow()) {
    return
  }
  heartbeatBusy = true
  try {
    const result = await heartbeatPomodoro(core.device.id)
    if (currentUserId !== userId) {
      return
    }
    if (result.kind === 'ok') {
      applyPayload(result.payload)
      return
    }
    if (result.kind === 'lost') {
      handleLostOwner(result.payload)
      return
    }
    if (result.kind === 'inactive') {
      handleInactiveWhileOwner()
      return
    }
    markUnavailable(result, true)
  } finally {
    heartbeatBusy = false
  }
}

/* -------------------------------------------------------------------------- */
/* Refresco del contrato y de la fila remota                                  */
/* -------------------------------------------------------------------------- */

async function refreshOwnershipInternal(userId: string): Promise<void> {
  const core = useOwnership.getState()
  if (core.contract.unavailable) {
    return
  }
  const contractResult = await fetchPomodoroContract()
  if (currentUserId !== userId) {
    return
  }
  if (contractResult.kind === 'failed') {
    if (contractResult.reason === 'unavailable') {
      markUnavailable(contractResult, true)
    }
    return
  }
  applyPayload(contractResult.payload)
  if (currentUserId !== userId) {
    return
  }
  const after = useOwnership.getState()
  if (after.contract.ownerDeviceId === after.device.id && after.device.id.length > 0) {
    // Somos dueños: el latido es el encargado de mantener el contrato.
    return
  }
  await refreshRemoteRow(userId, Date.now())
}

async function refreshTick(): Promise<void> {
  if (!currentUserId || refreshBusy) {
    return
  }
  if (isOwnerNow()) {
    return
  }
  refreshBusy = true
  try {
    await refreshOwnershipInternal(currentUserId)
  } finally {
    refreshBusy = false
  }
}

/** Fuerza una lectura del contrato y, si corresponde, de la fila remota. */
export async function refreshOwnershipNow(force = false): Promise<void> {
  const userId = currentUserId
  if (!userId || refreshBusy) {
    return
  }
  if (!force && isOwnerNow()) {
    return
  }
  refreshBusy = true
  try {
    await refreshOwnershipInternal(userId)
  } finally {
    refreshBusy = false
  }
}

/* -------------------------------------------------------------------------- */
/* Acciones del usuario (tarjeta de decisión)                                 */
/* -------------------------------------------------------------------------- */

/** «Dejar que siga allá»: modo lectura para este pomodoro, sin tocar la nube. */
export function leaveItThere(): void {
  const core = useOwnership.getState()
  const active = useStore.getState().active ?? core.remoteActive
  if (active === null) {
    return
  }
  const mode = modeFromOwnership(core, useStore.getState().active)
  if (!isFollowerMode(mode)) {
    return
  }
  core.dismissPrompt(promptKey(active, core.contract))
}

/** Vuelve a mostrar la tarjeta de decisión si el pomodoro es de otro. */
export function showDecisionPrompt(): void {
  useOwnership.getState().showPrompt()
}

/** «Seguir acá» / «Tomar el control»: CAS sobre `active_owner` y subida inmediata. */
export async function takeControl(): Promise<void> {
  const userId = currentUserId
  if (!userId) {
    return
  }
  const core = useOwnership.getState()
  if (core.busy) {
    return
  }
  if (useStore.getState().active === null) {
    const observed = core.remoteActive
    if (observed === null) {
      core.setError('Ya no hay un pomodoro activo para tomar. Actualizamos tus datos.')
      void refreshOwnershipNow(true)
      return
    }
    runCloudSilent(() => {
      useStore.setState({ active: observed, pendingBreak: false, pendingOpenContinue: false })
    })
  }
  core.setBusy('claiming')
  core.setError(null)

  const result = await claimPomodoroOwner({
    deviceId: core.device.id,
    expectedOwner: core.contract.ownerDeviceId,
    newActive: false,
  })
  if (currentUserId !== userId) {
    return
  }
  const latest = useOwnership.getState()
  latest.setBusy(null)

  if (result.kind === 'claimed') {
    applyPayload(result.payload)
    const ownedActive = useStore.getState().active
    useOwnership.setState({
      remoteActive: ownedActive,
      detached: false,
      dismissedKey: null,
      error: null,
    })
    useOwnership.getState().applyContract({
      ownerDeviceId: core.device.id,
      ownerLabel: core.device.label,
      hasRemoteActive: ownedActive !== null,
      remoteActiveId: ownedActive?.id ?? null,
      fresh: true,
    })
    const now = Date.now()
    useStore.getState().reconcile(now)
    const base = getCloudBaseline()
    if (base.userId === userId) {
      writePendingWrite(userId, snapshotPersisted(useStore.getState()), base.revision)
      await flushCloudPending(userId)
    }
    return
  }

  if (result.kind === 'lost') {
    applyPayload(result.payload)
    useOwnership
      .getState()
      .setError('Otro dispositivo tomó el control primero. Actualizamos el estado del pomodoro.')
    return
  }

  if (result.kind === 'no_active') {
    useOwnership
      .getState()
      .setError('Ya no hay un pomodoro activo en la nube para tomar. Actualizamos tus datos.')
    void refreshOwnershipNow(true)
    return
  }

  if (result.reason === 'unavailable') {
    markUnavailable(result, true)
  }
  useOwnership.getState().setError(result.message)
}

/** «Abandonarlo»: cierra en la nube un pomodoro vencido/sin dueño, sin registrar nada local. */
export async function abandonRemote(): Promise<void> {
  const userId = currentUserId
  if (!userId) {
    return
  }
  const core = useOwnership.getState()
  if (core.busy) {
    return
  }
  core.setBusy('abandoning')
  core.setError(null)

  const result = await abandonPomodoro(core.device.id, core.contract.ownerDeviceId)
  if (currentUserId !== userId) {
    return
  }
  const latest = useOwnership.getState()
  latest.setBusy(null)

  if (result.kind === 'abandoned') {
    const interpretation = interpretRemoteRow({
      schema_version: result.schemaVersion,
      state: result.state,
    })
    const base = getCloudBaseline()
    const local = snapshotPersisted(useStore.getState())
    const detachedFree =
      latest.detached && base.userId === userId && !readPendingWrite() && local.active === null
    const clean =
      detachedFree ||
      (base.userId === userId &&
        !readPendingWrite() &&
        canonicalStringify(syncableState(local)) === base.syncedJson)
    if (clean && (interpretation.kind === 'valid' || interpretation.kind === 'recovered')) {
      const remote = interpretation.state
      runCloudSilent(() => {
        useStore.setState({
          ...composeAdoptedState(remote, useStore.getState()),
          pendingBreak: false,
          pendingOpenContinue: false,
          notice: null,
        })
      })
      armCloudSync(userId, result.revision, remote)
      if (interpretation.kind === 'valid' || interpretation.kind === 'recovered') {
        // El reconcile solo actúa si el estado abandonado dejó algo vencido.
        useStore.getState().reconcile(Date.now())
      }
    }
    useOwnership.getState().applyContract({
      hasRemoteActive: false,
      ownerDeviceId: null,
      ownerLabel: null,
      remoteActiveId: null,
      fresh: false,
      heartbeatAtMs: null,
      loaded: true,
    })
    useOwnership.setState({
      remoteActive: null,
      detached: false,
      dismissedKey: null,
      error: null,
    })
    return
  }

  if (result.kind === 'fresh' || result.kind === 'lost') {
    applyPayload(result.payload)
    useOwnership
      .getState()
      .setError(
        result.kind === 'fresh'
          ? 'El pomodoro sigue corriendo en otro dispositivo. Podés tomar el control o dejarlo allá.'
          : 'Otro dispositivo cambió el control. Revisá las opciones de nuevo.',
      )
    return
  }

  if (result.kind === 'inactive') {
    useOwnership.getState().applyContract({
      hasRemoteActive: false,
      ownerDeviceId: null,
      ownerLabel: null,
      remoteActiveId: null,
      fresh: false,
      heartbeatAtMs: null,
    })
    useOwnership.setState({ remoteActive: null, detached: false, dismissedKey: null })
    void refreshOwnershipNow(true)
    return
  }

  if (result.reason === 'unavailable') {
    markUnavailable(result, true)
  }
  useOwnership.getState().setError(result.message)
}

export function dismissOwnershipNotice(): void {
  useOwnership.getState().setNotice(null)
}

/* -------------------------------------------------------------------------- */
/* Puente con la subida automática (sync.ts)                                  */
/* -------------------------------------------------------------------------- */

const OWNERSHIP_RETRY_MESSAGE =
  'No pudimos confirmar el dueño del pomodoro en la nube. El pomodoro sigue en este dispositivo y se reintenta cuando se pueda.'

async function beforeActiveSave(state: PersistedV10): Promise<
  | {
      action: 'proceed'
    }
  | {
      action: 'abort'
      clearPending: boolean
      status: 'idle' | 'saved' | 'offline' | 'error' | 'conflict'
      message: string | null
    }
  | {
      action: 'retry'
      message: string
    }
> {
  const core = useOwnership.getState()
  const device = core.device
  if (!currentUserId || device.id.length === 0 || state.active === null) {
    return { action: 'proceed' }
  }
  const contract = core.contract
  if (contract.unavailable) {
    // Sin la migración 0002 la app sigue guardando como en F4 (las columnas
    // del contrato quedan en null y se reclama cuando esté disponible).
    return { action: 'proceed' }
  }
  const mode = modeFromOwnership(core, state.active)
  if (mode === 'owner') {
    return { action: 'proceed' }
  }
  const sameRemoteActive =
    contract.remoteActiveId !== null && contract.remoteActiveId === state.active.id
  if (isFollowerMode(mode) && sameRemoteActive) {
    // Seguidor subiendo el mismo pomodoro ajeno sin tocarlo.
    return { action: 'proceed' }
  }

  // Libre con un `active` nuevo (o un pomodoro sin dueño): reclamar con CAS.
  const result = await claimPomodoroOwner({
    deviceId: device.id,
    expectedOwner: contract.hasRemoteActive ? contract.ownerDeviceId : null,
    newActive: true,
  })
  if (!currentUserId) {
    return { action: 'proceed' }
  }

  if (result.kind === 'claimed') {
    const payloadContract = normalizeContract(result.payload.contract, core.contract)
    core.applyContract({
      ...payloadContract,
      ownerDeviceId: device.id,
      ownerLabel: device.label,
      hasRemoteActive: true,
      remoteActiveId: state.active.id,
      fresh: true,
      loaded: true,
      unavailable: false,
    })
    useOwnership.setState({
      remoteActive: state.active,
      detached: false,
      dismissedKey: null,
      error: null,
    })
    return { action: 'proceed' }
  }

  if (result.kind === 'lost') {
    const message = handleLostOwner(result.payload)
    return { action: 'abort', clearPending: true, status: 'error', message }
  }

  if (result.kind === 'no_active') {
    // Carrera sin estado activo en la nube: no asociar el active a un dueño
    // viejo; se reintenta con el próximo cambio.
    return { action: 'retry', message: OWNERSHIP_RETRY_MESSAGE }
  }

  if (result.reason === 'unavailable') {
    markUnavailable(result, true)
    return { action: 'proceed' }
  }
  if (result.reason === 'disabled' || result.reason === 'missing' || result.reason === 'invalid') {
    return { action: 'proceed' }
  }
  if (result.reason === 'session') {
    // Sin sesión válida no se sube el active (podría pisar el de otro), pero
    // el pomodoro local sigue intacto y pendiente.
    return { action: 'abort', clearPending: false, status: 'error', message: result.message }
  }
  return { action: 'retry', message: result.message }
}

async function afterSave(state: PersistedV10): Promise<void> {
  const userId = currentUserId
  const core = useOwnership.getState()
  if (!userId || core.device.id.length === 0 || core.contract.unavailable) {
    return
  }
  const device = core.device
  const contract = core.contract

  if (state.active !== null) {
    if (contract.ownerDeviceId !== device.id || !contract.hasRemoteActive) {
      return
    }
    const result = await heartbeatPomodoro(device.id)
    if (currentUserId !== userId) {
      return
    }
    if (result.kind === 'ok') {
      applyPayload(result.payload)
      return
    }
    if (result.kind === 'lost') {
      handleLostOwner(result.payload)
      return
    }
    if (result.kind === 'inactive') {
      handleInactiveWhileOwner()
      return
    }
    markUnavailable(result, true)
    return
  }

  if (contract.ownerDeviceId === device.id) {
    useOwnership.getState().applyContract({
      hasRemoteActive: false,
      ownerDeviceId: null,
      ownerLabel: null,
      remoteActiveId: null,
      fresh: false,
      heartbeatAtMs: null,
    })
    useOwnership.setState({ remoteActive: null, detached: false, dismissedKey: null })
    const result = await releasePomodoro(device.id)
    if (currentUserId !== userId) {
      return
    }
    if (result.kind === 'not_owner') {
      applyPayload(result.payload)
      return
    }
    if (result.kind === 'failed' && result.reason === 'unavailable') {
      markUnavailable(result, true)
    }
  }
}

setOwnershipSyncBridge({
  beforeActiveSave,
  afterSave,
  onOwnerLost: (payload) => handleLostOwner(payload),
})

/* -------------------------------------------------------------------------- */
/* Ciclo de vida y eventos                                                    */
/* -------------------------------------------------------------------------- */

function onForeground(): void {
  if (!currentUserId || !isDocumentVisible()) {
    return
  }
  if (isOwnerNow()) {
    void heartbeatTick()
    return
  }
  void refreshOwnershipNow(true)
}

function onOnline(): void {
  onForeground()
}

function attachListeners(): void {
  if (listenersAttached) {
    return
  }
  listenersAttached = true
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('online', onOnline)
    window.addEventListener('focus', onForeground)
  }
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', onForeground)
  }
}

function detachListeners(): void {
  if (!listenersAttached) {
    return
  }
  listenersAttached = false
  if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
    window.removeEventListener('online', onOnline)
    window.removeEventListener('focus', onForeground)
  }
  if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
    document.removeEventListener('visibilitychange', onForeground)
  }
}

/** Arranca el contrato del pomodoro para la cuenta indicada. */
export function initOwnership(userId: string): void {
  if (!userId) {
    return
  }
  if (currentUserId === userId && (heartbeatTimer !== null || refreshTimer !== null)) {
    return
  }
  stopOwnership()
  currentUserId = userId
  const device = ensureDeviceIdentity()
  useOwnership.getState().resetForAccountChange()
  useOwnership.getState().setDevice(device)
  attachListeners()
  registerDeviceInCloud(device)
  heartbeatTimer = setInterval(() => {
    void heartbeatTick()
  }, HEARTBEAT_INTERVAL_MS)
  refreshTimer = setInterval(() => {
    void refreshTick()
  }, FOLLOWER_REFRESH_MS)
}

/** Detiene timers y escuchas al cerrar sesión o cambiar de cuenta. */
export function stopOwnership(): void {
  currentUserId = null
  if (heartbeatTimer !== null) {
    clearInterval(heartbeatTimer)
    heartbeatTimer = null
  }
  if (refreshTimer !== null) {
    clearInterval(refreshTimer)
    refreshTimer = null
  }
  detachListeners()
  heartbeatBusy = false
  refreshBusy = false
  useOwnership.getState().resetForAccountChange()
}

/** Reinicia el estado de módulo solo para tests aislados. */
export function resetOwnershipForTests(): void {
  stopOwnership()
}
