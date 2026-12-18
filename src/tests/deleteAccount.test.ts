import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/state/cloud/client', () => ({ getSupabase: vi.fn() }))

import { getSupabase } from '@/state/cloud/client'
import { CLOUD_OWNER_KEY } from '@/state/cloud/adopt'
import { useCloudAuth } from '@/state/cloud/auth'
import {
  CLOUD_NOT_CONFIGURED_ERROR,
  DELETE_ACCOUNT_ERROR_MESSAGES,
  DELETE_ACCOUNT_FUNCTION,
  classifyDeleteAccountError,
  clearAccountSyncKeys,
  deleteAccountErrorMessage,
  deleteCloudAccount,
} from '@/state/cloud/deleteAccount'
import { resetOwnershipForTests } from '@/state/cloud/ownership'
import { useOwnership } from '@/state/cloud/ownershipCore'
import { resetCloudRead } from '@/state/cloud/read'
import {
  LAST_UPLOAD_KEY,
  PENDING_KEY,
  initialCloudSyncState,
  useCloudSync,
} from '@/state/cloud/syncCore'

const USER = 'user-1'
const ACCOUNT = {
  id: USER,
  email: 'ana@example.com',
  name: 'Ana',
  avatarUrl: null,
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

function seedStorage(): void {
  storage.setItem('yuyito', JSON.stringify({ state: { version: 10 }, version: 10 }))
  storage.setItem('yuyito.device', JSON.stringify({ id: 'dev-1', label: 'Notebook' }))
  storage.setItem('yuyito.sync', JSON.stringify({ version: 1, entityMeta: {}, tombstones: {} }))
  storage.setItem(CLOUD_OWNER_KEY, JSON.stringify({ userId: USER }))
  storage.setItem(PENDING_KEY, JSON.stringify({ userId: USER, state: {}, revision: 1 }))
  storage.setItem(LAST_UPLOAD_KEY, JSON.stringify({ userId: USER, at: 1000 }))
  storage.setItem(
    'yuyito.pre-cloud-2026-12-17T10-00-00-000Z',
    JSON.stringify({ state: { version: 10 }, version: 10 }),
  )
}

function signInState(): void {
  useCloudAuth.setState({
    status: 'signed-in',
    account: ACCOUNT,
    busy: false,
    error: null,
    rowState: 'ready',
    rowError: null,
  })
}

function mockSupabase(overrides: {
  invoke?: ReturnType<typeof vi.fn>
  signOut?: ReturnType<typeof vi.fn>
}): void {
  const invoke = overrides.invoke ?? vi.fn()
  const signOut = overrides.signOut ?? vi.fn(() => Promise.resolve({ error: null }))
  vi.mocked(getSupabase).mockReturnValue({
    functions: { invoke },
    auth: { signOut },
  } as never)
}

function httpError(status: number, message = 'Edge Function returned a non-2xx status code') {
  return {
    name: 'FunctionsHttpError',
    message,
    context: { status },
  }
}

beforeEach(() => {
  storage = new MemoryStorage()
  vi.stubGlobal('localStorage', storage)
  vi.stubGlobal('navigator', { onLine: true })
  seedStorage()
  vi.mocked(getSupabase).mockReset()
  vi.mocked(getSupabase).mockReturnValue(null)
  signInState()
  useCloudSync.setState(initialCloudSyncState())
})

afterEach(() => {
  resetCloudRead()
  resetOwnershipForTests()
  useOwnership.setState({ device: { id: '', label: '' } })
  useCloudAuth.setState({
    status: 'disabled',
    account: null,
    busy: false,
    error: null,
    rowState: 'idle',
    rowError: null,
  })
  useCloudSync.setState(initialCloudSyncState())
  vi.unstubAllGlobals()
})

describe('borrar cuenta (F8)', () => {
  it('invoca la Edge Function, cierra sesión, limpia claves de sync y conserva los datos locales', async () => {
    const invoke = vi.fn(() => Promise.resolve({ data: { ok: true }, error: null }))
    const signOut = vi.fn(() => Promise.resolve({ error: null }))
    mockSupabase({ invoke, signOut })

    const result = await deleteCloudAccount(storage)

    expect(result).toEqual({ ok: true })
    expect(invoke).toHaveBeenCalledTimes(1)
    expect(invoke).toHaveBeenCalledWith(DELETE_ACCOUNT_FUNCTION, { method: 'POST' })
    expect(signOut).toHaveBeenCalledTimes(1)
    expect(useCloudAuth.getState().status).toBe('signed-out')
    expect(useCloudAuth.getState().account).toBeNull()
    expect(useCloudSync.getState().lastUpload).toBeNull()

    expect(storage.getItem(CLOUD_OWNER_KEY)).toBeNull()
    expect(storage.getItem(PENDING_KEY)).toBeNull()
    expect(storage.getItem(LAST_UPLOAD_KEY)).toBeNull()

    expect(storage.getItem('yuyito')).not.toBeNull()
    expect(storage.getItem('yuyito.device')).not.toBeNull()
    expect(storage.getItem('yuyito.sync')).not.toBeNull()
    expect(storage.getItem('yuyito.pre-cloud-2026-12-17T10-00-00-000Z')).not.toBeNull()
  })

  it('sin conexión devuelve un mensaje en español y no cierra sesión ni borra claves', async () => {
    const signOut = vi.fn(() => Promise.resolve({ error: null }))
    const invoke = vi.fn(() =>
      Promise.resolve({
        data: null,
        error: {
          name: 'FunctionsFetchError',
          message: 'Failed to send a request to the Edge Function',
        },
      }),
    )
    mockSupabase({ invoke, signOut })

    const result = await deleteCloudAccount(storage)

    expect(result).toEqual({ ok: false, error: DELETE_ACCOUNT_ERROR_MESSAGES.network })
    expect(signOut).not.toHaveBeenCalled()
    expect(useCloudAuth.getState().status).toBe('signed-in')
    expect(storage.getItem(CLOUD_OWNER_KEY)).not.toBeNull()
    expect(storage.getItem(PENDING_KEY)).not.toBeNull()
    expect(storage.getItem(LAST_UPLOAD_KEY)).not.toBeNull()
  })

  it('si la función no está desplegada (404) no toca la sesión ni los datos locales', async () => {
    const signOut = vi.fn(() => Promise.resolve({ error: null }))
    const invoke = vi.fn(() =>
      Promise.resolve({ data: null, error: httpError(404, 'Requested function was not found') }),
    )
    mockSupabase({ invoke, signOut })

    const result = await deleteCloudAccount(storage)

    expect(result).toEqual({ ok: false, error: DELETE_ACCOUNT_ERROR_MESSAGES.not_deployed })
    expect(signOut).not.toHaveBeenCalled()
    expect(useCloudAuth.getState().status).toBe('signed-in')
    expect(storage.getItem(CLOUD_OWNER_KEY)).not.toBeNull()
    expect(storage.getItem(PENDING_KEY)).not.toBeNull()
    expect(storage.getItem(LAST_UPLOAD_KEY)).not.toBeNull()
  })

  it('con la sesión vencida (401) avisa en español y no cierra sesión ni borra claves', async () => {
    const signOut = vi.fn(() => Promise.resolve({ error: null }))
    const invoke = vi.fn(() => Promise.resolve({ data: null, error: httpError(401) }))
    mockSupabase({ invoke, signOut })

    const result = await deleteCloudAccount(storage)

    expect(result).toEqual({ ok: false, error: DELETE_ACCOUNT_ERROR_MESSAGES.session })
    expect(signOut).not.toHaveBeenCalled()
    expect(useCloudAuth.getState().status).toBe('signed-in')
    expect(storage.getItem(CLOUD_OWNER_KEY)).not.toBeNull()
    expect(storage.getItem(PENDING_KEY)).not.toBeNull()
    expect(storage.getItem(LAST_UPLOAD_KEY)).not.toBeNull()
  })

  it('un error genérico de la función no rompe ni limpia nada', async () => {
    const signOut = vi.fn(() => Promise.resolve({ error: null }))
    const invoke = vi.fn(() => Promise.resolve({ data: null, error: httpError(500) }))
    mockSupabase({ invoke, signOut })

    const result = await deleteCloudAccount(storage)

    expect(result).toEqual({ ok: false, error: DELETE_ACCOUNT_ERROR_MESSAGES.generic })
    expect(signOut).not.toHaveBeenCalled()
    expect(useCloudAuth.getState().status).toBe('signed-in')
    expect(storage.getItem(CLOUD_OWNER_KEY)).not.toBeNull()
  })

  it('una excepción inesperada de red se traduce a mensaje en español', async () => {
    const invoke = vi.fn(() => Promise.reject(new Error('Failed to fetch')))
    mockSupabase({ invoke })

    const result = await deleteCloudAccount(storage)

    expect(result).toEqual({ ok: false, error: DELETE_ACCOUNT_ERROR_MESSAGES.network })
    expect(useCloudAuth.getState().status).toBe('signed-in')
    expect(storage.getItem(PENDING_KEY)).not.toBeNull()
  })

  it('sin configuración de Supabase devuelve el aviso correspondiente', async () => {
    vi.mocked(getSupabase).mockReturnValue(null)

    const result = await deleteCloudAccount(storage)

    expect(result).toEqual({ ok: false, error: CLOUD_NOT_CONFIGURED_ERROR })
    expect(useCloudAuth.getState().status).toBe('signed-in')
    expect(storage.getItem(CLOUD_OWNER_KEY)).not.toBeNull()
  })

  it('una respuesta sin { ok: true } se trata como fallo genérico', async () => {
    const invoke = vi.fn(() =>
      Promise.resolve({ data: { ok: false, error: 'delete_failed' }, error: null }),
    )
    const signOut = vi.fn(() => Promise.resolve({ error: null }))
    mockSupabase({ invoke, signOut })

    const result = await deleteCloudAccount(storage)

    expect(result).toEqual({ ok: false, error: DELETE_ACCOUNT_ERROR_MESSAGES.generic })
    expect(signOut).not.toHaveBeenCalled()
    expect(storage.getItem(CLOUD_OWNER_KEY)).not.toBeNull()
  })
})

describe('helpers de borrado de cuenta (F8)', () => {
  it('clasifica errores de red, sesión vencida, función no desplegada y genéricos', () => {
    expect(classifyDeleteAccountError(new Error('Failed to fetch'))).toBe('network')
    expect(
      classifyDeleteAccountError({
        name: 'FunctionsFetchError',
        message: 'Failed to send a request to the Edge Function',
      }),
    ).toBe('network')
    expect(classifyDeleteAccountError(httpError(401))).toBe('session')
    expect(classifyDeleteAccountError(null, { ok: false, error: 'invalid_token' })).toBe('session')
    expect(classifyDeleteAccountError(httpError(404))).toBe('not_deployed')
    expect(classifyDeleteAccountError({ message: 'Requested function was not found' })).toBe(
      'not_deployed',
    )
    expect(classifyDeleteAccountError(httpError(500))).toBe('generic')
    expect(classifyDeleteAccountError(null, { ok: false, error: 'server_misconfigured' })).toBe(
      'generic',
    )
  })

  it('devuelve mensajes en español para cada tipo de error', () => {
    expect(deleteAccountErrorMessage(httpError(404))).toContain('no está desplegada')
    expect(deleteAccountErrorMessage(httpError(401))).toContain('sesión venció')
    expect(deleteAccountErrorMessage(new Error('timeout'))).toContain('No pudimos conectarnos')
    expect(deleteAccountErrorMessage(httpError(500))).toContain('No pudimos borrar tu cuenta')
  })

  it('limpia solo las claves de sincronización de la cuenta', () => {
    clearAccountSyncKeys(storage)

    expect(storage.getItem(CLOUD_OWNER_KEY)).toBeNull()
    expect(storage.getItem(PENDING_KEY)).toBeNull()
    expect(storage.getItem(LAST_UPLOAD_KEY)).toBeNull()
    expect(storage.getItem('yuyito')).not.toBeNull()
    expect(storage.getItem('yuyito.device')).not.toBeNull()
    expect(storage.getItem('yuyito.sync')).not.toBeNull()
    expect(storage.getItem('yuyito.pre-cloud-2026-12-17T10-00-00-000Z')).not.toBeNull()

    expect(() => clearAccountSyncKeys(null)).not.toThrow()
  })
})
