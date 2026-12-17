import {
  SETTING_FIELDS,
  TEXT_FIELDS,
  emptyEntityMeta,
  emptyTombstones,
  mergeSyncMetadata,
  normalizeEntityMeta,
  normalizeTombstones,
  purgeExpiredTombstones,
  type EntityMeta,
  type FieldTimestamps,
  type ForestEditableField,
  type SettingField,
  type Tombstones,
} from '@/logic/merge'
import type { Forest, PomodoroSettings } from '@/state/types'

/**
 * Marcas de tiempo y lápidas de la fusión (F5). Viven fuera de `PersistedV10`
 * en `yuyito.sync`, espejo local de las columnas `entity_meta` y `tombstones`
 * de `user_state`.
 */
export const SYNC_KEY = 'yuyito.sync'

export interface LocalSyncData {
  entityMeta: EntityMeta
  tombstones: Tombstones
}

export function emptyLocalSyncData(): LocalSyncData {
  return { entityMeta: emptyEntityMeta(), tombstones: emptyTombstones() }
}

function browserStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

export function readLocalSyncMeta(storage: Storage | null = browserStorage()): LocalSyncData {
  if (!storage) {
    return emptyLocalSyncData()
  }
  try {
    const raw = storage.getItem(SYNC_KEY)
    if (!raw) {
      return emptyLocalSyncData()
    }
    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed)) {
      return emptyLocalSyncData()
    }
    return {
      entityMeta: normalizeEntityMeta(parsed.entityMeta),
      tombstones: normalizeTombstones(parsed.tombstones),
    }
  } catch {
    return emptyLocalSyncData()
  }
}

export function writeLocalSyncMeta(
  data: LocalSyncData,
  storage: Storage | null = browserStorage(),
): void {
  if (!storage) {
    return
  }
  try {
    storage.setItem(
      SYNC_KEY,
      JSON.stringify({
        version: 1,
        entityMeta: normalizeEntityMeta(data.entityMeta),
        tombstones: normalizeTombstones(data.tombstones),
      }),
    )
  } catch {
    // Si no se puede guardar la metadata, la app sigue funcionando; se pierden
    // marcas de tiempo hasta la próxima escritura posible.
  }
}

/** Lee la metadata local y purga las lápidas vencidas (más de 90 días). */
export function currentLocalSyncData(
  now: number,
  storage: Storage | null = browserStorage(),
): LocalSyncData {
  const data = readLocalSyncMeta(storage)
  const tombstones = purgeExpiredTombstones(data.tombstones, now)
  if (Object.keys(tombstones.forests).length === Object.keys(data.tombstones.forests).length) {
    return data
  }
  const next: LocalSyncData = { entityMeta: data.entityMeta, tombstones }
  writeLocalSyncMeta(next, storage)
  return next
}

/** Une la metadata local con la de una fila remota y la guarda en `yuyito.sync`. */
export function writeMergedLocalSyncMeta(
  remote: { entityMeta?: unknown; tombstones?: unknown } | null | undefined,
  now: number,
  storage: Storage | null = browserStorage(),
): LocalSyncData {
  const local = readLocalSyncMeta(storage)
  const merged = mergeSyncMetadata(
    local.entityMeta,
    local.tombstones,
    remote?.entityMeta,
    remote?.tombstones,
    now,
  )
  const next: LocalSyncData = {
    entityMeta: normalizeEntityMeta(merged.entityMeta),
    tombstones: normalizeTombstones(merged.tombstones),
  }
  writeLocalSyncMeta(next, storage)
  return next
}

/** Extrae `entity_meta` y `tombstones` de una fila de `user_state`. */
export function syncDataFromRow(row: unknown): LocalSyncData {
  const record = isRecord(row) ? row : {}
  return {
    entityMeta: normalizeEntityMeta(record.entity_meta),
    tombstones: normalizeTombstones(record.tombstones),
  }
}

function updateLocalSync(storage: Storage | null, mutate: (data: LocalSyncData) => void): void {
  if (!storage) {
    return
  }
  const data = readLocalSyncMeta(storage)
  mutate(data)
  writeLocalSyncMeta(data, storage)
}

function stampFields<F extends string>(
  entry: FieldTimestamps<F> | undefined,
  fields: readonly F[],
  now: number,
): FieldTimestamps<F> {
  const result: FieldTimestamps<F> = { ...(entry ?? {}) }
  for (const field of fields) {
    result[field] = now
  }
  return result
}

const FOREST_UPDATE_FIELDS: readonly ForestEditableField[] = [
  'name',
  'description',
  'endsOn',
  'goalHours',
  'weeklyGoalHours',
]

export function recordForestCreated(
  forestId: string,
  now: number,
  storage: Storage | null = browserStorage(),
): void {
  updateLocalSync(storage, (data) => {
    const fields: ForestEditableField[] = [...FOREST_UPDATE_FIELDS, 'archivedAt']
    data.entityMeta.forests[forestId] = stampFields(undefined, fields, now)
    delete data.tombstones.forests[forestId]
  })
}

/**
 * Marca solo los campos que realmente cambiaron: editar el nombre en un
 * dispositivo no debe pisar una meta editada en el otro con marca más nueva.
 */
export function recordForestUpdated(
  forestId: string,
  before: Pick<Forest, ForestEditableField>,
  after: Pick<Forest, ForestEditableField>,
  now: number,
  storage: Storage | null = browserStorage(),
): void {
  const changed = FOREST_UPDATE_FIELDS.filter((field) => before[field] !== after[field])
  if (changed.length === 0) {
    return
  }
  updateLocalSync(storage, (data) => {
    data.entityMeta.forests[forestId] = stampFields(data.entityMeta.forests[forestId], changed, now)
  })
}

export function recordForestArchived(
  forestId: string,
  now: number,
  storage: Storage | null = browserStorage(),
): void {
  updateLocalSync(storage, (data) => {
    data.entityMeta.forests[forestId] = stampFields(
      data.entityMeta.forests[forestId],
      ['archivedAt'],
      now,
    )
  })
}

export function recordForestDeleted(
  forestId: string,
  now: number,
  removed?: { sessionIds?: readonly string[]; planIds?: readonly string[] },
  storage: Storage | null = browserStorage(),
): void {
  updateLocalSync(storage, (data) => {
    delete data.entityMeta.forests[forestId]
    data.tombstones.forests[forestId] = now
    for (const sessionId of removed?.sessionIds ?? []) {
      delete data.entityMeta.sessions[sessionId]
    }
    for (const planId of removed?.planIds ?? []) {
      delete data.entityMeta.plans[planId]
    }
  })
}

export function recordPlanCreated(
  planId: string,
  now: number,
  storage: Storage | null = browserStorage(),
): void {
  updateLocalSync(storage, (data) => {
    data.entityMeta.plans[planId] = stampFields(undefined, TEXT_FIELDS, now)
  })
}

export function recordPlanTitle(
  planId: string,
  now: number,
  storage: Storage | null = browserStorage(),
): void {
  updateLocalSync(storage, (data) => {
    data.entityMeta.plans[planId] = stampFields(data.entityMeta.plans[planId], ['title'], now)
  })
}

export function recordPlanTasks(
  planId: string,
  now: number,
  storage: Storage | null = browserStorage(),
): void {
  updateLocalSync(storage, (data) => {
    data.entityMeta.plans[planId] = stampFields(data.entityMeta.plans[planId], ['tasks'], now)
  })
}

export function recordSessionCreated(
  sessionId: string,
  now: number,
  storage: Storage | null = browserStorage(),
): void {
  updateLocalSync(storage, (data) => {
    data.entityMeta.sessions[sessionId] = stampFields(undefined, TEXT_FIELDS, now)
  })
}

export function recordSessionTasks(
  sessionId: string,
  now: number,
  storage: Storage | null = browserStorage(),
): void {
  updateLocalSync(storage, (data) => {
    data.entityMeta.sessions[sessionId] = stampFields(
      data.entityMeta.sessions[sessionId],
      ['tasks'],
      now,
    )
  })
}

export function recordSettingsUpdated(
  patch: Partial<PomodoroSettings>,
  now: number,
  storage: Storage | null = browserStorage(),
): void {
  updateLocalSync(storage, (data) => {
    const record = patch as Record<string, unknown>
    for (const field of SETTING_FIELDS) {
      if (Object.prototype.hasOwnProperty.call(record, field)) {
        data.entityMeta.settings[field as SettingField] = now
      }
    }
  })
}
