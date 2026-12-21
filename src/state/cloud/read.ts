import { getSupabase } from './client'
import {
  openCloudAdoption,
  planAdoption,
  readCloudOwnerId,
  resetCloudAdopt,
  writeCloudOwnerId,
} from './adopt'
import { applyRowOwnership, isActiveRemoteControlled, useOwnership } from './ownershipCore'
import {
  initialCloudReadState,
  useCloudRead,
  type CloudReadNotice,
  type CloudReadPhase,
} from './readStatus'
import {
  canonicalStringify,
  composeAdoptedState,
  interpretRemoteRow,
  isPristineState,
  snapshotPersisted,
  syncableState,
  type RemoteReadResult,
} from './state'
import {
  armCloudSync,
  clearCloudBaseline,
  getCloudBaseline,
  isBrowserOffline,
  readPendingWrite,
  setCloudBaselineRaw,
  setCloudSyncStatus,
} from './syncCore'
import { resumePendingCloudUpload, runCloudSilent, stopCloudSync } from './sync'
import {
  readLocalSyncMeta,
  syncDataFromRow,
  writeLocalSyncMeta,
  writeMergedLocalSyncMeta,
} from './syncMeta'
import { takeOverAccountProfile } from './localProfile'
import { useStore } from '@/state/store'
import type { PersistedV10 } from '@/state/types'

export { useCloudRead }
export type { CloudReadNotice, CloudReadPhase }
export { interpretRemoteRow, isPristineState, composeAdoptedState }
export type { RemoteReadResult }

const CLOUD_READ_TIMEOUT_MS = 8000

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function positiveRevision(value: unknown): number | null {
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

/**
 * Aplica una bajada sobre un dispositivo sin progreso propio y reconcilia lo
 * que haya quedado vencido (un pomodoro vencido se completa igual que local).
 */
export function adoptRemoteState(remote: PersistedV10, now: number): boolean {
  const local = useStore.getState()
  if (!isPristineState(local)) {
    return false
  }

  const next = composeAdoptedState(remote, local)
  useStore.setState({
    ...next,
    pendingBreak: false,
    pendingOpenContinue: false,
    notice: null,
  })
  // Un pomodoro de otro dispositivo es de solo lectura: no se completa ni se
  // cierra acá. Sin dueño (fila anterior a F6) se reconcilia igual que hoy.
  if (!isActiveRemoteControlled(next.active)) {
    useStore.getState().reconcile(now)
  }
  return true
}

/**
 * Procesa la fila remota: baja si el dispositivo está limpio, pregunta si hay
 * datos en los dos lados (F2), y si la fila está dañada o es de una versión
 * futura no escribe nada y avisa.
 */
export function handleRemoteRow(
  row: unknown,
  now: number,
  userId: string | null = null,
): RemoteReadResult {
  const result = interpretRemoteRow(row)

  if (result.kind === 'future') {
    resetCloudAdopt()
    clearCloudBaseline()
    setCloudSyncStatus('idle', null)
    useCloudRead.setState({
      phase: 'done',
      writesBlocked: true,
      notice: { kind: 'future', version: result.version },
    })
    return result
  }

  if (result.kind === 'invalid') {
    resetCloudAdopt()
    clearCloudBaseline()
    setCloudSyncStatus('idle', null)
    useCloudRead.setState({
      phase: 'error',
      writesBlocked: false,
      notice: { kind: 'read-failed' },
    })
    return result
  }

  const record = isRecord(row) ? row : {}
  const rowSync = syncDataFromRow(record)
  const remoteActive =
    result.kind === 'valid' || result.kind === 'recovered' ? result.state.active : null
  // Columnas del contrato del pomodoro (F6), fuera de PersistedV10.
  applyRowOwnership(record, remoteActive, now)
  const revision = positiveRevision(record.revision)
  const schemaVersion =
    typeof record.schema_version === 'number' && Number.isInteger(record.schema_version)
      ? record.schema_version
      : 0
  const local = snapshotPersisted(useStore.getState())
  const plan = planAdoption({
    local,
    remote: result,
    revision,
    schemaVersion,
    ownerId: readCloudOwnerId(),
    userId,
    remoteMeta: rowSync.entityMeta,
    remoteTombstones: rowSync.tombstones,
  })

  if (plan.action === 'adopt') {
    if (userId) {
      // Antes de que la cuenta reemplace al perfil activo, se guarda el local.
      takeOverAccountProfile(userId, local, readLocalSyncMeta())
    }
    const armed = Boolean(userId) && isPristineState(useStore.getState())
    if (armed && userId) {
      // Se arma antes de bajar: si la bajada reconcilia un enfoque vencido, ese
      // cambio local queda pendiente y se sube solo.
      armCloudSync(userId, revision, plan.state)
    }
    // La metadata remota se guarda antes de reconciliar para no pisar las
    // marcas que registre un enfoque vencido al completarse.
    writeLocalSyncMeta(rowSync)
    const applied = adoptRemoteState(plan.state, now)
    if (applied && userId) {
      writeCloudOwnerId(userId)
    }
    if (!applied) {
      clearCloudBaseline()
      setCloudSyncStatus('idle', null)
    }
    useCloudRead.setState({
      phase: 'done',
      writesBlocked: false,
      notice: result.kind === 'recovered' && applied ? { kind: 'recovered' } : null,
    })
    return result
  }

  if (plan.action === 'none') {
    if (userId) {
      takeOverAccountProfile(userId, local, readLocalSyncMeta())
    }
    if (plan.markOwner && userId) {
      writeCloudOwnerId(userId)
    }
    writeMergedLocalSyncMeta(rowSync, now)
    if (userId) {
      const baselineState =
        result.kind === 'valid' || result.kind === 'recovered' ? result.state : local
      armCloudSync(userId, revision, baselineState)
    } else {
      clearCloudBaseline()
      setCloudSyncStatus('idle', null)
    }
    useCloudRead.setState({
      phase: 'done',
      writesBlocked: false,
      notice: result.kind === 'recovered' ? { kind: 'recovered' } : null,
    })
    return result
  }

  clearCloudBaseline()
  setCloudSyncStatus('idle', null)
  openCloudAdoption(plan.offer, userId)
  useCloudRead.setState({
    phase: 'done',
    writesBlocked: false,
    notice: result.kind === 'recovered' ? { kind: 'recovered' } : null,
  })
  return result
}

/**
 * Refresca en segundo plano la fila remota para un seguidor (F6): solo aplica
 * cuando este dispositivo está limpio (sin escritura pendiente y su estado
 * sincronizable coincide con la última versión confirmada). Ante datos locales
 * sucios no pisa nada (la fusión por entidad es F5); una fila futura o dañada
 * tampoco se aplica. El contrato del pomodoro se actualiza antes de reconciliar
 * para no cerrar un pomodoro ajeno.
 */
export async function refreshRemoteRow(userId: string, now: number): Promise<boolean> {
  const supabase = getSupabase()
  if (!supabase) {
    return false
  }
  const base = getCloudBaseline()
  if (base.userId !== userId || base.revision === null) {
    return false
  }
  if (readPendingWrite()) {
    return false
  }
  const detachedFollower = (): boolean => {
    const core = useOwnership.getState()
    return (
      core.detached &&
      core.contract.hasRemoteActive &&
      core.contract.ownerDeviceId !== null &&
      core.contract.ownerDeviceId !== core.device.id
    )
  }
  const initial = snapshotPersisted(useStore.getState())
  if (canonicalStringify(syncableState(initial)) !== base.syncedJson && !detachedFollower()) {
    return false
  }

  let row: unknown
  try {
    const { data, error } = await supabase
      .from('user_state')
      .select(
        'state, schema_version, revision, active_owner, active_heartbeat_at, entity_meta, tombstones',
      )
      .eq('user_id', userId)
      .maybeSingle()
    if (error || !isRecord(data)) {
      return false
    }
    row = data
  } catch {
    return false
  }

  const afterWait = getCloudBaseline()
  if (afterWait.userId !== userId || afterWait.revision === null) {
    return false
  }
  if (readPendingWrite()) {
    return false
  }
  const local = snapshotPersisted(useStore.getState())
  if (canonicalStringify(syncableState(local)) !== afterWait.syncedJson && !detachedFollower()) {
    return false
  }

  const interpretation = interpretRemoteRow(row)
  if (interpretation.kind !== 'valid' && interpretation.kind !== 'recovered') {
    return false
  }
  const record = row as Record<string, unknown>
  const revision = positiveRevision(record.revision)
  if (revision === null || revision < (afterWait.revision ?? 0)) {
    return false
  }
  const remote = interpretation.state
  const core = useOwnership.getState()
  const rawOwner = record.active_owner
  const rowOwner =
    typeof rawOwner === 'string' && rawOwner.trim().length > 0 ? rawOwner.trim() : null
  // La frescura la decide el servidor (get_pomodoro_contract) cuando el
  // contrato ya está cargado para el mismo dueño y active; la fila no la pisa.
  const sameContract =
    core.contract.loaded &&
    !core.contract.unavailable &&
    core.contract.hasRemoteActive &&
    core.contract.ownerDeviceId === rowOwner &&
    core.contract.remoteActiveId === (remote.active?.id ?? null)
  applyRowOwnership(record, remote.active, now, sameContract ? core.contract.fresh : undefined)

  // Dueño anterior que soltó su active (F6): sigue el contrato ajeno sin
  // volver a bajar el pomodoro a su reloj. Si el dueño lo cerró o abandonó,
  // se adopta el estado cerrado y vuelve a libre.
  if (detachedFollower()) {
    if (remote.active !== null) {
      setCloudBaselineRaw({
        userId,
        revision,
        syncedJson: canonicalStringify(syncableState(remote)),
      })
      return false
    }
    const latestLocal = useStore.getState()
    takeOverAccountProfile(userId, snapshotPersisted(latestLocal), readLocalSyncMeta())
    writeMergedLocalSyncMeta(syncDataFromRow(record), now)
    runCloudSilent(() => {
      useStore.setState({
        ...composeAdoptedState(remote, latestLocal),
        pendingBreak: false,
        pendingOpenContinue: false,
        notice: null,
      })
    })
    armCloudSync(userId, revision, remote)
    useOwnership.setState({ detached: false, dismissedKey: null, error: null })
    if (!isActiveRemoteControlled(useStore.getState().active)) {
      useStore.getState().reconcile(now)
    }
    return true
  }

  const sameState =
    revision === afterWait.revision &&
    canonicalStringify(syncableState(remote)) === afterWait.syncedJson
  if (sameState) {
    return false
  }

  const latestLocal = useStore.getState()
  takeOverAccountProfile(userId, snapshotPersisted(latestLocal), readLocalSyncMeta())
  writeMergedLocalSyncMeta(syncDataFromRow(record), now)
  runCloudSilent(() => {
    useStore.setState({
      ...composeAdoptedState(remote, latestLocal),
      pendingBreak: false,
      pendingOpenContinue: false,
      notice: null,
    })
  })
  armCloudSync(userId, revision, remote)
  if (!isActiveRemoteControlled(useStore.getState().active)) {
    useStore.getState().reconcile(now)
  }
  return true
}

let runId = 0
let readTimer: ReturnType<typeof setTimeout> | null = null

function clearReadTimer(): void {
  if (readTimer !== null) {
    clearTimeout(readTimer)
    readTimer = null
  }
}

/** Descarta lecturas y ofertas en curso y deja el aviso de nube como al principio. */
export function resetCloudRead(): void {
  runId += 1
  clearReadTimer()
  resetCloudAdopt()
  useOwnership.getState().resetContract()
  stopCloudSync()
  useCloudRead.setState(initialCloudReadState())
}

/**
 * Lee la fila de la nube del usuario indicado. No escribe en la nube ni en el
 * guardado local si la fila no valida; ante error o demora vuelve al guardado
 * local con un aviso, sin dejar la pradera bloqueada.
 */
export async function startCloudRead(userId: string): Promise<void> {
  const supabase = getSupabase()
  if (!supabase) {
    return
  }

  const currentRun = ++runId
  clearReadTimer()
  resetCloudAdopt()

  // Si quedó una escritura pendiente de una sesión anterior (F4), se sube sin
  // volver a preguntar: el dispositivo ya tenía decidido su camino.
  const pending = readPendingWrite()
  if (pending && pending.userId === userId) {
    writeCloudOwnerId(userId)
    useCloudRead.setState({ phase: 'done', writesBlocked: false, notice: null })
    resumePendingCloudUpload(userId)
    return
  }

  clearCloudBaseline()
  setCloudSyncStatus('idle', null)

  // F9: sin red al iniciar se abre con lo local y se sincroniza después; no
  // tiene sentido dejar la primera lectura esperando un timeout.
  if (isBrowserOffline()) {
    useCloudRead.setState({
      phase: 'error',
      writesBlocked: false,
      notice: { kind: 'read-failed' },
    })
    return
  }

  useCloudRead.setState({ phase: 'reading', writesBlocked: false, notice: null })

  const fail = () => {
    if (runId !== currentRun) {
      return
    }
    clearReadTimer()
    useCloudRead.setState({
      phase: 'error',
      notice: { kind: 'read-failed' },
    })
  }

  readTimer = setTimeout(() => {
    if (runId !== currentRun) {
      return
    }
    // La respuesta que llegue tarde ya no se aplica: podría pisar cambios nuevos.
    runId += 1
    clearReadTimer()
    useCloudRead.setState({
      phase: 'error',
      notice: { kind: 'read-failed' },
    })
  }, CLOUD_READ_TIMEOUT_MS)

  try {
    const { data, error } = await supabase
      .from('user_state')
      .select(
        'state, schema_version, revision, active_owner, active_heartbeat_at, entity_meta, tombstones',
      )
      .eq('user_id', userId)
      .maybeSingle()

    if (runId !== currentRun) {
      return
    }

    clearReadTimer()

    if (error) {
      fail()
      return
    }

    if (!data) {
      // La fila todavía no existe (carrera con ensure_user_state): se trata
      // como fila vacía; la subida vuelve a pedir la revisión antes de escribir.
      handleRemoteRow({ state: null, schema_version: 0, revision: 0 }, Date.now(), userId)
      return
    }

    handleRemoteRow(data, Date.now(), userId)
  } catch {
    fail()
  }
}
