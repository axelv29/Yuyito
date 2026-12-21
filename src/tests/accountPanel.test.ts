import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/state/cloud/client', () => ({ getSupabase: vi.fn() }))

import { getSupabase } from '@/state/cloud/client'
import {
  LAST_UPLOAD_NEVER,
  SYNC_STATUS_LABELS,
  formatUploadTime,
  lastUploadText,
} from '@/state/cloud/accountPanel'
import {
  DEVICE_KEY,
  DEVICE_LABEL_MAX_LENGTH,
  ensureDeviceIdentity,
  readStoredDeviceIdentity,
  resetDeviceIdentityCache,
} from '@/state/cloud/device'
import { resetOwnershipForTests, updateDeviceLabel } from '@/state/cloud/ownership'
import { useOwnership } from '@/state/cloud/ownershipCore'
import { startCloudSync, stopCloudSync } from '@/state/cloud/sync'
import {
  LAST_UPLOAD_KEY,
  clearLastUpload,
  initialCloudSyncState,
  readLastUpload,
  readLastUploadForUser,
  recordCloudUpload,
  setCloudSyncStatus,
  useCloudSync,
} from '@/state/cloud/syncCore'

const USER = 'user-1'
const UA_CHROME_WINDOWS =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36'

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

beforeEach(() => {
  storage = new MemoryStorage()
  vi.stubGlobal('localStorage', storage)
  vi.stubGlobal('navigator', { onLine: true, userAgent: UA_CHROME_WINDOWS })
  vi.mocked(getSupabase).mockReset()
  vi.mocked(getSupabase).mockReturnValue(null)
  resetDeviceIdentityCache()
  resetOwnershipForTests()
  useOwnership.setState({ device: { id: '', label: '' } })
  useCloudSync.setState(initialCloudSyncState())
})

afterEach(() => {
  stopCloudSync()
  resetOwnershipForTests()
  resetDeviceIdentityCache()
  vi.unstubAllGlobals()
})

describe('nombre del dispositivo (F7)', () => {
  it('propone un nombre automático y lo guarda en yuyito.device sin tocar yuyito', () => {
    const device = ensureDeviceIdentity()
    expect(device.label).toBe('Chrome en Windows')
    expect(device.id.length).toBeGreaterThan(8)
    expect(readStoredDeviceIdentity(storage)).toEqual(device)
    expect(storage.getItem(DEVICE_KEY)).toContain(device.id)
    expect(storage.getItem('yuyito')).toBeNull()
  })

  it('renombra conservando el uuid y actualiza public.devices con register_device si hay sesión', () => {
    const device = ensureDeviceIdentity()
    useOwnership.setState({
      device,
      contract: {
        ...useOwnership.getState().contract,
        hasRemoteActive: true,
        ownerDeviceId: device.id,
        ownerLabel: device.label,
      },
    })
    const rpc = vi.fn(() => Promise.resolve({ data: null, error: null }))
    vi.mocked(getSupabase).mockReturnValue({ rpc } as never)

    const updated = updateDeviceLabel('  Notebook de Ana  ', { syncToCloud: true })

    expect(updated).toEqual({ id: device.id, label: 'Notebook de Ana' })
    expect(readStoredDeviceIdentity(storage)).toEqual(updated)
    expect(useOwnership.getState().device).toEqual(updated)
    expect(useOwnership.getState().contract.ownerLabel).toBe('Notebook de Ana')
    expect(rpc).toHaveBeenCalledTimes(1)
    expect(rpc).toHaveBeenCalledWith('register_device', {
      p_device_id: device.id,
      p_label: 'Notebook de Ana',
    })
    expect(storage.getItem('yuyito')).toBeNull()
  })

  it('sin sesión guarda el nombre solo en este dispositivo', () => {
    const device = ensureDeviceIdentity()
    const rpc = vi.fn(() => Promise.resolve({ data: null, error: null }))
    vi.mocked(getSupabase).mockReturnValue({ rpc } as never)

    const updated = updateDeviceLabel('Escritorio')

    expect(updated).toEqual({ id: device.id, label: 'Escritorio' })
    expect(readStoredDeviceIdentity(storage)?.label).toBe('Escritorio')
    expect(rpc).not.toHaveBeenCalled()
  })

  it('si la nube falla o no está configurada, el nombre local igual queda guardado', async () => {
    const device = ensureDeviceIdentity()
    const rejecting = vi.fn(() => Promise.reject(new Error('Failed to fetch')))
    vi.mocked(getSupabase).mockReturnValue({ rpc: rejecting } as never)

    const first = updateDeviceLabel('Tablet', { syncToCloud: true })
    await Promise.resolve()
    expect(first).toEqual({ id: device.id, label: 'Tablet' })
    expect(readStoredDeviceIdentity(storage)).toEqual(first)
    expect(rejecting).toHaveBeenCalledTimes(1)

    const throwing = vi.fn(() => {
      throw new Error('offline')
    })
    vi.mocked(getSupabase).mockReturnValue({ rpc: throwing } as never)
    const second = updateDeviceLabel('Tablet nueva', { syncToCloud: true })
    expect(second).toEqual({ id: device.id, label: 'Tablet nueva' })
    expect(storage.getItem(DEVICE_KEY)).toContain('Tablet nueva')
    expect(throwing).toHaveBeenCalledTimes(1)
  })

  it('rechaza un nombre vacío y recorta espacios y largo máximo', () => {
    const device = ensureDeviceIdentity()

    expect(updateDeviceLabel('   ')).toBeNull()
    expect(readStoredDeviceIdentity(storage)?.label).toBe('Chrome en Windows')

    const long = updateDeviceLabel(`  ${'x'.repeat(DEVICE_LABEL_MAX_LENGTH + 40)}  `)
    expect(long?.id).toBe(device.id)
    expect(long?.label).toHaveLength(DEVICE_LABEL_MAX_LENGTH)
    expect(readStoredDeviceIdentity(storage)?.id).toBe(device.id)
  })

  it('envía register_device aunque el builder de PostgREST no tenga .catch', async () => {
    const device = ensureDeviceIdentity()
    let sent = false
    const rpc = vi.fn(() => ({
      then(onfulfilled?: (value: unknown) => unknown) {
        sent = true
        return Promise.resolve({ data: null, error: null }).then(onfulfilled)
      },
    }))
    vi.mocked(getSupabase).mockReturnValue({ rpc } as never)

    updateDeviceLabel('Celular', { syncToCloud: true })
    await Promise.resolve()
    await Promise.resolve()

    expect(rpc).toHaveBeenCalledWith('register_device', {
      p_device_id: device.id,
      p_label: 'Celular',
    })
    expect(sent).toBe(true)
  })
})

describe('última subida (F7)', () => {
  const today = new Date(2026, 11, 17, 18, 0, 0).getTime()

  it('sin subidas muestra «Todavía no se subió» y ignora registros de otra cuenta', () => {
    expect(LAST_UPLOAD_NEVER).toBe('Todavía no se subió')
    expect(lastUploadText(null, USER, today)).toBe(LAST_UPLOAD_NEVER)
    expect(lastUploadText({ userId: 'otra', at: today }, USER, today)).toBe(LAST_UPLOAD_NEVER)
    expect(readLastUploadForUser(USER, storage)).toBeNull()
  })

  it('guarda la subida confirmada en yuyito.last-sync fuera de PersistedV10 y la refleja en el store', () => {
    const at = new Date(2026, 11, 17, 14, 32, 0).getTime()
    const record = recordCloudUpload(USER, at, storage)

    expect(record).toEqual({ userId: USER, at })
    expect(readLastUpload(storage)).toEqual(record)
    expect(readLastUploadForUser(USER, storage)).toEqual(record)
    expect(readLastUploadForUser('otra', storage)).toBeNull()
    expect(useCloudSync.getState().lastUpload).toEqual(record)
    expect(storage.getItem('yuyito')).toBeNull()
    expect(storage.getItem(LAST_UPLOAD_KEY)).toContain(USER)
    expect(lastUploadText(record, USER, today)).toBe('Última subida: hoy a las 14:32')
  })

  it('formatea la hora local en español para hoy, ayer y otras fechas', () => {
    const at = (year: number, month: number, day: number, hour: number, minute: number): number =>
      new Date(year, month, day, hour, minute, 0).getTime()

    expect(formatUploadTime(at(2026, 11, 17, 14, 32), today)).toBe('hoy a las 14:32')
    expect(formatUploadTime(at(2026, 11, 16, 9, 5), today)).toBe('ayer a las 09:05')
    expect(formatUploadTime(at(2026, 11, 10, 9, 5), today)).toBe('10 de diciembre a las 09:05')
    expect(formatUploadTime(at(2025, 11, 10, 9, 5), today)).toBe(
      '10 de diciembre de 2025 a las 09:05',
    )
    expect(lastUploadText({ userId: USER, at: at(2026, 11, 16, 9, 5) }, USER, today)).toBe(
      'Última subida: ayer a las 09:05',
    )
  })

  it('descarta registros dañados y se puede borrar el registro local', () => {
    storage.setItem(LAST_UPLOAD_KEY, '{roto')
    expect(readLastUpload(storage)).toBeNull()
    storage.setItem(LAST_UPLOAD_KEY, JSON.stringify({ userId: '', at: 1 }))
    expect(readLastUpload(storage)).toBeNull()
    storage.setItem(LAST_UPLOAD_KEY, JSON.stringify({ userId: USER, at: 'ayer' }))
    expect(readLastUpload(storage)).toBeNull()

    recordCloudUpload(USER, today, storage)
    clearLastUpload(storage)
    expect(readLastUpload(storage)).toBeNull()
    expect(storage.getItem(LAST_UPLOAD_KEY)).toBeNull()
  })

  it('arma la sesión con la última subida de esa cuenta y la oculta al cerrar sesión', () => {
    const at = new Date(2026, 11, 17, 14, 32, 0).getTime()
    recordCloudUpload(USER, at, storage)
    useCloudSync.setState(initialCloudSyncState())

    startCloudSync(USER)
    expect(useCloudSync.getState().lastUpload).toEqual({ userId: USER, at })
    stopCloudSync()
    expect(useCloudSync.getState().lastUpload).toBeNull()

    startCloudSync('user-2')
    expect(useCloudSync.getState().lastUpload).toBeNull()
  })

  it('expone textos para todos los estados de sincronización del panel', () => {
    expect(SYNC_STATUS_LABELS.saved).toBe('Guardado en la nube')
    expect(SYNC_STATUS_LABELS.syncing).toBe('Sincronizando…')
    expect(SYNC_STATUS_LABELS.offline).toContain('Sin conexión')
    expect(SYNC_STATUS_LABELS.error).toContain('No se pudo subir')
    expect(SYNC_STATUS_LABELS.conflict).toContain('Conflicto')

    setCloudSyncStatus('saved')
    expect(useCloudSync.getState()).toMatchObject({ status: 'saved', message: null })
    setCloudSyncStatus('offline', 'detalle')
    expect(useCloudSync.getState()).toMatchObject({ status: 'offline', message: 'detalle' })
    setCloudSyncStatus('syncing')
    expect(useCloudSync.getState()).toMatchObject({ status: 'syncing', message: null })
  })
})
