import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/state/cloud/client', () => ({ getSupabase: vi.fn() }))

import { getSupabase } from '@/state/cloud/client'
import { openCloudAdoption, saveStateToCloud, useCloudAdopt } from '@/state/cloud/adopt'
import { handleRemoteRow, resetCloudRead } from '@/state/cloud/read'
import {
  currentLocalSyncData,
  emptyLocalSyncData,
  readLocalSyncMeta,
  recordPlanCreated,
  recordSessionCreated,
  writeLocalSyncMeta,
} from '@/state/cloud/syncMeta'
import {
  TOMBSTONE_RETENTION_MS,
  emptyEntityMeta,
  emptyTombstones,
  formatMergeNotice,
  mergeStates,
  mergeSyncMetadata,
  normalizeEntityMeta,
  normalizeTombstones,
  purgeExpiredTombstones,
  type EntityMeta,
  type Tombstones,
} from '@/logic/merge'
import { DEFAULT_FOREST_ID, PERSIST_VERSION, emptyState } from '@/state/persist'
import { useStore } from '@/state/store'
import {
  DEFAULT_DISPLAY_SETTINGS,
  DEFAULT_POMODORO_SETTINGS,
  type ActiveSession,
  type FocusRecord,
  type Forest,
  type PersistedV10,
  type SessionPlan,
  type SessionTask,
  type Tree,
} from '@/state/types'

const NOW = Date.UTC(2026, 11, 17, 12, 0, 0)
const USER = 'user-1'
const F1 = 'forest-1'
const F2 = 'forest-2'
const F_DEL = 'forest-borrado'

function makeForest(id: string, overrides: Partial<Forest> = {}): Forest {
  return {
    id,
    name: `Bosque ${id}`,
    description: null,
    size: 8,
    createdAt: 1000,
    endsOn: null,
    goalHours: null,
    weeklyGoalHours: null,
    archivedAt: null,
    ...overrides,
  }
}

function makeTree(id: string, overrides: Partial<Tree> = {}): Tree {
  return {
    id,
    forestId: F1,
    sessionId: `session-${id}`,
    cell: { col: 0, row: 0 },
    kind: 'pino',
    stage: 2,
    state: 'growing',
    requiredFocusMin: 25,
    accumulatedFocusMin: 10,
    planId: null,
    createdAt: 1000,
    ...overrides,
  }
}

function makeRecord(id: string, overrides: Partial<FocusRecord> = {}): FocusRecord {
  return {
    id,
    forestId: F1,
    startedAt: 1000,
    endedAt: 2000,
    durationMin: 25,
    status: 'completed',
    treeId: 'tree-1',
    title: 'Sesión',
    description: null,
    tasks: [],
    planId: null,
    pomoIndex: 1,
    pomoTotal: 1,
    credits: [],
    ...overrides,
  }
}

function makePlan(id: string, overrides: Partial<SessionPlan> = {}): SessionPlan {
  return {
    id,
    forestId: F1,
    title: `Plan ${id}`,
    description: null,
    tasks: [],
    focusMin: 25,
    breakMin: 5,
    targetPomodoros: 4,
    completedPomodoros: 0,
    mode: 'breaks',
    planting: [],
    focusElapsedMin: 0,
    createdAt: 1000,
    finishedAt: null,
    ...overrides,
  }
}

function makeTask(id: string, text = `Objetivo ${id}`): SessionTask {
  return { id, text, status: 'neutral' }
}

function makeState(overrides: Partial<PersistedV10> = {}): PersistedV10 {
  const base = emptyState()
  return {
    ...base,
    forests: [makeForest(F1)],
    activeForestId: F1,
    settings: { ...DEFAULT_POMODORO_SETTINGS },
    display: { ...DEFAULT_DISPLAY_SETTINGS },
    streakIntroShownOn: null,
    ...overrides,
  }
}

function makeActive(id: string, forestId: string | null = F1): ActiveSession {
  return {
    id,
    forestId,
    kind: 'focus',
    startedAt: NOW - 60_000,
    endsAt: NOW + 60_000,
    durationMin: 25,
    pausedAt: null,
    pausedMs: 0,
    cell: { col: 1, row: 1 },
    planId: null,
    mode: 'breaks',
    treeId: null,
    title: 'Enfoque',
    description: null,
    tasks: [],
  }
}

function normalizeMeta(partial: Partial<EntityMeta> = {}): EntityMeta {
  return {
    forests: partial.forests ?? {},
    sessions: partial.sessions ?? {},
    plans: partial.plans ?? {},
    settings: partial.settings ?? {},
  }
}

describe('fusión de bosques', () => {
  it('une por id y resuelve los campos editables por marca de tiempo', () => {
    const local = makeState({
      forests: [
        makeForest(F1, {
          name: 'Local',
          description: 'Descripción local',
          goalHours: 10,
          weeklyGoalHours: 2,
          createdAt: 500,
        }),
      ],
      display: { ...DEFAULT_DISPLAY_SETTINGS, themeMode: 'night' },
      streakIntroShownOn: '2026-12-16',
    })
    const remote = makeState({
      forests: [
        makeForest(F1, {
          name: 'Nube',
          description: 'Descripción nube',
          endsOn: '2027-01-01',
          goalHours: 20,
          weeklyGoalHours: 5,
          createdAt: 500,
        }),
        makeForest(F2, { name: 'Solo nube', createdAt: 600 }),
      ],
      activeForestId: F2,
    })

    const result = mergeStates({
      local,
      remote,
      localMeta: normalizeMeta({
        forests: {
          [F1]: {
            name: 200,
            description: 300,
            endsOn: 100,
            goalHours: 150,
            weeklyGoalHours: 400,
          },
        },
      }),
      remoteMeta: normalizeMeta({
        forests: {
          [F1]: {
            name: 100,
            description: 250,
            endsOn: 500,
            goalHours: 600,
            weeklyGoalHours: 350,
          },
        },
      }),
      now: NOW,
    })

    const merged = result.state.forests.find((forest) => forest.id === F1)
    expect(merged).toMatchObject({
      name: 'Local',
      description: 'Descripción local',
      endsOn: '2027-01-01',
      goalHours: 20,
      weeklyGoalHours: 2,
      size: 8,
    })
    expect(result.state.forests.map((forest) => forest.id)).toContain(F2)
    expect(result.entityMeta.forests[F1]).toEqual({
      name: 200,
      description: 300,
      endsOn: 500,
      goalHours: 600,
      weeklyGoalHours: 400,
    })
    // Lo que no viaja queda de este dispositivo.
    expect(result.state.display.themeMode).toBe('night')
    expect(result.state.streakIntroShownOn).toBe('2026-12-16')
    expect(result.conflicts).toEqual([])
  })

  it('sin marcas de tiempo prefiere lo local salvo que solo un lado tenga el cambio', () => {
    const local = makeState({
      forests: [makeForest(F1, { name: 'Local', goalHours: 10 })],
    })
    const remote = makeState({
      forests: [makeForest(F1, { name: 'Nube', goalHours: 20 })],
      settings: { ...DEFAULT_POMODORO_SETTINGS, focusMin: 45 },
    })
    const result = mergeStates({
      local,
      remote,
      localMeta: normalizeMeta({ forests: { [F1]: { name: 50 } } }),
      remoteMeta: normalizeMeta({ forests: { [F1]: { goalHours: 60 } } }),
      now: NOW,
    })
    const merged = result.state.forests[0]
    expect(merged.name).toBe('Local')
    // El campo sin marca local toma el valor remoto (no se pisa con el local).
    expect(merged.goalHours).toBe(20)
    expect(result.state.settings.focusMin).toBe(25)
  })

  it('borrar un bosque deja lápida, gana al otro lado y avisa los huérfanos', () => {
    const deletedAt = NOW - 60_000
    const remote = makeState({
      forests: [makeForest(F1), makeForest(F_DEL, { name: 'Bosque borrado' })],
      trees: [
        makeTree('tree-1', { forestId: F1, cell: { col: 1, row: 1 } }),
        makeTree('tree-2', { forestId: F_DEL, cell: { col: 2, row: 2 } }),
      ],
      sessions: [
        makeRecord('session-1', { forestId: F1 }),
        makeRecord('session-2', { forestId: F_DEL }),
      ],
      plans: [makePlan('plan-1', { forestId: F_DEL })],
      activeForestId: F_DEL,
    })
    const local = makeState({ forests: [makeForest(F1)] })
    const tombstones: Tombstones = { forests: { [F_DEL]: deletedAt } }

    const result = mergeStates({
      local,
      remote,
      localTombstones: tombstones,
      now: NOW,
    })

    expect(result.state.forests.map((forest) => forest.id)).not.toContain(F_DEL)
    expect(result.state.trees.map((tree) => tree.id)).toEqual(['tree-1'])
    expect(result.state.sessions.map((session) => session.id)).toEqual(['session-1'])
    expect(result.state.plans).toEqual([])
    expect(result.state.activeForestId).toBe(F1)
    expect(result.tombstones.forests[F_DEL]).toBe(deletedAt)
    const kinds = result.conflicts.map((conflict) => conflict.kind)
    expect(kinds).toContain('forest-deleted')
    expect(kinds).toContain('orphan')
    const deletedNotice = result.conflicts.find((conflict) => conflict.kind === 'forest-deleted')
    expect(deletedNotice?.message).toContain('Bosque borrado')
    expect(deletedNotice?.message).toContain('se borró')

    // También al revés: el dispositivo que borró no resucita el bosque.
    const reversed = mergeStates({
      local: remote,
      remote: local,
      remoteTombstones: tombstones,
      now: NOW,
    })
    expect(reversed.state.forests.map((forest) => forest.id)).toEqual([F1])
    expect(reversed.state.trees.map((tree) => tree.id)).toEqual(['tree-1'])
    expect(reversed.conflicts.some((conflict) => conflict.kind === 'forest-deleted')).toBe(true)
  })

  it('conserva las lápidas 90 días y después las purga', () => {
    const boundary = NOW - TOMBSTONE_RETENTION_MS
    const expired = NOW - TOMBSTONE_RETENTION_MS - 1
    expect(purgeExpiredTombstones({ forests: { a: boundary, b: expired } }, NOW)).toEqual({
      forests: { a: boundary },
    })

    const local = makeState({ forests: [makeForest(F1)] })
    const remote = makeState({
      forests: [makeForest(F1), makeForest(F_DEL, { name: 'Viejo' })],
    })
    const result = mergeStates({
      local,
      remote,
      localTombstones: { forests: { [F_DEL]: expired } },
      now: NOW,
    })
    // La lápida vencida ya no se conserva.
    expect(result.tombstones.forests[F_DEL]).toBeUndefined()
    expect(mergeStates({ local, remote, now: NOW }).tombstones).toEqual({ forests: {} })
  })
})

describe('fusión de árboles', () => {
  it('une árboles distintos y un adulto o marchito gana sobre uno en crecimiento', () => {
    const adult = makeTree('tree-adult', {
      cell: { col: 1, row: 1 },
      state: 'mature',
      stage: 4,
      accumulatedFocusMin: 25,
    })
    const growing = makeTree('tree-adult', {
      cell: { col: 1, row: 1 },
      state: 'growing',
      stage: 2,
      accumulatedFocusMin: 10,
    })
    const local = makeState({
      trees: [adult, makeTree('tree-local', { cell: { col: 2, row: 2 } })],
    })
    const remote = makeState({
      trees: [
        growing,
        makeTree('tree-remote', {
          id: 'tree-remote',
          cell: { col: 3, row: 3 },
        }),
      ],
    })

    const result = mergeStates({ local, remote, now: NOW })
    expect(result.state.trees.map((tree) => tree.id).sort()).toEqual([
      'tree-adult',
      'tree-local',
      'tree-remote',
    ])
    expect(result.state.trees.find((tree) => tree.id === 'tree-adult')).toMatchObject({
      state: 'mature',
      stage: 4,
      accumulatedFocusMin: 25,
    })

    // Marchito contra crecimiento: gana el marchito.
    const withered = makeTree('tree-marchito', {
      state: 'withered',
      stage: 3,
      accumulatedFocusMin: 20,
      cell: { col: 4, row: 4 },
    })
    const witheredGrowing = makeTree('tree-marchito', {
      state: 'growing',
      stage: 1,
      accumulatedFocusMin: 5,
      cell: { col: 4, row: 4 },
    })
    const mergedWithered = mergeStates({
      local: makeState({ trees: [witheredGrowing] }),
      remote: makeState({ trees: [withered] }),
      now: NOW,
    })
    expect(mergedWithered.state.trees[0].state).toBe('withered')
    expect(mergedWithered.state.trees[0].stage).toBe(3)
  })

  it('entre dos growing gana más minutos acumulados y, a igualdad, mayor etapa', () => {
    const local = makeState({
      trees: [
        makeTree('tree-min', {
          cell: { col: 1, row: 1 },
          accumulatedFocusMin: 10,
          stage: 2,
        }),
        makeTree('tree-stage', {
          cell: { col: 2, row: 2 },
          accumulatedFocusMin: 15,
          stage: 2,
        }),
      ],
    })
    const remote = makeState({
      trees: [
        makeTree('tree-min', {
          cell: { col: 1, row: 1 },
          accumulatedFocusMin: 20,
          stage: 1,
        }),
        makeTree('tree-stage', {
          cell: { col: 2, row: 2 },
          accumulatedFocusMin: 15,
          stage: 3,
        }),
      ],
    })
    const result = mergeStates({ local, remote, now: NOW })
    expect(result.state.trees.find((tree) => tree.id === 'tree-min')).toMatchObject({
      accumulatedFocusMin: 20,
      stage: 1,
    })
    expect(result.state.trees.find((tree) => tree.id === 'tree-stage')).toMatchObject({
      accumulatedFocusMin: 15,
      stage: 3,
    })
  })

  it('deja un solo árbol cuando dos ocupan la misma celda, avisa y reasigna referencias', () => {
    const localTree = makeTree('tree-perdedor', {
      cell: { col: 2, row: 2 },
      sessionId: 'session-dup',
      state: 'growing',
      stage: 1,
      accumulatedFocusMin: 5,
    })
    const remoteTree = makeTree('tree-ganador', {
      cell: { col: 2, row: 2 },
      sessionId: 'session-dup',
      state: 'mature',
      stage: 4,
      accumulatedFocusMin: 25,
    })
    const local = makeState({
      trees: [localTree],
      sessions: [
        makeRecord('session-dup', {
          treeId: 'tree-perdedor',
          credits: [{ treeId: 'tree-perdedor', minutes: 5 }],
        }),
      ],
      plans: [
        makePlan('plan-dup', {
          planting: [{ species: 'pino', cell: { col: 2, row: 2 }, treeId: 'tree-perdedor' }],
        }),
      ],
    })
    const remote = makeState({
      trees: [remoteTree],
      sessions: [],
      plans: [
        makePlan('plan-dup', {
          planting: [{ species: 'pino', cell: { col: 2, row: 2 }, treeId: 'tree-ganador' }],
        }),
      ],
    })

    const result = mergeStates({ local, remote, now: NOW })
    expect(result.state.trees.map((tree) => tree.id)).toEqual(['tree-ganador'])
    expect(result.state.sessions[0].treeId).toBe('tree-ganador')
    expect(result.state.sessions[0].credits).toEqual([{ treeId: 'tree-ganador', minutes: 5 }])
    expect(result.state.plans[0].planting[0].treeId).toBe('tree-ganador')
    expect(result.conflicts).toHaveLength(1)
    expect(result.conflicts[0]).toMatchObject({
      kind: 'duplicate-tree-cell',
      entity: 'tree',
      id: 'tree-ganador',
      field: 'cell',
    })
    expect(result.conflicts[0].message).toContain('misma celda')
  })

  it('desempata la misma celda de forma determinista en ambos sentidos', () => {
    const a = makeTree('tree-a', { cell: { col: 3, row: 3 } })
    const b = makeTree('tree-b', { cell: { col: 3, row: 3 } })
    const local = makeState({ trees: [a], sessions: [], plans: [] })
    const remote = makeState({ trees: [b], sessions: [], plans: [] })
    const ab = mergeStates({ local, remote, now: NOW })
    const ba = mergeStates({ local: remote, remote: local, now: NOW })
    expect(ab.state.trees).toHaveLength(1)
    expect(ba.state.trees).toHaveLength(1)
    expect(ab.state.trees[0].id).toBe(ba.state.trees[0].id)
    expect(ab.conflicts.some((conflict) => conflict.kind === 'duplicate-tree-cell')).toBe(true)
  })
})

describe('fusión de sesiones y planes', () => {
  it('resuelve título, descripción y objetivos de sesiones por marca de tiempo', () => {
    const local = makeState({
      sessions: [
        makeRecord('session-1', {
          title: 'Título local',
          description: 'Desc local',
          tasks: [makeTask('t-local', 'Local')],
        }),
      ],
    })
    const remote = makeState({
      sessions: [
        makeRecord('session-1', {
          title: 'Título nube',
          description: 'Desc nube',
          tasks: [makeTask('t-remoto', 'Nube')],
        }),
        makeRecord('session-2', { startedAt: 5000, title: 'Solo nube' }),
      ],
    })

    const result = mergeStates({
      local,
      remote,
      localMeta: normalizeMeta({
        sessions: {
          'session-1': { title: 300, description: 250, tasks: 100 },
        },
      }),
      remoteMeta: normalizeMeta({
        sessions: {
          'session-1': { title: 200, description: 350, tasks: 400 },
        },
      }),
      now: NOW,
    })

    const merged = result.state.sessions.find((session) => session.id === 'session-1')
    expect(merged?.title).toBe('Título local')
    expect(merged?.description).toBe('Desc nube')
    expect(merged?.tasks).toEqual([makeTask('t-remoto', 'Nube')])
    expect(result.state.sessions.map((session) => session.id)).toEqual(['session-1', 'session-2'])
    expect(result.conflicts).toEqual([])
  })

  it('con dos ediciones en el mismo milisegundo elige igual en ambos sentidos y avisa', () => {
    const local = makeState({
      sessions: [makeRecord('session-1', { title: 'Título A' })],
    })
    const remote = makeState({
      sessions: [makeRecord('session-1', { title: 'Título B' })],
    })
    const meta = { sessions: { 'session-1': { title: 500 } } }
    const ab = mergeStates({
      local,
      remote,
      localMeta: normalizeMeta(meta),
      remoteMeta: normalizeMeta(meta),
      now: NOW,
    })
    const ba = mergeStates({
      local: remote,
      remote: local,
      localMeta: normalizeMeta(meta),
      remoteMeta: normalizeMeta(meta),
      now: NOW,
    })

    expect(ab.state.sessions[0].title).toBe(ba.state.sessions[0].title)
    expect(ab.state.sessions[0].title).toBe('Título B')
    expect(ab.conflicts).toHaveLength(1)
    expect(ab.conflicts[0]).toMatchObject({
      kind: 'same-timestamp',
      entity: 'session',
      id: 'session-1',
      field: 'title',
    })
    expect(ab.conflicts[0].message).toContain('Dos ediciones simultáneas del título')
    expect(ab.conflicts[0].message).toContain('Título B')
    expect(formatMergeNotice(ab.conflicts)).toContain('Título B')
  })

  it('al empatar objetivos muestra la versión ganadora en el aviso', () => {
    const local = makeState({
      sessions: [makeRecord('session-1', { tasks: [makeTask('t1', 'Hacer A')] })],
    })
    const remote = makeState({
      sessions: [makeRecord('session-1', { tasks: [makeTask('t1', 'Hacer B')] })],
    })
    const meta = { sessions: { 'session-1': { tasks: 500 } } }
    const result = mergeStates({
      local,
      remote,
      localMeta: normalizeMeta(meta),
      remoteMeta: normalizeMeta(meta),
      now: NOW,
    })
    expect(result.state.sessions[0].tasks).toEqual([makeTask('t1', 'Hacer B')])
    expect(result.conflicts).toHaveLength(1)
    expect(result.conflicts[0]).toMatchObject({
      kind: 'same-timestamp',
      entity: 'session',
      field: 'tasks',
    })
    expect(result.conflicts[0].message).toContain('«Hacer B»')
  })

  it('fusiona planes con contadores al máximo, finishedAt primero no nulo y planting por celda', () => {
    const local = makeState({
      trees: [],
      plans: [
        makePlan('plan-1', {
          title: 'Título local',
          description: 'Desc local',
          tasks: [makeTask('t1')],
          completedPomodoros: 1,
          focusElapsedMin: 50,
          finishedAt: 3000,
          planting: [
            { species: 'pino', cell: { col: 0, row: 0 }, treeId: null },
            { species: 'pino', cell: { col: 1, row: 1 }, treeId: 'tree-1' },
          ],
        }),
      ],
    })
    const remote = makeState({
      trees: [],
      plans: [
        makePlan('plan-1', {
          title: 'Título nube',
          description: 'Desc nube',
          tasks: [makeTask('t1', 'Nube')],
          completedPomodoros: 3,
          focusElapsedMin: 25,
          finishedAt: 5000,
          planting: [
            { species: 'pino', cell: { col: 0, row: 0 }, treeId: 'tree-2' },
            { species: 'pino', cell: { col: 2, row: 2 }, treeId: null },
          ],
        }),
        makePlan('plan-2', { finishedAt: null }),
      ],
    })

    const result = mergeStates({
      local,
      remote,
      localMeta: normalizeMeta({
        plans: { 'plan-1': { title: 300, description: 250, tasks: 100 } },
      }),
      remoteMeta: normalizeMeta({
        plans: { 'plan-1': { title: 200, description: 350, tasks: 300 } },
      }),
      now: NOW,
    })
    const merged = result.state.plans.find((plan) => plan.id === 'plan-1')
    expect(merged?.completedPomodoros).toBe(3)
    expect(merged?.focusElapsedMin).toBe(50)
    expect(merged?.finishedAt).toBe(3000)
    expect(merged?.title).toBe('Título local')
    expect(merged?.description).toBe('Desc nube')
    expect(merged?.tasks).toEqual([makeTask('t1', 'Nube')])
    expect(merged?.planting).toEqual([
      { species: 'pino', cell: { col: 0, row: 0 }, treeId: 'tree-2' },
      { species: 'pino', cell: { col: 1, row: 1 }, treeId: 'tree-1' },
      { species: 'pino', cell: { col: 2, row: 2 }, treeId: null },
    ])
    expect(result.state.plans.map((plan) => plan.id)).toEqual(['plan-1', 'plan-2'])
    expect(result.conflicts).toEqual([])
  })

  it('toma finishedAt aunque solo un lado lo tenga y prefiere non-null en planting', () => {
    const local = makeState({
      plans: [
        makePlan('plan-1', {
          finishedAt: null,
          planting: [{ species: 'pino', cell: { col: 0, row: 0 }, treeId: null }],
        }),
      ],
    })
    const remote = makeState({
      plans: [
        makePlan('plan-1', {
          finishedAt: 4000,
          planting: [{ species: 'pino', cell: { col: 0, row: 0 }, treeId: 'tree-remoto' }],
        }),
      ],
    })
    const result = mergeStates({ local, remote, now: NOW })
    expect(result.state.plans[0].finishedAt).toBe(4000)
    expect(result.state.plans[0].planting[0].treeId).toBe('tree-remoto')
    const reversed = mergeStates({ local: remote, remote: local, now: NOW })
    expect(reversed.state.plans[0].finishedAt).toBe(4000)
    expect(reversed.state.plans[0].planting[0].treeId).toBe('tree-remoto')
  })

  it('avisa textos de plan con el mismo milisegundo y descarta sesiones y planes huérfanos', () => {
    const local = makeState({
      plans: [
        makePlan('plan-1', { title: 'Plan A' }),
        makePlan('plan-huerfano', { forestId: 'forest-fantasma' }),
      ],
    })
    const remote = makeState({
      plans: [makePlan('plan-1', { title: 'Plan B' })],
    })
    const meta = { plans: { 'plan-1': { title: 700 } } }
    const result = mergeStates({
      local,
      remote,
      localMeta: normalizeMeta(meta),
      remoteMeta: normalizeMeta(meta),
      now: NOW,
    })
    expect(result.state.plans.map((plan) => plan.id)).toEqual(['plan-1'])
    expect(result.state.plans[0].title).toBe('Plan B')
    expect(result.conflicts.some((conflict) => conflict.kind === 'same-timestamp')).toBe(true)
    expect(result.conflicts.some((conflict) => conflict.kind === 'orphan')).toBe(true)
  })
})

describe('active, ajustes y metadatos', () => {
  it('no fusiona active: lo decide el llamador y si no se conserva el local', () => {
    const localActive = makeActive('active-local')
    const remoteActive = makeActive('active-remote')
    const local = makeState({ active: localActive })
    const remote = makeState({ active: remoteActive })

    const preferredLocal = mergeStates({ local, remote, now: NOW })
    expect(preferredLocal.state.active).toEqual(localActive)

    const preferredRemote = mergeStates({
      local: makeState({ active: null }),
      remote,
      now: NOW,
    })
    expect(preferredRemote.state.active).toEqual(remoteActive)

    const callerChoice = mergeStates({
      local,
      remote,
      now: NOW,
      singleActive: remoteActive,
    })
    expect(callerChoice.state.active).toEqual(remoteActive)

    const callerNone = mergeStates({ local, remote, now: NOW, singleActive: null })
    expect(callerNone.state.active).toBeNull()
  })

  it('resuelve los ajustes por campo con marca de tiempo y avisa si empatan', () => {
    const local = makeState({
      settings: { ...DEFAULT_POMODORO_SETTINGS, focusMin: 50, breakMin: 10, alarmVolume: 0.3 },
    })
    const remote = makeState({
      settings: { ...DEFAULT_POMODORO_SETTINGS, focusMin: 40, breakMin: 15, alarmVolume: 0.7 },
    })
    const result = mergeStates({
      local,
      remote,
      localMeta: normalizeMeta({ settings: { focusMin: 300, breakMin: 100 } }),
      remoteMeta: normalizeMeta({ settings: { focusMin: 200, breakMin: 400 } }),
      now: NOW,
    })
    expect(result.state.settings.focusMin).toBe(50)
    expect(result.state.settings.breakMin).toBe(15)
    expect(result.state.settings.alarmVolume).toBe(0.3)
    expect(result.conflicts).toEqual([])

    const tieMeta = normalizeMeta({ settings: { focusMin: 500 } })
    const ab = mergeStates({
      local,
      remote,
      localMeta: tieMeta,
      remoteMeta: tieMeta,
      now: NOW,
    })
    const ba = mergeStates({
      local: remote,
      remote: local,
      localMeta: tieMeta,
      remoteMeta: tieMeta,
      now: NOW,
    })
    expect(ab.state.settings.focusMin).toBe(ba.state.settings.focusMin)
    expect(ab.state.settings.focusMin).toBe(50)
    expect(ab.conflicts).toHaveLength(1)
    expect(ab.conflicts[0]).toMatchObject({
      kind: 'same-timestamp',
      entity: 'settings',
      field: 'focusMin',
    })
    expect(ab.conflicts[0].message).toContain('Dos cambios simultáneos en el ajuste enfoque')
  })

  it('elegir el bosque y plan activos: prefiere lo local válido y cae al remoto', () => {
    const local = makeState({
      trees: [],
      plans: [makePlan('plan-1')],
      activeForestId: F1,
      activePlanId: 'plan-1',
    })
    const remote = makeState({
      trees: [],
      plans: [makePlan('plan-1'), makePlan('plan-remoto', { createdAt: 2000 })],
      activeForestId: F2,
      activePlanId: 'plan-remoto',
    })
    const result = mergeStates({ local, remote, now: NOW })
    // F2 no existe en ninguno de los dos estados, así que cae al que sí existe.
    expect(result.state.activeForestId).toBe(F1)
    expect(result.state.activePlanId).toBe('plan-1')

    // Si el plan local ya no existe, cae al remoto válido.
    const invalidLocal = mergeStates({
      local: { ...local, activePlanId: 'plan-fantasma' },
      remote,
      now: NOW,
    })
    expect(invalidLocal.state.activePlanId).toBe('plan-remoto')
  })

  it('normaliza metadatos inválidos, poda entidades inexistentes y une lápidas', () => {
    expect(normalizeEntityMeta(null)).toEqual(emptyEntityMeta())
    expect(
      normalizeEntityMeta({
        forests: {
          [F1]: { name: 100, size: 200, archivedAt: 'mal' },
          roto: 'no',
        },
        sessions: { s1: { title: 50 } },
        plans: { p1: { tasks: 70 } },
        settings: { focusMin: 30, alarmVolume: 'x' },
      }),
    ).toEqual({
      forests: { [F1]: { name: 100 } },
      sessions: { s1: { title: 50 } },
      plans: { p1: { tasks: 70 } },
      settings: { focusMin: 30 },
    })
    expect(normalizeTombstones({ forests: { [F_DEL]: 100, malo: 'x' } })).toEqual({
      forests: { [F_DEL]: 100 },
    })
    expect(normalizeTombstones('mal')).toEqual(emptyTombstones())

    const merged = mergeSyncMetadata(
      normalizeMeta({ forests: { [F1]: { name: 100 } } }),
      { forests: { [F_DEL]: NOW - 1000 } },
      normalizeMeta({ forests: { [F1]: { name: 300 } } }),
      { forests: { [F_DEL]: NOW, vieja: NOW - TOMBSTONE_RETENTION_MS - 5 } },
      NOW,
    )
    expect(merged.entityMeta.forests[F1]).toEqual({ name: 300 })
    expect(merged.tombstones).toEqual({ forests: { [F_DEL]: NOW } })

    const state = makeState({
      forests: [makeForest(F1)],
      sessions: [makeRecord('session-1')],
      plans: [makePlan('plan-1')],
    })
    const result = mergeStates({
      local: state,
      remote: makeState({ forests: [makeForest(F1)] }),
      localMeta: normalizeMeta({
        forests: { [F1]: { name: 100 }, [F_DEL]: { name: 200 } },
        sessions: { 'session-1': { title: 100 }, fantasma: { title: 200 } },
        plans: { 'plan-1': { title: 100 }, fantasma: { title: 200 } },
        settings: { focusMin: 100 },
      }),
      now: NOW,
    })
    expect(result.entityMeta.forests).toEqual({ [F1]: { name: 100 } })
    expect(result.entityMeta.sessions).toEqual({ 'session-1': { title: 100 } })
    expect(result.entityMeta.plans).toEqual({ 'plan-1': { title: 100 } })
    expect(result.entityMeta.settings).toEqual({ focusMin: 100 })
  })

  it('formatea avisos cortos con el máximo de tres conflictos', () => {
    expect(formatMergeNotice([])).toBeNull()
    const conflicts = Array.from({ length: 5 }, (_, index) => ({
      kind: 'same-timestamp' as const,
      entity: 'session' as const,
      id: `s-${index}`,
      message: `Conflicto ${index + 1}.`,
    }))
    expect(formatMergeNotice(conflicts)).toBe('Conflicto 1. Conflicto 2. Conflicto 3. (y 2 más)')
  })

  it('converge al mismo estado sin importar qué dispositivo sea local o remoto', () => {
    const treeMature = makeTree('tree-maduro', {
      cell: { col: 1, row: 1 },
      state: 'mature',
      stage: 4,
      accumulatedFocusMin: 25,
    })
    const treeGrowing = makeTree('tree-maduro', {
      cell: { col: 1, row: 1 },
      state: 'growing',
      stage: 2,
      accumulatedFocusMin: 10,
    })
    const local = makeState({
      forests: [makeForest(F1, { name: 'Bosque A', goalHours: 10 })],
      trees: [
        treeMature,
        makeTree('tree-dup-a', { cell: { col: 2, row: 2 } }),
        makeTree('tree-local', { cell: { col: 3, row: 3 } }),
      ],
      sessions: [makeRecord('session-1', { title: 'Sesión A' })],
      plans: [
        makePlan('plan-1', {
          title: 'Plan A',
          completedPomodoros: 1,
          planting: [{ species: 'pino', cell: { col: 4, row: 4 }, treeId: null }],
        }),
      ],
      settings: { ...DEFAULT_POMODORO_SETTINGS, focusMin: 50, breakMin: 10 },
      activeForestId: F1,
      activePlanId: 'plan-1',
    })
    const remote = makeState({
      forests: [makeForest(F1, { name: 'Bosque B', goalHours: 20 })],
      trees: [
        treeGrowing,
        makeTree('tree-dup-b', { cell: { col: 2, row: 2 } }),
        makeTree('tree-remote', { cell: { col: 5, row: 5 } }),
      ],
      sessions: [makeRecord('session-1', { title: 'Sesión B' })],
      plans: [
        makePlan('plan-1', {
          title: 'Plan B',
          completedPomodoros: 2,
          planting: [{ species: 'pino', cell: { col: 4, row: 4 }, treeId: 'tree-remote' }],
        }),
      ],
      settings: { ...DEFAULT_POMODORO_SETTINGS, focusMin: 40, breakMin: 15 },
      activeForestId: F1,
      activePlanId: 'plan-1',
    })
    const localMeta = normalizeMeta({
      forests: { [F1]: { name: 500, goalHours: 300 } },
      sessions: { 'session-1': { title: 500 } },
      plans: { 'plan-1': { title: 500 } },
      settings: { focusMin: 500, breakMin: 100 },
    })
    const remoteMeta = normalizeMeta({
      forests: { [F1]: { name: 500, goalHours: 200 } },
      sessions: { 'session-1': { title: 500 } },
      plans: { 'plan-1': { title: 500 } },
      settings: { focusMin: 500, breakMin: 400 },
    })
    const ab = mergeStates({
      local,
      remote,
      localMeta,
      remoteMeta,
      now: NOW,
      singleActive: null,
    })
    const ba = mergeStates({
      local: remote,
      remote: local,
      localMeta: remoteMeta,
      remoteMeta: localMeta,
      now: NOW,
      singleActive: null,
    })
    expect(ab.state).toEqual(ba.state)
    expect(ab.entityMeta).toEqual(ba.entityMeta)
    expect(ab.tombstones).toEqual(ba.tombstones)
    expect(ab.state.trees.map((tree) => tree.id)).toContain('tree-local')
    expect(ab.state.trees.map((tree) => tree.id)).toContain('tree-remote')
    expect(ab.state.plans[0].completedPomodoros).toBe(2)
  })
})

class MemoryStorage implements Storage {
  private data = new Map<string, string>()

  get length(): number {
    return this.data.size
  }

  clear(): void {
    this.data.clear()
  }

  getItem(key: string): string | null {
    return this.data.get(key) ?? null
  }

  key(index: number): string | null {
    return [...this.data.keys()][index] ?? null
  }

  removeItem(key: string): void {
    this.data.delete(key)
  }

  setItem(key: string, value: string): void {
    this.data.set(key, value)
  }
}

function storeWith(state: PersistedV10): void {
  useStore.setState({
    ...state,
    pendingBreak: false,
    pendingOpenContinue: false,
    notice: null,
  })
}

describe('marcas de tiempo del store local', () => {
  let storage: MemoryStorage
  let nowSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    storage = new MemoryStorage()
    vi.stubGlobal('localStorage', storage)
    nowSpy = vi.spyOn(Date, 'now').mockReturnValue(5000)
    storeWith(makeState())
  })

  afterEach(() => {
    nowSpy.mockRestore()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('registra creación, edición, archivo y borrado de bosques con su lápida', () => {
    const id = useStore.getState().createForest(
      {
        name: 'Nuevo bosque',
        description: 'Desc',
        size: 4,
        endsOn: null,
        goalHours: 5,
        weeklyGoalHours: 1,
      },
      1000,
    )
    expect(id).not.toBeNull()
    const expectedFields = {
      name: 1000,
      description: 1000,
      endsOn: 1000,
      goalHours: 1000,
      weeklyGoalHours: 1000,
      archivedAt: 1000,
    }
    expect(readLocalSyncMeta(storage).entityMeta.forests[id ?? '']).toEqual(expectedFields)

    nowSpy.mockReturnValue(2000)
    useStore.getState().updateForest(id ?? '', {
      name: 'Editado',
      description: 'Otra',
      size: 4,
      endsOn: '2027-01-01',
      goalHours: 8,
      weeklyGoalHours: 2,
    })
    expect(readLocalSyncMeta(storage).entityMeta.forests[id ?? '']).toEqual({
      name: 2000,
      description: 2000,
      endsOn: 2000,
      goalHours: 2000,
      weeklyGoalHours: 2000,
      archivedAt: 1000,
    })

    useStore.getState().archiveForest(id ?? '', 3000)
    expect(readLocalSyncMeta(storage).entityMeta.forests[id ?? ''].archivedAt).toBe(3000)

    nowSpy.mockReturnValue(4000)
    useStore.getState().unarchiveForest(id ?? '')
    expect(readLocalSyncMeta(storage).entityMeta.forests[id ?? ''].archivedAt).toBe(4000)

    // Entidades del bosque que se borra: la lápida gana y se limpia su metadata.
    const plan = makePlan('plan-borrar', { forestId: id ?? '' })
    const session = makeRecord('session-borrar', { forestId: id ?? '' })
    useStore.setState({ plans: [plan], sessions: [session] })
    recordPlanCreated(plan.id, 4500, storage)
    recordSessionCreated(session.id, 4500, storage)
    nowSpy.mockReturnValue(5000)
    useStore.getState().deleteForest(id ?? '')
    const sync = readLocalSyncMeta(storage)
    expect(sync.tombstones.forests[id ?? '']).toBe(5000)
    expect(sync.entityMeta.forests[id ?? '']).toBeUndefined()
    expect(sync.entityMeta.plans[plan.id]).toBeUndefined()
    expect(sync.entityMeta.sessions[session.id]).toBeUndefined()
    expect(useStore.getState().forests.some((forest) => forest.id === id)).toBe(false)
  })

  it('al editar un bosque solo marca los campos que cambiaron', () => {
    const id = useStore.getState().createForest(
      {
        name: 'Bosque',
        description: null,
        size: 4,
        endsOn: null,
        goalHours: 5,
        weeklyGoalHours: null,
      },
      1000,
    )
    nowSpy.mockReturnValue(2000)
    useStore.getState().updateForest(id ?? '', {
      name: 'Bosque renombrado',
      description: null,
      size: 4,
      endsOn: null,
      goalHours: 5,
      weeklyGoalHours: null,
    })
    expect(readLocalSyncMeta(storage).entityMeta.forests[id ?? '']).toEqual({
      name: 2000,
      description: 1000,
      endsOn: 1000,
      goalHours: 1000,
      weeklyGoalHours: 1000,
      archivedAt: 1000,
    })
  })

  it('registra ajustes por campo, textos de planes y objetivos de planes y sesiones', () => {
    useStore.getState().updateSettings({ focusMin: 45, alarmTone: 'chime' })
    const meta = readLocalSyncMeta(storage).entityMeta
    expect(meta.settings).toEqual({ focusMin: 5000, alarmTone: 5000 })
    expect(meta.settings.breakMin).toBeUndefined()

    const plan = makePlan('plan-1', {
      tasks: [makeTask('task-plan')],
    })
    const session = makeRecord('session-1', {
      tasks: [makeTask('task-session')],
    })
    storeWith(makeState({ plans: [plan], sessions: [session] }))

    nowSpy.mockReturnValue(6000)
    useStore.getState().renamePlanTitle(plan.id, 'Título nuevo')
    expect(readLocalSyncMeta(storage).entityMeta.plans[plan.id].title).toBe(6000)

    nowSpy.mockReturnValue(7000)
    useStore.getState().cycleTaskStatus(plan.id, 'task-plan')
    expect(readLocalSyncMeta(storage).entityMeta.plans[plan.id].tasks).toBe(7000)

    nowSpy.mockReturnValue(8000)
    useStore.getState().cycleTaskStatus(session.id, 'task-session')
    expect(readLocalSyncMeta(storage).entityMeta.sessions[session.id].tasks).toBe(8000)

    // Un cambio de tema no genera metadata de fusión.
    useStore.getState().updateDisplay({ themeMode: 'night' })
    expect(readLocalSyncMeta(storage).entityMeta).toEqual({
      ...emptyEntityMeta(),
      plans: { [plan.id]: { title: 6000, tasks: 7000 } },
      sessions: { [session.id]: { tasks: 8000 } },
      settings: { focusMin: 5000, alarmTone: 5000 },
    })
  })

  it('cuando se cierra un enfoque vencido registra la sesión nueva', () => {
    const base = emptyState()
    const active: ActiveSession = {
      id: 'focus-store-1',
      kind: 'focus',
      forestId: DEFAULT_FOREST_ID,
      startedAt: NOW - 30 * 60_000,
      endsAt: NOW - 5 * 60_000,
      durationMin: 25,
      pausedAt: null,
      pausedMs: 0,
      cell: { col: 0, row: 0 },
      planId: null,
      mode: 'breaks',
      treeId: null,
      title: 'Enfoque vencido',
      description: null,
      tasks: [],
    }
    storeWith({ ...base, active })
    useStore.getState().reconcile(NOW)
    expect(useStore.getState().sessions[0].id).toBe('focus-store-1')
    expect(readLocalSyncMeta(storage).entityMeta.sessions['focus-store-1']).toEqual({
      title: active.endsAt,
      description: active.endsAt,
      tasks: active.endsAt,
    })
  })

  it('el cambio de nombre en el store se resuelve contra otro dispositivo por timestamp', () => {
    const id = F1
    storeWith(makeState({ forests: [makeForest(id, { name: 'Inicial' })] }))
    nowSpy.mockReturnValue(1000)
    useStore.getState().updateForest(id, {
      name: 'Primero',
      description: null,
      size: 8,
      endsOn: null,
      goalHours: null,
      weeklyGoalHours: null,
    })
    const stateA = makeState({ forests: useStore.getState().forests })
    const metaA = readLocalSyncMeta(storage)

    const storageB = new MemoryStorage()
    vi.stubGlobal('localStorage', storageB)
    storeWith(makeState({ forests: [makeForest(id, { name: 'Inicial' })] }))
    nowSpy.mockReturnValue(2000)
    useStore.getState().updateForest(id, {
      name: 'Segundo',
      description: null,
      size: 8,
      endsOn: null,
      goalHours: null,
      weeklyGoalHours: null,
    })
    const stateB = makeState({ forests: useStore.getState().forests })
    const metaB = readLocalSyncMeta(storageB)

    const ab = mergeStates({
      local: stateA,
      remote: stateB,
      localMeta: metaA.entityMeta,
      remoteMeta: metaB.entityMeta,
      localTombstones: metaA.tombstones,
      remoteTombstones: metaB.tombstones,
      now: NOW,
    })
    const ba = mergeStates({
      local: stateB,
      remote: stateA,
      localMeta: metaB.entityMeta,
      remoteMeta: metaA.entityMeta,
      localTombstones: metaB.tombstones,
      remoteTombstones: metaA.tombstones,
      now: NOW,
    })
    expect(ab.state.forests[0].name).toBe('Segundo')
    expect(ba.state.forests[0].name).toBe('Segundo')
    expect(ab.entityMeta.forests[id].name).toBe(2000)
  })

  it('currentLocalSyncData purga lápidas vencidas del sidecar', () => {
    writeLocalSyncMeta(
      {
        entityMeta: emptyEntityMeta(),
        tombstones: {
          forests: { vieja: NOW - TOMBSTONE_RETENTION_MS - 1, nueva: NOW - 1000 },
        },
      },
      storage,
    )
    const current = currentLocalSyncData(NOW, storage)
    expect(current.tombstones).toEqual({ forests: { nueva: NOW - 1000 } })
    expect(readLocalSyncMeta(storage).tombstones).toEqual({ forests: { nueva: NOW - 1000 } })
    expect(emptyLocalSyncData()).toEqual({
      entityMeta: emptyEntityMeta(),
      tombstones: emptyTombstones(),
    })
  })
})

describe('nube: metadata de fusión en lectura, oferta y subida', () => {
  let storage: MemoryStorage

  beforeEach(() => {
    storage = new MemoryStorage()
    vi.stubGlobal('localStorage', storage)
    vi.mocked(getSupabase).mockReset()
    vi.mocked(getSupabase).mockReturnValue(null)
    resetCloudRead()
    useStore.setState({
      ...emptyState(),
      pendingBreak: false,
      pendingOpenContinue: false,
      notice: null,
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  function localWithForestAndTree(): PersistedV10 {
    const base = emptyState()
    return {
      ...base,
      forests: [{ ...base.forests[0], name: 'Bosque local' }],
      trees: [
        {
          ...makeTree('tree-1', { forestId: DEFAULT_FOREST_ID, cell: { col: 1, row: 1 } }),
        },
      ],
    }
  }

  it('al adoptar la nube guarda entity_meta y tombstones en yuyito.sync', () => {
    const base = emptyState()
    const remote: PersistedV10 = {
      ...base,
      forests: [{ ...base.forests[0], name: 'Bosque nube' }],
    }
    const entityMeta: EntityMeta = normalizeMeta({
      forests: { [DEFAULT_FOREST_ID]: { name: 1234 } },
      settings: { focusMin: 4321 },
    })
    const tombstones: Tombstones = { forests: { borrado: 999 } }

    handleRemoteRow(
      {
        state: remote,
        schema_version: PERSIST_VERSION,
        revision: 4,
        entity_meta: entityMeta,
        tombstones,
      },
      NOW,
      USER,
    )

    expect(useStore.getState().forests[0].name).toBe('Bosque nube')
    expect(readLocalSyncMeta(storage)).toEqual({ entityMeta, tombstones })
  })

  it('la oferta lleva la metadata remota y fusionar resuelve por timestamp y avisa empates', async () => {
    const local = localWithForestAndTree()
    storeWith(local)
    const localMeta: EntityMeta = normalizeMeta({
      forests: { [DEFAULT_FOREST_ID]: { name: 500 } },
    })
    writeLocalSyncMeta({ entityMeta: localMeta, tombstones: emptyTombstones() }, storage)

    const remote: PersistedV10 = {
      ...local,
      forests: [{ ...local.forests[0], name: 'Bosque nube' }],
      trees: [
        makeTree('tree-remote', {
          forestId: DEFAULT_FOREST_ID,
          cell: { col: 2, row: 2 },
        }),
      ],
    }
    const remoteMeta: EntityMeta = normalizeMeta({
      forests: { [DEFAULT_FOREST_ID]: { name: 500 } },
    })
    const remoteTombstones: Tombstones = { forests: {} }

    handleRemoteRow(
      {
        state: remote,
        schema_version: PERSIST_VERSION,
        revision: 8,
        entity_meta: remoteMeta,
        tombstones: remoteTombstones,
      },
      NOW,
      USER,
    )
    const offer = useCloudAdopt.getState().offer
    expect(offer?.remoteEntityMeta).toEqual(remoteMeta)
    expect(offer?.remoteTombstones).toEqual(remoteTombstones)

    const rpc = vi.fn(async (fn: string, _args?: Record<string, unknown>) => {
      if (fn === 'save_user_state') {
        return {
          data: { outcome: 'saved', revision: 9, schema_version: PERSIST_VERSION },
          error: null,
        }
      }
      throw new Error(`RPC inesperada: ${fn}`)
    })
    vi.mocked(getSupabase).mockReturnValue({ rpc } as never)

    await useCloudAdopt.getState().choose('merge')

    expect(useStore.getState().forests[0].name).toBe('Bosque nube')
    expect(useStore.getState().notice).toMatchObject({ kind: 'warning' })
    expect(useStore.getState().notice?.text).toContain('Dos ediciones simultáneas')
    expect(useStore.getState().notice?.text).toContain('Bosque nube')
    const call = rpc.mock.calls.find(([fn]) => fn === 'save_user_state')
    expect(call?.[1]?.p_entity_meta).toMatchObject({
      forests: { [DEFAULT_FOREST_ID]: { name: 500 } },
    })
    expect(call?.[1]?.p_tombstones).toEqual({ forests: {} })
    expect(readLocalSyncMeta(storage).entityMeta.forests[DEFAULT_FOREST_ID].name).toBe(500)
  })

  it('sube entity_meta y tombstones y devuelve la metadata del conflicto', async () => {
    const state = localWithForestAndTree()
    const remote = makeState({
      forests: [makeForest(F1, { name: 'Nube' })],
      activeForestId: F1,
    })
    const entityMeta = normalizeMeta({ forests: { [DEFAULT_FOREST_ID]: { name: 900 } } })
    const tombstones: Tombstones = { forests: { borrado: 800 } }
    const rpc = vi.fn(async (fn: string) => {
      if (fn !== 'save_user_state') {
        throw new Error(`RPC inesperada: ${fn}`)
      }
      return {
        data: {
          outcome: 'conflict',
          revision: 9,
          schema_version: PERSIST_VERSION,
          state: remote,
          entity_meta: entityMeta,
          tombstones,
        },
        error: null,
      }
    })
    vi.mocked(getSupabase).mockReturnValue({ rpc } as never)

    const result = await saveStateToCloud(8, state, { entityMeta, tombstones })

    expect(rpc).toHaveBeenCalledWith(
      'save_user_state',
      expect.objectContaining({
        p_expected_revision: 8,
        p_entity_meta: entityMeta,
        p_tombstones: tombstones,
      }),
    )
    expect(result).toMatchObject({
      kind: 'conflict',
      revision: 9,
      entityMeta,
      tombstones,
    })
  })

  it('si el servidor viejo no devuelve metadata la fusión sigue funcionando', async () => {
    const local = localWithForestAndTree()
    storeWith(local)
    const remote: PersistedV10 = {
      ...local,
      forests: [{ ...local.forests[0], name: 'Bosque nube' }],
      trees: [
        makeTree('tree-remote', {
          forestId: DEFAULT_FOREST_ID,
          cell: { col: 2, row: 2 },
        }),
      ],
    }
    let uploaded: PersistedV10 | null = null
    const rpc = vi.fn(async (fn: string, args?: Record<string, unknown>) => {
      if (fn === 'save_user_state') {
        uploaded = args?.p_state as PersistedV10
        return {
          data: { outcome: 'saved', revision: 9, schema_version: PERSIST_VERSION },
          error: null,
        }
      }
      throw new Error(`RPC inesperada: ${fn}`)
    })
    vi.mocked(getSupabase).mockReturnValue({ rpc } as never)

    openCloudAdoption(
      {
        remoteKind: 'data',
        options: [{ value: 'merge', label: 'Fusionar', description: '' }],
        recommended: 'merge',
        remoteState: remote,
        remoteRevision: 8,
        remoteSchemaVersion: PERSIST_VERSION,
        remoteEntityMeta: emptyEntityMeta(),
        remoteTombstones: emptyTombstones(),
        otherAccount: false,
        recovered: false,
      },
      USER,
    )
    await useCloudAdopt.getState().choose('merge')
    expect(uploaded).not.toBeNull()
    const saved = uploaded as unknown as PersistedV10
    expect(saved.forests[0].name).toBe('Bosque local')
    expect(saved.trees.map((tree) => tree.id).sort()).toEqual(['tree-1', 'tree-remote'])
    expect(useStore.getState().forests[0].name).toBe('Bosque local')
    expect(
      useStore
        .getState()
        .trees.map((tree) => tree.id)
        .sort(),
    ).toEqual(['tree-1', 'tree-remote'])
  })
})
