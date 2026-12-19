import type { PersistedV10 } from '@/state/types'

/** Coordinación entre pestañas del mismo navegador (F9). */
export const TAB_CHANNEL_NAME = 'yuyito'
export const TAB_LEADER_KEY = 'yuyito.tab-leader'
export const TAB_CLOSE_LOCK_KEY = 'yuyito.close-lock'
export const TAB_LEADER_TTL_MS = 6000
export const TAB_LEADER_HEARTBEAT_MS = 1500
export const TAB_CLOSE_LOCK_TTL_MS = 5000

export interface BroadcastChannelLike {
  onmessage: ((event: { data: unknown }) => void) | null
  postMessage: (message: unknown) => void
  close: () => void
  unref?: () => void
}

export type TabBroadcastInput =
  | { type: 'pending'; userId: string }
  | { type: 'local-change' }
  | { type: 'uploaded'; userId: string; revision: number; state: PersistedV10; forceSync?: boolean }
  | { type: 'conflict'; userId: string }
  | { type: 'leader-left' }
  | { type: 'leader-claimed' }

export type TabMessage = TabBroadcastInput & { tabId: string }

export interface TabSyncHandlers {
  /** Una pestaña seguidora pide que la líder suba lo pendiente. */
  onFlushRequested: (userId: string) => void
  /** La líder confirmó una subida en la nube o resolvió un conflicto. */
  onUploaded: (message: {
    userId: string
    revision: number
    state: PersistedV10
    forceSync?: boolean
  }) => void
  /** La líder encontró un conflicto al subir. */
  onConflict: (userId: string) => void
  /** Otra pestaña cambió el estado local; hay que releerlo de localStorage. */
  onLocalChange: () => void
  /** Esta pestaña pasó a ser la líder (o perdió el liderazgo y lo recuperó). */
  onBecameLeader: () => void
}

export interface TabCoordinatorOptions {
  tabId?: string
  storage?: () => Storage | null
  createChannel?: () => BroadcastChannelLike | null
  now?: () => number
}

interface LeaderRecord {
  id: string
  expiresAt: number
}

interface CloseLockRecord {
  sessionId: string
  tabId: string
  expiresAt: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function makeTabId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

function browserStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

function createBrowserChannel(): BroadcastChannelLike | null {
  if (typeof BroadcastChannel !== 'function') {
    return null
  }
  try {
    const channel = new BroadcastChannel(TAB_CHANNEL_NAME)
    const maybeUnref = channel as unknown as { unref?: () => void }
    if (typeof maybeUnref.unref === 'function') {
      maybeUnref.unref()
    }
    return channel as unknown as BroadcastChannelLike
  } catch {
    return null
  }
}

/**
 * Una instancia por pestaña. Elige una líder mediante un lock con vencimiento
 * en localStorage (la líder renueva cada 1,5 s y las demás la reemplazan si
 * desaparece), retransmite cambios y subidas por BroadcastChannel y reparte un
 * lock de cierre para que dos pestañas no completen el mismo pomodoro.
 *
 * Si no hay BroadcastChannel o almacenamiento, la pestaña funciona como líder
 * única (degradación al comportamiento anterior a F9).
 */
export class TabCoordinator {
  readonly tabId: string
  private readonly storage: () => Storage | null
  private readonly createChannel: () => BroadcastChannelLike | null
  private readonly now: () => number
  private channel: BroadcastChannelLike | null = null
  private handlers: TabSyncHandlers | null = null
  private leader = false
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null
  private pageHideHandler: (() => void) | null = null

  constructor(options: TabCoordinatorOptions = {}) {
    this.tabId = options.tabId ?? makeTabId()
    this.storage = options.storage ?? browserStorage
    this.createChannel = options.createChannel ?? createBrowserChannel
    this.now = options.now ?? Date.now
  }

  init(handlers: TabSyncHandlers): void {
    this.handlers = handlers
    if (this.channel) {
      this.tryBecomeLeader()
      return
    }
    this.channel = this.createChannel()
    if (!this.channel) {
      this.leader = true
      return
    }
    this.channel.onmessage = (event) => this.handleMessage(event.data)
    this.tryBecomeLeader()
    this.heartbeatTimer = setInterval(() => this.heartbeat(), TAB_LEADER_HEARTBEAT_MS)
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      this.pageHideHandler = () => this.releaseLeadership()
      window.addEventListener('pagehide', this.pageHideHandler)
      window.addEventListener('beforeunload', this.pageHideHandler)
    }
  }

  stop(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
    if (
      this.pageHideHandler &&
      typeof window !== 'undefined' &&
      typeof window.removeEventListener === 'function'
    ) {
      window.removeEventListener('pagehide', this.pageHideHandler)
      window.removeEventListener('beforeunload', this.pageHideHandler)
    }
    this.pageHideHandler = null
    this.releaseLeadership()
    if (this.channel) {
      try {
        this.channel.close()
      } catch {
        // La pestaña se está yendo; no hay nada más que hacer.
      }
    }
    this.channel = null
    this.leader = false
    this.handlers = null
  }

  isLeader(): boolean {
    if (!this.channel) {
      return true
    }
    if (!this.storage()) {
      return true
    }
    return this.leader
  }

  broadcast(message: TabBroadcastInput): void {
    if (!this.channel) {
      return
    }
    try {
      this.channel.postMessage({ ...message, tabId: this.tabId })
    } catch {
      // El canal puede estar cerrándose; el estado local sigue funcionando.
    }
  }

  /**
   * Reclama el cierre de un pomodoro. Devuelve false si otra pestaña ya lo
   * está cerrando (o lo cerró hace muy poco) para ese mismo `sessionId`.
   */
  claimClose(sessionId: string): boolean {
    const storage = this.storage()
    if (!storage) {
      return true
    }
    const now = this.now()
    const current = this.readCloseLock(storage)
    if (
      current &&
      current.sessionId === sessionId &&
      current.tabId !== this.tabId &&
      current.expiresAt > now
    ) {
      return false
    }
    const lock: CloseLockRecord = {
      sessionId,
      tabId: this.tabId,
      expiresAt: now + TAB_CLOSE_LOCK_TTL_MS,
    }
    try {
      storage.setItem(TAB_CLOSE_LOCK_KEY, JSON.stringify(lock))
    } catch {
      return true
    }
    const check = this.readCloseLock(storage)
    return check?.sessionId === sessionId && check.tabId === this.tabId
  }

  releaseClose(sessionId: string): void {
    const storage = this.storage()
    if (!storage) {
      return
    }
    const current = this.readCloseLock(storage)
    if (current && current.sessionId === sessionId && current.tabId === this.tabId) {
      try {
        storage.removeItem(TAB_CLOSE_LOCK_KEY)
      } catch {
        // El lock vence solo en unos segundos.
      }
    }
  }

  private readLeader(storage: Storage): LeaderRecord | null {
    try {
      const raw = storage.getItem(TAB_LEADER_KEY)
      if (!raw) {
        return null
      }
      const parsed: unknown = JSON.parse(raw)
      if (!isRecord(parsed)) {
        return null
      }
      if (typeof parsed.id !== 'string' || typeof parsed.expiresAt !== 'number') {
        return null
      }
      return { id: parsed.id, expiresAt: parsed.expiresAt }
    } catch {
      return null
    }
  }

  private readCloseLock(storage: Storage): CloseLockRecord | null {
    try {
      const raw = storage.getItem(TAB_CLOSE_LOCK_KEY)
      if (!raw) {
        return null
      }
      const parsed: unknown = JSON.parse(raw)
      if (!isRecord(parsed)) {
        return null
      }
      if (
        typeof parsed.sessionId !== 'string' ||
        typeof parsed.tabId !== 'string' ||
        typeof parsed.expiresAt !== 'number'
      ) {
        return null
      }
      return {
        sessionId: parsed.sessionId,
        tabId: parsed.tabId,
        expiresAt: parsed.expiresAt,
      }
    } catch {
      return null
    }
  }

  private tryBecomeLeader(): void {
    const storage = this.storage()
    if (!this.channel || !storage) {
      this.becomeLeader()
      return
    }
    const now = this.now()
    const current = this.readLeader(storage)
    if (current && current.id !== this.tabId && current.expiresAt > now) {
      this.leader = false
      return
    }
    const claim: LeaderRecord = { id: this.tabId, expiresAt: now + TAB_LEADER_TTL_MS }
    let saved = false
    try {
      storage.setItem(TAB_LEADER_KEY, JSON.stringify(claim))
      saved = true
    } catch {
      saved = false
    }
    if (!saved) {
      this.becomeLeader()
      return
    }
    const check = this.readLeader(storage)
    if (check?.id === this.tabId) {
      this.becomeLeader()
    } else {
      this.leader = false
    }
  }

  private becomeLeader(): void {
    const changed = !this.leader
    this.leader = true
    if (changed && this.handlers) {
      this.handlers.onBecameLeader()
    }
  }

  private heartbeat(): void {
    if (!this.channel) {
      return
    }
    const storage = this.storage()
    if (!storage) {
      this.becomeLeader()
      return
    }
    const now = this.now()
    const current = this.readLeader(storage)
    if (current && current.id === this.tabId) {
      try {
        storage.setItem(
          TAB_LEADER_KEY,
          JSON.stringify({ id: this.tabId, expiresAt: now + TAB_LEADER_TTL_MS }),
        )
        this.becomeLeader()
      } catch {
        this.becomeLeader()
      }
      return
    }
    if (!current || current.expiresAt <= now) {
      this.tryBecomeLeader()
      return
    }
    this.leader = false
  }

  private releaseLeadership(): void {
    if (!this.channel) {
      this.leader = false
      return
    }
    const storage = this.storage()
    if (storage) {
      const current = this.readLeader(storage)
      if (this.leader && current?.id === this.tabId) {
        try {
          storage.removeItem(TAB_LEADER_KEY)
        } catch {
          // El lock vence en pocos segundos.
        }
      }
    }
    if (this.leader) {
      this.broadcast({ type: 'leader-left' })
    }
    this.leader = false
  }

  private handleMessage(raw: unknown): void {
    if (!isRecord(raw)) {
      return
    }
    if (typeof raw.tabId !== 'string' || raw.tabId === this.tabId || typeof raw.type !== 'string') {
      return
    }
    const handlers = this.handlers
    if (!handlers) {
      return
    }
    switch (raw.type) {
      case 'leader-left':
      case 'leader-claimed':
        this.tryBecomeLeader()
        return
      case 'pending':
        if (typeof raw.userId === 'string' && this.isLeader()) {
          handlers.onFlushRequested(raw.userId)
        }
        return
      case 'local-change':
        handlers.onLocalChange()
        return
      case 'uploaded':
        if (
          typeof raw.userId === 'string' &&
          typeof raw.revision === 'number' &&
          isRecord(raw.state)
        ) {
          handlers.onUploaded({
            userId: raw.userId,
            revision: raw.revision,
            state: raw.state as unknown as PersistedV10,
            forceSync: raw.forceSync === true,
          })
        }
        return
      case 'conflict':
        if (typeof raw.userId === 'string' && !this.isLeader()) {
          handlers.onConflict(raw.userId)
        }
        return
      default:
        return
    }
  }
}

const coordinator = new TabCoordinator()

export function initTabSync(handlers: TabSyncHandlers): void {
  coordinator.init(handlers)
}

export function stopTabSync(): void {
  coordinator.stop()
}

export function isTabLeader(): boolean {
  return coordinator.isLeader()
}

export function getTabId(): string {
  return coordinator.tabId
}

export function broadcastTabMessage(message: TabBroadcastInput): void {
  coordinator.broadcast(message)
}

export function claimCloseLock(sessionId: string): boolean {
  return coordinator.claimClose(sessionId)
}

export function releaseCloseLock(sessionId: string): void {
  coordinator.releaseClose(sessionId)
}
