import { create } from 'zustand'
import { getSupabase } from './client'
import { isPersistedState, migrate, PERSIST_VERSION } from '@/state/persist'
import { useStore } from '@/state/store'
import type { PersistedV10 } from '@/state/types'

export type RemoteReadResult =
  | { kind: 'empty' }
  | { kind: 'future'; version: number }
  | { kind: 'invalid' }
  | { kind: 'valid'; state: PersistedV10 }
  | { kind: 'recovered'; state: PersistedV10 }

export type CloudReadNotice =
  { kind: 'read-failed' } | { kind: 'future'; version: number } | { kind: 'recovered' }

export type CloudReadPhase = 'idle' | 'reading' | 'done' | 'error'

interface CloudReadState {
  phase: CloudReadPhase
  /** La fila remota es de una versión más nueva: no se debe escribir en la nube. */
  writesBlocked: boolean
  notice: CloudReadNotice | null
  dismissNotice: () => void
}

function initialReadState(): Pick<CloudReadState, 'phase' | 'writesBlocked' | 'notice'> {
  return { phase: 'idle', writesBlocked: false, notice: null }
}

const CLOUD_READ_TIMEOUT_MS = 8000

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** Misma forma general que exige el rescate del guardado local. */
function hasSaveShape(value: unknown): value is Record<string, unknown> {
  return (
    isRecord(value) &&
    Array.isArray(value.forests) &&
    Array.isArray(value.trees) &&
    Array.isArray(value.sessions) &&
    Array.isArray(value.plans)
  )
}

/**
 * Interpreta la fila de `user_state` sin tocar nada. `schema_version = 0` es la
 * fila reservada de F1; una versión mayor avisa para recargar; un documento con
 * algún elemento dañado se rescata igual que el guardado local.
 */
export function interpretRemoteRow(row: unknown): RemoteReadResult {
  if (!isRecord(row)) {
    return { kind: 'invalid' }
  }

  const schemaVersion = row.schema_version
  if (typeof schemaVersion !== 'number' || !Number.isInteger(schemaVersion) || schemaVersion < 0) {
    return { kind: 'invalid' }
  }

  if (schemaVersion > PERSIST_VERSION) {
    return { kind: 'future', version: schemaVersion }
  }

  if (schemaVersion === 0) {
    return { kind: 'empty' }
  }

  const state = row.state
  if (isPersistedState(state)) {
    return { kind: 'valid', state }
  }

  if (isRecord(state) && typeof state.version === 'number' && state.version > PERSIST_VERSION) {
    return { kind: 'future', version: state.version }
  }

  if (hasSaveShape(state)) {
    try {
      const recovered = migrate(state, schemaVersion)
      if (isPersistedState(recovered)) {
        return { kind: 'recovered', state: recovered }
      }
    } catch {
      // Cae como inválido abajo.
    }
  }

  return { kind: 'invalid' }
}

/** Un dispositivo sin progreso propio todavía (o con un bosque recién creado). */
export function isPristineState(
  state: Pick<PersistedV10, 'trees' | 'sessions' | 'plans' | 'active' | 'activePlanId'>,
): boolean {
  return (
    state.trees.length === 0 &&
    state.sessions.length === 0 &&
    state.plans.length === 0 &&
    state.active === null &&
    state.activePlanId === null
  )
}

/** El estado remoto manda, salvo lo que por diseño no viaja (tema y racha). */
export function composeAdoptedState(remote: PersistedV10, local: PersistedV10): PersistedV10 {
  return {
    ...remote,
    version: PERSIST_VERSION,
    display: local.display,
    streakIntroShownOn: local.streakIntroShownOn,
  }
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
 * Procesa la fila remota: si se puede y este dispositivo está limpio, la baja;
 * si está dañada o es de una versión futura, no escribe nada y avisa.
 */
export function handleRemoteRow(row: unknown, now: number): RemoteReadResult {
  const result = interpretRemoteRow(row)

  switch (result.kind) {
    case 'future':
      useCloudRead.setState({
        phase: 'done',
        writesBlocked: true,
        notice: { kind: 'future', version: result.version },
      })
      break
    case 'invalid':
      useCloudRead.setState({
        phase: 'error',
        notice: { kind: 'read-failed' },
      })
      break
    case 'empty':
      useCloudRead.setState({ phase: 'done', notice: null })
      break
    case 'valid':
    case 'recovered': {
      const applied = adoptRemoteState(result.state, now)
      useCloudRead.setState({
        phase: 'done',
        notice: result.kind === 'recovered' && applied ? { kind: 'recovered' } : null,
      })
      break
    }
  }

  return result
}

export const useCloudRead = create<CloudReadState>((set) => ({
  ...initialReadState(),

  // La versión futura solo se resuelve actualizando la app: no se descarta.
  dismissNotice: () => set((state) => (state.notice?.kind === 'future' ? state : { notice: null })),
}))

let runId = 0
let readTimer: ReturnType<typeof setTimeout> | null = null

function clearReadTimer(): void {
  if (readTimer !== null) {
    clearTimeout(readTimer)
    readTimer = null
  }
}

/** Descarta lecturas en curso y deja el aviso de nube como al principio. */
export function resetCloudRead(): void {
  runId += 1
  clearReadTimer()
  useCloudRead.setState(initialReadState())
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
      .select('state, schema_version')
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
      useCloudRead.setState({ phase: 'done', notice: null })
      return
    }

    handleRemoteRow(data, Date.now())
  } catch {
    fail()
  }
}
