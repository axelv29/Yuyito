import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/state/cloud/client', () => ({ getSupabase: vi.fn() }))

import { getSupabase } from '@/state/cloud/client'
import { CLOUD_OWNER_KEY, useCloudAdopt, writeCloudOwnerId } from '@/state/cloud/adopt'
import { useCloudAuth } from '@/state/cloud/auth'
import {
  LOCAL_PROFILE_KEY,
  ACCOUNT_ACTIVE_KEY,
  leaveAccountProfile,
  readAccountActiveUserId,
  readLocalProfile,
  readCloudOwnerId,
  takeOverAccountProfile,
  writeLocalProfile,
} from '@/state/cloud/localProfile'
import { handleRemoteRow, resetCloudRead } from '@/state/cloud/read'
import { snapshotPersisted } from '@/state/cloud/state'
import {
  PENDING_KEY,
  attachPendingSync,
  clearCloudBaseline,
  initialCloudSyncState,
  readPendingWrite,
  useCloudSync,
  writePendingWrite,
} from '@/state/cloud/syncCore'
import { resumePendingCloudUpload } from '@/state/cloud/sync'
import {
  emptyLocalSyncData,
  readLocalSyncMeta,
  writeLocalSyncMeta,
  type LocalSyncData,
} from '@/state/cloud/syncMeta'
import { DEFAULT_FOREST_ID, PERSIST_VERSION, emptyState } from '@/state/persist'
import { useStore } from '@/state/store'
import { type PersistedV10, type Tree } from '@/state/types'

const NOW = Date.UTC(2026, 11, 17, 12, 0, 0)
const USER = 'user-1'
const OTHER_USER = 'user-2'

const LOCAL_TREE: Tree = {
  id: 'tree-local',
  forestId: DEFAULT_FOREST_ID,
  sessionId: 'session-local',
  cell: { col: 1, row: 1 },
  kind: 'pino',
  stage: 4,
  state: 'mature',
  requiredFocusMin: 25,
  accumulatedFocusMin: 25,
  planId: null,
  createdAt: NOW - 5000,
}

const REMOTE_TREE: Tree = {
  id: 'tree-remote',
  forestId: DEFAULT_FOREST_ID,
  sessionId: 'session-remote',
  cell: { col: 2, row: 2 },
  kind: 'pino',
  stage: 4,
  state: 'mature',
  requiredFocusMin: 25,
  accumulatedFocusMin: 25,
  planId: null,
  createdAt: NOW - 3000,
}

function localWithProgress(): PersistedV10 {
  const base = emptyState()
  return {
    ...base,
    forests: [{ ...base.forests[0], name: 'Bosque local' }],
    trees: [LOCAL_TREE],
  }
}

function remoteWithProgress(): PersistedV10 {
  const base = emptyState()
  return {
    ...base,
    forests: [{ ...base.forests[0], name: 'Bosque nube' }],
    trees: [REMOTE_TREE],
    settings: { ...base.settings, focusMin: 30 },
  }
}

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

function setLocalState(state: PersistedV10): void {
  useStore.setState({
    ...snapshotPersisted(state),
    pendingBreak: false,
    pendingOpenContinue: false,
    notice: null,
  })
}

function localSyncMark(mark: number): LocalSyncData {
  const sync = emptyLocalSyncData()
  sync.entityMeta.forests[DEFAULT_FOREST_ID] = { name: mark }
  sync.tombstones.forests['forest-gone'] = mark + 1
  return sync
}

function mockRpc(handler: (fn: string, args: Record<string, unknown>) => unknown) {
  const rpc = vi.fn(async (fn: string, args: Record<string, unknown>) => ({
    data: handler(fn, args),
    error: null,
  }))
  vi.mocked(getSupabase).mockReturnValue({
    rpc,
    from: vi.fn(),
    auth: { signOut: vi.fn().mockResolvedValue({ error: null }) },
    functions: { invoke: vi.fn() },
  } as never)
  return rpc
}

beforeEach(() => {
  storage = new MemoryStorage()
  vi.stubGlobal('localStorage', storage)
  vi.mocked(getSupabase).mockReturnValue(null)
  resetCloudRead()
  setLocalState(emptyState())
})

afterEach(() => {
  resetCloudRead()
  useCloudAdopt.setState({ offer: null, selected: null, busy: false, error: null, backupKey: null })
  useCloudSync.setState(initialCloudSyncState())
  clearCloudBaseline()
  vi.unstubAllGlobals()
  vi.mocked(getSupabase).mockReturnValue(null)
})

describe('perfil local del navegador', () => {
  it('al adoptar la nube guarda el perfil local y al cerrar sesión lo restaura', () => {
    const localSync = localSyncMark(111)
    writeLocalSyncMeta(localSync, storage)
    const remoteSync = localSyncMark(500)

    handleRemoteRow(
      {
        state: remoteWithProgress(),
        schema_version: PERSIST_VERSION,
        revision: 4,
        entity_meta: remoteSync.entityMeta,
        tombstones: remoteSync.tombstones,
      },
      NOW,
      USER,
    )

    // La cuenta quedó activa y el perfil local guardado aparte.
    expect(useStore.getState().forests[0]?.name).toBe('Bosque nube')
    expect(readAccountActiveUserId(storage)).toBe(USER)
    expect(readCloudOwnerId(storage)).toBe(USER)
    const savedLocal = readLocalProfile(storage)
    expect(savedLocal?.state.forests[0]?.name).toBe('Mi bosque')
    expect(savedLocal?.state.trees).toHaveLength(0)
    expect(savedLocal?.sync.entityMeta.forests[DEFAULT_FOREST_ID]?.name).toBe(111)

    // Los cambios hechos con la cuenta no tocan el perfil local guardado.
    const accountState = {
      ...snapshotPersisted(useStore.getState()),
      forests: [{ ...useStore.getState().forests[0]!, name: 'Cambio con cuenta' }],
    }
    setLocalState(accountState)
    writePendingWrite(USER, accountState, 4, storage)
    expect(readLocalProfile(storage)?.state.forests[0]?.name).toBe('Mi bosque')

    // Al salir vuelve el bosque local y la escritura pendiente conserva su metadata.
    expect(leaveAccountProfile(USER, storage, NOW)).toBe(true)
    expect(useStore.getState().forests[0]?.name).toBe('Mi bosque')
    expect(useStore.getState().trees).toHaveLength(0)
    expect(readAccountActiveUserId(storage)).toBeNull()
    expect(storage.getItem(LOCAL_PROFILE_KEY)).not.toBeNull()
    expect(storage.getItem(CLOUD_OWNER_KEY)).not.toBeNull()
    expect(readLocalSyncMeta(storage).entityMeta.forests[DEFAULT_FOREST_ID]?.name).toBe(111)
    const pending = readPendingWrite(storage)
    expect(pending?.userId).toBe(USER)
    expect(pending?.sync?.entityMeta.forests[DEFAULT_FOREST_ID]?.name).toBe(500)
  })

  it('las ediciones sin cuenta se guardan al volver a entrar y se recuperan al salir', () => {
    const local = localWithProgress()
    setLocalState(local)
    takeOverAccountProfile(USER, local, localSyncMark(10), storage)
    setLocalState(remoteWithProgress())
    leaveAccountProfile(USER, storage, NOW)

    // Sin sesión se edita el bosque local.
    const edited = {
      ...snapshotPersisted(useStore.getState()),
      forests: [{ ...useStore.getState().forests[0]!, name: 'Local editado' }],
    }
    setLocalState(edited)

    // Al entrar con la cuenta se guarda el local editado como perfil local.
    takeOverAccountProfile(USER, edited, localSyncMark(20), storage)
    expect(readLocalProfile(storage)?.state.forests[0]?.name).toBe('Local editado')
    expect(readLocalProfile(storage)?.sync.entityMeta.forests[DEFAULT_FOREST_ID]?.name).toBe(20)

    // Con la cuenta activa se cambia el estado y al salir vuelve el editado.
    setLocalState(remoteWithProgress())
    leaveAccountProfile(USER, storage, NOW)
    expect(useStore.getState().forests[0]?.name).toBe('Local editado')
    expect(readLocalSyncMeta(storage).entityMeta.forests[DEFAULT_FOREST_ID]?.name).toBe(20)
  })

  it('Fusionar guarda el estado fusionado como perfil local', async () => {
    const local = localWithProgress()
    setLocalState(local)
    const rpc = mockRpc(() => ({
      outcome: 'saved',
      revision: 5,
      schema_version: PERSIST_VERSION,
    }))

    handleRemoteRow(
      { state: remoteWithProgress(), schema_version: PERSIST_VERSION, revision: 4 },
      NOW,
      USER,
    )
    expect(useCloudAdopt.getState().offer?.options.map((option) => option.value)).toContain('merge')

    await useCloudAdopt.getState().choose('merge')

    expect(rpc).toHaveBeenCalledTimes(1)
    expect(useStore.getState().trees.map((tree) => tree.id).sort()).toEqual([
      'tree-local',
      'tree-remote',
    ])
    const profile = readLocalProfile(storage)
    expect(profile?.state.trees.map((tree) => tree.id).sort()).toEqual([
      'tree-local',
      'tree-remote',
    ])
    expect(readAccountActiveUserId(storage)).toBe(USER)

    // Un cambio posterior con la cuenta no pisa el perfil fusionado.
    setLocalState({ ...snapshotPersisted(useStore.getState()), trees: [LOCAL_TREE] })
    leaveAccountProfile(USER, storage, NOW)
    expect(useStore.getState().trees.map((tree) => tree.id).sort()).toEqual([
      'tree-local',
      'tree-remote',
    ])
  })

  it('Usar los de la nube conserva el perfil local original', async () => {
    const local = localWithProgress()
    setLocalState(local)
    handleRemoteRow(
      { state: remoteWithProgress(), schema_version: PERSIST_VERSION, revision: 4 },
      NOW,
      USER,
    )
    await useCloudAdopt.getState().choose('use-cloud')

    expect(useStore.getState().forests[0]?.name).toBe('Bosque nube')
    expect(readLocalProfile(storage)?.state.forests[0]?.name).toBe('Bosque local')
    expect(readLocalProfile(storage)?.state.trees.map((tree) => tree.id)).toEqual(['tree-local'])
    expect(readAccountActiveUserId(storage)).toBe(USER)

    leaveAccountProfile(USER, storage, NOW)
    expect(useStore.getState().forests[0]?.name).toBe('Bosque local')
  })

  it('Subir los de este dispositivo guarda el perfil local y lo mantiene al salir', async () => {
    const local = localWithProgress()
    setLocalState(local)
    const rpc = mockRpc((fn) =>
      fn === 'save_user_state'
        ? { outcome: 'saved', revision: 5, schema_version: PERSIST_VERSION }
        : { outcome: 'ready', revision: 1 },
    )
    handleRemoteRow(
      { state: null, schema_version: 0, revision: 0 },
      NOW,
      USER,
    )
    expect(useCloudAdopt.getState().offer?.recommended).toBe('upload-local')
    await useCloudAdopt.getState().choose('upload-local')

    expect(rpc.mock.calls.filter(([fn]) => fn === 'save_user_state')).toHaveLength(1)
    expect(readLocalProfile(storage)?.state.forests[0]?.name).toBe('Bosque local')
    expect(readAccountActiveUserId(storage)).toBe(USER)

    setLocalState(remoteWithProgress())
    leaveAccountProfile(USER, storage, NOW)
    expect(useStore.getState().forests[0]?.name).toBe('Bosque local')
  })

  it('Empezar de cero en este dispositivo conserva el perfil local original', async () => {
    const local = localWithProgress()
    setLocalState(local)
    writeCloudOwnerId(OTHER_USER, storage)
    handleRemoteRow(
      { state: null, schema_version: 0, revision: 0 },
      NOW,
      USER,
    )
    expect(useCloudAdopt.getState().offer?.recommended).toBe('start-fresh')
    await useCloudAdopt.getState().choose('start-fresh')

    expect(useStore.getState().trees).toHaveLength(0)
    expect(useStore.getState().forests[0]?.name).toBe('Mi bosque')
    expect(readLocalProfile(storage)?.state.forests[0]?.name).toBe('Bosque local')
    expect(readLocalProfile(storage)?.state.trees.map((tree) => tree.id)).toEqual(['tree-local'])

    leaveAccountProfile(USER, storage, NOW)
    expect(useStore.getState().forests[0]?.name).toBe('Bosque local')
    expect(useStore.getState().trees.map((tree) => tree.id)).toEqual(['tree-local'])
  })

  it('al reanudar una escritura pendiente restaura la cuenta y su metadata', async () => {
    const local = localWithProgress()
    setLocalState(local)
    writeLocalProfile(local, localSyncMark(10), storage)

    const account = remoteWithProgress()
    const accountSync = localSyncMark(700)
    writePendingWrite(USER, account, 4, storage)
    attachPendingSync(accountSync, storage)
    const rpc = mockRpc((fn) =>
      fn === 'save_user_state'
        ? { outcome: 'saved', revision: 5, schema_version: PERSIST_VERSION }
        : { outcome: 'ready', revision: 4 },
    )

    expect(resumePendingCloudUpload(USER)).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(useStore.getState().forests[0]?.name).toBe('Bosque nube')
    expect(readAccountActiveUserId(storage)).toBe(USER)
    expect(readLocalProfile(storage)?.state.forests[0]?.name).toBe('Bosque local')
    expect(readLocalSyncMeta(storage).entityMeta.forests[DEFAULT_FOREST_ID]?.name).toBe(700)
    const saveCall = rpc.mock.calls.find(([fn]) => fn === 'save_user_state')
    expect(saveCall?.[1].p_entity_meta).toMatchObject({
      forests: { [DEFAULT_FOREST_ID]: { name: 700 } },
    })
    expect(readPendingWrite(storage)).toBeNull()

    leaveAccountProfile(USER, storage, NOW)
    expect(useStore.getState().forests[0]?.name).toBe('Bosque local')
  })

  it('migra dispositivos ya conectados usando la copia previa a la nube', () => {
    const backup = localWithProgress()
    storage.setItem(
      `yuyito.pre-cloud-2026-12-17T10-00-00-000Z`,
      JSON.stringify({ state: backup, version: PERSIST_VERSION }),
    )
    writeCloudOwnerId(USER, storage)
    setLocalState(remoteWithProgress())
    writeLocalSyncMeta(localSyncMark(900), storage)

    expect(readLocalProfile(storage)).toBeNull()
    expect(leaveAccountProfile(USER, storage, NOW)).toBe(true)
    expect(useStore.getState().forests[0]?.name).toBe('Bosque local')
    expect(useStore.getState().trees.map((tree) => tree.id)).toEqual(['tree-local'])
    expect(readLocalSyncMeta(storage).entityMeta.forests[DEFAULT_FOREST_ID]).toBeUndefined()
    expect(readAccountActiveUserId(storage)).toBeNull()
  })

  it('cerrar sesión desde auth devuelve el navegador al perfil local', async () => {
    const local = localWithProgress()
    setLocalState(remoteWithProgress())
    writeLocalProfile(local, localSyncMark(10), storage)
    storage.setItem(ACCOUNT_ACTIVE_KEY, JSON.stringify({ userId: USER }))
    mockRpc(() => null)

    await useCloudAuth.getState().signOut()

    expect(useCloudAuth.getState().status).toBe('signed-out')
    expect(useStore.getState().forests[0]?.name).toBe('Bosque local')
    expect(readAccountActiveUserId(storage)).toBeNull()
    expect(storage.getItem(PENDING_KEY)).toBeNull()
    expect(storage.getItem(LOCAL_PROFILE_KEY)).not.toBeNull()
  })

  it('Conservar los datos actuales deja el bosque de la cuenta como perfil local', async () => {
    const local = localWithProgress()
    const account = remoteWithProgress()
    setLocalState(account)
    writeLocalProfile(local, localSyncMark(10), storage)
    storage.setItem(ACCOUNT_ACTIVE_KEY, JSON.stringify({ userId: USER }))
    writeLocalSyncMeta(localSyncMark(700), storage)
    writePendingWrite(USER, account, 4, storage)
    mockRpc(() => null)

    await useCloudAuth.getState().signOut('keep')

    expect(useCloudAuth.getState().status).toBe('signed-out')
    expect(useStore.getState().forests[0]?.name).toBe('Bosque nube')
    expect(useStore.getState().trees.map((tree) => tree.id)).toEqual(['tree-remote'])
    expect(readAccountActiveUserId(storage)).toBeNull()
    const profile = readLocalProfile(storage)
    expect(profile?.state.forests[0]?.name).toBe('Bosque nube')
    expect(profile?.state.trees.map((tree) => tree.id)).toEqual(['tree-remote'])
    expect(profile?.sync.entityMeta.forests[DEFAULT_FOREST_ID]?.name).toBe(700)
    expect(readLocalSyncMeta(storage).entityMeta.forests[DEFAULT_FOREST_ID]?.name).toBe(700)
    const pending = readPendingWrite(storage)
    expect(pending?.userId).toBe(USER)
    expect(pending?.sync?.entityMeta.forests[DEFAULT_FOREST_ID]?.name).toBe(700)
  })

  it('Conservar los datos actuales sobrevive si Auth restaura el local durante el cierre', async () => {
    const local = localWithProgress()
    setLocalState(remoteWithProgress())
    writeLocalProfile(local, localSyncMark(10), storage)
    storage.setItem(ACCOUNT_ACTIVE_KEY, JSON.stringify({ userId: USER }))
    const signOutMock = vi.fn(async () => {
      // Simula el callback de Auth que restaura el perfil local antes de que
      // termine la promesa de cierre de sesión.
      leaveAccountProfile(USER, storage, NOW)
      return { error: null }
    })
    vi.mocked(getSupabase).mockReturnValue({
      auth: { signOut: signOutMock },
    } as never)

    await useCloudAuth.getState().signOut('keep')

    expect(signOutMock).toHaveBeenCalledTimes(1)
    expect(useStore.getState().forests[0]?.name).toBe('Bosque nube')
    expect(readLocalProfile(storage)?.state.forests[0]?.name).toBe('Bosque nube')
    expect(readAccountActiveUserId(storage)).toBeNull()
  })
})
