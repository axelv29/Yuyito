import { create } from 'zustand'
import { remainingMs } from '@/logic/timer'
import type { ActiveSession, PersistedV10 } from '@/state/types'
import type { DeviceIdentity } from './device'

/**
 * Núcleo de runtime del dueño del pomodoro (F6):
 * - país puro de clasificación (`classifyOwnership`) y textos;
 * - store zustand sin dependencias del store principal ni de la red para que
 *   `store.ts` y `sync.ts` puedan consultar el rol sin ciclos;
 * - guardas de runtime: el `store` no reconcilia/pausa/abandona un `active`
 *   que pertenece a otro dispositivo, y el modo local (sin cuenta) queda
 *   exactamente en `free`.
 */

export type OwnershipMode =
  'free' | 'owner' | 'follower-live' | 'follower-paused' | 'follower-stale'

export interface OwnershipClassificationInput {
  deviceId: string
  ownerDeviceId: string | null
  hasRemoteActive: boolean
  fresh: boolean
  paused?: boolean
  detached?: boolean
}

export interface OwnershipContract {
  ownerDeviceId: string | null
  ownerLabel: string | null
  hasRemoteActive: boolean
  /** Id del `active` que vive en la nube (para distinguirlo de uno local nuevo). */
  remoteActiveId: string | null
  fresh: boolean
  heartbeatAtMs: number | null
  serverNowMs: number | null
  loaded: boolean
  /** La RPC de la migracion 0002 no existe o fallo de forma permanente. */
  unavailable: boolean
}

export interface OwnershipNotice {
  kind: 'info' | 'warning' | 'error'
  text: string
}

export type OwnershipBusy = 'claiming' | 'abandoning' | null

export interface OwnershipState {
  device: DeviceIdentity
  contract: OwnershipContract
  /** Ultimo `active` remoto conocido (fila o contrato), para la card y el modo lectura. */
  remoteActive: ActiveSession | null
  /** El dueño anterior soltó su active local; sigue el pomodoro ajeno en modo lectura. */
  detached: boolean
  /** "Dejar que siga allá": oculta la card para este active/dueño/frescura. */
  dismissedKey: string | null
  busy: OwnershipBusy
  error: string | null
  notice: OwnershipNotice | null

  setDevice: (device: DeviceIdentity) => void
  setRemoteActive: (active: ActiveSession | null) => void
  applyContract: (contract: Partial<OwnershipContract>) => void
  resetContract: () => void
  markDetached: () => void
  dismissPrompt: (key: string) => void
  showPrompt: () => void
  setBusy: (busy: OwnershipBusy) => void
  setError: (error: string | null) => void
  setNotice: (notice: OwnershipNotice | null) => void
  resetForAccountChange: () => void
}

export function initialOwnershipContract(): OwnershipContract {
  return {
    ownerDeviceId: null,
    ownerLabel: null,
    hasRemoteActive: false,
    remoteActiveId: null,
    fresh: false,
    heartbeatAtMs: null,
    serverNowMs: null,
    loaded: false,
    unavailable: false,
  }
}

export function emptyDevice(): DeviceIdentity {
  return { id: '', label: '' }
}

export function initialOwnershipState(): Pick<
  OwnershipState,
  'contract' | 'remoteActive' | 'detached' | 'dismissedKey' | 'busy' | 'error' | 'notice'
> {
  return {
    contract: initialOwnershipContract(),
    remoteActive: null,
    detached: false,
    dismissedKey: null,
    busy: null,
    error: null,
    notice: null,
  }
}

export const useOwnership = create<OwnershipState>((set) => ({
  device: emptyDevice(),
  ...initialOwnershipState(),

  setDevice: (device) => set({ device }),

  setRemoteActive: (remoteActive) => set({ remoteActive }),

  applyContract: (contract) =>
    set((state) => {
      const next = { ...state.contract, ...contract }
      if (!next.hasRemoteActive) {
        return {
          contract: {
            ...next,
            ownerDeviceId: null,
            ownerLabel: null,
            remoteActiveId: null,
            fresh: false,
            heartbeatAtMs: null,
          },
        }
      }
      return { contract: next }
    }),

  resetContract: () =>
    set({
      contract: initialOwnershipContract(),
      remoteActive: null,
      detached: false,
      dismissedKey: null,
      busy: null,
      error: null,
    }),

  markDetached: () => set({ detached: true, dismissedKey: null, busy: null, error: null }),

  dismissPrompt: (key) => set({ dismissedKey: key, error: null }),

  showPrompt: () => set({ dismissedKey: null }),

  setBusy: (busy) => set({ busy }),

  setError: (error) => set({ error }),

  setNotice: (notice) => set({ notice }),

  resetForAccountChange: () => set({ ...initialOwnershipState() }),
}))

/* -------------------------------------------------------------------------- */
/* Lógica pura                                                                */
/* -------------------------------------------------------------------------- */

/**
 * Clasifica el rol de este dispositivo frente al contrato:
 * - sin active remoto o sin dueño (legacy): `free` (reconcile local como hoy);
 * - dueño = este dispositivo: `owner`;
 * - dueño ajeno con latido fresco: `follower-live` o `follower-paused`;
 * - dueño ajeno con latido vencido: `follower-stale` (se puede tomar/abandonar);
 * - `detached`: el dueño anterior soltó su active y quedó libre con aviso.
 */
export function classifyOwnership(input: OwnershipClassificationInput): OwnershipMode {
  if (!input.hasRemoteActive) {
    return 'free'
  }
  if (input.ownerDeviceId === null) {
    // Pomodoro sin dueño (fila anterior a F6): se completa igual que hoy (§17.3).
    return 'free'
  }
  if (input.ownerDeviceId === input.deviceId && input.deviceId.length > 0) {
    return 'owner'
  }
  if (!input.fresh) {
    return 'follower-stale'
  }
  return input.paused ? 'follower-paused' : 'follower-live'
}

export function isFollowerMode(mode: OwnershipMode): boolean {
  return mode === 'follower-live' || mode === 'follower-paused' || mode === 'follower-stale'
}

export function modeFromOwnership(
  state: Pick<OwnershipState, 'device' | 'contract' | 'detached' | 'remoteActive'>,
  localActive: ActiveSession | null,
): OwnershipMode {
  // `detached` no vuelve libre al dispositivo si el contrato ajeno sigue vivo.
  const contract = state.contract
  // Un `active` local con otro id es un pomodoro nuevo que todavía no reclamó
  // el contrato (por ejemplo al subir datos locales en un conflicto).
  if (
    localActive !== null &&
    contract.hasRemoteActive &&
    contract.remoteActiveId !== null &&
    localActive.id !== contract.remoteActiveId
  ) {
    return 'free'
  }
  const active = localActive ?? state.remoteActive
  // Si soltó su active pero el contrato ajeno sigue, sigue siendo seguidor:
  // no puede iniciar otro pomodoro mientras el otro esté vivo.
  return classifyOwnership({
    deviceId: state.device.id,
    ownerDeviceId: contract.ownerDeviceId,
    hasRemoteActive: contract.hasRemoteActive,
    fresh: contract.fresh,
    paused: active?.pausedAt !== null && active?.pausedAt !== undefined,
    detached: state.detached,
  })
}

/** El `active` local está controlado por otro dispositivo (modo lectura). */
export function isActiveRemoteControlled(active: ActiveSession | null): boolean {
  if (active === null) {
    return false
  }
  return isFollowerMode(modeFromOwnership(useOwnership.getState(), active))
}

/** Iniciar/continuar un pomodoro queda bloqueado mientras siga un dueño ajeno. */
export function isLocalStartBlocked(active: ActiveSession | null): boolean {
  const mode = modeFromOwnership(useOwnership.getState(), active)
  return isFollowerMode(mode)
}

export function isLocalOwner(): boolean {
  const state = useOwnership.getState()
  return (
    !state.detached &&
    state.contract.hasRemoteActive &&
    state.contract.ownerDeviceId !== null &&
    state.contract.ownerDeviceId === state.device.id
  )
}

export function promptKey(
  active: ActiveSession | null,
  contract: Pick<OwnershipContract, 'ownerDeviceId' | 'fresh' | 'remoteActiveId'>,
): string {
  const id = active?.id ?? contract.remoteActiveId ?? 'remote'
  return `${id}:${contract.ownerDeviceId ?? 'none'}:${contract.fresh ? 'fresh' : 'stale'}`
}

export const HEARTBEAT_INTERVAL_MS = 30_000
export const HEARTBEAT_FRESH_MS = 3 * 60_000
export const FOLLOWER_REFRESH_MS = 20_000

export function shouldShowDecisionPrompt(
  state: Pick<OwnershipState, 'device' | 'contract' | 'detached' | 'dismissedKey' | 'remoteActive'>,
  active: ActiveSession | null,
): boolean {
  const effective = active ?? state.remoteActive
  if (effective === null) {
    return false
  }
  const mode = modeFromOwnership(state, active)
  if (!isFollowerMode(mode)) {
    return false
  }
  if (state.dismissedKey === promptKey(effective, state.contract)) {
    return false
  }
  return true
}

export function ownerDisplayLabel(ownerLabel: string | null, ownerDeviceId: string | null): string {
  const label = ownerLabel?.trim()
  if (label) {
    return label
  }
  if (ownerDeviceId && ownerDeviceId.trim().length > 0) {
    return 'otro dispositivo'
  }
  return 'otro dispositivo'
}

export interface RemotePomodoroText {
  phase: 'Enfoque' | 'Descanso'
  paused: boolean
  remainingMs: number
  /** "Enfoque · quedan 12 min", "Enfoque · en pausa · quedan 12 min" o "terminando…". */
  summary: string
}

export function describeRemotePomodoro(active: ActiveSession, now: number): RemotePomodoroText {
  const phase = active.kind === 'focus' ? 'Enfoque' : 'Descanso'
  const paused = active.pausedAt !== null
  const left = remainingMs(active, now)
  let summary: string
  if (left <= 0) {
    summary = `${phase} · terminando…`
  } else {
    const minutes = Math.ceil(left / 60_000)
    const base = `${phase}${paused ? ' · en pausa' : ''}`
    summary = `${minutes === 1 ? `${base} · queda 1 min` : `${base} · quedan ${minutes} min`}`
  }
  return { phase, paused, remainingMs: left, summary }
}

export function ownershipModeLabel(mode: OwnershipMode): string {
  switch (mode) {
    case 'free':
      return 'Libre'
    case 'owner':
      return 'Controlás este pomodoro'
    case 'follower-live':
      return 'Corriendo en otro dispositivo'
    case 'follower-paused':
      return 'En pausa en otro dispositivo'
    case 'follower-stale':
      return 'El otro dispositivo dejó de responder'
  }
}

export function parseHeartbeatMs(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return Math.trunc(value)
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const asNumber = Number(value)
    if (Number.isFinite(asNumber) && asNumber > 0) {
      return Math.trunc(asNumber)
    }
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed)) {
      return parsed
    }
  }
  return null
}

/**
 * Toma `active_owner` / `active_heartbeat_at` de una fila de `user_state`
 * (columnas del contrato, fuera de PersistedV10) y actualiza el núcleo.
 * Sin `active` en el documento el contrato queda libre: un `active_owner`
 * viejo con estado ya cerrado no debe bloquear ni confundir el rol.
 */
export function applyRowOwnership(
  record: Record<string, unknown>,
  remoteActive: ActiveSession | null,
  _now: number,
  freshOverride?: boolean,
): void {
  const rawOwner = record.active_owner
  const ownerId =
    typeof rawOwner === 'string' && rawOwner.trim().length > 0 ? rawOwner.trim() : null
  const heartbeatAtMs = parseHeartbeatMs(record.active_heartbeat_at)
  // F9: nunca se compara el latido de otra máquina con el reloj local. La
  // frescura viene decidida por el servidor (freshOverride) o, si la fila
  // trae su propia hora de servidor, se calcula contra esa marca; sin ese
  // dato se prefiere no declarar vencido a un dueño ajeno por desfase de reloj.
  const serverNowMs = parseHeartbeatMs(
    [record.server_now_ms, record.server_now, record.now_ms].find(
      (value) => value !== undefined && value !== null,
    ),
  )
  const has = remoteActive !== null
  const fresh =
    has && ownerId !== null && freshOverride !== undefined
      ? freshOverride
      : has &&
        ownerId !== null &&
        (serverNowMs === null || heartbeatAtMs === null
          ? true
          : heartbeatAtMs >= serverNowMs || serverNowMs - heartbeatAtMs < HEARTBEAT_FRESH_MS)
  const previous = useOwnership.getState().contract
  const core = useOwnership.getState()
  core.setRemoteActive(remoteActive)
  core.applyContract({
    ownerDeviceId: has ? ownerId : null,
    ownerLabel:
      has && ownerId !== null && previous.ownerDeviceId === ownerId ? previous.ownerLabel : null,
    hasRemoteActive: has,
    remoteActiveId: has ? (remoteActive?.id ?? null) : null,
    fresh,
    heartbeatAtMs: has ? heartbeatAtMs : null,
    loaded: true,
  })
  if (!has) {
    useOwnership.setState({ dismissedKey: null, detached: false })
  }
}

/* -------------------------------------------------------------------------- */
/* Puente con sync.ts (evita el ciclo de imports)                             */
/* -------------------------------------------------------------------------- */

export type BeforeActiveSaveResult =
  | { action: 'proceed' }
  | {
      action: 'abort'
      clearPending: boolean
      status: 'idle' | 'saved' | 'offline' | 'error' | 'conflict'
      message: string | null
    }
  | { action: 'retry'; message: string }

export interface OwnershipSyncBridge {
  /** Antes de subir un documento con `active`: reclama el contrato si hace falta. */
  beforeActiveSave: (state: PersistedV10) => Promise<BeforeActiveSaveResult>
  /** Después de una subida confirmada: late o libera contrato según corresponda. */
  afterSave: (state: PersistedV10) => Promise<void>
  /** El servidor rechazó la subida porque otro dispositivo es dueño. */
  onOwnerLost: (payload: { contract: OwnershipContract }) => Promise<string> | string
}

let syncBridge: OwnershipSyncBridge | null = null

export function setOwnershipSyncBridge(bridge: OwnershipSyncBridge | null): void {
  syncBridge = bridge
}

export function getOwnershipSyncBridge(): OwnershipSyncBridge | null {
  return syncBridge
}
