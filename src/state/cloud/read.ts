import { getSupabase } from './client'
import {
  openCloudAdoption,
  planAdoption,
  readCloudOwnerId,
  resetCloudAdopt,
  writeCloudOwnerId,
} from './adopt'
import {
  initialCloudReadState,
  useCloudRead,
  type CloudReadNotice,
  type CloudReadPhase,
} from './readStatus'
import {
  composeAdoptedState,
  interpretRemoteRow,
  isPristineState,
  snapshotPersisted,
  type RemoteReadResult,
} from './state'
import { armCloudSync, clearCloudBaseline, readPendingWrite, setCloudSyncStatus } from './syncCore'
import { resumePendingCloudUpload, stopCloudSync } from './sync'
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
  useStore.getState().reconcile(now)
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
  })

  if (plan.action === 'adopt') {
    const armed = Boolean(userId) && isPristineState(useStore.getState())
    if (armed && userId) {
      // Se arma antes de bajar: si la bajada reconcilia un enfoque vencido, ese
      // cambio local queda pendiente y se sube solo.
      armCloudSync(userId, revision, plan.state)
    }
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
    if (plan.markOwner && userId) {
      writeCloudOwnerId(userId)
    }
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
      .select('state, schema_version, revision')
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
