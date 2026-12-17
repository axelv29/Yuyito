import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/state/cloud/client', () => ({ getSupabase: vi.fn() }))

import { getSupabase } from '@/state/cloud/client'
import { CONFLICT_MESSAGE, useCloudAdopt } from '@/state/cloud/adopt'
import { handleRemoteRow, resetCloudRead, startCloudRead, useCloudRead } from '@/state/cloud/read'
import { snapshotPersisted } from '@/state/cloud/state'
import {
  armCloudSync,
  clearCloudBaseline,
  initialCloudSyncState,
  readLastUpload,
  readPendingWrite,
  setCloudSyncStatus,
  useCloudSync,
  writePendingWrite,
} from '@/state/cloud/syncCore'
import { startCloudSync, stopCloudSync } from '@/state/cloud/sync'
import { DEFAULT_FOREST_ID, PERSIST_VERSION, emptyState } from '@/state/persist'
import { useStore } from '@/state/store'
import {
  DEFAULT_DISPLAY_SETTINGS,
  type ActiveSession,
  type PersistedV10,
  type Tree,
} from '@/state/types'

const NOW = Date.UTC(2026, 11, 17, 12, 0, 0)
const USER = 'user-1'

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

type Listener = () => void

class FakeWindow {
  private listeners = new Map<string, Set<Listener>>()

  addEventListener(type: string, listener: Listener): void {
    const set = this.listeners.get(type) ?? new Set<Listener>()
    set.add(listener)
    this.listeners.set(type, set)
  }

  removeEventListener(type: string, listener: Listener): void {
    this.listeners.get(type)?.delete(listener)
  }

  dispatch(type: string): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) {
      listener()
    }
  }
}

const fakeWindow = new FakeWindow()

let storage: MemoryStorage

function setLocalState(state: PersistedV10): void {
  useStore.setState({
    ...snapshotPersisted(state),
    pendingBreak: false,
    pendingOpenContinue: false,
    notice: null,
  })
}

function localWithTree(tree: Tree): PersistedV10 {
  const base = emptyState()
  return {
    ...base,
    forests: [{ ...base.forests[0], name: 'Bosque local' }],
    trees: [tree],
  }
}

const TREE_A: Tree = {
  id: 'tree-a',
  forestId: DEFAULT_FOREST_ID,
  sessionId: 'session-a',
  cell: { col: 1, row: 1 },
  kind: 'pino',
  stage: 4,
  state: 'mature',
  requiredFocusMin: 25,
  accumulatedFocusMin: 25,
  planId: null,
  createdAt: NOW - 5000,
}

const TREE_B: Tree = {
  id: 'tree-b',
  forestId: DEFAULT_FOREST_ID,
  sessionId: 'session-b',
  cell: { col: 2, row: 2 },
  kind: 'pino',
  stage: 4,
  state: 'mature',
  requiredFocusMin: 25,
  accumulatedFocusMin: 25,
  planId: null,
  createdAt: NOW - 3000,
}

type RpcHandler = (fn: string, args?: Record<string, unknown>) => unknown

function mockSupabase(handler: RpcHandler) {
  const rpc = vi.fn(async (fn: string, args?: Record<string, unknown>) => {
    try {
      return { data: await handler(fn, args), error: null }
    } catch (error) {
      return { data: null, error: { message: error instanceof Error ? error.message : 'fallo' } }
    }
  })
  vi.mocked(getSupabase).mockReturnValue({ rpc, from: vi.fn() } as never)
  return rpc
}

function saved(revision: number) {
  return { outcome: 'saved', revision, schema_version: PERSIST_VERSION }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

beforeEach(() => {
  vi.useFakeTimers()
  storage = new MemoryStorage()
  vi.stubGlobal('localStorage', storage)
  vi.stubGlobal('window', fakeWindow)
  vi.stubGlobal('navigator', { onLine: true })
  vi.mocked(getSupabase).mockReset()
  vi.mocked(getSupabase).mockReturnValue(null)
  resetCloudRead()
  setLocalState(emptyState())
})

afterEach(() => {
  resetCloudRead()
  useCloudAdopt.setState({
    offer: null,
    selected: null,
    busy: false,
    error: null,
    backupKey: null,
  })
  useCloudSync.setState(initialCloudSyncState())
  clearCloudBaseline()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('subida automática', () => {
  it('guarda la escritura pendiente al instante y sube después del debounce', async () => {
    const rpc = mockSupabase(() => saved(4))
    const initial = localWithTree(TREE_A)
    setLocalState(initial)
    startCloudSync(USER)
    armCloudSync(USER, 3, initial)

    setLocalState({ ...initial, settings: { ...initial.settings, focusMin: 40 } })

    const pending = readPendingWrite(storage)
    expect(pending?.userId).toBe(USER)
    expect(pending?.revision).toBe(3)
    expect(pending?.state.settings.focusMin).toBe(40)
    expect(useCloudSync.getState().status).toBe('syncing')
    expect(rpc).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1400)
    expect(rpc).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(100)
    expect(rpc).toHaveBeenCalledTimes(1)
    const [fn, args] = rpc.mock.calls[0]
    expect(fn).toBe('save_user_state')
    expect(args?.p_expected_revision).toBe(3)
    expect(args?.p_schema_version).toBe(PERSIST_VERSION)
    expect(args?.p_state).toMatchObject({ version: PERSIST_VERSION })

    expect(readPendingWrite(storage)).toBeNull()
    expect(useCloudSync.getState().status).toBe('saved')
  })

  it('anota la última subida confirmada en yuyito.last-sync', async () => {
    vi.setSystemTime(NOW)
    mockSupabase(() => saved(4))
    const initial = localWithTree(TREE_A)
    setLocalState(initial)
    startCloudSync(USER)
    armCloudSync(USER, 3, initial)
    expect(useCloudSync.getState().lastUpload).toBeNull()

    setLocalState({ ...initial, settings: { ...initial.settings, focusMin: 40 } })
    await vi.advanceTimersByTimeAsync(1500)
    expect(useCloudSync.getState().status).toBe('saved')
    expect(useCloudSync.getState().lastUpload).toEqual({ userId: USER, at: NOW + 1500 })
    expect(readLastUpload(storage)).toEqual({ userId: USER, at: NOW + 1500 })
  })

  it('si la subida falla no anota última subida', async () => {
    vi.setSystemTime(NOW)
    mockSupabase(() => {
      throw new Error('Failed to fetch')
    })
    const initial = localWithTree(TREE_A)
    setLocalState(initial)
    startCloudSync(USER)
    armCloudSync(USER, 3, initial)

    setLocalState({ ...initial, settings: { ...initial.settings, focusMin: 40 } })
    await vi.advanceTimersByTimeAsync(1500)
    expect(useCloudSync.getState().status).toBe('offline')
    expect(useCloudSync.getState().lastUpload).toBeNull()
    expect(readLastUpload(storage)).toBeNull()
  })

  it('no sube cambios que solo afectan display o racha', async () => {
    const rpc = mockSupabase(() => saved(4))
    const initial = localWithTree(TREE_A)
    setLocalState(initial)
    startCloudSync(USER)
    armCloudSync(USER, 3, initial)

    setLocalState({
      ...initial,
      display: { ...DEFAULT_DISPLAY_SETTINGS, themeMode: 'night' },
      streakIntroShownOn: '2026-12-17',
    })

    expect(readPendingWrite(storage)).toBeNull()
    expect(useCloudSync.getState().status).toBe('saved')
    await vi.advanceTimersByTimeAsync(5000)
    expect(rpc).not.toHaveBeenCalled()
  })

  it('conserva un cambio hecho durante la subida y lo sube con la revisión nueva', async () => {
    const first = deferred<unknown>()
    const rpc = mockSupabase((_fn, args) => {
      if (args?.p_expected_revision === 3) {
        return first.promise
      }
      return saved(5)
    })
    const initial = localWithTree(TREE_A)
    setLocalState(initial)
    startCloudSync(USER)
    armCloudSync(USER, 3, initial)

    setLocalState({ ...initial, settings: { ...initial.settings, focusMin: 40 } })
    await vi.advanceTimersByTimeAsync(1500)
    expect(rpc).toHaveBeenCalledTimes(1)

    setLocalState({ ...initial, settings: { ...initial.settings, focusMin: 50 } })
    first.resolve(saved(4))
    await vi.advanceTimersByTimeAsync(0)

    const pending = readPendingWrite(storage)
    expect(pending?.revision).toBe(4)
    expect(pending?.state.settings.focusMin).toBe(50)
    expect(useCloudSync.getState().status).toBe('syncing')

    await vi.advanceTimersByTimeAsync(1500)
    expect(rpc).toHaveBeenCalledTimes(2)
    expect(rpc.mock.calls[1][1]?.p_expected_revision).toBe(4)
    expect(readPendingWrite(storage)).toBeNull()
    expect(useCloudSync.getState().status).toBe('saved')
  })
})

describe('sin conexión y reintentos', () => {
  it('sin red guarda pendiente y sube al volver online', async () => {
    const nav = navigator as unknown as { onLine: boolean }
    nav.onLine = false
    const rpc = mockSupabase(() => saved(4))
    const initial = localWithTree(TREE_A)
    setLocalState(initial)
    startCloudSync(USER)
    expect(useCloudSync.getState().status).toBe('offline')
    armCloudSync(USER, 3, initial)
    expect(useCloudSync.getState().status).toBe('offline')

    setLocalState({ ...initial, settings: { ...initial.settings, focusMin: 40 } })
    expect(readPendingWrite(storage)?.state.settings.focusMin).toBe(40)
    expect(useCloudSync.getState().status).toBe('offline')
    await vi.advanceTimersByTimeAsync(10000)
    expect(rpc).not.toHaveBeenCalled()

    nav.onLine = true
    fakeWindow.dispatch('online')
    await vi.advanceTimersByTimeAsync(0)

    expect(rpc).toHaveBeenCalledTimes(1)
    expect(readPendingWrite(storage)).toBeNull()
    expect(useCloudSync.getState().status).toBe('saved')
  })

  it('reintenta con espera creciente cuando falla la red', async () => {
    let calls = 0
    const rpc = mockSupabase(() => {
      calls += 1
      if (calls < 3) {
        throw new Error('Failed to fetch')
      }
      return saved(4)
    })
    const initial = localWithTree(TREE_A)
    setLocalState(initial)
    startCloudSync(USER)
    armCloudSync(USER, 3, initial)

    setLocalState({ ...initial, settings: { ...initial.settings, focusMin: 40 } })
    await vi.advanceTimersByTimeAsync(1500)
    expect(rpc).toHaveBeenCalledTimes(1)
    expect(useCloudSync.getState().status).toBe('offline')
    expect(readPendingWrite(storage)).not.toBeNull()

    await vi.advanceTimersByTimeAsync(1999)
    expect(rpc).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(rpc).toHaveBeenCalledTimes(2)
    expect(useCloudSync.getState().status).toBe('offline')

    await vi.advanceTimersByTimeAsync(3999)
    expect(rpc).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(rpc).toHaveBeenCalledTimes(3)
    expect(readPendingWrite(storage)).toBeNull()
    expect(useCloudSync.getState().status).toBe('saved')
  })

  it('con el token vencido conserva lo pendiente sin reintentar solo', async () => {
    const rpc = mockSupabase(() => {
      throw new Error('JWT expired')
    })
    const initial = localWithTree(TREE_A)
    setLocalState(initial)
    startCloudSync(USER)
    armCloudSync(USER, 3, initial)

    setLocalState({ ...initial, settings: { ...initial.settings, focusMin: 40 } })
    await vi.advanceTimersByTimeAsync(1500)

    expect(rpc).toHaveBeenCalledTimes(1)
    expect(useCloudSync.getState().status).toBe('error')
    expect(useCloudSync.getState().message).toContain('sesión')
    expect(readPendingWrite(storage)?.state.settings.focusMin).toBe(40)

    await vi.advanceTimersByTimeAsync(60000)
    expect(rpc).toHaveBeenCalledTimes(1)
  })
})

describe('conflictos y versiones nuevas', () => {
  it('ante un conflicto abre el diálogo de adopción y recupera al fusionar', async () => {
    const remote = localWithTree(TREE_B)
    const rpc = mockSupabase((_fn, args) => {
      if (args?.p_expected_revision === 3) {
        return {
          outcome: 'conflict',
          revision: 5,
          schema_version: PERSIST_VERSION,
          state: remote,
        }
      }
      return saved(6)
    })
    const initial = localWithTree(TREE_A)
    setLocalState(initial)
    startCloudSync(USER)
    armCloudSync(USER, 3, initial)

    setLocalState({ ...initial, settings: { ...initial.settings, focusMin: 45 } })
    await vi.advanceTimersByTimeAsync(1500)

    expect(useCloudSync.getState().status).toBe('conflict')
    expect(readPendingWrite(storage)).toBeNull()
    const adopt = useCloudAdopt.getState()
    expect(adopt.offer?.options.map((option) => option.value)).toEqual([
      'merge',
      'use-cloud',
      'upload-local',
    ])
    expect(adopt.selected).toBe('merge')
    expect(adopt.error).toBe(CONFLICT_MESSAGE)

    await useCloudAdopt.getState().choose('merge')

    expect(useCloudAdopt.getState().offer).toBeNull()
    expect(useCloudSync.getState().status).toBe('saved')
    expect(readPendingWrite(storage)).toBeNull()
    const stored = useStore.getState()
    expect(stored.trees.map((tree) => tree.id).sort()).toEqual(['tree-a', 'tree-b'])
    expect(stored.settings.focusMin).toBe(45)
    expect(rpc).toHaveBeenCalledTimes(2)
    expect(rpc.mock.calls[1][1]?.p_expected_revision).toBe(5)
  })

  it('bloquea escrituras si la nube es de una versión más nueva', async () => {
    const rpc = mockSupabase(() => ({ outcome: 'version_too_old', schema_version: 11 }))
    const initial = localWithTree(TREE_A)
    setLocalState(initial)
    startCloudSync(USER)
    armCloudSync(USER, 3, initial)

    setLocalState({ ...initial, settings: { ...initial.settings, focusMin: 40 } })
    await vi.advanceTimersByTimeAsync(1500)

    expect(useCloudRead.getState().writesBlocked).toBe(true)
    expect(useCloudRead.getState().notice).toEqual({ kind: 'future', version: 11 })
    expect(readPendingWrite(storage)).toBeNull()
    expect(useCloudSync.getState().status).toBe('idle')

    await vi.advanceTimersByTimeAsync(10000)
    expect(rpc).toHaveBeenCalledTimes(1)
  })
})

describe('reanudación y ciclo de vida', () => {
  it('al iniciar con una escritura pendiente la sube sin leer la fila', async () => {
    const initial = localWithTree(TREE_A)
    setLocalState(initial)
    writePendingWrite(USER, initial, 3, storage)
    const rpc = vi.fn(async (_fn: string, _args?: Record<string, unknown>) => ({
      data: saved(4),
      error: null,
    }))
    const from = vi.fn()
    vi.mocked(getSupabase).mockReturnValue({ rpc, from } as never)

    await startCloudRead(USER)
    await vi.advanceTimersByTimeAsync(0)

    expect(from).not.toHaveBeenCalled()
    expect(useCloudRead.getState().phase).toBe('done')
    expect(rpc).toHaveBeenCalledTimes(1)
    expect(rpc.mock.calls[0][0]).toBe('save_user_state')
    expect(rpc.mock.calls[0][1]?.p_expected_revision).toBe(3)
    expect(readPendingWrite(storage)).toBeNull()
    expect(useCloudSync.getState().status).toBe('saved')
  })

  it('ignora una respuesta que llega después de cerrar sesión', async () => {
    const pending = deferred<unknown>()
    mockSupabase(() => pending.promise)
    const initial = localWithTree(TREE_A)
    setLocalState(initial)
    startCloudSync(USER)
    armCloudSync(USER, 3, initial)

    setLocalState({ ...initial, settings: { ...initial.settings, focusMin: 40 } })
    await vi.advanceTimersByTimeAsync(1500)

    resetCloudRead()
    pending.resolve(saved(4))
    await vi.advanceTimersByTimeAsync(0)

    expect(useCloudSync.getState().status).toBe('idle')
    expect(useStore.getState().settings.focusMin).toBe(40)
    expect(readPendingWrite(storage)?.state.settings.focusMin).toBe(40)
    expect(getSupabase).toHaveBeenCalledTimes(1)
  })

  it('scaffold: stopCloudSync limpia el estado visible', () => {
    startCloudSync(USER)
    setCloudSyncStatus('saved')
    stopCloudSync()
    expect(useCloudSync.getState().status).toBe('idle')
  })
})

describe('lectura adoptada y reconciliación', () => {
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

  it('sube el estado reconciliado de un enfoque vencido que llega de la nube', async () => {
    const remote: PersistedV10 = {
      ...emptyState(),
      forests: [{ ...emptyState().forests[0], name: 'Bosque de la nube', createdAt: 500 }],
      active: EXPIRED_FOCUS,
      settings: { ...emptyState().settings, focusMin: 30 },
    }
    const rpc = mockSupabase(() => saved(2))

    handleRemoteRow({ state: remote, schema_version: PERSIST_VERSION, revision: 1 }, NOW, USER)

    const adopted = useStore.getState()
    expect(adopted.active).toBeNull()
    expect(adopted.trees).toHaveLength(1)
    expect(adopted.sessions).toHaveLength(1)

    const pending = readPendingWrite(storage)
    expect(pending?.userId).toBe(USER)
    expect(pending?.revision).toBe(1)
    expect(pending?.state.active).toBeNull()
    expect(pending?.state.trees).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(1500)
    expect(rpc).toHaveBeenCalledTimes(1)
    expect(rpc.mock.calls[0][1]?.p_expected_revision).toBe(1)
    const uploaded = rpc.mock.calls[0][1]?.p_state as PersistedV10 | undefined
    expect(uploaded?.active).toBeNull()
    expect(readPendingWrite(storage)).toBeNull()
    expect(useCloudSync.getState().status).toBe('saved')
  })
})
