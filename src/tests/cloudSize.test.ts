import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/state/cloud/client', () => ({ getSupabase: vi.fn() }))

import { getSupabase } from '@/state/cloud/client'
import { saveStateToCloud } from '@/state/cloud/adopt'
import {
  CLOUD_DOCUMENT_LIMIT_BYTES,
  CLOUD_DOCUMENT_WARN_BYTES,
  cloudDocumentBytes,
  cloudSizeNotice,
  formatCloudMegabytes,
  tooLargeMessage,
  utf8ByteLength,
} from '@/state/cloud/size'
import {
  armCloudSync,
  clearCloudBaseline,
  initialCloudSyncState,
  useCloudSync,
} from '@/state/cloud/syncCore'
import { emptyState } from '@/state/persist'
import type { PersistedV10 } from '@/state/types'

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

function hugeState(bytes: number): PersistedV10 {
  const base = emptyState()
  return {
    ...base,
    forests: [{ ...base.forests[0], description: 'x'.repeat(bytes) }],
  }
}

beforeEach(() => {
  vi.stubGlobal('localStorage', new MemoryStorage())
  vi.stubGlobal('navigator', { onLine: true })
  vi.mocked(getSupabase).mockReset()
})

afterEach(() => {
  vi.unstubAllGlobals()
  useCloudSync.setState(initialCloudSyncState())
  clearCloudBaseline()
})

describe('F9: tamaño y límites del documento', () => {
  it('calcula bytes UTF-8 igual que TextEncoder', () => {
    const text = 'Yuyito: árbol, sesión, ñandú 🎯'
    expect(utf8ByteLength(text)).toBe(new TextEncoder().encode(text).length)
    expect(utf8ByteLength('abc')).toBe(3)
  })

  it('estima el documento con el snapshot que se envía', () => {
    const state = emptyState()
    expect(cloudDocumentBytes(state)).toBe(new TextEncoder().encode(JSON.stringify(state)).length)
    expect(cloudDocumentBytes(state)).toBeGreaterThan(0)
    expect(cloudDocumentBytes(hugeState(1024))).toBeGreaterThan(cloudDocumentBytes(state) + 1000)
  })

  it('avisa al llegar al 80 % del tope y marca exceso al superarlo', () => {
    expect(CLOUD_DOCUMENT_WARN_BYTES).toBe(Math.floor(CLOUD_DOCUMENT_LIMIT_BYTES * 0.8))
    expect(cloudSizeNotice(0)).toBeNull()
    expect(cloudSizeNotice(CLOUD_DOCUMENT_WARN_BYTES - 1)).toBeNull()

    const warning = cloudSizeNotice(CLOUD_DOCUMENT_WARN_BYTES)
    expect(warning?.level).toBe('warning')
    expect(warning?.text).toContain('3,2 MB')
    expect(warning?.text).toContain('4,0 MB')
    expect(warning?.text).toContain('eliminá bosques o sesiones')

    expect(cloudSizeNotice(CLOUD_DOCUMENT_LIMIT_BYTES)?.level).toBe('warning')

    const exceeded = cloudSizeNotice(CLOUD_DOCUMENT_LIMIT_BYTES + 1)
    expect(exceeded?.level).toBe('exceeded')
    expect(exceeded?.text).toContain('No se subió nada')
    expect(exceeded?.text).toContain('este dispositivo conserva tus datos')
    expect(exceeded?.text).toContain('eliminá bosques o sesiones antiguas')
  })

  it('formatea megabytes en español y explica el tope', () => {
    expect(formatCloudMegabytes(4 * 1024 * 1024)).toBe('4,0 MB')
    const message = tooLargeMessage(5 * 1024 * 1024)
    expect(message).toContain('5,0 MB')
    expect(message).toContain('4,0 MB')
  })

  it('si el documento supera el tope no llama a la red ni pierde lo local', async () => {
    const rpc = vi.fn()
    vi.mocked(getSupabase).mockReturnValue({ rpc, from: vi.fn() } as never)
    const state = hugeState(CLOUD_DOCUMENT_LIMIT_BYTES + 10)

    const result = await saveStateToCloud(3, state)

    expect(result.kind).toBe('failed')
    if (result.kind === 'failed') {
      expect(result.reason).toBe('too_large')
      expect(result.message).toContain('No se subió nada')
      expect(result.message).toContain('eliminá bosques o sesiones antiguas')
    }
    expect(rpc).not.toHaveBeenCalled()
  })

  it('si el servidor responde too_large lo explica con sus cifras', async () => {
    const rpc = vi.fn(async () => ({
      data: {
        outcome: 'too_large',
        bytes: 5 * 1024 * 1024,
        limit: 4 * 1024 * 1024,
      },
      error: null,
    }))
    vi.mocked(getSupabase).mockReturnValue({ rpc, from: vi.fn() } as never)

    const result = await saveStateToCloud(3, emptyState())

    expect(rpc).toHaveBeenCalledTimes(1)
    expect(result.kind).toBe('failed')
    if (result.kind === 'failed') {
      expect(result.reason).toBe('too_large')
      expect(result.message).toContain('5,0 MB')
      expect(result.message).toContain('4,0 MB')
      expect(result.message).toContain('conserva tus datos')
    }
  })

  it('el estado de sincronización recibe el tamaño actual al armar', () => {
    const state = hugeState(2048)
    armCloudSync(USER, 2, state)
    expect(useCloudSync.getState().documentBytes).toBe(cloudDocumentBytes(state))
  })
})
