import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/state/cloud/client', () => ({ getSupabase: vi.fn() }))

import { getSupabase } from '@/state/cloud/client'
import {
  CONFLICT_MESSAGE,
  PRE_CLOUD_PREFIX,
  discardPreCloudBackups,
  ensurePreCloudBackup,
  latestPreCloudBackupKey,
  listPreCloudBackupKeys,
  planAdoption,
  preCloudBackupKey,
  readCloudOwnerId,
  restorePreCloudBackup,
  saveStateToCloud,
  useCloudAdopt,
  writeCloudOwnerId,
} from '@/state/cloud/adopt'
import { handleRemoteRow, resetCloudRead, useCloudRead } from '@/state/cloud/read'
import {
  canonicalStringify,
  composeAdoptedState,
  freshLocalState,
  interpretRemoteRow,
  isPristineState,
  isSyncedWithRemote,
  mergeRemoteWithLocal,
  snapshotPersisted,
} from '@/state/cloud/state'
import { DEFAULT_FOREST_ID, PERSIST_VERSION, STORAGE_KEY, emptyState } from '@/state/persist'
import { useStore } from '@/state/store'
import {
  DEFAULT_DISPLAY_SETTINGS,
  type PersistedV10,
  type SessionPlan,
  type Tree,
} from '@/state/types'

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

function makePlan(id: string, completedPomodoros: number, focusElapsedMin: number): SessionPlan {
  return {
    id,
    forestId: DEFAULT_FOREST_ID,
    title: `Sesión ${id}`,
    description: null,
    tasks: [],
    focusMin: 25,
    breakMin: 5,
    targetPomodoros: 4,
    completedPomodoros,
    mode: 'breaks',
    planting: [],
    focusElapsedMin,
    createdAt: NOW - 10_000,
    finishedAt: null,
  }
}

class MemoryStorage implements Storage {
  private data = new Map<string, string>()
  failKeyPrefix: string | null = null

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
    if (this.failKeyPrefix && key.startsWith(this.failKeyPrefix)) {
      throw new Error('quota')
    }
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

type RpcHandler = (fn: string, args?: Record<string, unknown>) => unknown

function mockSupabase(handler: RpcHandler) {
  const rpc = vi.fn(async (fn: string, args?: Record<string, unknown>) => {
    try {
      return { data: await handler(fn, args), error: null }
    } catch (error) {
      return { data: null, error: { message: error instanceof Error ? error.message : 'fallo' } }
    }
  })
  vi.mocked(getSupabase).mockReturnValue({ rpc } as never)
  return rpc
}

function saved(revision: number) {
  return { outcome: 'saved', revision, schema_version: PERSIST_VERSION }
}

beforeEach(() => {
  storage = new MemoryStorage()
  vi.stubGlobal('localStorage', storage)
  vi.mocked(getSupabase).mockReset()
  vi.mocked(getSupabase).mockReturnValue(null)
  resetCloudRead()
  setLocalState(emptyState())
})

afterEach(() => {
  useCloudAdopt.setState({
    offer: null,
    selected: null,
    busy: false,
    error: null,
    backupKey: null,
  })
  vi.unstubAllGlobals()
})

describe('planAdoption', () => {
  const remoteData = remoteWithProgress()

  it('baja sin preguntar en un dispositivo sin progreso', () => {
    const plan = planAdoption({
      local: emptyState(),
      remote: { kind: 'valid', state: remoteData },
      revision: 3,
      schemaVersion: PERSIST_VERSION,
      ownerId: null,
      userId: USER,
    })
    expect(plan).toEqual({ action: 'adopt', state: remoteData })
  })

  it('ofrece solo subir cuando hay progreso local y la nube está vacía', () => {
    const plan = planAdoption({
      local: localWithProgress(),
      remote: { kind: 'empty' },
      revision: 1,
      schemaVersion: 0,
      ownerId: null,
      userId: USER,
    })
    expect(plan.action).toBe('ask')
    if (plan.action === 'ask') {
      expect(plan.offer.remoteKind).toBe('empty')
      expect(plan.offer.recommended).toBe('upload-local')
      expect(plan.offer.options.map((option) => option.value)).toEqual(['upload-local'])
      expect(plan.offer.otherAccount).toBe(false)
      expect(plan.offer.remoteState).toBeNull()
    }
  })

  it('trata una fila con bosque pero sin progreso como nube vacía', () => {
    const pristineRemote = emptyState()
    const plan = planAdoption({
      local: localWithProgress(),
      remote: { kind: 'valid', state: pristineRemote },
      revision: 2,
      schemaVersion: PERSIST_VERSION,
      ownerId: USER,
      userId: USER,
    })
    expect(plan.action).toBe('ask')
    if (plan.action === 'ask') {
      expect(plan.offer.remoteKind).toBe('empty')
      expect(plan.offer.options.map((option) => option.value)).toEqual(['upload-local'])
    }
  })

  it('con datos en los dos lados ofrece fusionar, usar la nube o subir', () => {
    const plan = planAdoption({
      local: localWithProgress(),
      remote: { kind: 'valid', state: remoteData },
      revision: 7,
      schemaVersion: PERSIST_VERSION,
      ownerId: USER,
      userId: USER,
    })
    expect(plan.action).toBe('ask')
    if (plan.action === 'ask') {
      expect(plan.offer.options.map((option) => option.value)).toEqual([
        'merge',
        'use-cloud',
        'upload-local',
      ])
      expect(plan.offer.recommended).toBe('merge')
      expect(plan.offer.remoteKind).toBe('data')
      expect(plan.offer.remoteRevision).toBe(7)
      expect(plan.offer.remoteState).toBe(remoteData)
      expect(plan.offer.otherAccount).toBe(false)
    }
  })

  it('si el dispositivo es de otra cuenta recomienda usar la nube o empezar de cero', () => {
    const withData = planAdoption({
      local: localWithProgress(),
      remote: { kind: 'valid', state: remoteData },
      revision: 4,
      schemaVersion: PERSIST_VERSION,
      ownerId: OTHER_USER,
      userId: USER,
    })
    expect(withData.action).toBe('ask')
    if (withData.action === 'ask') {
      expect(withData.offer.otherAccount).toBe(true)
      expect(withData.offer.recommended).toBe('use-cloud')
      expect(withData.offer.options.map((option) => option.value)).toEqual([
        'use-cloud',
        'merge',
        'upload-local',
      ])
    }

    const empty = planAdoption({
      local: localWithProgress(),
      remote: { kind: 'empty' },
      revision: 1,
      schemaVersion: 0,
      ownerId: OTHER_USER,
      userId: USER,
    })
    expect(empty.action).toBe('ask')
    if (empty.action === 'ask') {
      expect(empty.offer.otherAccount).toBe(true)
      expect(empty.offer.recommended).toBe('start-fresh')
      expect(empty.offer.options.map((option) => option.value)).toEqual([
        'start-fresh',
        'upload-local',
      ])
    }
  })

  it('no pregunta si el dispositivo ya está sincronizado con la nube', () => {
    const local: PersistedV10 = {
      ...remoteData,
      display: { ...DEFAULT_DISPLAY_SETTINGS, themeMode: 'night' },
      streakIntroShownOn: '2026-12-16',
    }
    const plan = planAdoption({
      local,
      remote: { kind: 'valid', state: remoteData },
      revision: 5,
      schemaVersion: PERSIST_VERSION,
      ownerId: OTHER_USER,
      userId: USER,
    })
    expect(plan).toEqual({ action: 'none', markOwner: true })
  })

  it('no toca nada ante una fila inválida o futura', () => {
    for (const remote of [
      { kind: 'invalid' as const },
      { kind: 'future' as const, version: PERSIST_VERSION + 1 },
    ]) {
      expect(
        planAdoption({
          local: localWithProgress(),
          remote,
          revision: null,
          schemaVersion: PERSIST_VERSION,
          ownerId: null,
          userId: USER,
        }),
      ).toEqual({ action: 'none', markOwner: false })
    }
  })
})

describe('estado sincronizable y fusión provisional de F2', () => {
  it('separa el guardado persistido del estado de runtime', () => {
    const runtime = {
      ...localWithProgress(),
      pendingBreak: true,
      notice: { kind: 'info', text: 'x' },
    }
    const snapshot = snapshotPersisted(runtime as PersistedV10)
    expect(Object.keys(snapshot)).toEqual([
      'version',
      'forests',
      'activeForestId',
      'trees',
      'sessions',
      'plans',
      'active',
      'activePlanId',
      'settings',
      'display',
      'streakIntroShownOn',
    ])
    expect('pendingBreak' in snapshot).toBe(false)
  })

  it('el JSON canónico ignora el orden de las claves', () => {
    expect(canonicalStringify({ b: 1, a: { d: 2, c: 3 } })).toBe(
      canonicalStringify({ a: { c: 3, d: 2 }, b: 1 }),
    )
    expect(isSyncedWithRemote(remoteWithProgress(), { ...remoteWithProgress() })).toBe(true)
  })

  it('el tema y la racha locales no cuentan como desincronización', () => {
    const base = remoteWithProgress()
    const local: PersistedV10 = {
      ...base,
      display: { ...DEFAULT_DISPLAY_SETTINGS, themeMode: 'night', showCountdown: false },
      streakIntroShownOn: '2026-12-16',
    }
    expect(isSyncedWithRemote(local, base)).toBe(true)
    expect(isSyncedWithRemote(localWithProgress(), base)).toBe(false)
  })

  it('fusiona por id sin perder árboles ni sesiones y dirime colisiones', () => {
    const local: PersistedV10 = {
      ...emptyState(),
      forests: [
        ...emptyState().forests,
        {
          ...emptyState().forests[0],
          id: 'forest-otro',
          name: 'Otro bosque',
        },
      ],
      trees: [
        LOCAL_TREE,
        {
          ...LOCAL_TREE,
          id: 'tree-choque',
          sessionId: 'session-choque',
          cell: { col: 3, row: 3 },
          state: 'growing',
          stage: 1,
          accumulatedFocusMin: 10,
        },
        {
          ...LOCAL_TREE,
          id: 'tree-local-maduro',
          sessionId: 'session-maduro',
          cell: { col: 4, row: 4 },
          state: 'mature',
          stage: 4,
        },
      ],
      plans: [makePlan('plan-local', 1, 25), makePlan('plan-remoto-gana', 1, 25)],
      activePlanId: 'plan-local',
    }
    const remote: PersistedV10 = {
      ...emptyState(),
      trees: [
        REMOTE_TREE,
        {
          ...LOCAL_TREE,
          id: 'tree-choque',
          sessionId: 'session-choque',
          cell: { col: 3, row: 3 },
          state: 'growing',
          stage: 3,
          accumulatedFocusMin: 25,
        },
        {
          ...REMOTE_TREE,
          id: 'tree-local-maduro',
          sessionId: 'session-maduro',
          cell: { col: 4, row: 4 },
          state: 'growing',
          stage: 2,
        },
      ],
      plans: [makePlan('plan-remoto', 2, 25), makePlan('plan-remoto-gana', 2, 50)],
      activeForestId: 'forest-remoto',
    }

    const merged = mergeRemoteWithLocal(local, remote)
    expect(merged.forests.map((forest) => forest.id)).toContain('forest-otro')
    expect(merged.trees.map((tree) => tree.id)).toEqual(
      expect.arrayContaining(['tree-local', 'tree-remote', 'tree-choque', 'tree-local-maduro']),
    )
    const choque = merged.trees.find((tree) => tree.id === 'tree-choque')
    expect(choque?.accumulatedFocusMin).toBe(25)
    expect(choque?.stage).toBe(3)
    expect(merged.trees.find((tree) => tree.id === 'tree-local-maduro')?.state).toBe('mature')
    expect(merged.trees.find((tree) => tree.id === 'tree-remote')?.sessionId).toBe('session-remote')
    expect(merged.plans.find((plan) => plan.id === 'plan-remoto-gana')?.completedPomodoros).toBe(2)
    expect(merged.plans.find((plan) => plan.id === 'plan-remoto')?.id).toBe('plan-remoto')
    expect(merged.activeForestId).toBe(DEFAULT_FOREST_ID)
    expect(merged.activePlanId).toBe('plan-local')
    expect(merged.display).toEqual(local.display)
  })

  it('prefiere el bosque activo y el plan activo locales, y cae al remoto si no existen', () => {
    const local = {
      ...localWithProgress(),
      activeForestId: 'forest-borrado',
      activePlanId: 'plan-raro',
    }
    const remote = {
      ...remoteWithProgress(),
      activeForestId: 'forest-remoto-valido',
      forests: [
        ...remoteWithProgress().forests,
        { ...emptyState().forests[0], id: 'forest-remoto-valido', name: 'Remoto' },
      ],
      activePlanId: 'plan-remoto',
      plans: [makePlan('plan-remoto', 1, 25)],
    }
    const merged = mergeRemoteWithLocal(local, remote)
    expect(merged.activeForestId).toBe('forest-remoto-valido')
    expect(merged.activePlanId).toBe('plan-remoto')
  })

  it('freshLocalState limpia el progreso pero conserva tema y racha', () => {
    const local: PersistedV10 = {
      ...localWithProgress(),
      display: { ...DEFAULT_DISPLAY_SETTINGS, themeMode: 'night' },
      streakIntroShownOn: '2026-12-16',
    }
    const fresh = freshLocalState(local)
    expect(isPristineState(fresh)).toBe(true)
    expect(fresh.forests[0].name).toBe('Mi bosque')
    expect(fresh.display.themeMode).toBe('night')
    expect(fresh.streakIntroShownOn).toBe('2026-12-16')
  })
})

describe('respaldo local previo a la nube y dueño del guardado', () => {
  it('crea la copia una sola vez antes de escribir y permite restaurarla o descartarla', () => {
    storage.setItem(STORAGE_KEY, 'local-raw-1')
    const first = ensurePreCloudBackup(storage, NOW)
    expect(first.failed).toBe(false)
    expect(first.key).toBe(preCloudBackupKey(NOW))
    expect(storage.getItem(first.key ?? '')).toBe('local-raw-1')

    storage.setItem(STORAGE_KEY, 'local-raw-2')
    const second = ensurePreCloudBackup(storage, NOW + 60_000)
    expect(second.key).toBe(first.key)
    expect(storage.getItem(first.key ?? '')).toBe('local-raw-1')

    storage.setItem(STORAGE_KEY, 'local-cambiado')
    expect(restorePreCloudBackup(storage)).toBe(true)
    expect(storage.getItem(STORAGE_KEY)).toBe('local-raw-1')
    expect(listPreCloudBackupKeys(storage)).toEqual([])

    storage.setItem(STORAGE_KEY, 'local-raw-3')
    const third = ensurePreCloudBackup(storage, NOW + 120_000)
    expect(latestPreCloudBackupKey(storage)).toBe(third.key)
    discardPreCloudBackups(storage)
    expect(listPreCloudBackupKeys(storage)).toEqual([])
    expect(latestPreCloudBackupKey(storage)).toBeNull()
  })

  it('ordena las copias por clave y falla si no puede guardar', () => {
    storage.setItem('yuyito.pre-cloud-2026-12-17T09-00-00-000Z', 'a')
    storage.setItem('yuyito.pre-cloud-2026-12-17T10-00-00-000Z', 'b')
    storage.setItem('otra-clave', 'c')
    expect(listPreCloudBackupKeys(storage)).toHaveLength(2)
    expect(latestPreCloudBackupKey(storage)).toBe('yuyito.pre-cloud-2026-12-17T10-00-00-000Z')

    discardPreCloudBackups(storage)
    storage.setItem(STORAGE_KEY, 'raw')
    storage.failKeyPrefix = PRE_CLOUD_PREFIX
    expect(ensurePreCloudBackup(storage, NOW).failed).toBe(true)
    expect(ensurePreCloudBackup(null, NOW).failed).toBe(true)
  })

  it('guarda y lee la cuenta dueña del guardado local', () => {
    expect(readCloudOwnerId(storage)).toBeNull()
    writeCloudOwnerId(USER, storage)
    expect(readCloudOwnerId(storage)).toBe(USER)
    storage.setItem('yuyito.cloud-owner', '{"userId":""}')
    expect(readCloudOwnerId(storage)).toBeNull()
    storage.setItem('yuyito.cloud-owner', 'no-json')
    expect(readCloudOwnerId(storage)).toBeNull()
  })
})

describe('lectura con progreso local (F2)', () => {
  beforeEach(() => {
    setLocalState(localWithProgress())
  })

  it('pregunta cuando hay datos en los dos lados y no toca los locales', () => {
    handleRemoteRow(
      { state: remoteWithProgress(), schema_version: PERSIST_VERSION, revision: 7 },
      NOW,
      USER,
    )
    const offer = useCloudAdopt.getState().offer
    expect(offer?.remoteKind).toBe('data')
    expect(offer?.recommended).toBe('merge')
    expect(offer?.options.map((option) => option.value)).toEqual([
      'merge',
      'use-cloud',
      'upload-local',
    ])
    expect(offer?.remoteRevision).toBe(7)
    expect(useCloudAdopt.getState().selected).toBe('merge')
    expect(useStore.getState().forests[0].name).toBe('Bosque local')
    expect(useStore.getState().trees).toHaveLength(1)
    expect(useCloudRead.getState().phase).toBe('done')
    expect(useCloudRead.getState().writesBlocked).toBe(false)
  })

  it('ofrece subir cuando la nube está vacía y el dispositivo tiene progreso', () => {
    handleRemoteRow({ state: {}, schema_version: 0, revision: 1 }, NOW, USER)
    const offer = useCloudAdopt.getState().offer
    expect(offer?.remoteKind).toBe('empty')
    expect(offer?.recommended).toBe('upload-local')
    expect(offer?.options.map((option) => option.value)).toEqual(['upload-local'])
    expect(offer?.remoteState).toBeNull()
  })

  it('ofrece empezar de cero cuando el dispositivo es de otra cuenta y la nube está vacía', () => {
    writeCloudOwnerId(OTHER_USER)
    handleRemoteRow({ state: {}, schema_version: 0, revision: 1 }, NOW, USER)
    const offer = useCloudAdopt.getState().offer
    expect(offer?.otherAccount).toBe(true)
    expect(offer?.recommended).toBe('start-fresh')
    expect(offer?.options.map((option) => option.value)).toEqual(['start-fresh', 'upload-local'])
  })

  it('avisa que la fila dañada se recuperó junto con la oferta', () => {
    const brokenRemote = {
      ...remoteWithProgress(),
      trees: [...remoteWithProgress().trees, { id: 'roto' }],
    }
    handleRemoteRow(
      { state: brokenRemote, schema_version: PERSIST_VERSION, revision: 3 },
      NOW,
      USER,
    )
    expect(useCloudAdopt.getState().offer?.recovered).toBe(true)
    expect(useCloudRead.getState().notice).toEqual({ kind: 'recovered' })
  })

  it('descarta la oferta al cerrar o cambiar de cuenta sin tocar los datos', () => {
    handleRemoteRow(
      { state: remoteWithProgress(), schema_version: PERSIST_VERSION, revision: 7 },
      NOW,
      USER,
    )
    expect(useCloudAdopt.getState().offer).not.toBeNull()
    resetCloudRead()
    expect(useCloudAdopt.getState().offer).toBeNull()
    expect(useStore.getState().forests[0].name).toBe('Bosque local')
    expect(useStore.getState().trees).toHaveLength(1)
  })
})

describe('elegir qué hacer con los datos (F2)', () => {
  function openRemoteChoice(revision = 7) {
    setLocalState({
      ...localWithProgress(),
      display: { ...DEFAULT_DISPLAY_SETTINGS, themeMode: 'night' },
    })
    handleRemoteRow(
      { state: remoteWithProgress(), schema_version: PERSIST_VERSION, revision },
      NOW,
      USER,
    )
    expect(useCloudAdopt.getState().offer).not.toBeNull()
  }

  it('crea la copia local antes de cualquier escritura y deja elegir en dos pasos', () => {
    openRemoteChoice()
    const before = storage.getItem(STORAGE_KEY)
    expect(before).not.toBeNull()
    // Hasta confirmar con choose, el guardado local no cambió.
    expect(storage.getItem(STORAGE_KEY)).toBe(before)
    expect(listPreCloudBackupKeys(storage)).toEqual([])
    useCloudAdopt.getState().setSelected('use-cloud')
    expect(useCloudAdopt.getState().selected).toBe('use-cloud')
    expect(listPreCloudBackupKeys(storage)).toEqual([])
  })

  it('usar los de la nube respalda lo local, no sube nada y aplica la nube', async () => {
    openRemoteChoice()
    const rpc = mockSupabase(() => saved(8))
    await useCloudAdopt.getState().choose('use-cloud')

    expect(rpc).not.toHaveBeenCalled()
    const keys = listPreCloudBackupKeys(storage)
    expect(keys).toHaveLength(1)
    expect(storage.getItem(keys[0])).toContain('Bosque local')
    expect(useStore.getState().forests[0].name).toBe('Bosque nube')
    expect(useStore.getState().trees.map((tree) => tree.id)).toEqual(['tree-remote'])
    expect(useStore.getState().display.themeMode).toBe('night')
    expect(readCloudOwnerId(storage)).toBe(USER)
    expect(useCloudAdopt.getState().offer).toBeNull()
    expect(useCloudAdopt.getState().backupKey).toBe(keys[0])
  })

  it('subir los de este dispositivo manda el estado local sin cambiarlo', async () => {
    openRemoteChoice()
    let backupExistedDuringUpload = false
    const rpc = mockSupabase((fn, args) => {
      if (fn === 'save_user_state') {
        backupExistedDuringUpload = listPreCloudBackupKeys(storage).length === 1
        expect(args?.p_expected_revision).toBe(7)
        expect(args?.p_schema_version).toBe(PERSIST_VERSION)
        const uploaded = args?.p_state as PersistedV10
        expect(uploaded.forests[0].name).toBe('Bosque local')
        expect(uploaded.trees.map((tree) => tree.id)).toEqual(['tree-local'])
        expect(Object.keys(uploaded)).not.toContain('pendingBreak')
        return saved(8)
      }
      throw new Error(`RPC inesperada: ${fn}`)
    })
    await useCloudAdopt.getState().choose('upload-local')

    expect(rpc).toHaveBeenCalledTimes(1)
    expect(backupExistedDuringUpload).toBe(true)
    expect(useStore.getState().forests[0].name).toBe('Bosque local')
    expect(useStore.getState().trees.map((tree) => tree.id)).toEqual(['tree-local'])
    expect(readCloudOwnerId(storage)).toBe(USER)
    expect(useCloudAdopt.getState().offer).toBeNull()
  })

  it('fusionar sube la unión y recién con la confirmación aplica la fusión local', async () => {
    openRemoteChoice()
    const uploaded: { state: PersistedV10 | null } = { state: null }
    mockSupabase((fn, args) => {
      if (fn === 'save_user_state') {
        uploaded.state = args?.p_state as PersistedV10
        return saved(8)
      }
      throw new Error(`RPC inesperada: ${fn}`)
    })
    await useCloudAdopt.getState().choose('merge')

    expect(uploaded.state?.trees.map((tree) => tree.id)).toEqual(['tree-local', 'tree-remote'])
    expect(useStore.getState().forests[0].name).toBe('Bosque local')
    expect(useStore.getState().trees.map((tree) => tree.id)).toEqual(['tree-local', 'tree-remote'])
    expect(useStore.getState().display.themeMode).toBe('night')
    expect(readCloudOwnerId(storage)).toBe(USER)
    expect(useCloudAdopt.getState().offer).toBeNull()
  })

  it('si la subida falla no cambia los datos locales y deja reintentar', async () => {
    openRemoteChoice()
    mockSupabase((fn) => {
      if (fn === 'save_user_state') {
        throw new Error('Failed to fetch')
      }
      throw new Error(`RPC inesperada: ${fn}`)
    })
    await useCloudAdopt.getState().choose('merge')

    expect(useStore.getState().forests[0].name).toBe('Bosque local')
    expect(useStore.getState().trees.map((tree) => tree.id)).toEqual(['tree-local'])
    expect(useCloudAdopt.getState().offer).not.toBeNull()
    expect(useCloudAdopt.getState().busy).toBe(false)
    expect(useCloudAdopt.getState().error).toContain('No pudimos conectarnos')
    expect(readCloudOwnerId(storage)).toBeNull()
  })

  it('si no puede guardar la copia local no escribe nada', async () => {
    openRemoteChoice()
    const rpc = mockSupabase(() => saved(8))
    storage.failKeyPrefix = PRE_CLOUD_PREFIX
    await useCloudAdopt.getState().choose('upload-local')

    expect(rpc).not.toHaveBeenCalled()
    expect(useStore.getState().forests[0].name).toBe('Bosque local')
    expect(useCloudAdopt.getState().offer).not.toBeNull()
    expect(useCloudAdopt.getState().error).toContain('copia local')
  })

  it('empezar de cero borra el progreso ajeno tras respaldarlo', async () => {
    writeCloudOwnerId(OTHER_USER)
    setLocalState({
      ...localWithProgress(),
      display: { ...DEFAULT_DISPLAY_SETTINGS, themeMode: 'night' },
    })
    handleRemoteRow({ state: {}, schema_version: 0, revision: 1 }, NOW, USER)
    expect(useCloudAdopt.getState().offer?.recommended).toBe('start-fresh')

    const rpc = mockSupabase(() => saved(2))
    await useCloudAdopt.getState().choose('start-fresh')

    expect(rpc).not.toHaveBeenCalled()
    expect(isPristineState(useStore.getState())).toBe(true)
    expect(useStore.getState().forests[0].name).toBe('Mi bosque')
    expect(useStore.getState().trees).toHaveLength(0)
    expect(useStore.getState().display.themeMode).toBe('night')
    const keys = listPreCloudBackupKeys(storage)
    expect(keys).toHaveLength(1)
    expect(storage.getItem(keys[0])).toContain('Bosque local')
    expect(readCloudOwnerId(storage)).toBe(USER)
    expect(useCloudAdopt.getState().offer).toBeNull()
  })

  it('Ahora no cierra la oferta sin tocar datos ni crear copias', () => {
    openRemoteChoice()
    useCloudAdopt.getState().defer()
    expect(useCloudAdopt.getState().offer).toBeNull()
    expect(listPreCloudBackupKeys(storage)).toEqual([])
    expect(useStore.getState().forests[0].name).toBe('Bosque local')
  })

  it('un conflicto en la subida vuelve a ofrecer opciones con la nube nueva', async () => {
    openRemoteChoice(7)
    const newerRemote = {
      ...remoteWithProgress(),
      forests: [{ ...emptyState().forests[0], name: 'Nube más nueva' }],
    }
    let calls = 0
    mockSupabase((fn, args) => {
      if (fn !== 'save_user_state') {
        throw new Error(`RPC inesperada: ${fn}`)
      }
      calls += 1
      expect(args?.p_expected_revision).toBe(7)
      return {
        outcome: 'conflict',
        revision: 8,
        schema_version: PERSIST_VERSION,
        state: newerRemote,
      }
    })
    await useCloudAdopt.getState().choose('upload-local')

    expect(calls).toBe(1)
    const state = useCloudAdopt.getState()
    expect(state.offer?.remoteRevision).toBe(8)
    expect(state.offer?.remoteState?.forests[0].name).toBe('Nube más nueva')
    expect(state.selected).toBe('merge')
    expect(state.error).toBe(CONFLICT_MESSAGE)
    expect(state.busy).toBe(false)
    expect(useStore.getState().forests[0].name).toBe('Bosque local')
  })

  it('si la nube responde que los datos son demasiado grandes lo explica sin tocar lo local', async () => {
    openRemoteChoice(7)
    mockSupabase((fn) => {
      if (fn === 'save_user_state') {
        return { outcome: 'too_large', bytes: 5 * 1024 * 1024, limit: 4 * 1024 * 1024 }
      }
      throw new Error(`RPC inesperada: ${fn}`)
    })
    await useCloudAdopt.getState().choose('upload-local')

    expect(useStore.getState().forests[0].name).toBe('Bosque local')
    expect(useCloudAdopt.getState().offer).not.toBeNull()
    expect(useCloudAdopt.getState().error).toContain('4,0 MB')
    expect(useCloudAdopt.getState().error).toContain('No se subió nada')
  })

  it('si la nube es de una versión más nueva bloquea escrituras y avisa', async () => {
    openRemoteChoice(7)
    mockSupabase((fn) => {
      if (fn === 'save_user_state') {
        return { outcome: 'version_too_old', revision: 8, schema_version: PERSIST_VERSION + 1 }
      }
      throw new Error(`RPC inesperada: ${fn}`)
    })
    await useCloudAdopt.getState().choose('upload-local')

    expect(useCloudRead.getState().writesBlocked).toBe(true)
    expect(useCloudRead.getState().notice).toEqual({
      kind: 'future',
      version: PERSIST_VERSION + 1,
    })
    expect(useCloudAdopt.getState().offer).toBeNull()
    expect(useStore.getState().forests[0].name).toBe('Bosque local')
  })

  it('una confirmación que llega tarde tras cambiar de cuenta se descarta', async () => {
    openRemoteChoice(7)
    const pendingRpc: { resolve: ((value: unknown) => void) | null } = { resolve: null }
    const rpc = vi.fn((fn: string) => {
      if (fn !== 'save_user_state') {
        return Promise.resolve({ data: null, error: { message: 'no' } })
      }
      return new Promise((resolve) => {
        pendingRpc.resolve = resolve
      })
    })
    vi.mocked(getSupabase).mockReturnValue({ rpc } as never)

    const pending = useCloudAdopt.getState().choose('merge')
    await Promise.resolve()
    resetCloudRead()
    pendingRpc.resolve?.({ data: saved(8), error: null })
    await pending

    expect(useStore.getState().forests[0].name).toBe('Bosque local')
    expect(useStore.getState().trees.map((tree) => tree.id)).toEqual(['tree-local'])
    expect(useCloudAdopt.getState().offer).toBeNull()
  })
})

describe('saveStateToCloud', () => {
  it('si falta la fila la crea y reintenta con la revisión nueva', async () => {
    const state = localWithProgress()
    const calls: string[] = []
    const rpc = mockSupabase((fn, args) => {
      calls.push(fn)
      if (fn === 'ensure_user_state') {
        return { outcome: 'ready', revision: 4, schema_version: 0 }
      }
      if (fn === 'save_user_state') {
        if ((args?.p_expected_revision as number) === 4 && calls.length <= 3) {
          return { outcome: 'missing' }
        }
        return saved(5)
      }
      throw new Error(`RPC inesperada: ${fn}`)
    })

    const result = await saveStateToCloud(null, state)
    expect(result).toEqual({ kind: 'saved', revision: 5 })
    expect(calls).toEqual([
      'ensure_user_state',
      'save_user_state',
      'ensure_user_state',
      'save_user_state',
    ])
    expect(rpc).toHaveBeenCalledTimes(4)
  })

  it('si el conflicto trae exactamente lo que subimos, lo cuenta como guardado', async () => {
    const state = localWithProgress()
    mockSupabase((fn) => {
      if (fn === 'save_user_state') {
        return {
          outcome: 'conflict',
          revision: 9,
          schema_version: PERSIST_VERSION,
          state: { ...state, display: { ...state.display, themeMode: 'night' } },
        }
      }
      throw new Error(`RPC inesperada: ${fn}`)
    })
    const result = await saveStateToCloud(8, state)
    expect(result).toEqual({ kind: 'saved', revision: 9 })
  })

  it('un conflicto con datos distintos devuelve el estado remoto nuevo', async () => {
    const state = localWithProgress()
    const remote = remoteWithProgress()
    mockSupabase((fn) => {
      if (fn === 'save_user_state') {
        return {
          outcome: 'conflict',
          revision: 9,
          schema_version: PERSIST_VERSION,
          state: remote,
        }
      }
      throw new Error(`RPC inesperada: ${fn}`)
    })
    const result = await saveStateToCloud(8, state)
    expect(result).toMatchObject({ kind: 'conflict', revision: 9 })
  })

  it('una sesión vencida pide volver a entrar y no toca los datos', async () => {
    mockSupabase((fn) => {
      if (fn === 'save_user_state') {
        return { outcome: 'unauthenticated' }
      }
      throw new Error(`RPC inesperada: ${fn}`)
    })
    const result = await saveStateToCloud(8, localWithProgress())
    expect(result.kind).toBe('failed')
    if (result.kind === 'failed') {
      expect(result.message).toContain('sesión venció')
    }
  })

  it('sin configuración de nube devuelve error claro', async () => {
    const result = await saveStateToCloud(8, localWithProgress())
    expect(result).toMatchObject({ kind: 'failed' })
  })
})

describe('interpretación de filas para F2', () => {
  it('sigue rescatando y validando como F3', () => {
    expect(interpretRemoteRow({ schema_version: 0, state: {} })).toEqual({ kind: 'empty' })
    expect(
      interpretRemoteRow({ schema_version: PERSIST_VERSION, state: remoteWithProgress() }),
    ).toEqual({ kind: 'valid', state: remoteWithProgress() })
    expect(
      interpretRemoteRow({
        schema_version: PERSIST_VERSION + 1,
        state: remoteWithProgress(),
      }),
    ).toEqual({ kind: 'future', version: PERSIST_VERSION + 1 })
    expect(
      composeAdoptedState(remoteWithProgress(), {
        ...emptyState(),
        streakIntroShownOn: '2026-12-16',
      }).streakIntroShownOn,
    ).toBe('2026-12-16')
  })
})
