import { beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_FOREST_ID, emptyState, PERSIST_VERSION } from '@/state/persist'
import {
  useCloudRead,
  resetCloudRead,
  interpretRemoteRow,
  isPristineState,
  composeAdoptedState,
  handleRemoteRow,
  adoptRemoteState,
} from '@/state/cloud/read'
import { useStore } from '@/state/store'
import type { ActiveSession, PersistedV10, Tree } from '@/state/types'
import { DEFAULT_DISPLAY_SETTINGS } from '@/state/types'

const NOW = Date.UTC(2026, 11, 17, 12, 0, 0)

const TREE: Tree = {
  id: 'tree-1',
  forestId: DEFAULT_FOREST_ID,
  sessionId: 'session-1',
  cell: { col: 1, row: 2 },
  kind: 'pino',
  stage: 4,
  state: 'mature',
  requiredFocusMin: 25,
  accumulatedFocusMin: 25,
  planId: null,
  createdAt: NOW - 1000,
}

function remoteWith(active: ActiveSession | null): PersistedV10 {
  return {
    ...emptyState(),
    forests: [{ ...emptyState().forests[0], name: 'Bosque de la nube', createdAt: 500 }],
    active,
    settings: { ...emptyState().settings, focusMin: 30 },
  }
}

const EXPIRED_FOCUS: ActiveSession = {
  id: 'focus-1',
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

beforeEach(() => {
  resetCloudRead()
  useStore.setState({
    ...emptyState(),
    display: { ...DEFAULT_DISPLAY_SETTINGS },
    pendingBreak: false,
    pendingOpenContinue: false,
    notice: null,
  })
})

describe('interpretRemoteRow', () => {
  it('trata la fila reservada (schema_version 0) como vacía', () => {
    expect(interpretRemoteRow({ schema_version: 0, state: {} })).toEqual({ kind: 'empty' })
  })

  it('avisa cuando la versión remota es más nueva', () => {
    expect(interpretRemoteRow({ schema_version: PERSIST_VERSION + 1, state: {} })).toEqual({
      kind: 'future',
      version: PERSIST_VERSION + 1,
    })
    expect(
      interpretRemoteRow({
        schema_version: PERSIST_VERSION,
        state: { ...emptyState(), version: PERSIST_VERSION + 2 },
      }),
    ).toEqual({ kind: 'future', version: PERSIST_VERSION + 2 })
  })

  it('no acepta filas sin forma de guardado', () => {
    expect(interpretRemoteRow(null)).toEqual({ kind: 'invalid' })
    expect(interpretRemoteRow({ state: emptyState() })).toEqual({ kind: 'invalid' })
    expect(interpretRemoteRow({ schema_version: 10, state: { foo: 1 } })).toEqual({
      kind: 'invalid',
    })
    expect(interpretRemoteRow({ schema_version: 10, state: {} })).toEqual({ kind: 'invalid' })
  })

  it('acepta un estado válido de la versión actual', () => {
    const state = emptyState()
    expect(interpretRemoteRow({ schema_version: PERSIST_VERSION, state })).toEqual({
      kind: 'valid',
      state,
    })
  })

  it('rescata lo válido de un documento con un elemento dañado', () => {
    const state = {
      ...emptyState(),
      trees: [TREE, { id: 'roto' }],
    }
    const result = interpretRemoteRow({ schema_version: PERSIST_VERSION, state })
    expect(result.kind).toBe('recovered')
    if (result.kind === 'recovered') {
      expect(result.state.trees).toHaveLength(1)
      expect(result.state.trees[0].id).toBe('tree-1')
    }
  })

  it('rescata un documento enorme con elementos válidos', () => {
    const trees = Array.from({ length: 2000 }, (_, index) => ({
      ...TREE,
      id: `tree-${index}`,
      cell: { col: index % 8, row: Math.floor(index / 8) % 8 },
    }))
    const result = interpretRemoteRow({
      schema_version: PERSIST_VERSION,
      state: { ...emptyState(), trees },
    })
    expect(result.kind).toBe('valid')
    if (result.kind === 'valid') {
      expect(result.state.trees).toHaveLength(2000)
    }
  })
})

describe('adopción de la nube en un dispositivo sin progreso', () => {
  it('detecta un guardado local recién creado como sin progreso', () => {
    expect(isPristineState(emptyState())).toBe(true)
    expect(isPristineState({ ...emptyState(), trees: [TREE] })).toBe(false)
    expect(isPristineState({ ...emptyState(), active: EXPIRED_FOCUS })).toBe(false)
  })

  it('conserva el tema y la racha del dispositivo y toma lo demás de la nube', () => {
    const remote = remoteWith(null)
    const local: PersistedV10 = {
      ...emptyState(),
      display: { ...DEFAULT_DISPLAY_SETTINGS, themeMode: 'night', showForestName: false },
      streakIntroShownOn: '2026-12-16',
    }
    const adopted = composeAdoptedState(remote, local)
    expect(adopted.forests[0].name).toBe('Bosque de la nube')
    expect(adopted.settings.focusMin).toBe(30)
    expect(adopted.display).toEqual(local.display)
    expect(adopted.streakIntroShownOn).toBe('2026-12-16')
  })

  it('baja los datos y completa un enfoque vencido que llegó de la nube', () => {
    const result = handleRemoteRow(
      { schema_version: PERSIST_VERSION, state: remoteWith(EXPIRED_FOCUS) },
      NOW,
    )
    expect(result.kind).toBe('valid')

    const state = useStore.getState()
    expect(state.forests[0].name).toBe('Bosque de la nube')
    expect(state.settings.focusMin).toBe(30)
    expect(state.active).toBeNull()
    expect(state.trees).toHaveLength(1)
    expect(state.trees[0].state).toBe('mature')
    expect(state.trees[0].cell).toEqual({ col: 0, row: 0 })
    expect(state.sessions).toHaveLength(1)
    expect(state.sessions[0].id).toBe('focus-1')
    expect(state.sessions[0].status).toBe('completed')
    expect(useCloudRead.getState().phase).toBe('done')
    expect(useCloudRead.getState().writesBlocked).toBe(false)
  })

  it('conserva el tema local al bajar la nube', () => {
    useStore.setState({ display: { ...DEFAULT_DISPLAY_SETTINGS, themeMode: 'night' } })
    handleRemoteRow({ schema_version: PERSIST_VERSION, state: remoteWith(null) }, NOW)
    expect(useStore.getState().display.themeMode).toBe('night')
    expect(useStore.getState().forests[0].name).toBe('Bosque de la nube')
  })

  it('deja corriendo un enfoque de la nube que todavía no venció', () => {
    const future = { ...EXPIRED_FOCUS, endsAt: NOW + 10 * 60_000, startedAt: NOW - 10 * 60_000 }
    handleRemoteRow({ schema_version: PERSIST_VERSION, state: remoteWith(future) }, NOW)
    expect(useStore.getState().active?.id).toBe('focus-1')
    expect(useStore.getState().sessions).toHaveLength(0)
    expect(useStore.getState().trees).toHaveLength(0)
  })

  it('no pisa un dispositivo que ya tiene progreso propio', () => {
    useStore.setState({ trees: [TREE], forests: [{ ...emptyState().forests[0], name: 'Local' }] })
    const applied = adoptRemoteState(remoteWith(null), NOW)
    expect(applied).toBe(false)
    expect(useStore.getState().forests[0].name).toBe('Local')
    expect(useStore.getState().trees).toHaveLength(1)
  })

  it('ante una fila inválida no escribe nada y avisa', () => {
    useStore.setState({ forests: [{ ...emptyState().forests[0], name: 'Local' }] })
    const before = JSON.stringify(useStore.getState().forests)
    const result = handleRemoteRow({ schema_version: PERSIST_VERSION, state: { foo: 1 } }, NOW)
    expect(result).toEqual({ kind: 'invalid' })
    expect(JSON.stringify(useStore.getState().forests)).toBe(before)
    expect(useCloudRead.getState().phase).toBe('error')
    expect(useCloudRead.getState().notice).toEqual({ kind: 'read-failed' })
  })

  it('rescata un documento dañado y avisa', () => {
    handleRemoteRow(
      {
        schema_version: PERSIST_VERSION,
        state: { ...remoteWith(null), trees: [TREE, { id: 'roto' }] },
      },
      NOW,
    )
    expect(useStore.getState().trees).toHaveLength(1)
    expect(useStore.getState().trees[0].id).toBe('tree-1')
    expect(useCloudRead.getState().notice).toEqual({ kind: 'recovered' })
  })

  it('bloquea escrituras y avisa cuando la nube es de una versión futura', () => {
    const result = handleRemoteRow(
      { schema_version: PERSIST_VERSION + 1, state: remoteWith(null) },
      NOW,
    )
    expect(result).toEqual({ kind: 'future', version: PERSIST_VERSION + 1 })
    expect(useStore.getState().forests[0].name).toBe('Mi bosque')
    expect(useCloudRead.getState().writesBlocked).toBe(true)
    expect(useCloudRead.getState().notice).toEqual({
      kind: 'future',
      version: PERSIST_VERSION + 1,
    })
  })

  it('la fila vacía no cambia los datos locales', () => {
    const result = handleRemoteRow({ schema_version: 0, state: {} }, NOW)
    expect(result).toEqual({ kind: 'empty' })
    expect(useStore.getState().forests[0].name).toBe('Mi bosque')
    expect(useCloudRead.getState().phase).toBe('done')
    expect(useCloudRead.getState().notice).toBeNull()
  })
})
