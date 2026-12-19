import { create } from 'zustand'
import { getSupabase } from './client'
import { CLOUD_DOCUMENT_LIMIT_BYTES, cloudDocumentBytes, tooLargeMessage } from './size'
import { contractFromPayload, type ContractPayload } from './contract'
import { ensureDeviceIdentity } from './device'
import { getOwnershipSyncBridge, useOwnership } from './ownershipCore'
import {
  emptyEntityMeta,
  emptyTombstones,
  formatMergeNotice,
  mergeStates,
  normalizeEntityMeta,
  normalizeTombstones,
  type EntityMeta,
  type Tombstones,
} from '@/logic/merge'
import { useCloudRead } from './readStatus'
import {
  armCloudSync,
  clearCloudBaseline,
  clearPendingWrite,
  recordCloudUpload,
  setCloudSyncStatus,
} from './syncCore'
import {
  composeAdoptedState,
  freshLocalState,
  interpretRemoteRow,
  isPristineState,
  isSyncedWithRemote,
  snapshotPersisted,
  type RemoteReadResult,
} from './state'
import { currentLocalSyncData, emptyLocalSyncData, writeLocalSyncMeta } from './syncMeta'
import { broadcastTabMessage } from './tabSync'
import { PERSIST_VERSION, STORAGE_KEY } from '@/state/persist'
import { useStore, type Notice } from '@/state/store'
import type { PersistedV10 } from '@/state/types'

export type AdoptionChoice = 'merge' | 'use-cloud' | 'upload-local' | 'start-fresh'

export interface AdoptionOption {
  value: AdoptionChoice
  label: string
  description: string
}

export interface CloudAdoptOffer {
  remoteKind: 'empty' | 'data'
  options: AdoptionOption[]
  recommended: AdoptionChoice
  /** Estado remoto válido cuando `remoteKind` es `data`; si no, `null`. */
  remoteState: PersistedV10 | null
  remoteRevision: number | null
  remoteSchemaVersion: number
  /** Marcas de tiempo y lápidas de la fila remota (F5). */
  remoteEntityMeta: EntityMeta
  remoteTombstones: Tombstones
  otherAccount: boolean
  recovered: boolean
}

export type AdoptionPlan =
  | { action: 'none'; markOwner: boolean }
  | { action: 'adopt'; state: PersistedV10 }
  | { action: 'ask'; offer: CloudAdoptOffer }

interface PlanAdoptionInput {
  local: PersistedV10
  remote: RemoteReadResult
  revision: number | null
  schemaVersion: number
  ownerId: string | null
  userId: string | null
  remoteMeta?: EntityMeta | null
  remoteTombstones?: Tombstones | null
}

function hasRemoteData(remote: RemoteReadResult): boolean {
  if (remote.kind === 'valid' || remote.kind === 'recovered') {
    return !isPristineState(remote.state)
  }
  return false
}

function remoteStateOf(remote: RemoteReadResult): PersistedV10 | null {
  return remote.kind === 'valid' || remote.kind === 'recovered' ? remote.state : null
}

function optionsFor(
  remoteHasData: boolean,
  otherAccount: boolean,
): { options: AdoptionOption[]; recommended: AdoptionChoice } {
  const uploadLocal: AdoptionOption = {
    value: 'upload-local',
    label: 'Subir mis datos de este dispositivo',
    description: otherAccount
      ? 'Sube a tu cuenta los datos que están en este dispositivo, aunque son de otra cuenta. Antes guardamos una copia local.'
      : 'Sube a tu cuenta los datos de este dispositivo. Antes guardamos una copia local por si querés volver atrás.',
  }

  if (!remoteHasData) {
    if (otherAccount) {
      return {
        recommended: 'start-fresh',
        options: [
          {
            value: 'start-fresh',
            label: 'Empezar de cero en este dispositivo',
            description:
              'Borra los datos locales de la otra cuenta (antes guardamos una copia) y empieza sin progreso.',
          },
          uploadLocal,
        ],
      }
    }
    return { recommended: 'upload-local', options: [uploadLocal] }
  }

  const merge: AdoptionOption = {
    value: 'merge',
    label: 'Fusionar',
    description:
      'Junta tus bosques de este dispositivo con los de la nube. Recomendado para no perder nada.',
  }
  const useCloud: AdoptionOption = {
    value: 'use-cloud',
    label: 'Usar los de la nube',
    description: otherAccount
      ? 'Reemplaza los datos de este dispositivo por los de tu cuenta. Antes guardamos una copia local.'
      : 'Reemplaza los datos de este dispositivo por los de la nube. Antes guardamos una copia local.',
  }
  const upload: AdoptionOption = {
    ...uploadLocal,
    label: 'Subir los de este dispositivo',
    description:
      'Reemplaza los datos de la nube por los de este dispositivo. Antes guardamos una copia local y un respaldo en la nube.',
  }

  if (otherAccount) {
    return { recommended: 'use-cloud', options: [useCloud, merge, upload] }
  }
  return { recommended: 'merge', options: [merge, useCloud, upload] }
}

/**
 * Decide qué hacer con la fila remota recién leída: bajar si este dispositivo
 * está limpio, no preguntar si ya está sincronizado, o armar la oferta para que
 * el usuario elija. Nunca escribe nada por sí sola.
 */
export function planAdoption({
  local,
  remote,
  revision,
  schemaVersion,
  ownerId,
  userId,
  remoteMeta,
  remoteTombstones,
}: PlanAdoptionInput): AdoptionPlan {
  if (remote.kind === 'future' || remote.kind === 'invalid') {
    return { action: 'none', markOwner: false }
  }

  const localPristine = isPristineState(local)
  const remoteHasData = hasRemoteData(remote)
  const remoteState = remoteStateOf(remote)

  if (localPristine) {
    if (remoteState) {
      return { action: 'adopt', state: remoteState }
    }
    return { action: 'none', markOwner: userId !== null }
  }

  if (remoteHasData && remoteState && isSyncedWithRemote(local, remoteState)) {
    return { action: 'none', markOwner: userId !== null }
  }

  const otherAccount = ownerId !== null && userId !== null && ownerId !== userId
  const { options, recommended } = optionsFor(remoteHasData, otherAccount)
  return {
    action: 'ask',
    offer: {
      remoteKind: remoteHasData ? 'data' : 'empty',
      options,
      recommended,
      remoteState: remoteHasData ? remoteState : null,
      remoteRevision: revision,
      remoteSchemaVersion: schemaVersion,
      remoteEntityMeta: normalizeEntityMeta(remoteMeta),
      remoteTombstones: normalizeTombstones(remoteTombstones),
      otherAccount,
      recovered: remote.kind === 'recovered',
    },
  }
}

/* -------------------------------------------------------------------------- */
/* Respaldo local previo a la nube y dueño local                              */
/* -------------------------------------------------------------------------- */

export const PRE_CLOUD_PREFIX = 'yuyito.pre-cloud-'
export const CLOUD_OWNER_KEY = 'yuyito.cloud-owner'

function browserStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

export function preCloudBackupKey(now: number): string {
  const stamp = new Date(now).toISOString().replace(/[:.]/g, '-')
  return `${PRE_CLOUD_PREFIX}${stamp}`
}

export function listPreCloudBackupKeys(storage: Storage | null): string[] {
  if (!storage) {
    return []
  }
  try {
    const keys: string[] = []
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index)
      if (key !== null && key.startsWith(PRE_CLOUD_PREFIX)) {
        keys.push(key)
      }
    }
    return keys.sort()
  } catch {
    return []
  }
}

export function latestPreCloudBackupKey(storage: Storage | null): string | null {
  const keys = listPreCloudBackupKeys(storage)
  return keys.length > 0 ? keys[keys.length - 1] : null
}

/**
 * Copia el guardado local tal cual a `yuyito.pre-cloud-<fecha>` antes de
 * cualquier escritura con la nube. Si ya había una copia, no crea otra: la
 * primera es la que guarda el estado previo a conectar la nube.
 */
export function ensurePreCloudBackup(
  storage: Storage | null,
  now: number,
): { key: string | null; failed: boolean } {
  if (!storage) {
    return { key: null, failed: true }
  }
  try {
    const existing = latestPreCloudBackupKey(storage)
    if (existing) {
      return { key: existing, failed: false }
    }
    const raw = storage.getItem(STORAGE_KEY)
    if (raw === null) {
      return { key: null, failed: false }
    }
    const key = preCloudBackupKey(now)
    storage.setItem(key, raw)
    return { key, failed: false }
  } catch {
    return { key: null, failed: true }
  }
}

export function discardPreCloudBackups(storage: Storage | null): void {
  if (!storage) {
    return
  }
  try {
    for (const key of listPreCloudBackupKeys(storage)) {
      storage.removeItem(key)
    }
  } catch {
    // Si el almacenamiento no deja borrar, la copia queda; no es destructivo.
  }
}

/** Restaura el guardado previo a la nube tal cual estaba (el llamador recarga). */
export function restorePreCloudBackup(storage: Storage | null): boolean {
  if (!storage) {
    return false
  }
  try {
    const key = latestPreCloudBackupKey(storage)
    if (!key) {
      return false
    }
    const raw = storage.getItem(key)
    if (raw === null) {
      return false
    }
    storage.setItem(STORAGE_KEY, raw)
    discardPreCloudBackups(storage)
    return true
  } catch {
    return false
  }
}

export function readCloudOwnerId(storage: Storage | null = browserStorage()): string | null {
  if (!storage) {
    return null
  }
  try {
    const raw = storage.getItem(CLOUD_OWNER_KEY)
    if (!raw) {
      return null
    }
    const parsed: unknown = JSON.parse(raw)
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'userId' in parsed &&
      typeof (parsed as { userId?: unknown }).userId === 'string'
    ) {
      const userId = (parsed as { userId: string }).userId
      return userId.length > 0 ? userId : null
    }
    return null
  } catch {
    return null
  }
}

export function writeCloudOwnerId(
  userId: string | null,
  storage: Storage | null = browserStorage(),
): void {
  if (!storage || !userId) {
    return
  }
  try {
    storage.setItem(CLOUD_OWNER_KEY, JSON.stringify({ userId }))
  } catch {
    // Sin dueño anotado se vuelve a preguntar al abrir; no bloquea nada.
  }
}

/* -------------------------------------------------------------------------- */
/* Subida a la nube                                                           */
/* -------------------------------------------------------------------------- */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function positiveInteger(value: unknown): number | null {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 1) {
    return value
  }
  if (typeof value === 'string' && /^\d+$/.test(value)) {
    const parsed = Number(value)
    if (Number.isSafeInteger(parsed) && parsed >= 1) {
      return parsed
    }
  }
  return null
}

export type SaveFailureReason = 'offline' | 'session' | 'too_large' | 'invalid' | 'generic'

export type SaveResult =
  | { kind: 'saved'; revision: number }
  | {
      kind: 'conflict'
      state: PersistedV10
      revision: number
      schemaVersion: number
      entityMeta: EntityMeta
      tombstones: Tombstones
    }
  | { kind: 'future'; version: number }
  | { kind: 'owner_lost'; payload: ContractPayload }
  | { kind: 'failed'; message: string; reason: SaveFailureReason }

const CONNECTION_ERROR =
  'No pudimos conectarnos con la nube. Tus datos siguen intactos en este dispositivo; probá de nuevo cuando vuelva la conexión.'
const SESSION_ERROR =
  'Tu sesión venció. Cerrá sesión, volvé a entrar con Google y probá de nuevo. Tus datos siguen en este dispositivo.'
const GENERIC_ERROR =
  'No pudimos guardar tus datos en la nube. No se cambió nada en este dispositivo; probá de nuevo.'
const BACKUP_ERROR =
  'No pudimos guardar la copia local de respaldo, así que no subimos ni cambiamos nada. Revisá el espacio del navegador y probá de nuevo.'
export const CONFLICT_MESSAGE =
  'Alguien más cambió tus datos en la nube mientras subíamos. Revisá las opciones y elegí de nuevo; tus datos locales siguen intactos.'

type SaveFailure = Extract<SaveResult, { kind: 'failed' }>

function failed(message: string, reason: SaveFailureReason): SaveFailure {
  return { kind: 'failed', message, reason }
}

async function ensureRevision(
  supabase: NonNullable<ReturnType<typeof getSupabase>>,
): Promise<number | SaveFailure> {
  try {
    const { data, error } = await supabase.rpc('ensure_user_state')
    if (error) {
      return /jwt|session|token/i.test(error.message ?? '')
        ? failed(SESSION_ERROR, 'session')
        : failed(CONNECTION_ERROR, 'offline')
    }
    if (!isRecord(data)) {
      return failed(GENERIC_ERROR, 'generic')
    }
    if (data.outcome === 'unauthenticated') {
      return failed(SESSION_ERROR, 'session')
    }
    if (data.outcome !== 'ready') {
      return failed(GENERIC_ERROR, 'generic')
    }
    const revision = positiveInteger(data.revision)
    return revision ?? failed(GENERIC_ERROR, 'generic')
  } catch {
    return failed(CONNECTION_ERROR, 'offline')
  }
}

/**
 * Sube el estado completo con compare-and-swap. Reintenta hasta 3 veces si la
 * fila todavía no existía; ante un conflicto devuelve el estado remoto nuevo
 * para volver a preguntar en lugar de pisarlo a ciegas.
 */
export async function saveStateToCloud(
  initialRevision: number | null,
  state: PersistedV10,
  syncData?: { entityMeta?: EntityMeta | null; tombstones?: Tombstones | null },
): Promise<SaveResult> {
  const supabase = getSupabase()
  if (!supabase) {
    return failed(GENERIC_ERROR, 'generic')
  }
  const payload = snapshotPersisted(state)
  const estimatedBytes = cloudDocumentBytes(payload)
  // F9: si ya se pasa del tope, no se gasta una ida a la red ni se reintenta.
  if (estimatedBytes > CLOUD_DOCUMENT_LIMIT_BYTES) {
    return failed(tooLargeMessage(estimatedBytes), 'too_large')
  }
  const entityMeta = normalizeEntityMeta(syncData?.entityMeta)
  const tombstones = normalizeTombstones(syncData?.tombstones)
  let expected = initialRevision

  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (expected === null) {
      const ensured = await ensureRevision(supabase)
      if (typeof ensured !== 'number') {
        return ensured
      }
      expected = ensured
    }

    let response
    try {
      response = await supabase.rpc('save_user_state', {
        p_expected_revision: expected,
        p_state: payload,
        p_schema_version: PERSIST_VERSION,
        p_device_id: ensureDeviceIdentity().id,
        p_entity_meta: entityMeta,
        p_tombstones: tombstones,
      })
    } catch {
      return failed(CONNECTION_ERROR, 'offline')
    }

    if (response.error) {
      const message = response.error.message ?? ''
      return /jwt|session|token/i.test(message)
        ? failed(SESSION_ERROR, 'session')
        : failed(CONNECTION_ERROR, 'offline')
    }

    const data: unknown = response.data
    if (!isRecord(data)) {
      return failed(GENERIC_ERROR, 'generic')
    }

    switch (data.outcome) {
      case 'saved': {
        const revision = positiveInteger(data.revision)
        return revision === null ? failed(GENERIC_ERROR, 'generic') : { kind: 'saved', revision }
      }
      case 'conflict': {
        const schemaVersion =
          typeof data.schema_version === 'number' ? data.schema_version : PERSIST_VERSION
        const remote = interpretRemoteRow({ schema_version: schemaVersion, state: data.state })
        if (remote.kind === 'future') {
          return { kind: 'future', version: remote.version }
        }
        if (remote.kind === 'valid' || remote.kind === 'recovered') {
          const revision = positiveInteger(data.revision)
          if (revision !== null && isSyncedWithRemote(payload, remote.state)) {
            return { kind: 'saved', revision }
          }
          if (revision !== null) {
            return {
              kind: 'conflict',
              state: remote.state,
              revision,
              schemaVersion,
              entityMeta: normalizeEntityMeta(data.entity_meta),
              tombstones: normalizeTombstones(data.tombstones),
            }
          }
        }
        return failed(GENERIC_ERROR, 'generic')
      }
      case 'version_too_old': {
        const version =
          typeof data.schema_version === 'number' && data.schema_version > PERSIST_VERSION
            ? data.schema_version
            : PERSIST_VERSION + 1
        return { kind: 'future', version }
      }
      case 'too_large': {
        const bytes = typeof data.bytes === 'number' && data.bytes > 0 ? data.bytes : estimatedBytes
        const limit =
          typeof data.limit === 'number' && data.limit > 0 ? data.limit : CLOUD_DOCUMENT_LIMIT_BYTES
        return failed(tooLargeMessage(bytes, limit), 'too_large')
      }
      case 'missing':
        expected = null
        break
      case 'owner_lost':
        return { kind: 'owner_lost', payload: contractFromPayload(data) }
      case 'unauthenticated':
        return failed(SESSION_ERROR, 'session')
      case 'invalid':
        return failed(
          'La nube no aceptó los datos porque no tenían el formato esperado. No se subió nada.',
          'invalid',
        )
      default:
        return failed(GENERIC_ERROR, 'generic')
    }
  }

  return failed(GENERIC_ERROR, 'generic')
}

/* -------------------------------------------------------------------------- */
/* Store de la oferta y las acciones de F2                                    */
/* -------------------------------------------------------------------------- */

interface CloudAdoptState {
  offer: CloudAdoptOffer | null
  selected: AdoptionChoice | null
  busy: boolean
  error: string | null
  backupKey: string | null
  setSelected: (choice: AdoptionChoice) => void
  defer: () => void
  choose: (choice?: AdoptionChoice) => Promise<void>
  refreshBackup: () => void
  restoreBackup: () => boolean
  discardBackup: () => void
}

let carryOn = 0
let offerUserId: string | null = null

function finishOffer(nextCarryOn: number): void {
  if (nextCarryOn !== carryOn) {
    return
  }
  carryOn += 1
  offerUserId = null
  useCloudAdopt.setState({ offer: null, selected: null, busy: false, error: null })
}

function applyLocalState(next: PersistedV10, now: number, notice: Notice | null = null): void {
  useStore.setState({
    ...next,
    pendingBreak: false,
    pendingOpenContinue: false,
    notice: null,
  })
  useStore.getState().reconcile(now)
  if (notice) {
    // El aviso de conflicto de la fusión no se pierde si reconcile no mostró otro.
    useStore.setState({ notice })
  }
}

export function openCloudAdoption(offer: CloudAdoptOffer, userId: string | null): void {
  carryOn += 1
  offerUserId = userId
  useCloudAdopt.setState({
    offer,
    selected: offer.recommended,
    busy: false,
    error: null,
  })
}

export function clearCloudAdoption(): void {
  carryOn += 1
  offerUserId = null
  useCloudAdopt.setState({ offer: null, selected: null, busy: false, error: null })
}

/** Limpia todo al cambiar de cuenta o cerrar sesión; conserva el respaldo local. */
export function resetCloudAdopt(): void {
  carryOn += 1
  offerUserId = null
  useCloudAdopt.setState({
    offer: null,
    selected: null,
    busy: false,
    error: null,
    backupKey: latestPreCloudBackupKey(browserStorage()),
  })
}

export const useCloudAdopt = create<CloudAdoptState>((set, get) => ({
  offer: null,
  selected: null,
  busy: false,
  error: null,
  backupKey: latestPreCloudBackupKey(browserStorage()),

  setSelected: (choice) => {
    if (!get().busy) {
      set({ selected: choice })
    }
  },

  // No decide: se vuelve a preguntar en la próxima apertura, sin tocar nada.
  defer: () => {
    if (!get().busy) {
      clearCloudAdoption()
    }
  },

  refreshBackup: () => set({ backupKey: latestPreCloudBackupKey(browserStorage()) }),

  restoreBackup: () => {
    const restored = restorePreCloudBackup(browserStorage())
    if (restored) {
      if (typeof window !== 'undefined') {
        window.location.reload()
      }
      return true
    }
    set({ backupKey: latestPreCloudBackupKey(browserStorage()) })
    return false
  },

  discardBackup: () => {
    discardPreCloudBackups(browserStorage())
    set({ backupKey: latestPreCloudBackupKey(browserStorage()) })
  },

  choose: async (choice) => {
    const current = get()
    const offer = current.offer
    const picked = choice ?? current.selected
    if (!offer || !picked || current.busy) {
      return
    }
    if (!offer.options.some((option) => option.value === picked)) {
      return
    }

    const run = carryOn
    const userId = offerUserId
    set({ busy: true, error: null })

    const now = Date.now()
    const backup = ensurePreCloudBackup(browserStorage(), now)
    if (backup.failed) {
      if (run === carryOn) {
        set({ busy: false, error: BACKUP_ERROR })
      }
      return
    }
    if (run !== carryOn) {
      return
    }
    if (backup.key) {
      set({ backupKey: backup.key })
    }

    const local = snapshotPersisted(useStore.getState())

    const markOwner = () => {
      if (userId) {
        writeCloudOwnerId(userId)
      }
    }

    const handleFuture = (version: number) => {
      if (run !== carryOn) {
        return
      }
      clearCloudBaseline()
      clearPendingWrite()
      setCloudSyncStatus('idle', null)
      useCloudRead.setState({
        phase: 'done',
        writesBlocked: true,
        notice: { kind: 'future', version },
      })
      finishOffer(run)
    }

    const handleConflict = (result: Extract<SaveResult, { kind: 'conflict' }>) => {
      setCloudSyncStatus('conflict', CONFLICT_MESSAGE)
      const next = planAdoption({
        local: snapshotPersisted(useStore.getState()),
        remote: { kind: 'valid', state: result.state },
        revision: result.revision,
        schemaVersion: result.schemaVersion,
        ownerId: readCloudOwnerId(),
        userId,
        remoteMeta: result.entityMeta,
        remoteTombstones: result.tombstones,
      })
      if (next.action === 'ask') {
        useCloudAdopt.setState({
          offer: next.offer,
          selected: next.offer.recommended,
          busy: false,
          error: CONFLICT_MESSAGE,
        })
      } else {
        set({ busy: false, error: CONFLICT_MESSAGE })
      }
    }

    const handleFailure = (result: Extract<SaveResult, { kind: 'failed' }>) => {
      setCloudSyncStatus(result.reason === 'offline' ? 'offline' : 'error', result.message)
      set({ busy: false, error: result.message })
    }

    const handleOwnerLost = async (result: Extract<SaveResult, { kind: 'owner_lost' }>) => {
      const bridge = getOwnershipSyncBridge()
      const message = bridge ? await bridge.onOwnerLost(result.payload) : GENERIC_ERROR
      if (run !== carryOn) {
        return
      }
      setCloudSyncStatus('error', message)
      set({ busy: false, error: message })
    }

    const upload = async (
      stateToUpload: PersistedV10,
      syncData?: { entityMeta?: EntityMeta | null; tombstones?: Tombstones | null },
    ): Promise<SaveResult> => {
      // F6: si el estado lleva un pomodoro activo, reclamar el contrato con CAS
      // antes de pisar la nube (la subida local y la fusión no pasan por sync.ts).
      const bridge = getOwnershipSyncBridge()
      if (stateToUpload.active !== null && bridge) {
        const gate = await bridge.beforeActiveSave(stateToUpload)
        if (run !== carryOn) {
          return failed(GENERIC_ERROR, 'generic')
        }
        if (gate.action === 'abort') {
          if (gate.status !== 'idle') {
            setCloudSyncStatus(gate.status, gate.message)
          }
          return failed(gate.message ?? GENERIC_ERROR, 'generic')
        }
        if (gate.action === 'retry') {
          return failed(gate.message, 'offline')
        }
      }
      const result = await saveStateToCloud(offer.remoteRevision, stateToUpload, syncData)
      return result
    }

    if (picked === 'start-fresh') {
      const fresh = freshLocalState(local)
      if (userId) {
        armCloudSync(userId, offer.remoteRevision, fresh)
      }
      writeLocalSyncMeta(emptyLocalSyncData())
      applyLocalState(fresh, now)
      markOwner()
      if (userId && offer.remoteRevision !== null) {
        broadcastTabMessage({
          type: 'uploaded',
          userId,
          revision: offer.remoteRevision,
          state: fresh,
          forceSync: true,
        })
      }
      finishOffer(run)
      return
    }

    if (picked === 'use-cloud') {
      if (!offer.remoteState) {
        if (run === carryOn) {
          set({ busy: false, error: GENERIC_ERROR })
        }
        return
      }
      if (userId) {
        armCloudSync(userId, offer.remoteRevision, offer.remoteState)
      }
      writeLocalSyncMeta({
        entityMeta: normalizeEntityMeta(offer.remoteEntityMeta),
        tombstones: normalizeTombstones(offer.remoteTombstones),
      })
      const remoteAdopted = composeAdoptedState(offer.remoteState, local)
      applyLocalState(remoteAdopted, now)
      markOwner()
      if (userId && offer.remoteRevision !== null) {
        broadcastTabMessage({
          type: 'uploaded',
          userId,
          revision: offer.remoteRevision,
          state: remoteAdopted,
          forceSync: true,
        })
      }
      finishOffer(run)
      return
    }

    if (picked === 'upload-local') {
      const result = await upload(local, currentLocalSyncData(now))
      if (run !== carryOn) {
        return
      }
      if (result.kind === 'future') {
        handleFuture(result.version)
        return
      }
      if (result.kind === 'owner_lost') {
        await handleOwnerLost(result)
        return
      }
      if (result.kind === 'saved') {
        if (userId) {
          recordCloudUpload(userId)
          armCloudSync(userId, result.revision, local)
          broadcastTabMessage({
            type: 'uploaded',
            userId,
            revision: result.revision,
            state: local,
            forceSync: true,
          })
        }
        markOwner()
        finishOffer(run)
        return
      }
      if (result.kind === 'conflict') {
        handleConflict(result)
        return
      }
      handleFailure(result)
      return
    }

    if (picked === 'merge') {
      if (!offer.remoteState) {
        if (run === carryOn) {
          set({ busy: false, error: GENERIC_ERROR })
        }
        return
      }
      // F5: fusión real por entidad con marcas de tiempo y lápidas.
      // F6 (§9): `active` no se fusiona; si el pomodoro remoto es de otro
      // dispositivo se conserva ese único contrato, si no se mantiene el local.
      const core = useOwnership.getState()
      const remoteActive = offer.remoteState.active
      const remoteOwnedByOther =
        remoteActive !== null &&
        core.contract.hasRemoteActive &&
        core.contract.ownerDeviceId !== null &&
        core.contract.ownerDeviceId !== core.device.id
      const singleActive = remoteOwnedByOther ? remoteActive : (local.active ?? remoteActive)
      const localSync = currentLocalSyncData(now)
      const mergeResult = mergeStates({
        local,
        remote: offer.remoteState,
        localMeta: localSync.entityMeta,
        localTombstones: localSync.tombstones,
        remoteMeta: offer.remoteEntityMeta ?? emptyEntityMeta(),
        remoteTombstones: offer.remoteTombstones ?? emptyTombstones(),
        now,
        singleActive,
      })
      const merged = mergeResult.state
      const mergeText = formatMergeNotice(mergeResult.conflicts)
      const mergeNotice: Notice | null = mergeText ? { kind: 'warning', text: mergeText } : null
      const result = await upload(merged, {
        entityMeta: mergeResult.entityMeta,
        tombstones: mergeResult.tombstones,
      })
      if (run !== carryOn) {
        return
      }
      if (result.kind === 'future') {
        handleFuture(result.version)
        return
      }
      if (result.kind === 'owner_lost') {
        await handleOwnerLost(result)
        return
      }
      if (result.kind === 'saved') {
        if (userId) {
          recordCloudUpload(userId)
          armCloudSync(userId, result.revision, merged)
        }
        writeLocalSyncMeta({
          entityMeta: mergeResult.entityMeta,
          tombstones: mergeResult.tombstones,
        })
        applyLocalState(merged, now, mergeNotice)
        markOwner()
        if (userId) {
          broadcastTabMessage({
            type: 'uploaded',
            userId,
            revision: result.revision,
            state: merged,
            forceSync: true,
          })
        }
        finishOffer(run)
        return
      }
      if (result.kind === 'conflict') {
        handleConflict(result)
        return
      }
      handleFailure(result)
    }
  },
}))
