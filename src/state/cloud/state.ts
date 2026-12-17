import { emptyState, isPersistedState, migrate, PERSIST_VERSION } from '@/state/persist'
import type { Forest, PersistedV10, SessionPlan, Tree } from '@/state/types'

export type RemoteReadResult =
  | { kind: 'empty' }
  | { kind: 'future'; version: number }
  | { kind: 'invalid' }
  | { kind: 'valid'; state: PersistedV10 }
  | { kind: 'recovered'; state: PersistedV10 }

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

/** Solo los campos de `PersistedV10` (sin estado de runtime ni flags de UI). */
export function snapshotPersisted(state: PersistedV10): PersistedV10 {
  return {
    version: PERSIST_VERSION,
    forests: state.forests,
    activeForestId: state.activeForestId,
    trees: state.trees,
    sessions: state.sessions,
    plans: state.plans,
    active: state.active,
    activePlanId: state.activePlanId,
    settings: state.settings,
    display: state.display,
    streakIntroShownOn: state.streakIntroShownOn,
  }
}

/** JSON estable: las claves de objeto no dependen del orden (jsonb las reordena). */
export function canonicalStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'null'
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalStringify).join(',')}]`
  }
  const record = value as Record<string, unknown>
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort()
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalStringify(record[key])}`).join(',')}}`
}

/** Lo que sí viaja a la nube: tema y racha quedan solo en este dispositivo. */
export function syncableState(state: PersistedV10): unknown {
  return {
    forests: state.forests,
    activeForestId: state.activeForestId,
    trees: state.trees,
    sessions: state.sessions,
    plans: state.plans,
    active: state.active,
    activePlanId: state.activePlanId,
    settings: state.settings,
  }
}

export function isSyncedWithRemote(local: PersistedV10, remote: PersistedV10): boolean {
  return canonicalStringify(syncableState(local)) === canonicalStringify(syncableState(remote))
}

function mergeById<T>(
  local: T[],
  remote: T[],
  getId: (item: T) => string,
  pick: (localItem: T, remoteItem: T) => T,
): T[] {
  const merged = new Map<string, T>()
  for (const item of local) {
    merged.set(getId(item), item)
  }
  for (const item of remote) {
    const id = getId(item)
    const current = merged.get(id)
    merged.set(id, current === undefined ? item : pick(current, item))
  }
  return [...merged.values()]
}

function pickForest(local: Forest, _remote: Forest): Forest {
  return local
}

function pickPlan(local: SessionPlan, remote: SessionPlan): SessionPlan {
  if (remote.completedPomodoros > local.completedPomodoros) {
    return remote
  }
  if (
    remote.completedPomodoros === local.completedPomodoros &&
    remote.focusElapsedMin > local.focusElapsedMin
  ) {
    return remote
  }
  return local
}

function pickTree(local: Tree, remote: Tree): Tree {
  const localGrowing = local.state === 'growing'
  const remoteGrowing = remote.state === 'growing'
  if (!localGrowing && remoteGrowing) {
    return local
  }
  if (localGrowing && !remoteGrowing) {
    return remote
  }
  if (!localGrowing && !remoteGrowing) {
    return local
  }
  if (remote.accumulatedFocusMin > local.accumulatedFocusMin) {
    return remote
  }
  if (remote.accumulatedFocusMin === local.accumulatedFocusMin && remote.stage > local.stage) {
    return remote
  }
  return local
}

/**
 * Unión conservadora de F2 (la fusión por entidad con marcas de tiempo llega en
 * F5): nunca pierde un id presente en alguno de los dos lados y prefiere lo
 * local ante empates. Tema y racha quedan los de este dispositivo.
 */
export function mergeRemoteWithLocal(local: PersistedV10, remote: PersistedV10): PersistedV10 {
  const forests = mergeById(local.forests, remote.forests, (item) => item.id, pickForest)
  const trees = mergeById(local.trees, remote.trees, (item) => item.id, pickTree)
  const sessions = mergeById(
    local.sessions,
    remote.sessions,
    (item) => item.id,
    (l) => l,
  )
  const plans = mergeById(local.plans, remote.plans, (item) => item.id, pickPlan)

  const forestIds = new Set(forests.map((forest) => forest.id))
  const planIds = new Set(plans.map((plan) => plan.id))
  const pickId = (preferred: string | null, fallback: string | null, ids: Set<string>) => {
    if (preferred !== null && ids.has(preferred)) {
      return preferred
    }
    if (fallback !== null && ids.has(fallback)) {
      return fallback
    }
    return ids.values().next().value ?? null
  }
  const activeForestId =
    pickId(local.activeForestId, remote.activeForestId, forestIds) ?? local.activeForestId
  const activePlanId = pickId(local.activePlanId, remote.activePlanId, planIds)

  return {
    version: PERSIST_VERSION,
    forests,
    activeForestId,
    trees,
    sessions,
    plans,
    active: local.active ?? remote.active,
    activePlanId,
    settings: local.settings,
    display: local.display,
    streakIntroShownOn: local.streakIntroShownOn,
  }
}

/** Estado limpio para empezar de cero sin arrastrar datos de otra cuenta. */
export function freshLocalState(local: PersistedV10): PersistedV10 {
  return {
    ...emptyState(),
    display: local.display,
    streakIntroShownOn: local.streakIntroShownOn,
  }
}
