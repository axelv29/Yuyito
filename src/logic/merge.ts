import type {
  ActiveSession,
  FocusRecord,
  Forest,
  PersistedV10,
  PlantingItem,
  PomodoroSettings,
  SessionPlan,
  Tree,
} from '@/state/types'

/** Campos de un bosque que se editan después de crearlo (el tamaño no cambia). */
export const FOREST_EDITABLE_FIELDS = [
  'name',
  'description',
  'endsOn',
  'goalHours',
  'weeklyGoalHours',
  'archivedAt',
] as const
export type ForestEditableField = (typeof FOREST_EDITABLE_FIELDS)[number]

export const TEXT_FIELDS = ['title', 'description', 'tasks'] as const
export type TextField = (typeof TEXT_FIELDS)[number]

export const SETTING_FIELDS = [
  'focusMin',
  'breakMin',
  'longBreakMin',
  'longBreakEvery',
  'strictPause',
  'pauseToleranceMin',
  'alarmTone',
  'notification',
  'alarmVolume',
  'autoStartBreak',
  'autoStartFocus',
] as const
export type SettingField = (typeof SETTING_FIELDS)[number]

export type FieldTimestamps<F extends string> = Partial<Record<F, number>>

/** Marcas de tiempo de fusión (nube: `entity_meta`; local: `yuyito.sync`). */
export interface EntityMeta {
  forests: Record<string, FieldTimestamps<ForestEditableField>>
  sessions: Record<string, FieldTimestamps<TextField>>
  plans: Record<string, FieldTimestamps<TextField>>
  settings: FieldTimestamps<SettingField>
}

/** Lápidas: `id` → ms en que se borró. Se conservan 90 días y se purgan. */
export interface Tombstones {
  forests: Record<string, number>
}

export const TOMBSTONE_RETENTION_DAYS = 90
export const TOMBSTONE_RETENTION_MS = TOMBSTONE_RETENTION_DAYS * 24 * 60 * 60 * 1000

export type MergeConflictKind =
  'same-timestamp' | 'forest-deleted' | 'orphan' | 'duplicate-tree-cell'

export type MergeConflictEntity = 'forest' | 'tree' | 'session' | 'plan' | 'settings'

export interface MergeConflict {
  kind: MergeConflictKind
  entity: MergeConflictEntity
  id: string
  field?: string
  winner?: string
  message: string
}

export interface MergeInput {
  local: PersistedV10
  remote: PersistedV10
  localMeta?: EntityMeta | null
  remoteMeta?: EntityMeta | null
  localTombstones?: Tombstones | null
  remoteTombstones?: Tombstones | null
  /** Reloj para purgar lápidas vencidas; por defecto `Date.now()`. */
  now?: number
  /**
   * `active` no se fusiona (§9): el llamador decide cuál único contrato queda.
   * Si no se pasa, se conserva el local y, si no hay, el remoto.
   */
  singleActive?: ActiveSession | null
}

export interface MergeResult {
  state: PersistedV10
  entityMeta: EntityMeta
  tombstones: Tombstones
  conflicts: MergeConflict[]
}

export function emptyEntityMeta(): EntityMeta {
  return { forests: {}, sessions: {}, plans: {}, settings: {} }
}

export function emptyTombstones(): Tombstones {
  return { forests: {} }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function normalizeTimestampMap<F extends string>(
  value: unknown,
  fields: readonly F[],
): FieldTimestamps<F> {
  if (!isRecord(value)) {
    return {}
  }
  const result: FieldTimestamps<F> = {}
  for (const field of fields) {
    const timestamp = finiteNumber(value[field])
    if (timestamp !== null) {
      result[field] = timestamp
    }
  }
  return result
}

function normalizeEntityMap<F extends string>(
  value: unknown,
  fields: readonly F[],
): Record<string, FieldTimestamps<F>> {
  if (!isRecord(value)) {
    return {}
  }
  const result: Record<string, FieldTimestamps<F>> = {}
  for (const id of Object.keys(value)) {
    const timestamps = normalizeTimestampMap(value[id], fields)
    if (Object.keys(timestamps).length > 0) {
      result[id] = timestamps
    }
  }
  return result
}

/** Acepta cualquier JSON de `entity_meta` y conserva solo lo válido. */
export function normalizeEntityMeta(value: unknown): EntityMeta {
  if (!isRecord(value)) {
    return emptyEntityMeta()
  }
  return {
    forests: normalizeEntityMap(value.forests, FOREST_EDITABLE_FIELDS),
    sessions: normalizeEntityMap(value.sessions, TEXT_FIELDS),
    plans: normalizeEntityMap(value.plans, TEXT_FIELDS),
    settings: normalizeTimestampMap(value.settings, SETTING_FIELDS),
  }
}

/** Acepta cualquier JSON de `tombstones` y conserva solo lo válido. */
export function normalizeTombstones(value: unknown): Tombstones {
  if (!isRecord(value) || !isRecord(value.forests)) {
    return emptyTombstones()
  }
  const forests: Record<string, number> = {}
  for (const id of Object.keys(value.forests)) {
    const timestamp = finiteNumber(value.forests[id])
    if (timestamp !== null) {
      forests[id] = timestamp
    }
  }
  return { forests }
}

function mergeTimestampMap<F extends string>(
  local: FieldTimestamps<F>,
  remote: FieldTimestamps<F>,
): FieldTimestamps<F> {
  const result: FieldTimestamps<F> = { ...local }
  for (const field of Object.keys(remote) as F[]) {
    const remoteTs = remote[field]
    if (remoteTs === undefined) {
      continue
    }
    const localTs = result[field]
    result[field] = localTs === undefined ? remoteTs : Math.max(localTs, remoteTs)
  }
  return result
}

function mergeEntityMap<F extends string>(
  local: Record<string, FieldTimestamps<F>>,
  remote: Record<string, FieldTimestamps<F>>,
): Record<string, FieldTimestamps<F>> {
  const result: Record<string, FieldTimestamps<F>> = {}
  for (const id of new Set([...Object.keys(local), ...Object.keys(remote)])) {
    const merged = mergeTimestampMap(local[id] ?? {}, remote[id] ?? {})
    if (Object.keys(merged).length > 0) {
      result[id] = merged
    }
  }
  return result
}

function mergeEntityMetaNormalized(local: EntityMeta, remote: EntityMeta): EntityMeta {
  return {
    forests: mergeEntityMap(local.forests, remote.forests),
    sessions: mergeEntityMap(local.sessions, remote.sessions),
    plans: mergeEntityMap(local.plans, remote.plans),
    settings: mergeTimestampMap(local.settings, remote.settings),
  }
}

function mergeTombstonesNormalized(local: Tombstones, remote: Tombstones): Tombstones {
  const forests: Record<string, number> = { ...local.forests }
  for (const [id, timestamp] of Object.entries(remote.forests)) {
    const current = forests[id]
    forests[id] = current === undefined ? timestamp : Math.max(current, timestamp)
  }
  return { forests }
}

/** Quita las lápidas con más de 90 días de antigüedad respecto de `now`. */
export function purgeExpiredTombstones(tombstones: Tombstones, now: number): Tombstones {
  const normalized = normalizeTombstones(tombstones)
  const forests: Record<string, number> = {}
  for (const [id, deletedAt] of Object.entries(normalized.forests)) {
    if (now - deletedAt <= TOMBSTONE_RETENTION_MS) {
      forests[id] = deletedAt
    }
  }
  return { forests }
}

/** Une marcas de tiempo y lápidas de dos lados y purga las vencidas. */
export function mergeSyncMetadata(
  localMeta: unknown,
  localTombstones: unknown,
  remoteMeta: unknown,
  remoteTombstones: unknown,
  now: number,
): { entityMeta: EntityMeta; tombstones: Tombstones } {
  const entityMeta = mergeEntityMetaNormalized(
    normalizeEntityMeta(localMeta),
    normalizeEntityMeta(remoteMeta),
  )
  const mergedTombstones = mergeTombstonesNormalized(
    normalizeTombstones(localTombstones),
    normalizeTombstones(remoteTombstones),
  )
  return { entityMeta, tombstones: purgeExpiredTombstones(mergedTombstones, now) }
}

function pruneEntityMeta(
  meta: EntityMeta,
  valid: { forests: Set<string>; sessions: Set<string>; plans: Set<string> },
): EntityMeta {
  const keep = <F extends string>(
    entries: Record<string, FieldTimestamps<F>>,
    ids: Set<string>,
  ): Record<string, FieldTimestamps<F>> => {
    const result: Record<string, FieldTimestamps<F>> = {}
    for (const [id, timestamps] of Object.entries(entries)) {
      if (ids.has(id)) {
        result[id] = timestamps
      }
    }
    return result
  }
  return {
    forests: keep(meta.forests, valid.forests),
    sessions: keep(meta.sessions, valid.sessions),
    plans: keep(meta.plans, valid.plans),
    settings: { ...meta.settings },
  }
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'undefined'
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`
  }
  const record = value as Record<string, unknown>
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort()
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(',')}}`
}

function valueKey(value: unknown): string {
  return value === undefined ? 'undefined' : stableStringify(value)
}

function valuesEqual(a: unknown, b: unknown): boolean {
  return valueKey(a) === valueKey(b)
}

function describeValue(value: unknown): string {
  if (typeof value === 'string') {
    return `«${value}»`
  }
  if (value === null || value === undefined) {
    return 'vacío'
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value)
  }
  if (Array.isArray(value)) {
    if (value.length === 0) {
      return 'sin objetivos'
    }
    const texts = value
      .map((item) => (isRecord(item) && typeof item.text === 'string' ? `«${item.text}»` : null))
      .filter((text): text is string => text !== null)
    const label =
      texts.length === value.length
        ? texts.join(', ')
        : value.length === 1
          ? '1 objetivo'
          : `${value.length} objetivos`
    return label.length > 120 ? `${label.slice(0, 117)}…` : label
  }
  try {
    return `«${JSON.stringify(value)}»`
  } catch {
    return 'otro valor'
  }
}

/**
 * Resuelve un valor editable por marca de tiempo. Ante el mismo milisegundo con
 * valores distintos elige de forma determinista (comparando el JSON estable)
 * para que ambos dispositivos converjan, y registra el conflicto para avisarlo.
 */
function pickTimestamped<T>(
  localValue: T,
  remoteValue: T,
  localTs: number | undefined,
  remoteTs: number | undefined,
  onSameTimestamp: (winnerValue: T) => void,
): T {
  if (valuesEqual(localValue, remoteValue)) {
    return localValue
  }
  if (localTs !== undefined && remoteTs !== undefined) {
    if (localTs > remoteTs) {
      return localValue
    }
    if (remoteTs > localTs) {
      return remoteValue
    }
    const pickedLocal = valueKey(localValue) >= valueKey(remoteValue)
    const winnerValue = pickedLocal ? localValue : remoteValue
    onSameTimestamp(winnerValue)
    return winnerValue
  }
  if (localTs !== undefined) {
    return localValue
  }
  if (remoteTs !== undefined) {
    return remoteValue
  }
  // Sin metadatos (datos viejos o pruebas): se prefiere lo local como en F2.
  return localValue
}

const FOREST_FIELD_LABEL: Record<ForestEditableField, string> = {
  name: 'nombre',
  description: 'descripción',
  endsOn: 'fecha de fin',
  goalHours: 'meta global',
  weeklyGoalHours: 'meta semanal',
  archivedAt: 'archivado',
}

const TEXT_FIELD_LABEL: Record<TextField, string> = {
  title: 'título',
  description: 'descripción',
  tasks: 'objetivos',
}

const SETTING_FIELD_LABEL: Record<SettingField, string> = {
  focusMin: 'enfoque',
  breakMin: 'pausa',
  longBreakMin: 'pausa larga',
  longBreakEvery: 'frecuencia de pausa larga',
  strictPause: 'pausa estricta',
  pauseToleranceMin: 'tolerancia de pausa',
  alarmTone: 'tono de alarma',
  notification: 'notificaciones',
  alarmVolume: 'volumen de alarma',
  autoStartBreak: 'auto-inicio de pausa',
  autoStartFocus: 'auto-inicio de enfoque',
}

function mergeForest(
  local: Forest,
  remote: Forest,
  localTs: FieldTimestamps<ForestEditableField> | undefined,
  remoteTs: FieldTimestamps<ForestEditableField> | undefined,
  conflicts: MergeConflict[],
): Forest {
  const merged: Forest = { ...local }
  const record = merged as unknown as Record<string, unknown>
  for (const field of FOREST_EDITABLE_FIELDS) {
    const value = pickTimestamped(
      local[field],
      remote[field],
      localTs?.[field],
      remoteTs?.[field],
      (winnerValue) => {
        conflicts.push({
          kind: 'same-timestamp',
          entity: 'forest',
          id: local.id,
          field,
          winner: valueKey(winnerValue),
          message: `Dos ediciones simultáneas del ${FOREST_FIELD_LABEL[field]} del bosque «${local.name}»: quedó ${describeValue(winnerValue)}.`,
        })
      },
    )
    record[field] = value
  }
  return merged
}

function mergeForests(
  local: PersistedV10,
  remote: PersistedV10,
  localMeta: EntityMeta,
  remoteMeta: EntityMeta,
  tombstones: Tombstones,
  conflicts: MergeConflict[],
): Forest[] {
  const tombstoned = new Set(Object.keys(tombstones.forests))
  const localById = new Map(local.forests.map((forest) => [forest.id, forest]))
  const remoteById = new Map(remote.forests.map((forest) => [forest.id, forest]))
  const forests: Forest[] = []
  const seen = new Set<string>()

  const consider = (id: string): void => {
    if (seen.has(id)) {
      return
    }
    seen.add(id)
    if (tombstoned.has(id)) {
      return
    }
    const localForest = localById.get(id)
    const remoteForest = remoteById.get(id)
    if (localForest && remoteForest) {
      forests.push(
        mergeForest(
          localForest,
          remoteForest,
          localMeta.forests[id],
          remoteMeta.forests[id],
          conflicts,
        ),
      )
    } else if (localForest) {
      forests.push({ ...localForest })
    } else if (remoteForest) {
      forests.push({ ...remoteForest })
    }
  }

  for (const forest of local.forests) {
    consider(forest.id)
  }
  for (const forest of remote.forests) {
    consider(forest.id)
  }
  return forests.sort(compareById)
}

function treeStateRank(state: Tree['state']): number {
  if (state === 'mature') {
    return 2
  }
  if (state === 'withered') {
    return 1
  }
  return 0
}

/** Un `mature` o `withered` gana sobre `growing`; luego minutos, etapa y desempate estable. */
function pickTree(local: Tree, remote: Tree): Tree {
  const localRank = treeStateRank(local.state)
  const remoteRank = treeStateRank(remote.state)
  if (localRank !== remoteRank) {
    return localRank > remoteRank ? local : remote
  }
  if (remote.accumulatedFocusMin !== local.accumulatedFocusMin) {
    return remote.accumulatedFocusMin > local.accumulatedFocusMin ? remote : local
  }
  if (remote.stage !== local.stage) {
    return remote.stage > local.stage ? remote : local
  }
  // Empate total: el mismo criterio en ambos dispositivos para converger.
  return valueKey(remote) > valueKey(local) ? remote : local
}

function pickDuplicateCellTree(a: Tree, b: Tree): Tree {
  return pickTree(a, b)
}

function compareStrings(a: string, b: string): number {
  if (a === b) {
    return 0
  }
  return a < b ? -1 : 1
}

function compareById<T extends { id: string; createdAt: number }>(a: T, b: T): number {
  return a.createdAt - b.createdAt || compareStrings(a.id, b.id)
}

function cellKeyOf(cell: { col: number; row: number }): string {
  return `${cell.col}:${cell.row}`
}

function compareCells(
  a: { cell: { col: number; row: number } },
  b: { cell: { col: number; row: number } },
): number {
  return a.cell.col - b.cell.col || a.cell.row - b.cell.row
}

function mergeTrees(
  local: PersistedV10,
  remote: PersistedV10,
  forestIds: Set<string>,
  conflicts: MergeConflict[],
  orphanCounts: Map<string, number>,
  treeIdRemap: Map<string, string>,
): Tree[] {
  const byId = new Map<string, Tree>()
  const order: string[] = []

  const add = (tree: Tree): void => {
    if (!forestIds.has(tree.forestId)) {
      orphanCounts.set(tree.forestId, (orphanCounts.get(tree.forestId) ?? 0) + 1)
      return
    }
    const current = byId.get(tree.id)
    if (current === undefined) {
      byId.set(tree.id, tree)
      order.push(tree.id)
    } else {
      byId.set(tree.id, pickTree(current, tree))
    }
  }

  for (const tree of local.trees) {
    add(tree)
  }
  for (const tree of remote.trees) {
    add(tree)
  }

  // Deduplicación por (sessionId, cell) y, en general, por celda del bosque:
  // dos cierres simultáneos o una colocación repetida convergen en un árbol.
  const result: Tree[] = []
  const cellIndex = new Map<string, number>()
  for (const id of order) {
    const tree = byId.get(id)!
    const key = `${tree.forestId}|${cellKeyOf(tree.cell)}`
    const existingIndex = cellIndex.get(key)
    if (existingIndex === undefined) {
      cellIndex.set(key, result.length)
      result.push(tree)
      continue
    }
    const existing = result[existingIndex]
    const winner = pickDuplicateCellTree(existing, tree)
    const loser = winner === existing ? tree : existing
    if (winner !== existing) {
      result[existingIndex] = winner
    }
    treeIdRemap.set(loser.id, winner.id)
    conflicts.push({
      kind: 'duplicate-tree-cell',
      entity: 'tree',
      id: winner.id,
      field: 'cell',
      winner: winner.id,
      message: `Había dos árboles en la misma celda (${tree.cell.col}, ${tree.cell.row}) de un bosque; se conservó ${winner.id} y se descartó ${loser.id}.`,
    })
  }
  return result.sort(compareById)
}

function mergeTextInto<T extends object>(
  local: T,
  remote: T,
  localTs: FieldTimestamps<TextField> | undefined,
  remoteTs: FieldTimestamps<TextField> | undefined,
  onConflict: (field: TextField, winnerValue: unknown) => void,
): T {
  const merged: Record<string, unknown> = { ...(local as Record<string, unknown>) }
  const localRecord = local as Record<string, unknown>
  const remoteRecord = remote as Record<string, unknown>
  for (const field of TEXT_FIELDS) {
    const value = pickTimestamped(
      localRecord[field],
      remoteRecord[field],
      localTs?.[field],
      remoteTs?.[field],
      (winnerValue) => onConflict(field, winnerValue),
    )
    if (value === undefined) {
      delete merged[field]
    } else {
      merged[field] = value
    }
  }
  return merged as unknown as T
}

function mergeSessions(
  local: PersistedV10,
  remote: PersistedV10,
  localMeta: EntityMeta,
  remoteMeta: EntityMeta,
  forestIds: Set<string>,
  conflicts: MergeConflict[],
  orphanCounts: Map<string, number>,
  treeIdRemap: Map<string, string>,
): FocusRecord[] {
  const localById = new Map(local.sessions.map((session) => [session.id, session]))
  const remoteById = new Map(remote.sessions.map((session) => [session.id, session]))
  const sessions: FocusRecord[] = []
  const seen = new Set<string>()

  const consider = (id: string): void => {
    if (seen.has(id)) {
      return
    }
    seen.add(id)
    const localSession = localById.get(id)
    const remoteSession = remoteById.get(id)
    const base = localSession ?? remoteSession
    if (!base) {
      return
    }
    if (!forestIds.has(base.forestId)) {
      orphanCounts.set(base.forestId, (orphanCounts.get(base.forestId) ?? 0) + 1)
      return
    }
    if (localSession && remoteSession) {
      sessions.push(
        remapSessionTreeIds(
          mergeTextInto(
            localSession,
            remoteSession,
            localMeta.sessions[id],
            remoteMeta.sessions[id],
            (field, winnerValue) => {
              conflicts.push({
                kind: 'same-timestamp',
                entity: 'session',
                id,
                field,
                winner: valueKey(winnerValue),
                message: `Dos ediciones simultáneas del ${TEXT_FIELD_LABEL[field]} de la sesión «${localSession.title || id}»: quedó ${describeValue(winnerValue)}.`,
              })
            },
          ),
          treeIdRemap,
        ),
      )
    } else {
      sessions.push(remapSessionTreeIds({ ...base }, treeIdRemap))
    }
  }

  for (const session of local.sessions) {
    consider(session.id)
  }
  for (const session of remote.sessions) {
    consider(session.id)
  }
  return sessions.sort(compareSessions)
}

function remapTreeId(treeId: string | null, treeIdRemap: Map<string, string>): string | null {
  if (treeId === null) {
    return null
  }
  return treeIdRemap.get(treeId) ?? treeId
}

function remapSessionTreeIds(session: FocusRecord, treeIdRemap: Map<string, string>): FocusRecord {
  if (treeIdRemap.size === 0) {
    return session
  }
  const treeId = treeIdRemap.get(session.treeId) ?? session.treeId
  const credits = session.credits?.map((credit) => ({
    ...credit,
    treeId: treeIdRemap.get(credit.treeId) ?? credit.treeId,
  }))
  return {
    ...session,
    treeId,
    ...(credits ? { credits } : {}),
  }
}

function compareSessions(a: FocusRecord, b: FocusRecord): number {
  return a.startedAt - b.startedAt || compareStrings(a.id, b.id)
}

function mergePlantingItems(
  localItem: PlantingItem,
  remoteItem: PlantingItem,
  treeIds: Set<string>,
  treeIdRemap: Map<string, string>,
): PlantingItem {
  const local = { ...localItem, treeId: remapTreeId(localItem.treeId, treeIdRemap) }
  const remote = { ...remoteItem, treeId: remapTreeId(remoteItem.treeId, treeIdRemap) }
  if (local.treeId === remote.treeId) {
    if (local.species === remote.species) {
      return local
    }
    return local.species <= remote.species ? local : remote
  }
  if (local.treeId !== null && remote.treeId === null) {
    return local
  }
  if (remote.treeId !== null && local.treeId === null) {
    return remote
  }
  const localExists = local.treeId !== null && treeIds.has(local.treeId)
  const remoteExists = remote.treeId !== null && treeIds.has(remote.treeId)
  if (localExists !== remoteExists) {
    return localExists ? local : remote
  }
  // Ambos existen o ambos son huérfanos: desempate estable por treeId.
  return (local.treeId ?? '') <= (remote.treeId ?? '') ? local : remote
}

function mergePlanting(
  localItems: readonly PlantingItem[],
  remoteItems: readonly PlantingItem[],
  treeIds: Set<string>,
  treeIdRemap: Map<string, string>,
): PlantingItem[] {
  const order: string[] = []
  const byCell = new Map<string, PlantingItem>()
  const put = (item: PlantingItem): void => {
    const key = cellKeyOf(item.cell)
    const existing = byCell.get(key)
    if (existing === undefined) {
      order.push(key)
      byCell.set(key, item)
      return
    }
    byCell.set(key, mergePlantingItems(existing, item, treeIds, treeIdRemap))
  }
  for (const item of localItems) {
    put(item)
  }
  for (const item of remoteItems) {
    put(item)
  }
  return order.map((key) => byCell.get(key)!).sort(compareCells)
}

function earliestNonNull(a: number | null, b: number | null): number | null {
  if (a === null) {
    return b
  }
  if (b === null) {
    return a
  }
  return Math.min(a, b)
}

function mergePlans(
  local: PersistedV10,
  remote: PersistedV10,
  localMeta: EntityMeta,
  remoteMeta: EntityMeta,
  forestIds: Set<string>,
  treeIds: Set<string>,
  treeIdRemap: Map<string, string>,
  conflicts: MergeConflict[],
  orphanCounts: Map<string, number>,
): SessionPlan[] {
  const localById = new Map(local.plans.map((plan) => [plan.id, plan]))
  const remoteById = new Map(remote.plans.map((plan) => [plan.id, plan]))
  const plans: SessionPlan[] = []
  const seen = new Set<string>()

  const consider = (id: string): void => {
    if (seen.has(id)) {
      return
    }
    seen.add(id)
    const localPlan = localById.get(id)
    const remotePlan = remoteById.get(id)
    const base = localPlan ?? remotePlan
    if (!base) {
      return
    }
    if (!forestIds.has(base.forestId)) {
      orphanCounts.set(base.forestId, (orphanCounts.get(base.forestId) ?? 0) + 1)
      return
    }
    if (localPlan && remotePlan) {
      const withText = mergeTextInto(
        localPlan,
        remotePlan,
        localMeta.plans[id],
        remoteMeta.plans[id],
        (field, winnerValue) => {
          conflicts.push({
            kind: 'same-timestamp',
            entity: 'plan',
            id,
            field,
            winner: valueKey(winnerValue),
            message: `Dos ediciones simultáneas del ${TEXT_FIELD_LABEL[field]} de la sesión planificada «${localPlan.title || id}»: quedó ${describeValue(winnerValue)}.`,
          })
        },
      ) as SessionPlan
      plans.push({
        ...withText,
        completedPomodoros: Math.max(localPlan.completedPomodoros, remotePlan.completedPomodoros),
        focusElapsedMin: Math.max(localPlan.focusElapsedMin, remotePlan.focusElapsedMin),
        planting: mergePlanting(localPlan.planting, remotePlan.planting, treeIds, treeIdRemap),
        finishedAt: earliestNonNull(localPlan.finishedAt, remotePlan.finishedAt),
      })
    } else {
      plans.push({
        ...base,
        planting: mergePlanting(base.planting, [], treeIds, treeIdRemap),
      })
    }
  }

  for (const plan of local.plans) {
    consider(plan.id)
  }
  for (const plan of remote.plans) {
    consider(plan.id)
  }
  return plans.sort(compareById)
}

function mergeSettings(
  local: PomodoroSettings,
  remote: PomodoroSettings,
  localTs: FieldTimestamps<SettingField>,
  remoteTs: FieldTimestamps<SettingField>,
  conflicts: MergeConflict[],
): PomodoroSettings {
  const merged: Record<string, unknown> = {
    ...(local as unknown as Record<string, unknown>),
  }
  for (const field of SETTING_FIELDS) {
    merged[field] = pickTimestamped(
      local[field],
      remote[field],
      localTs[field],
      remoteTs[field],
      (winnerValue) => {
        conflicts.push({
          kind: 'same-timestamp',
          entity: 'settings',
          id: field,
          field,
          winner: valueKey(winnerValue),
          message: `Dos cambios simultáneos en el ajuste ${SETTING_FIELD_LABEL[field]}: quedó ${describeValue(winnerValue)}.`,
        })
      },
    )
  }
  return merged as unknown as PomodoroSettings
}

function pickActiveId(
  preferred: string | null,
  fallback: string | null,
  ids: Set<string>,
): string | null {
  if (preferred !== null && ids.has(preferred)) {
    return preferred
  }
  if (fallback !== null && ids.has(fallback)) {
    return fallback
  }
  return ids.values().next().value ?? null
}

/**
 * Fusión por entidad (§7 F5 y §8): función pura, sin red ni localStorage.
 * Lo que solo avanza se resuelve por regla; lo editable por marca de tiempo;
 * el pomodoro activo no se fusiona (lo decide el llamador).
 */
export function mergeStates(input: MergeInput): MergeResult {
  const { local, remote, now = Date.now() } = input
  const localMeta = normalizeEntityMeta(input.localMeta)
  const remoteMeta = normalizeEntityMeta(input.remoteMeta)
  const localTombstones = normalizeTombstones(input.localTombstones)
  const remoteTombstones = normalizeTombstones(input.remoteTombstones)
  const conflicts: MergeConflict[] = []

  const mergedMeta = mergeEntityMetaNormalized(localMeta, remoteMeta)
  const combinedTombstones = purgeExpiredTombstones(
    mergeTombstonesNormalized(localTombstones, remoteTombstones),
    now,
  )
  const deletedForestIds = new Set(Object.keys(combinedTombstones.forests))

  // Avisos de bosques borrados que todavía tienen copia (o cambios) en algún lado.
  for (const id of deletedForestIds) {
    const localForest = local.forests.find((forest) => forest.id === id)
    const remoteForest = remote.forests.find((forest) => forest.id === id)
    const liveForest = localForest ?? remoteForest
    if (liveForest) {
      conflicts.push({
        kind: 'forest-deleted',
        entity: 'forest',
        id,
        message: `El bosque «${liveForest.name}» se borró en un dispositivo; la eliminación gana y se descarta la copia que había quedado en el otro.`,
      })
    }
  }

  const forests = mergeForests(local, remote, localMeta, remoteMeta, combinedTombstones, conflicts)
  const forestIds = new Set(forests.map((forest) => forest.id))
  const forestNames = new Map<string, string>()
  for (const forest of [...local.forests, ...remote.forests]) {
    if (!forestNames.has(forest.id)) {
      forestNames.set(forest.id, forest.name)
    }
  }

  const orphanCounts = new Map<string, number>()
  const treeIdRemap = new Map<string, string>()
  const trees = mergeTrees(local, remote, forestIds, conflicts, orphanCounts, treeIdRemap)
  const treeIds = new Set(trees.map((tree) => tree.id))

  const sessions = mergeSessions(
    local,
    remote,
    localMeta,
    remoteMeta,
    forestIds,
    conflicts,
    orphanCounts,
    treeIdRemap,
  )
  const plans = mergePlans(
    local,
    remote,
    localMeta,
    remoteMeta,
    forestIds,
    treeIds,
    treeIdRemap,
    conflicts,
    orphanCounts,
  )

  for (const [forestId, count] of orphanCounts) {
    const name = forestNames.get(forestId) ?? forestId
    const reason = deletedForestIds.has(forestId)
      ? 'el bosque se borró en otro dispositivo'
      : 'el bosque ya no existe'
    conflicts.push({
      kind: 'orphan',
      entity: 'tree',
      id: forestId,
      message: `Se descartaron ${count} ${count === 1 ? 'árbol o registro huérfano' : 'árboles o registros huérfanos'} del bosque «${name}» porque ${reason}.`,
    })
  }

  const settings = mergeSettings(
    local.settings,
    remote.settings,
    localMeta.settings,
    remoteMeta.settings,
    conflicts,
  )

  const forestSet = forestIds
  const planIds = new Set(plans.map((plan) => plan.id))
  const activeForestId =
    pickActiveId(local.activeForestId, remote.activeForestId, forestSet) ??
    (local.activeForestId !== null && !deletedForestIds.has(local.activeForestId)
      ? local.activeForestId
      : null)
  const activePlanId = pickActiveId(local.activePlanId, remote.activePlanId, planIds)

  const hasSingleActive = Object.prototype.hasOwnProperty.call(input, 'singleActive')
  const active = hasSingleActive ? (input.singleActive ?? null) : (local.active ?? remote.active)

  const entityMeta = pruneEntityMeta(mergedMeta, {
    forests: forestIds,
    sessions: new Set(sessions.map((session) => session.id)),
    plans: planIds,
  })

  const state: PersistedV10 = {
    version: local.version,
    forests,
    activeForestId,
    trees,
    sessions,
    plans,
    active,
    activePlanId,
    settings,
    display: local.display,
    streakIntroShownOn: local.streakIntroShownOn,
  }

  return {
    state,
    entityMeta,
    tombstones: combinedTombstones,
    conflicts,
  }
}

/** Texto corto en español para mostrar los conflictos de una fusión. */
export function formatMergeNotice(conflicts: readonly MergeConflict[]): string | null {
  if (conflicts.length === 0) {
    return null
  }
  const shown = conflicts.slice(0, 3).map((conflict) => conflict.message)
  const rest = conflicts.length - shown.length
  return rest > 0 ? `${shown.join(' ')} (y ${rest} más)` : shown.join(' ')
}
