import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/state/cloud/client', () => ({ getSupabase: vi.fn() }))

import { getSupabase } from '@/state/cloud/client'
import { resetCloudRead, startCloudRead, useCloudRead } from '@/state/cloud/read'
import {
  armCloudSync,
  clearCloudBaseline,
  initialCloudSyncState,
  readPendingWrite,
  useCloudSync,
  writePendingWrite,
} from '@/state/cloud/syncCore'
import { cloudDocumentBytes } from '@/state/cloud/size'
import { startCloudSync } from '@/state/cloud/sync'
import { TAB_CLOSE_LOCK_KEY, TAB_LEADER_KEY } from '@/state/cloud/tabSync'
import { mergeStates } from '@/logic/merge'
import { DEFAULT_FOREST_ID, PERSIST_VERSION, emptyState } from '@/state/persist'
import { STORAGE_KEY } from '@/state/persist'
import { useStore } from '@/state/store'
import type { ActiveSession, FocusRecord, PersistedV10, Tree } from '@/state/types'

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

type ChannelListener = (event: { data: unknown }) => void

const channels: FakeBroadcastChannel[] = []

class FakeBroadcastChannel {
  onmessage: ChannelListener | null = null
  closed = false
  readonly posted: unknown[] = []
  readonly name: string

  constructor(name: string) {
    this.name = name
    channels.push(this)
  }

  postMessage(message: unknown): void {
    if (this.closed) {
      return
    }
    this.posted.push(message)
    for (const other of channels) {
      if (other === this || other.closed || other.name !== this.name) {
        continue
      }
      other.onmessage?.({ data: message })
    }
  }

  close(): void {
    this.closed = true
  }
}

function makeActive(overrides: Partial<ActiveSession> = {}): ActiveSession {
  return {
    id: 'focus-1',
    kind: 'focus',
    forestId: DEFAULT_FOREST_ID,
    startedAt: 1000,
    endsAt: 2000,
    durationMin: 25,
    pausedAt: null,
    pausedMs: 0,
    cell: { col: 0, row: 0 },
    planId: null,
    mode: 'breaks',
    treeId: null,
    title: null,
    description: null,
    tasks: [],
    ...overrides,
  }
}

function makeTree(id: string, sessionId: string): Tree {
  return {
    id,
    forestId: DEFAULT_FOREST_ID,
    sessionId,
    cell: { col: 0, row: 0 },
    kind: 'pino',
    stage: 4,
    state: 'mature',
    requiredFocusMin: 25,
    accumulatedFocusMin: 25,
    planId: null,
    createdAt: 2000,
  }
}

function makeRecord(id: string, treeId: string): FocusRecord {
  return {
    id,
    forestId: DEFAULT_FOREST_ID,
    startedAt: 1000,
    endedAt: 2000,
    durationMin: 25,
    status: 'completed',
    treeId,
    title: null,
    description: null,
    tasks: [],
    planId: null,
    pomoIndex: 1,
    pomoTotal: 1,
    credits: [{ treeId, minutes: 25 }],
  }
}

function setLocalState(state: PersistedV10): void {
  useStore.setState({
    ...state,
    pendingBreak: false,
    pendingOpenContinue: false,
    notice: null,
  })
}

async function flushAsync(): Promise<void> {
  await Promise.resolve()
  await new Promise((resolve) => setTimeout(resolve, 0))
}

beforeEach(() => {
  storage = new MemoryStorage()
  channels.length = 0
  vi.stubGlobal('localStorage', storage)
  vi.stubGlobal('window', fakeWindow)
  vi.stubGlobal('navigator', { onLine: true })
  vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel)
  vi.mocked(getSupabase).mockReset()
  vi.mocked(getSupabase).mockReturnValue(null)
  resetCloudRead()
  setLocalState(emptyState())
  storage.clear()
  setLocalState(emptyState())
})

afterEach(() => {
  vi.useRealTimers()
  resetCloudRead()
  useCloudSync.setState(initialCloudSyncState())
  clearCloudBaseline()
  vi.unstubAllGlobals()
})

describe('F9: arranque sin red', () => {
  it('sin red falla la lectura al instante y no toca los datos locales', async () => {
    const nav = navigator as unknown as { onLine: boolean }
    nav.onLine = false
    const from = vi.fn()
    const rpc = vi.fn()
    vi.mocked(getSupabase).mockReturnValue({ rpc, from } as never)
    const local: PersistedV10 = {
      ...emptyState(),
      trees: [makeTree('tree-local', 'session-local')],
    }
    setLocalState(local)

    await startCloudRead(USER)

    expect(useCloudRead.getState().phase).toBe('error')
    expect(useCloudRead.getState().notice).toEqual({ kind: 'read-failed' })
    expect(from).not.toHaveBeenCalled()
    expect(rpc).not.toHaveBeenCalled()
    expect(useStore.getState().trees).toEqual(local.trees)
  })

  it('con pendiente y sin red la sube al volver online sin leer la fila', async () => {
    const nav = navigator as unknown as { onLine: boolean }
    nav.onLine = false
    const rpc = vi.fn(async (name: string, _payload?: unknown) => ({
      data:
        name === 'save_user_state'
          ? { outcome: 'saved', revision: 4, schema_version: PERSIST_VERSION }
          : { data: { outcome: 'contract' } },
      error: null,
    }))
    const from = vi.fn()
    vi.mocked(getSupabase).mockReturnValue({ rpc, from } as never)
    const local: PersistedV10 = {
      ...emptyState(),
      trees: [makeTree('tree-local', 'session-local')],
    }
    setLocalState(local)
    writePendingWrite(USER, local, 3, storage)

    await startCloudRead(USER)
    await flushAsync()

    expect(from).not.toHaveBeenCalled()
    expect(rpc).not.toHaveBeenCalled()
    expect(useCloudSync.getState().status).toBe('offline')
    expect(readPendingWrite(storage)).not.toBeNull()

    nav.onLine = true
    fakeWindow.dispatch('online')
    await flushAsync()

    expect(from).not.toHaveBeenCalled()
    expect(rpc).toHaveBeenCalledTimes(1)
    expect(rpc.mock.calls[0][0]).toBe('save_user_state')
    expect(readPendingWrite(storage)).toBeNull()
    expect(useCloudSync.getState().status).toBe('saved')
  })
})

describe('F9: doble cierre idempotente', () => {
  it('reconciliar dos veces el mismo pomodoro deja un solo árbol y un registro', () => {
    const active = makeActive()
    setLocalState({ ...emptyState(), active })

    useStore.getState().reconcile(active.endsAt)
    const first = useStore.getState()
    expect(first.trees).toHaveLength(1)
    expect(first.sessions).toHaveLength(1)
    expect(first.sessions[0].id).toBe(active.id)
    expect(first.active).toBeNull()

    useStore.getState().reconcile(active.endsAt + 5000)
    const second = useStore.getState()
    expect(second.trees).toHaveLength(1)
    expect(second.sessions).toHaveLength(1)
  })

  it('si el registro ya existe no vuelve a plantar ni a anotar', () => {
    const active = makeActive({ id: 'focus-dup' })
    const record = makeRecord('focus-dup', 'tree-otro')
    setLocalState({ ...emptyState(), active, sessions: [record] })

    useStore.getState().reconcile(active.endsAt)

    const state = useStore.getState()
    expect(state.active).toBeNull()
    expect(state.trees).toHaveLength(0)
    expect(state.sessions).toHaveLength(1)
    expect(state.pendingBreak).toBe(true)
  })

  it('respeta el lock de cierre de otra pestaña y cierra cuando se libera', () => {
    const active = makeActive({ id: 'focus-lock' })
    setLocalState({ ...emptyState(), active })
    storage.setItem(
      TAB_CLOSE_LOCK_KEY,
      JSON.stringify({
        sessionId: active.id,
        tabId: 'otra-pestana',
        expiresAt: Date.now() + 5000,
      }),
    )

    useStore.getState().reconcile(active.endsAt)
    expect(useStore.getState().active?.id).toBe(active.id)
    expect(useStore.getState().trees).toHaveLength(0)

    storage.removeItem(TAB_CLOSE_LOCK_KEY)
    useStore.getState().reconcile(active.endsAt)
    expect(useStore.getState().active).toBeNull()
    expect(useStore.getState().trees).toHaveLength(1)
    expect(useStore.getState().sessions).toHaveLength(1)
    expect(storage.getItem(TAB_CLOSE_LOCK_KEY)).toBeNull()
  })

  it('si otra pestaña ya guardó el cierre, relee el guardado sin duplicar', async () => {
    const active = makeActive({ id: 'focus-remoto' })
    setLocalState({ ...emptyState(), active })
    const remoteClosed: PersistedV10 = {
      ...emptyState(),
      active: null,
      trees: [makeTree('tree-remoto', 'focus-remoto')],
      sessions: [makeRecord('focus-remoto', 'tree-remoto')],
    }
    storage.setItem(STORAGE_KEY, JSON.stringify({ state: remoteClosed, version: PERSIST_VERSION }))

    useStore.getState().reconcile(active.endsAt)
    await flushAsync()

    const state = useStore.getState()
    expect(state.active).toBeNull()
    expect(state.trees.map((tree) => tree.id)).toEqual(['tree-remoto'])
    expect(state.sessions.map((record) => record.id)).toEqual(['focus-remoto'])
    expect(state.pendingBreak).toBe(true)

    useStore.getState().reconcile(active.endsAt + 1000)
    expect(useStore.getState().trees).toHaveLength(1)
    expect(useStore.getState().sessions).toHaveLength(1)
  })

  it('dos dispositivos que cierran el mismo pomodoro convergen en un árbol y un registro', () => {
    const active = makeActive({ id: 'focus-doble' })
    const local: PersistedV10 = {
      ...emptyState(),
      active: null,
      trees: [makeTree('tree-local', active.id)],
      sessions: [makeRecord(active.id, 'tree-local')],
    }
    const remote: PersistedV10 = {
      ...emptyState(),
      active: null,
      trees: [makeTree('tree-remoto', active.id)],
      sessions: [makeRecord(active.id, 'tree-remoto')],
    }

    const merged = mergeStates({ local, remote, now: 10_000 })

    expect(merged.state.trees).toHaveLength(1)
    expect(merged.state.sessions).toHaveLength(1)
    expect(merged.state.sessions[0].id).toBe(active.id)
    expect(merged.conflicts.some((conflict) => conflict.kind === 'duplicate-tree-cell')).toBe(true)
  })
})

describe('F9: coordinación entre pestañas al subir', () => {
  it('la seguidora no sube: deja pendiente y le pide a la líder', async () => {
    vi.useFakeTimers()
    const rpc = vi.fn()
    vi.mocked(getSupabase).mockReturnValue({ rpc, from: vi.fn() } as never)
    // Otra pestaña ya es líder.
    storage.setItem(
      TAB_LEADER_KEY,
      JSON.stringify({ id: 'otra-pestana', expiresAt: Date.now() + 60_000 }),
    )
    useStore.setState({
      ...emptyState(),
      trees: [makeTree('tree-a', 'session-a')],
    })
    storage.removeItem(STORAGE_KEY)

    startCloudSync(USER)
    armCloudSync(USER, 3, useStore.getState())
    const follower = channels.find((channel) => !channel.closed)
    expect(follower).toBeDefined()

    useStore.setState({
      trees: [makeTree('tree-a', 'session-a'), makeTree('tree-b', 'session-b')],
    })
    expect(useCloudSync.getState().status).toBe('syncing')

    await vi.advanceTimersByTimeAsync(1600)

    expect(rpc).not.toHaveBeenCalled()
    expect(readPendingWrite(storage)).not.toBeNull()
    expect(
      follower!.posted.some(
        (message) =>
          typeof message === 'object' &&
          message !== null &&
          (message as { type?: string }).type === 'pending',
      ),
    ).toBe(true)
  })

  it('adopta la subida de la líder y actualiza el tamaño del documento', () => {
    vi.mocked(getSupabase).mockReturnValue({ rpc: vi.fn(), from: vi.fn() } as never)
    const initial = emptyState()
    useStore.setState(initial)
    startCloudSync(USER)
    armCloudSync(USER, 2, initial)
    const follower = channels.find((channel) => !channel.closed)
    expect(follower).toBeDefined()

    const remote: PersistedV10 = {
      ...emptyState(),
      trees: [makeTree('tree-remoto', 'session-remoto')],
    }
    // La líder ya escribió el guardado compartido antes de avisar.
    storage.setItem(STORAGE_KEY, JSON.stringify({ state: remote, version: PERSIST_VERSION }))
    follower!.onmessage?.({
      data: {
        type: 'uploaded',
        tabId: 'lider',
        userId: USER,
        revision: 4,
        state: remote,
      },
    })

    expect(useStore.getState().trees.map((tree) => tree.id)).toEqual(['tree-remoto'])
    expect(useCloudSync.getState().status).toBe('saved')
    expect(useCloudSync.getState().documentBytes).toBe(cloudDocumentBytes(remote))
  })

  it('con forceSync la seguidora adoptada el estado aunque su copia local difiera', () => {
    vi.mocked(getSupabase).mockReturnValue({ rpc: vi.fn(), from: vi.fn() } as never)
    const initial: PersistedV10 = {
      ...emptyState(),
      trees: [makeTree('tree-viejo', 'session-viejo')],
    }
    useStore.setState(initial)
    startCloudSync(USER)
    armCloudSync(USER, 2, initial)
    const follower = channels.find((channel) => !channel.closed)
    expect(follower).toBeDefined()

    // La seguidora tiene un cambio local sin subir y aun así la líder resolvió
    // un conflicto con forceSync.
    useStore.setState({ trees: [makeTree('tree-local', 'session-local')] })
    const resolved: PersistedV10 = {
      ...emptyState(),
      trees: [makeTree('tree-resuelto', 'session-resuelto')],
    }
    follower!.onmessage?.({
      data: {
        type: 'uploaded',
        tabId: 'lider',
        userId: USER,
        revision: 5,
        state: resolved,
        forceSync: true,
      },
    })

    expect(useStore.getState().trees.map((tree) => tree.id)).toEqual(['tree-resuelto'])
    expect(readPendingWrite(storage)).toBeNull()
    expect(useCloudSync.getState().documentBytes).toBe(cloudDocumentBytes(resolved))
  })
})
