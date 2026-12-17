import { describe, expect, it } from 'vitest'
import {
  accountFromUser,
  accountRowErrorMessage,
  authCallbackError,
  authErrorMessage,
  hasCloudConfig,
  initialsFor,
  withoutAuthParams,
} from '@/state/cloud/auth'

describe('configuración de la nube', () => {
  it('exige URL y anon key no vacías', () => {
    expect(hasCloudConfig('https://x.supabase.co', 'anon')).toBe(true)
    expect(hasCloudConfig('  https://x.supabase.co  ', ' anon ')).toBe(true)
    expect(hasCloudConfig('', 'anon')).toBe(false)
    expect(hasCloudConfig('   ', 'anon')).toBe(false)
    expect(hasCloudConfig('https://x.supabase.co', '')).toBe(false)
    expect(hasCloudConfig(undefined, 'anon')).toBe(false)
    expect(hasCloudConfig('https://x.supabase.co', null)).toBe(false)
  })
})

describe('cuenta a partir del usuario de Supabase', () => {
  it('usa nombre, correo y avatar de Google', () => {
    const account = accountFromUser({
      id: 'u1',
      email: 'ana@example.com',
      user_metadata: {
        full_name: 'Ana López',
        avatar_url: 'https://lh3.googleusercontent.com/a/ana',
      },
    })

    expect(account).toEqual({
      id: 'u1',
      email: 'ana@example.com',
      name: 'Ana López',
      avatarUrl: 'https://lh3.googleusercontent.com/a/ana',
    })
  })

  it('cae al correo o a "Tu cuenta" si faltan datos', () => {
    const fromPrefix = accountFromUser({
      id: 'u2',
      email: 'yuyito@example.com',
      user_metadata: {},
    })
    expect(fromPrefix.name).toBe('yuyito')
    expect(fromPrefix.avatarUrl).toBeNull()

    const empty = accountFromUser({ id: 'u3', email: undefined, user_metadata: {} })
    expect(empty).toEqual({ id: 'u3', email: null, name: 'Tu cuenta', avatarUrl: null })
  })

  it('acepta picture y name como alternativas de Google', () => {
    const account = accountFromUser({
      id: 'u4',
      email: 'x@example.com',
      user_metadata: { name: '  Sol  ', picture: 'https://img/sol' },
    })
    expect(account.name).toBe('Sol')
    expect(account.avatarUrl).toBe('https://img/sol')
  })
})

describe('iniciales para el avatar', () => {
  it('toma primera y última palabra', () => {
    expect(initialsFor('Ana María López')).toBe('AL')
    expect(initialsFor('Yuyito')).toBe('Y')
    expect(initialsFor('  ana  ')).toBe('A')
    expect(initialsFor('')).toBe('?')
  })
})

describe('limpieza de la URL después del ingreso', () => {
  it('saca code y state y conserva el resto de la query', () => {
    expect(withoutAuthParams('')).toBe('')
    expect(withoutAuthParams('?code=abc123&state=xyz')).toBe('')
    expect(withoutAuthParams('?code=abc123&state=xyz&vista=forest')).toBe('?vista=forest')
    expect(withoutAuthParams('?vista=forest')).toBe('?vista=forest')
  })
})

describe('errores de ingreso', () => {
  it('lee el error que vuelve en la URL', () => {
    expect(authCallbackError('', '')).toBeNull()
    expect(authCallbackError('?code=abc', '')).toBeNull()
    expect(authCallbackError('?error=access_denied', '')).toBe('Cancelaste el ingreso con Google.')
    expect(authCallbackError('', '#error=access_denied&error_code=otp_expired')).toBe(
      'El enlace de ingreso venció. Intentá de nuevo.',
    )
    expect(authCallbackError('?error=raro', '')).toBe(
      'No pudimos completar el ingreso con Google. Intentá de nuevo.',
    )
  })

  it('traduce errores de red y de redirección', () => {
    expect(authErrorMessage(new Error('Failed to fetch'))).toBe(
      'No pudimos conectarnos. Revisá tu conexión e intentá de nuevo.',
    )
    expect(authErrorMessage({ message: 'redirect_uri not allowed' })).toContain('URL Configuration')
    expect(authErrorMessage('otra cosa')).toBe(
      'No pudimos completar la operación con Google. Intentá de nuevo.',
    )
  })

  it('avisa si falta aplicar la migración SQL', () => {
    expect(
      accountRowErrorMessage({
        message:
          'Could not find the function public.ensure_user_state without parameters in the schema cache',
      }),
    ).toContain('0001_cloud_foundation.sql')
    expect(accountRowErrorMessage(new Error('Failed to fetch'))).toContain('conectarnos')
  })
})
