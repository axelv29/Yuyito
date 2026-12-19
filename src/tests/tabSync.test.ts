import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  TAB_CLOSE_LOCK_KEY,
  TAB_CLOSE_LOCK_TTL_MS,
  TAB_LEADER_KEY,
  TAB_LEADER_TTL_MS,
  TabCoordinator,
  type BroadcastChannelLike,
  type TabBroadcastInput,
  type TabSyncHandlers,
} from '@/state/cloud/tabSync'
import { PERSIST_VERSION, emptyState } from '@/state/persist'
import type { ActiveSession, PersistedV10 } from '@/state/types'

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

class FakeChannel implements BroadcastChannelLike {
  onmessage: ((event: { data: unknown }) => void) | null = null
  closed = false
  private readonly bus: FakeBus

  constructor(bus: FakeBus) {
    this.bus = bus
  }

  postMessage(message: unknown): void {
    if (this.closed) {
      return
    }
    this.bus.deliver(this, message)
  }

  close(): void {
    this.closed = true
  }
}

class FakeBus {
  private channels: FakeChannel[] = []

  create(): FakeChannel {
    const channel = new FakeChannel(this)
    this.channels.push(channel)
    return channel
  }

  deliver(sender: FakeChannel, message: unknown): void {
    for (const channel of this.channels) {
      if (channel === sender || channel.closed) {
        continue
      }
      channel.onmessage?.({ data: message })
    }
  }
}

function makeHandlers(overrides: Partial<TabSyncHandlers> = {}): TabSyncHandlers {
  return {
    onFlushRequested: vi.fn(),
    onUploaded: vi.fn(),
    onConflict: vi.fn(),
    onLocalChange: vi.fn(),
    onBecameLeader: vi.fn(),
    ...overrides,
  }
}

function makeState(): PersistedV10 {
  return emptyState()
}

let storage: MemoryStorage

beforeEach(() => {
  storage = new MemoryStorage()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('TabCoordinator', () => {
  it('elige una sola líder y las seguidoras le piden que suba', () => {
    const bus = new FakeBus()
    const now = () => 1000
    const a = new TabCoordinator({
      tabId: 'tab-a',
      storage: () => storage,
      createChannel: () => bus.create(),
      now,
    })
    const b = new TabCoordinator({
      tabId: 'tab-b',
      storage: () => storage,
      createChannel: () => bus.create(),
      now,
    })
    const handlersA = makeHandlers()
    const handlersB = makeHandlers()
    a.init(handlersA)
    b.init(handlersB)

    expect(a.isLeader()).toBe(true)
    expect(b.isLeader()).toBe(false)
    expect(storage.getItem(TAB_LEADER_KEY)).toContain('tab-a')

    b.broadcast({ type: 'pending', userId: 'user-1' })
    expect(handlersA.onFlushRequested).toHaveBeenCalledWith('user-1')
    expect(handlersB.onFlushRequested).not.toHaveBeenCalled()

    // Una líder ignorando el pedido no se auto-escucha (el canal no entrega
    // mensajes a la misma pestaña).
    a.broadcast({ type: 'pending', userId: 'user-1' })
    expect(handlersA.onFlushRequested).toHaveBeenCalledTimes(1)

    a.stop()
    b.stop()
  })

  it('retransmite cambios, subidas y conflictos entre pestañas', () => {
    const bus = new FakeBus()
    const a = new TabCoordinator({
      tabId: 'tab-a',
      storage: () => storage,
      createChannel: () => bus.create(),
      now: () => 1000,
    })
    const b = new TabCoordinator({
      tabId: 'tab-b',
      storage: () => storage,
      createChannel: () => bus.create(),
      now: () => 1000,
    })
    const handlersA = makeHandlers()
    const handlersB = makeHandlers()
    a.init(handlersA)
    b.init(handlersB)

    const state = makeState()
    a.broadcast({ type: 'local-change' })
    expect(handlersB.onLocalChange).toHaveBeenCalledTimes(1)

    a.broadcast({ type: 'uploaded', userId: 'user-1', revision: 4, state })
    expect(handlersB.onUploaded).toHaveBeenCalledWith({
      userId: 'user-1',
      revision: 4,
      state,
      forceSync: false,
    })

    b.broadcast({ type: 'uploaded', userId: 'user-1', revision: 5, state, forceSync: true })
    expect(handlersA.onUploaded).toHaveBeenLastCalledWith({
      userId: 'user-1',
      revision: 5,
      state,
      forceSync: true,
    })

    a.broadcast({ type: 'conflict', userId: 'user-1' })
    expect(handlersB.onConflict).toHaveBeenCalledWith('user-1')

    b.broadcast({ type: 'conflict', userId: 'user-1' })
    expect(handlersA.onConflict).not.toHaveBeenCalled()

    a.stop()
    b.stop()
  })

  it('una seguidora toma el liderazgo cuando la líder cierra su pestaña', () => {
    const bus = new FakeBus()
    const a = new TabCoordinator({
      tabId: 'tab-a',
      storage: () => storage,
      createChannel: () => bus.create(),
      now: () => 1000,
    })
    const b = new TabCoordinator({
      tabId: 'tab-b',
      storage: () => storage,
      createChannel: () => bus.create(),
      now: () => 1000,
    })
    const handlersB = makeHandlers()
    a.init(makeHandlers())
    b.init(handlersB)
    expect(b.isLeader()).toBe(false)

    a.stop()

    expect(b.isLeader()).toBe(true)
    expect(handlersB.onBecameLeader).toHaveBeenCalledTimes(1)
    expect(storage.getItem(TAB_LEADER_KEY)).toContain('tab-b')

    const later = new TabCoordinator({
      tabId: 'tab-c',
      storage: () => storage,
      createChannel: () => bus.create(),
      now: () => 1000,
    })
    later.init(makeHandlers())
    expect(later.isLeader()).toBe(false)
    b.stop()
    later.stop()
  })

  it('reemplaza un liderazgo vencido aunque no llegue el aviso', () => {
    vi.useFakeTimers()
    let now = 1000
    const bus = new FakeBus()
    storage.setItem(
      TAB_LEADER_KEY,
      JSON.stringify({ id: 'tab-muerta', expiresAt: now + TAB_LEADER_TTL_MS }),
    )
    const b = new TabCoordinator({
      tabId: 'tab-b',
      storage: () => storage,
      createChannel: () => bus.create(),
      now: () => now,
    })
    b.init(makeHandlers())
    expect(b.isLeader()).toBe(false)

    now += TAB_LEADER_TTL_MS + 1
    vi.advanceTimersByTime(1500)

    expect(b.isLeader()).toBe(true)
    expect(storage.getItem(TAB_LEADER_KEY)).toContain('tab-b')
    b.stop()
  })

  it('el lock de cierre es exclusivo por sesión y vence solo', () => {
    vi.useFakeTimers()
    let now = 1000
    const bus = new FakeBus()
    const a = new TabCoordinator({
      tabId: 'tab-a',
      storage: () => storage,
      createChannel: () => bus.create(),
      now: () => now,
    })
    const b = new TabCoordinator({
      tabId: 'tab-b',
      storage: () => storage,
      createChannel: () => bus.create(),
      now: () => now,
    })
    a.init(makeHandlers())
    b.init(makeHandlers())

    expect(a.claimClose('focus-1')).toBe(true)
    expect(a.claimClose('focus-1')).toBe(true)
    expect(b.claimClose('focus-1')).toBe(false)
    expect(b.claimClose('otra-sesion')).toBe(true)

    a.releaseClose('focus-1')
    expect(b.claimClose('focus-1')).toBe(true)

    b.releaseClose('focus-1')
    expect(a.claimClose('focus-1')).toBe(true)

    now += TAB_CLOSE_LOCK_TTL_MS + 1
    expect(b.claimClose('focus-1')).toBe(true)

    a.stop()
    b.stop()
  })

  it('sin BroadcastChannel ni almacenamiento funciona como pestaña única', () => {
    const coordinator = new TabCoordinator({
      tabId: 'tab-sola',
      storage: () => null,
      createChannel: () => null,
    })
    const handlers = makeHandlers()
    coordinator.init(handlers)
    expect(coordinator.isLeader()).toBe(true)
    expect(coordinator.claimClose('focus-1')).toBe(true)
    const messages: TabBroadcastInput[] = [{ type: 'local-change' }]
    expect(() => coordinator.broadcast(messages[0])).not.toThrow()
    expect(handlers.onBecameLeader).not.toHaveBeenCalled()
    coordinator.stop()
  })

  it('ignora mensajes con forma inválida sin romper', () => {
    const bus = new FakeBus()
    const handlers = makeHandlers()
    const a = new TabCoordinator({
      tabId: 'tab-a',
      storage: () => storage,
      createChannel: () => bus.create(),
      now: () => 1000,
    })
    a.init(handlers)
    const channel = (a as unknown as { channel: FakeChannel }).channel
    channel.onmessage?.({ data: null })
    channel.onmessage?.({ data: { tabId: 'tab-a', type: 'conflict', userId: 'user-1' } })
    channel.onmessage?.({ data: { tabId: 'otra', type: 'conflict', userId: 'user-1' } })
    channel.onmessage?.({ data: { tabId: 'otra', type: 'uploaded', userId: 'user-1' } })
    expect(handlers.onConflict).not.toHaveBeenCalled()
    expect(handlers.onUploaded).not.toHaveBeenCalled()
    a.stop()
  })

  it('el cierre de un pomodoro no se duplica entre pestañas ni por reintentos', () => {
    const base = emptyState()
    const active: ActiveSession = {
      id: 'focus-1',
      kind: 'focus',
      forestId: base.forests[0].id,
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
    }
    const lock = { sessionId: active.id, tabId: 'otra-pestana', expiresAt: Date.now() + 5000 }
    storage.setItem(TAB_CLOSE_LOCK_KEY, JSON.stringify(lock))
    expect(PERSIST_VERSION).toBe(10)
    // La coordinadora del store (sin canal) respeta el lock de otra pestaña.
    const other = new TabCoordinator({
      tabId: 'tab-local',
      storage: () => storage,
      now: () => Date.now(),
    })
    expect(other.claimClose(active.id)).toBe(false)
    storage.removeItem(TAB_CLOSE_LOCK_KEY)
    expect(other.claimClose(active.id)).toBe(true)
    other.releaseClose(active.id)
    expect(storage.getItem(TAB_CLOSE_LOCK_KEY)).toBeNull()
  })
})
