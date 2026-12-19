import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/state/cloud/client', () => ({ getSupabase: vi.fn() }))

import { getSupabase } from '@/state/cloud/client'
import {
  autoDeviceLabel,
  detectBrowser,
  detectSystem,
  ensureDeviceIdentity,
  readStoredDeviceIdentity,
  resetDeviceIdentityCache,
  DEVICE_KEY,
} from '@/state/cloud/device'
import {
  applyRowOwnership,
  classifyOwnership,
  getOwnershipSyncBridge,
  isActiveRemoteControlled,
  isLocalStartBlocked,
  useOwnership,
  type OwnershipContract,
} from '@/state/cloud/ownershipCore'
import {
  abandonRemote,
  initOwnership,
  leaveItThere,
  resetOwnershipForTests,
  showDecisionPrompt,
  stopOwnership,
  takeControl,
} from '@/state/cloud/ownership'
import { refreshRemoteRow, resetCloudRead } from '@/state/cloud/read'
import { armCloudSync, clearCloudBaseline, readPendingWrite } from '@/state/cloud/syncCore'
import { DEFAULT_FOREST_ID, PERSIST_VERSION, emptyState } from '@/state/persist'
import { useStore } from '@/state/store'
import type { ActiveSession, PersistedV10 } from '@/state/types'

const NOW = Date.UTC(2026, 11, 17, 12, 0, 0)
const USER = 'user-1'
const SELF = 'device-self'
const OTHER = 'device-other'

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

let storage: MemoryStorage

function makeActive(overrides: Partial<ActiveSession> = {}): ActiveSession {
  return {
    id: 'focus-1',
    forestId: DEFAULT_FOREST_ID,
    kind: 'focus',
    startedAt: NOW - 10 * 60_000,
    endsAt: NOW + 10 * 60_000,
    durationMin: 20,
    pausedAt: null,
    pausedMs: 0,
    cell: { col: 1, row: 1 },
    ...overrides,
  }
}

function stateWithActive(active: ActiveSession | null): PersistedV10 {
  const base = emptyState()
  return { ...base, active }
}

function setLocalState(state: PersistedV10): void {
  useStore.setState({
    ...state,
    pendingBreak: false,
    pendingOpenContinue: false,
    notice: null,
  })
}

interface ServerContract {
  activeId: string | null
  owner: string | null
  label: string | null
  hasActive: boolean
  fresh: boolean
  revision: number
  state: PersistedV10
}

function contractPayload(server: ServerContract) {
  return {
    outcome: 'ok',
    active_owner: server.owner,
    active_id: server.activeId,
    owner_label: server.label,
    has_active: server.hasActive,
    fresh: server.fresh,
    heartbeat_at: new Date(NOW).toISOString(),
    heartbeat_at_ms: NOW,
    server_now_ms: NOW,
    revision: server.revision,
    schema_version: PERSIST_VERSION,
  }
}

function mockCloud(server: ServerContract, overrides?: { claim?: string }) {
  const calls: Array<{ fn: string; args?: Record<string, unknown> }> = []
  const rowRef = { current: null as Record<string, unknown> | null }
  const rpc = vi.fn(async (fn: string, args?: Record<string, unknown>) => {
    calls.push({ fn, args })
    try {
      if (fn === 'register_device') {
        return { data: { outcome: 'saved', device_id: args?.p_device_id }, error: null }
      }
      if (fn === 'get_pomodoro_contract') {
        return { data: contractPayload(server), error: null }
      }
      if (fn === 'claim_pomodoro_owner') {
        const device = String(args?.p_device_id ?? '')
        const expected = (args?.p_expected_owner as string | null | undefined) ?? null
        if (overrides?.claim === 'lost') {
          return {
            data: { ...contractPayload(server), outcome: 'lost' },
            error: null,
          }
        }
        if (server.hasActive && server.owner !== expected) {
          return {
            data: { ...contractPayload(server), outcome: 'lost' },
            error: null,
          }
        }
        server.owner = device
        server.fresh = true
        server.label = device === SELF ? 'Chrome en Windows' : 'Celular'
        server.activeId = server.state.active?.id ?? server.activeId
        return {
          data: { ...contractPayload(server), outcome: 'claimed' },
          error: null,
        }
      }
      if (fn === 'heartbeat_pomodoro') {
        const device = String(args?.p_device_id ?? '')
        if (!server.hasActive) {
          return {
            data: { ...contractPayload(server), outcome: 'inactive', has_active: false },
            error: null,
          }
        }
        if (server.owner !== device) {
          return { data: { ...contractPayload(server), outcome: 'lost' }, error: null }
        }
        server.fresh = true
        return { data: { ...contractPayload(server), outcome: 'ok' }, error: null }
      }
      if (fn === 'release_pomodoro') {
        const device = String(args?.p_device_id ?? '')
        if (server.owner !== device) {
          return {
            data: { ...contractPayload(server), outcome: 'not_owner' },
            error: null,
          }
        }
        server.owner = null
        server.fresh = false
        return { data: { outcome: 'released' }, error: null }
      }
      if (fn === 'abandon_pomodoro') {
        if (!server.hasActive) {
          return { data: { outcome: 'inactive', revision: server.revision }, error: null }
        }
        const next = { ...server.state, active: null }
        server.state = next
        server.hasActive = false
        server.activeId = null
        server.owner = null
        server.fresh = false
        server.revision += 1
        return {
          data: {
            outcome: 'abandoned',
            revision: server.revision,
            state: next,
            schema_version: PERSIST_VERSION,
          },
          error: null,
        }
      }
      if (fn === 'save_user_state') {
        server.state = args?.p_state as PersistedV10
        server.revision += 1
        return {
          data: { outcome: 'saved', revision: server.revision, schema_version: PERSIST_VERSION },
          error: null,
        }
      }
      return { data: { outcome: 'invalid' }, error: null }
    } catch (error) {
      return {
        data: null,
        error: { message: error instanceof Error ? error.message : 'fallo' },
      }
    }
  })
  const from = vi.fn(() => ({
    select: () => ({
      eq: () => ({
        maybeSingle: async () => ({ data: rowRef.current, error: null }),
      }),
    }),
  }))
  vi.mocked(getSupabase).mockReturnValue({ rpc, from } as never)
  return { calls, rpc, rowRef }
}

function setContract(overrides: Partial<OwnershipContract> = {}): void {
  useOwnership.setState({
    device: { id: SELF, label: 'Chrome en Windows' },
    contract: {
      ownerDeviceId: OTHER,
      ownerLabel: 'Celular',
      hasRemoteActive: true,
      remoteActiveId: 'focus-1',
      fresh: true,
      heartbeatAtMs: NOW,
      serverNowMs: NOW,
      loaded: true,
      unavailable: false,
      ...overrides,
    },
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  storage = new MemoryStorage()
  vi.stubGlobal('localStorage', storage)
  vi.stubGlobal('document', {
    visibilityState: 'visible',
    addEventListener: () => {},
    removeEventListener: () => {},
  })
  vi.mocked(getSupabase).mockReset()
  vi.mocked(getSupabase).mockReturnValue(null)
  resetCloudRead()
  stopOwnership()
  resetDeviceIdentityCache()
  useStore.setState({ active: null, pendingBreak: false, pendingOpenContinue: false, notice: null })
  setLocalState(emptyState())
})

afterEach(() => {
  resetOwnershipForTests()
  resetCloudRead()
  useOwnership.setState({
    device: { id: '', label: '' },
    remoteActive: null,
    detached: false,
    dismissedKey: null,
    busy: null,
    error: null,
    notice: null,
  })
  clearCloudBaseline()
  vi.useRealTimers()
})

describe('identidad del dispositivo (F6)', () => {
  it('detecta navegador, sistema y etiqueta automática', () => {
    expect(detectBrowser('Mozilla/5.0 (Windows NT 10.0) Chrome/130.0 Safari/537.36')).toBe('Chrome')
    expect(detectSystem('Mozilla/5.0 (Windows NT 10.0)')).toBe('Windows')
    expect(autoDeviceLabel('Mozilla/5.0 (Macintosh; Intel Mac OS X) Firefox/130.0')).toBe(
      'Firefox en macOS',
    )
    expect(
      autoDeviceLabel(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1',
      ),
    ).toBe('Safari en iPhone')
  })

  it('guarda el uuid en yuyito.device sin tocar PersistedV10', () => {
    const device = ensureDeviceIdentity()
    expect(device.id.length).toBeGreaterThan(8)
    expect(device.label.length).toBeGreaterThan(0)
    expect(readStoredDeviceIdentity(storage)).toEqual(device)
    const raw = storage.getItem(DEVICE_KEY)
    expect(raw).toContain(device.id)
    expect(storage.getItem('yuyito') ?? '').not.toContain(device.id)
    expect(ensureDeviceIdentity()).toEqual(device)
  })
})

describe('clasificación de dueño', () => {
  it('distingue dueño propio, ajeno vivo, pausado, vencido y libre', () => {
    expect(
      classifyOwnership({
        deviceId: SELF,
        ownerDeviceId: SELF,
        hasRemoteActive: true,
        fresh: true,
      }),
    ).toBe('owner')
    expect(
      classifyOwnership({
        deviceId: SELF,
        ownerDeviceId: OTHER,
        hasRemoteActive: true,
        fresh: true,
      }),
    ).toBe('follower-live')
    expect(
      classifyOwnership({
        deviceId: SELF,
        ownerDeviceId: OTHER,
        hasRemoteActive: true,
        fresh: true,
        paused: true,
      }),
    ).toBe('follower-paused')
    expect(
      classifyOwnership({
        deviceId: SELF,
        ownerDeviceId: OTHER,
        hasRemoteActive: true,
        fresh: false,
      }),
    ).toBe('follower-stale')
    expect(
      classifyOwnership({
        deviceId: SELF,
        ownerDeviceId: null,
        hasRemoteActive: false,
        fresh: false,
      }),
    ).toBe('free')
  })

  it('un active local con otro id no se considera seguidor hasta reclamar', () => {
    const local = makeActive({ id: 'local-new' })
    useStore.setState({ active: local })
    setContract({ ownerDeviceId: OTHER, remoteActiveId: 'remote-old' })
    expect(isActiveRemoteControlled(local)).toBe(false)
    expect(isLocalStartBlocked(local)).toBe(false)
    useStore.setState({ active: makeActive({ id: 'remote-old' }) })
    expect(isActiveRemoteControlled(useStore.getState().active)).toBe(true)
    expect(isLocalStartBlocked(useStore.getState().active)).toBe(true)
  })

  it('el dueño anterior que soltó su active sigue bloqueado si el contrato ajeno vive', () => {
    useOwnership.setState({ detached: true, remoteActive: makeActive() })
    setContract({ ownerDeviceId: OTHER, remoteActiveId: 'focus-1' })
    expect(isLocalStartBlocked(null)).toBe(true)
  })

  it('la frescura del servidor no se pisa con el reloj del cliente', () => {
    useOwnership.setState({ remoteActive: null })
    applyRowOwnership(
      { active_owner: OTHER, active_heartbeat_at: new Date(NOW - 60 * 60_000).toISOString() },
      makeActive(),
      NOW,
      true,
    )
    expect(useOwnership.getState().contract.fresh).toBe(true)
    expect(useOwnership.getState().contract.remoteActiveId).toBe('focus-1')
    applyRowOwnership(
      { active_owner: OTHER, active_heartbeat_at: new Date(NOW).toISOString() },
      makeActive(),
      NOW,
      false,
    )
    expect(useOwnership.getState().contract.fresh).toBe(false)
  })

  it('un desfase grande del reloj local no marca vencido a un dueño ajeno', () => {
    useOwnership.setState({ remoteActive: null })
    // El latido es "viejo" según el reloj local (una hora atrás), pero la fila
    // no trae hora del servidor: se asume fresco para no pisar al dueño.
    applyRowOwnership(
      { active_owner: OTHER, active_heartbeat_at: new Date(NOW - 60 * 60_000).toISOString() },
      makeActive(),
      NOW,
    )
    expect(useOwnership.getState().contract.fresh).toBe(true)
    expect(useOwnership.getState().contract.remoteActiveId).toBe('focus-1')

    // Con hora del servidor en la fila se compara contra ella, no contra el
    // reloj local (aunque el reloj local esté una hora adelantado).
    applyRowOwnership(
      {
        active_owner: OTHER,
        active_heartbeat_at: new Date(NOW - 5_000).toISOString(),
        server_now_ms: NOW,
      },
      makeActive(),
      NOW + 60 * 60_000,
    )
    expect(useOwnership.getState().contract.fresh).toBe(true)

    applyRowOwnership(
      {
        active_owner: OTHER,
        active_heartbeat_at: new Date(NOW - 60 * 60_000).toISOString(),
        server_now_ms: NOW,
      },
      makeActive(),
      NOW,
    )
    expect(useOwnership.getState().contract.fresh).toBe(false)
  })
})

describe('latido y contrato', () => {
  it('late cada 30 s solo si es dueño y la pestaña está visible', async () => {
    const active = makeActive()
    const server: ServerContract = {
      activeId: active.id,
      owner: SELF,
      label: 'Chrome en Windows',
      hasActive: true,
      fresh: true,
      revision: 1,
      state: stateWithActive(active),
    }
    const { calls } = mockCloud(server)
    setLocalState(server.state)
    initOwnership(USER)
    useOwnership.setState({
      device: { id: SELF, label: 'Chrome en Windows' },
      contract: {
        ownerDeviceId: SELF,
        ownerLabel: 'Chrome en Windows',
        hasRemoteActive: true,
        remoteActiveId: active.id,
        fresh: true,
        heartbeatAtMs: NOW,
        serverNowMs: NOW,
        loaded: true,
        unavailable: false,
      },
      remoteActive: active,
    })
    await vi.advanceTimersByTimeAsync(29_000)
    expect(calls.filter((call) => call.fn === 'heartbeat_pomodoro')).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(calls.filter((call) => call.fn === 'heartbeat_pomodoro')).toHaveLength(1)

    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    await vi.advanceTimersByTimeAsync(30_000)
    expect(calls.filter((call) => call.fn === 'heartbeat_pomodoro')).toHaveLength(1)
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
  })

  it('sin red ni migración no rompe el timer local', async () => {
    vi.mocked(getSupabase).mockReturnValue(null)
    initOwnership(USER)
    setContract({ ownerDeviceId: null, hasRemoteActive: false, remoteActiveId: null, fresh: false })
    const local = stateWithActive(makeActive())
    setLocalState(local)
    useStore.getState().reconcile(NOW)
    expect(useStore.getState().active).not.toBeNull()
  })
})

describe('traspaso y decisión', () => {
  it('«Seguir acá» reclama con CAS y conserva endsAt', async () => {
    const active = makeActive({ id: 'remote-1' })
    const server: ServerContract = {
      activeId: active.id,
      owner: OTHER,
      label: 'Celular',
      hasActive: true,
      fresh: true,
      revision: 3,
      state: stateWithActive(active),
    }
    mockCloud(server)
    setLocalState(server.state)
    armCloudSync(USER, 3, server.state)
    initOwnership(USER)
    useOwnership.setState({
      device: { id: SELF, label: 'Chrome en Windows' },
      contract: {
        ownerDeviceId: OTHER,
        ownerLabel: 'Celular',
        hasRemoteActive: true,
        remoteActiveId: active.id,
        fresh: true,
        heartbeatAtMs: NOW,
        serverNowMs: NOW,
        loaded: true,
        unavailable: false,
      },
      remoteActive: active,
    })
    await takeControl()
    expect(useOwnership.getState().contract.ownerDeviceId).toBe(SELF)
    expect(useStore.getState().active?.id).toBe(active.id)
    expect(useStore.getState().active?.endsAt).toBe(active.endsAt)
    expect(useOwnership.getState().detached).toBe(false)
    expect(useOwnership.getState().busy).toBeNull()
  })

  it('si dos piden control a la vez, el que pierde el CAS recibe aviso', async () => {
    const active = makeActive({ id: 'remote-1' })
    const server: ServerContract = {
      activeId: active.id,
      owner: OTHER,
      label: 'Celular',
      hasActive: true,
      fresh: true,
      revision: 3,
      state: stateWithActive(active),
    }
    mockCloud(server, { claim: 'lost' })
    setLocalState(server.state)
    armCloudSync(USER, 3, server.state)
    initOwnership(USER)
    useOwnership.setState({
      device: { id: SELF, label: 'Chrome en Windows' },
      contract: {
        ownerDeviceId: OTHER,
        ownerLabel: 'Celular',
        hasRemoteActive: true,
        remoteActiveId: active.id,
        fresh: true,
        heartbeatAtMs: NOW,
        serverNowMs: NOW,
        loaded: true,
        unavailable: false,
      },
      remoteActive: active,
    })
    await takeControl()
    expect(useOwnership.getState().contract.ownerDeviceId).toBe(OTHER)
    expect(useOwnership.getState().error).toContain('Otro dispositivo tomó el control primero')
    expect(useStore.getState().active?.id).toBe(active.id)
  })

  it('perder el control suelta el active sin registrar ni tocar árboles/sesiones', async () => {
    const active = makeActive()
    const server: ServerContract = {
      activeId: active.id,
      owner: SELF,
      label: 'Celular',
      hasActive: true,
      fresh: true,
      revision: 4,
      state: stateWithActive(active),
    }
    mockCloud(server)
    setLocalState(server.state)
    armCloudSync(USER, 4, server.state)
    initOwnership(USER)
    useOwnership.setState({
      device: { id: SELF, label: 'Chrome en Windows' },
      contract: {
        ownerDeviceId: SELF,
        ownerLabel: 'Chrome en Windows',
        hasRemoteActive: true,
        remoteActiveId: active.id,
        fresh: true,
        heartbeatAtMs: NOW,
        serverNowMs: NOW,
        loaded: true,
        unavailable: false,
      },
      remoteActive: active,
    })
    const bridge = getOwnershipSyncBridge()
    expect(bridge).not.toBeNull()
    const lostContract: OwnershipContract = {
      ownerDeviceId: OTHER,
      ownerLabel: 'Celular',
      hasRemoteActive: true,
      remoteActiveId: active.id,
      fresh: true,
      heartbeatAtMs: NOW,
      serverNowMs: NOW,
      loaded: true,
      unavailable: false,
    }
    await bridge!.onOwnerLost({ contract: lostContract })
    const state = useStore.getState()
    expect(state.active).toBeNull()
    expect(state.trees).toHaveLength(0)
    expect(state.sessions).toHaveLength(0)
    expect(state.plans).toHaveLength(0)
    expect(useOwnership.getState().notice?.text).toBe('El pomodoro siguió en «Celular».')
    expect(useOwnership.getState().contract.ownerDeviceId).toBe(OTHER)
    expect(readPendingWrite()).toBeNull()

    // La card queda abierta y, si se cierra, iniciar otro pomodoro la reabre.
    expect(useOwnership.getState().dismissedKey).toBeNull()
    leaveItThere()
    expect(useOwnership.getState().dismissedKey).not.toBeNull()
    useStore.getState().startFocus(Date.now())
    expect(useStore.getState().active).toBeNull()
    expect(useOwnership.getState().dismissedKey).toBeNull()
    expect(isLocalStartBlocked(useStore.getState().active)).toBe(true)
  })

  it('«Dejar que siga allá» oculta la card para ese pomodoro', () => {
    const active = makeActive()
    setLocalState(stateWithActive(active))
    setContract({ ownerDeviceId: OTHER, remoteActiveId: active.id })
    useOwnership.setState({ remoteActive: active, dismissedKey: null })
    leaveItThere()
    expect(useOwnership.getState().dismissedKey).toBe(`focus-1:${OTHER}:fresh`)
    showDecisionPrompt()
    expect(useOwnership.getState().dismissedKey).toBeNull()
  })

  it('el seguidor no reconcilia ni completa el pomodoro ajeno vencido', () => {
    const active = makeActive({ endsAt: NOW - 5_000 })
    setLocalState({ ...stateWithActive(active), trees: [], sessions: [] })
    setContract({ ownerDeviceId: OTHER, remoteActiveId: active.id })
    useOwnership.setState({ remoteActive: active })
    useStore.getState().reconcile(NOW)
    expect(useStore.getState().active?.id).toBe(active.id)
    expect(useStore.getState().trees).toHaveLength(0)
    expect(useStore.getState().sessions).toHaveLength(0)
  })
})

describe('cierre del dueño y refresco del seguidor', () => {
  it('el dueño completa su pomodoro vencido y después libera el contrato', async () => {
    const active = makeActive({ endsAt: NOW - 5_000 })
    const server: ServerContract = {
      activeId: active.id,
      owner: SELF,
      label: 'Chrome en Windows',
      hasActive: true,
      fresh: true,
      revision: 5,
      state: stateWithActive(active),
    }
    const { calls } = mockCloud(server)
    setLocalState(server.state)
    armCloudSync(USER, 5, server.state)
    initOwnership(USER)
    useOwnership.setState({
      device: { id: SELF, label: 'Chrome en Windows' },
      contract: {
        ownerDeviceId: SELF,
        ownerLabel: 'Chrome en Windows',
        hasRemoteActive: true,
        remoteActiveId: active.id,
        fresh: true,
        heartbeatAtMs: NOW,
        serverNowMs: NOW,
        loaded: true,
        unavailable: false,
      },
      remoteActive: active,
    })
    useStore.getState().reconcile(NOW)
    expect(useStore.getState().active).toBeNull()
    expect(useStore.getState().sessions.length).toBeGreaterThan(0)

    const bridge = getOwnershipSyncBridge()
    await bridge!.afterSave(stateWithActive(null))
    expect(calls.some((call) => call.fn === 'release_pomodoro')).toBe(true)
    expect(useOwnership.getState().contract.hasRemoteActive).toBe(false)
    expect(useOwnership.getState().contract.ownerDeviceId).toBeNull()
  })

  it('el abandono del dueño se refleja en el seguidor al refrescar', async () => {
    const active = makeActive()
    const local = stateWithActive(active)
    setLocalState(local)
    armCloudSync(USER, 2, local)
    setContract({ ownerDeviceId: OTHER, remoteActiveId: active.id, fresh: true })
    useOwnership.setState({ remoteActive: active, dismissedKey: `focus-1:${OTHER}:fresh` })
    const closed = stateWithActive(null)
    const { rowRef } = mockCloud({
      activeId: null,
      owner: null,
      label: null,
      hasActive: false,
      fresh: false,
      revision: 3,
      state: closed,
    })
    rowRef.current = {
      state: closed,
      schema_version: PERSIST_VERSION,
      revision: 3,
      active_owner: null,
      active_heartbeat_at: null,
    }
    const changed = await refreshRemoteRow(USER, NOW)
    expect(changed).toBe(true)
    expect(useStore.getState().active).toBeNull()
    expect(useOwnership.getState().contract.hasRemoteActive).toBe(false)
    expect(useOwnership.getState().contract.ownerDeviceId).toBeNull()
    expect(useOwnership.getState().dismissedKey).toBeNull()
  })

  it('abandonar un pomodoro vencido limpia la nube y el estado local', async () => {
    const active = makeActive()
    const server: ServerContract = {
      activeId: active.id,
      owner: OTHER,
      label: 'Celular',
      hasActive: true,
      fresh: false,
      revision: 6,
      state: stateWithActive(active),
    }
    mockCloud(server)
    const local = stateWithActive(active)
    setLocalState(local)
    armCloudSync(USER, 6, local)
    initOwnership(USER)
    useOwnership.setState({
      device: { id: SELF, label: 'Chrome en Windows' },
      contract: {
        ownerDeviceId: OTHER,
        ownerLabel: 'Celular',
        hasRemoteActive: true,
        remoteActiveId: active.id,
        fresh: false,
        heartbeatAtMs: NOW - 10 * 60_000,
        serverNowMs: NOW,
        loaded: true,
        unavailable: false,
      },
      remoteActive: active,
    })
    await abandonRemote()
    expect(useStore.getState().active).toBeNull()
    expect(useStore.getState().sessions).toHaveLength(0)
    expect(useStore.getState().trees).toHaveLength(0)
    expect(useOwnership.getState().contract.hasRemoteActive).toBe(false)
  })
})
