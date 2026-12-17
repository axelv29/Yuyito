import { getSupabase } from './client'
import type { OwnershipContract } from './ownershipCore'

/**
 * Cliente de las RPC del contrato del pomodoro (migración
 * `supabase/migrations/0002_pomodoro_owner.sql`). No toca el store: devuelve
 * resultados tipados para que `ownership.ts` y `sync.ts` decidan.
 */

export const MIGRATION_MISSING_MESSAGE =
  'Falta aplicar la migración SQL de la nube (supabase/migrations/0002_pomodoro_owner.sql). El pomodoro sigue funcionando en este dispositivo.'

const SESSION_MESSAGE =
  'Tu sesión venció. Cerrá sesión, volvé a entrar con Google y probá de nuevo. El pomodoro sigue en este dispositivo.'

const CONNECTION_MESSAGE =
  'No pudimos conectarnos con la nube. El pomodoro sigue en este dispositivo; se reintenta cuando vuelva la conexión.'

const DISABLED_MESSAGE = 'La cuenta en la nube no está configurada en este entorno.'

const GENERIC_MESSAGE =
  'La nube no respondió como se esperaba. El pomodoro sigue en este dispositivo.'

export type RpcProblemReason =
  'unavailable' | 'network' | 'session' | 'disabled' | 'invalid' | 'missing'

export interface RpcProblem {
  kind: 'failed'
  reason: RpcProblemReason
  message: string
}

export interface ContractPayload {
  contract: OwnershipContract
  revision: number | null
  schemaVersion: number | null
  raw: Record<string, unknown>
}

export type ContractFetchResult = { kind: 'ok'; payload: ContractPayload } | RpcProblem

export type ClaimResult =
  | { kind: 'claimed'; payload: ContractPayload }
  | { kind: 'lost'; payload: ContractPayload }
  | { kind: 'no_active'; payload: ContractPayload }
  | RpcProblem

export type HeartbeatResult =
  | { kind: 'ok'; payload: ContractPayload }
  | { kind: 'lost'; payload: ContractPayload }
  | { kind: 'inactive'; payload: ContractPayload }
  | RpcProblem

export type ReleaseResult =
  { kind: 'released' } | { kind: 'not_owner'; payload: ContractPayload } | RpcProblem

export type AbandonResult =
  | {
      kind: 'abandoned'
      revision: number
      state: unknown
      schemaVersion: number
    }
  | { kind: 'fresh'; payload: ContractPayload }
  | { kind: 'lost'; payload: ContractPayload }
  | { kind: 'inactive'; revision: number | null }
  | RpcProblem

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null
}

export function parseInteger(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.trunc(value)
  }
  if (typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value.trim())) {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? Math.trunc(parsed) : null
  }
  return null
}

export function parseMs(value: unknown): number | null {
  const numeric = parseInteger(value)
  if (numeric !== null && numeric >= 0) {
    return numeric
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Date.parse(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

function isMissingFunctionError(error: unknown): boolean {
  if (!isRecord(error)) {
    return false
  }
  const code = asString(error.code) ?? ''
  const message = (asString(error.message) ?? asString(error.details) ?? '').toLowerCase()
  return (
    code === 'PGRST202' ||
    message.includes('could not find the function') ||
    message.includes('schema cache') ||
    message.includes('function public.')
  )
}

function isSessionError(error: unknown): boolean {
  if (!isRecord(error)) {
    return false
  }
  const code = asString(error.code) ?? ''
  const message = (asString(error.message) ?? '').toLowerCase()
  return (
    code === 'PGRST301' ||
    code === 'PGRST302' ||
    code === '401' ||
    /jwt|session|token|not authenticated/i.test(message)
  )
}

function problemFromError(error: unknown): RpcProblem {
  if (isMissingFunctionError(error)) {
    return { kind: 'failed', reason: 'unavailable', message: MIGRATION_MISSING_MESSAGE }
  }
  if (isSessionError(error)) {
    return { kind: 'failed', reason: 'session', message: SESSION_MESSAGE }
  }
  return { kind: 'failed', reason: 'network', message: CONNECTION_MESSAGE }
}

/** Interpreta la respuesta de contrato de cualquier RPC de la migración 0002. */
export function contractFromPayload(data: Record<string, unknown>): ContractPayload {
  const ownerDeviceId = asString(data.active_owner)
  const ownerLabel = asString(data.owner_label)
  const hasRemoteActive = data.has_active === true
  const fresh = hasRemoteActive && data.fresh === true
  const remoteActiveId = asString(data.active_id)
  const heartbeatAtMs = parseMs(data.heartbeat_at_ms ?? data.heartbeat_at)
  const serverNowMs = parseMs(data.server_now_ms ?? data.server_now ?? data.now_ms)
  const revision = parseInteger(data.revision)
  const schemaVersion = parseInteger(data.schema_version)
  return {
    contract: {
      ownerDeviceId,
      ownerLabel,
      hasRemoteActive,
      remoteActiveId,
      fresh,
      heartbeatAtMs,
      serverNowMs,
      loaded: true,
      unavailable: false,
    },
    revision,
    schemaVersion,
    raw: data,
  }
}

async function callRpc(
  functionName: string,
  args: Record<string, unknown>,
): Promise<{ data: Record<string, unknown> } | RpcProblem> {
  const supabase = getSupabase()
  if (!supabase) {
    return { kind: 'failed', reason: 'disabled', message: DISABLED_MESSAGE }
  }

  let response
  try {
    response = await supabase.rpc(functionName, args)
  } catch {
    return { kind: 'failed', reason: 'network', message: CONNECTION_MESSAGE }
  }

  if (response.error) {
    return problemFromError(response.error)
  }

  const data: unknown = response.data
  if (!isRecord(data)) {
    return { kind: 'failed', reason: 'invalid', message: GENERIC_MESSAGE }
  }

  if (data.outcome === 'unauthenticated') {
    return { kind: 'failed', reason: 'session', message: SESSION_MESSAGE }
  }
  if (data.outcome === 'missing') {
    return { kind: 'failed', reason: 'missing', message: GENERIC_MESSAGE }
  }
  if (data.outcome === 'invalid') {
    return { kind: 'failed', reason: 'invalid', message: GENERIC_MESSAGE }
  }

  return { data }
}

function isProblem(value: unknown): value is RpcProblem {
  return isRecord(value) && value.kind === 'failed'
}

/** Lee el contrato del pomodoro propio; la frescura la decide el servidor. */
export async function fetchPomodoroContract(): Promise<ContractFetchResult> {
  const result = await callRpc('get_pomodoro_contract', {})
  if (isProblem(result)) {
    return result
  }
  if (result.data.outcome !== 'ok') {
    return { kind: 'failed', reason: 'invalid', message: GENERIC_MESSAGE }
  }
  return { kind: 'ok', payload: contractFromPayload(result.data) }
}

export interface ClaimParams {
  deviceId: string
  expectedOwner: string | null
  /** true cuando este dispositivo está por subir un active nuevo desde cero. */
  newActive: boolean
}

/** Compare-and-swap sobre active_owner. */
export async function claimPomodoroOwner(params: ClaimParams): Promise<ClaimResult> {
  const result = await callRpc('claim_pomodoro_owner', {
    p_device_id: params.deviceId,
    p_expected_owner: params.expectedOwner,
    p_new_active: params.newActive,
  })
  if (isProblem(result)) {
    return result
  }
  const outcome = result.data.outcome
  if (outcome === 'claimed') {
    return { kind: 'claimed', payload: contractFromPayload(result.data) }
  }
  if (outcome === 'lost') {
    return { kind: 'lost', payload: contractFromPayload(result.data) }
  }
  if (outcome === 'no_active') {
    return { kind: 'no_active', payload: contractFromPayload(result.data) }
  }
  return { kind: 'failed', reason: 'invalid', message: GENERIC_MESSAGE }
}

/** Renueva el latido solo si seguimos siendo dueños. */
export async function heartbeatPomodoro(deviceId: string): Promise<HeartbeatResult> {
  const result = await callRpc('heartbeat_pomodoro', { p_device_id: deviceId })
  if (isProblem(result)) {
    return result
  }
  const outcome = result.data.outcome
  if (outcome === 'ok') {
    return { kind: 'ok', payload: contractFromPayload(result.data) }
  }
  if (outcome === 'lost') {
    return { kind: 'lost', payload: contractFromPayload(result.data) }
  }
  if (outcome === 'inactive') {
    return { kind: 'inactive', payload: contractFromPayload(result.data) }
  }
  return { kind: 'failed', reason: 'invalid', message: GENERIC_MESSAGE }
}

/** Libera el contrato si este dispositivo es el dueño vigente. */
export async function releasePomodoro(deviceId: string): Promise<ReleaseResult> {
  const result = await callRpc('release_pomodoro', { p_device_id: deviceId })
  if (isProblem(result)) {
    return result
  }
  if (result.data.outcome === 'released') {
    return { kind: 'released' }
  }
  if (result.data.outcome === 'not_owner') {
    return { kind: 'not_owner', payload: contractFromPayload(result.data) }
  }
  return { kind: 'failed', reason: 'invalid', message: GENERIC_MESSAGE }
}

/** Abandona en la nube un pomodoro vencido/sin dueño sin registrar nada local. */
export async function abandonPomodoro(
  deviceId: string,
  expectedOwner: string | null,
): Promise<AbandonResult> {
  const result = await callRpc('abandon_pomodoro', {
    p_device_id: deviceId,
    p_expected_owner: expectedOwner,
  })
  if (isProblem(result)) {
    return result
  }
  const outcome = result.data.outcome
  if (outcome === 'abandoned') {
    const revision = parseInteger(result.data.revision)
    const schemaVersion = parseInteger(result.data.schema_version)
    if (revision === null || revision < 1 || !('state' in result.data)) {
      return { kind: 'failed', reason: 'invalid', message: GENERIC_MESSAGE }
    }
    return {
      kind: 'abandoned',
      revision,
      state: result.data.state,
      schemaVersion: schemaVersion ?? 0,
    }
  }
  if (outcome === 'fresh') {
    return { kind: 'fresh', payload: contractFromPayload(result.data) }
  }
  if (outcome === 'lost') {
    return { kind: 'lost', payload: contractFromPayload(result.data) }
  }
  if (outcome === 'inactive') {
    return { kind: 'inactive', revision: parseInteger(result.data.revision) }
  }
  return { kind: 'failed', reason: 'invalid', message: GENERIC_MESSAGE }
}
