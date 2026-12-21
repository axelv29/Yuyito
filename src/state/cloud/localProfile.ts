import { normalizeEntityMeta, normalizeTombstones } from '@/logic/merge'
import { isPersistedState, migrate, PERSIST_VERSION, STORAGE_KEY } from '@/state/persist'
import { useStore } from '@/state/store'
import type { PersistedV10 } from '@/state/types'
import { composeAdoptedState, freshLocalState, snapshotPersisted } from './state'
import { attachPendingSync, readPendingWrite } from './syncCore'
import {
  emptyLocalSyncData,
  readLocalSyncMeta,
  writeLocalSyncMeta,
  type LocalSyncData,
} from './syncMeta'

/**
 * Perfil local del navegador (lo que se ve sin cuenta) separado del estado de
 * la cuenta que está activo en `yuyito`/`yuyito.sync` mientras hay sesión.
 *
 * - `yuyito.local` guarda el perfil local mientras la cuenta está activa.
 * - `yuyito.account-active` indica que el perfil activo en `yuyito` es el de
 *   una cuenta y que `yuyito.local` es el perfil local a restaurar al salir.
 * - `yuyito.pre-cloud-*` y `yuyito.cloud-owner` siguen siendo el respaldo y el
 *   dueño de la primera conexión con la nube (F2).
 */

export const PRE_CLOUD_PREFIX = 'yuyito.pre-cloud-'
export const CLOUD_OWNER_KEY = 'yuyito.cloud-owner'
export const LOCAL_PROFILE_KEY = 'yuyito.local'
export const ACCOUNT_ACTIVE_KEY = 'yuyito.account-active'

export interface LocalProfile {
  state: PersistedV10
  sync: LocalSyncData
}

export function browserStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function readUserIdKey(key: string, storage: Storage | null): string | null {
  if (!storage) {
    return null
  }
  try {
    const raw = storage.getItem(key)
    if (!raw) {
      return null
    }
    const parsed: unknown = JSON.parse(raw)
    if (isRecord(parsed) && typeof parsed.userId === 'string' && parsed.userId.length > 0) {
      return parsed.userId
    }
    return null
  } catch {
    return null
  }
}

function writeUserIdKey(key: string, userId: string | null, storage: Storage | null): void {
  if (!storage || !userId) {
    return
  }
  try {
    storage.setItem(key, JSON.stringify({ userId }))
  } catch {
    // Sin marca la app sigue funcionando; se reintenta en la próxima conexión.
  }
}

/* -------------------------------------------------------------------------- */
/* Respaldo local previo a la nube y dueño local                              */
/* -------------------------------------------------------------------------- */

export function preCloudBackupKey(now: number): string {
  const stamp = new Date(now).toISOString().replace(/[:.]/g, '-')
  return `${PRE_CLOUD_PREFIX}${stamp}`
}

export function listPreCloudBackupKeys(storage: Storage | null): string[] {
  if (!storage) {
    return []
  }
  try {
    const keys: string[] = []
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index)
      if (key !== null && key.startsWith(PRE_CLOUD_PREFIX)) {
        keys.push(key)
      }
    }
    return keys.sort()
  } catch {
    return []
  }
}

export function latestPreCloudBackupKey(storage: Storage | null): string | null {
  const keys = listPreCloudBackupKeys(storage)
  return keys.length > 0 ? keys[keys.length - 1] : null
}

/**
 * Copia el guardado local tal cual a `yuyito.pre-cloud-<fecha>` antes de
 * cualquier escritura con la nube. Si ya había una copia, no crea otra: la
 * primera es la que guarda el estado previo a conectar la nube.
 */
export function ensurePreCloudBackup(
  storage: Storage | null,
  now: number,
): { key: string | null; failed: boolean } {
  if (!storage) {
    return { key: null, failed: true }
  }
  try {
    const existing = latestPreCloudBackupKey(storage)
    if (existing) {
      return { key: existing, failed: false }
    }
    const raw = storage.getItem(STORAGE_KEY)
    if (raw === null) {
      return { key: null, failed: false }
    }
    const key = preCloudBackupKey(now)
    storage.setItem(key, raw)
    return { key, failed: false }
  } catch {
    return { key: null, failed: true }
  }
}

export function discardPreCloudBackups(storage: Storage | null): void {
  if (!storage) {
    return
  }
  try {
    for (const key of listPreCloudBackupKeys(storage)) {
      storage.removeItem(key)
    }
  } catch {
    // Si el almacenamiento no deja borrar, la copia queda; no es destructivo.
  }
}

/** Restaura el guardado previo a la nube tal cual estaba (el llamador recarga). */
export function restorePreCloudBackup(storage: Storage | null): boolean {
  if (!storage) {
    return false
  }
  try {
    const key = latestPreCloudBackupKey(storage)
    if (!key) {
      return false
    }
    const raw = storage.getItem(key)
    if (raw === null) {
      return false
    }
    storage.setItem(STORAGE_KEY, raw)
    discardPreCloudBackups(storage)
    return true
  } catch {
    return false
  }
}

export function readCloudOwnerId(storage: Storage | null = browserStorage()): string | null {
  return readUserIdKey(CLOUD_OWNER_KEY, storage)
}

export function writeCloudOwnerId(
  userId: string | null,
  storage: Storage | null = browserStorage(),
): void {
  writeUserIdKey(CLOUD_OWNER_KEY, userId, storage)
}

/* -------------------------------------------------------------------------- */
/* Perfil local del navegador                                                 */
/* -------------------------------------------------------------------------- */

function normalizeSyncData(value: unknown): LocalSyncData {
  if (!isRecord(value)) {
    return emptyLocalSyncData()
  }
  return {
    entityMeta: normalizeEntityMeta(value.entityMeta),
    tombstones: normalizeTombstones(value.tombstones),
  }
}

export function readLocalProfile(
  storage: Storage | null = browserStorage(),
): LocalProfile | null {
  if (!storage) {
    return null
  }
  try {
    const raw = storage.getItem(LOCAL_PROFILE_KEY)
    if (!raw) {
      return null
    }
    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed) || parsed.version !== 1 || !isPersistedState(parsed.state)) {
      return null
    }
    return {
      state: snapshotPersisted(parsed.state),
      sync: normalizeSyncData(parsed.sync),
    }
  } catch {
    return null
  }
}

export function writeLocalProfile(
  state: PersistedV10,
  sync: LocalSyncData,
  storage: Storage | null = browserStorage(),
): boolean {
  if (!storage) {
    return false
  }
  try {
    storage.setItem(
      LOCAL_PROFILE_KEY,
      JSON.stringify({
        version: 1,
        state: snapshotPersisted(state),
        sync: {
          entityMeta: normalizeEntityMeta(sync.entityMeta),
          tombstones: normalizeTombstones(sync.tombstones),
        },
      }),
    )
    return true
  } catch {
    return false
  }
}

export function readAccountActiveUserId(
  storage: Storage | null = browserStorage(),
): string | null {
  return readUserIdKey(ACCOUNT_ACTIVE_KEY, storage)
}

export function markAccountActive(
  userId: string,
  storage: Storage | null = browserStorage(),
): void {
  writeUserIdKey(ACCOUNT_ACTIVE_KEY, userId, storage)
}

export function clearAccountActive(storage: Storage | null = browserStorage()): void {
  if (!storage) {
    return
  }
  try {
    if (storage.getItem(ACCOUNT_ACTIVE_KEY) !== null) {
      storage.removeItem(ACCOUNT_ACTIVE_KEY)
    }
  } catch {
    // Si no se puede borrar, la próxima lectura del perfil local lo ignora.
  }
}

function stateFromBackup(raw: string | null): PersistedV10 | null {
  if (!raw) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed)) {
      return null
    }
    const candidate = parsed.state
    if (isPersistedState(candidate)) {
      return candidate
    }
    if (isRecord(candidate)) {
      const migrated = migrate(candidate, PERSIST_VERSION)
      if (isPersistedState(migrated)) {
        return migrated
      }
    }
    return null
  } catch {
    return null
  }
}

/**
 * Perfil local aproximado para dispositivos que ya estaban conectados antes de
 * existir `yuyito.local`: la copia previa a la nube si la hay y, si no, un
 * estado limpio que conserva tema y racha.
 */
export function legacyLocalProfile(
  active: PersistedV10,
  ownerId: string | null,
  userId: string,
  storage: Storage | null = browserStorage(),
): LocalProfile | null {
  if (ownerId !== userId) {
    return null
  }
  const key = latestPreCloudBackupKey(storage)
  const backup = key && storage ? stateFromBackup(storage.getItem(key)) : null
  return {
    state: backup ? composeAdoptedState(backup, active) : freshLocalState(active),
    sync: emptyLocalSyncData(),
  }
}

/**
 * Guarda el perfil local del navegador antes de que el perfil de la cuenta
 * pase a estar activo. Si la cuenta ya estaba activa no pisa el perfil guardado.
 */
export function takeOverAccountProfile(
  userId: string,
  active: PersistedV10,
  sync: LocalSyncData,
  storage: Storage | null = browserStorage(),
): void {
  if (readAccountActiveUserId(storage) !== null) {
    return
  }
  if (!readLocalProfile(storage) && readCloudOwnerId(storage) === userId) {
    const legacy = legacyLocalProfile(active, userId, userId, storage)
    if (legacy) {
      writeLocalProfile(legacy.state, legacy.sync, storage)
      markAccountActive(userId, storage)
      return
    }
  }
  writeLocalProfile(active, sync, storage)
  markAccountActive(userId, storage)
}

/**
 * Al elegir Fusionar, el perfil local del navegador pasa a ser el estado
 * fusionado (decisión del usuario) y la cuenta queda activa.
 */
export function saveMergedLocalProfile(
  userId: string,
  state: PersistedV10,
  sync: LocalSyncData,
  storage: Storage | null = browserStorage(),
): void {
  writeLocalProfile(state, sync, storage)
  markAccountActive(userId, storage)
}

/**
 * Restaura en `yuyito`/`yuyito.sync` y en el store el perfil local guardado.
 * La copia `yuyito.local` se conserva como espejo hasta la próxima conexión.
 */
export function restoreLocalProfile(
  storage: Storage | null = browserStorage(),
  now: number = Date.now(),
): boolean {
  const profile = readLocalProfile(storage)
  if (!profile) {
    clearAccountActive(storage)
    return false
  }
  if (storage) {
    try {
      storage.setItem(
        STORAGE_KEY,
        JSON.stringify({ state: profile.state, version: PERSIST_VERSION }),
      )
    } catch {
      // Sin guardado compartido, el store en memoria igual recupera el perfil.
    }
  }
  writeLocalSyncMeta(profile.sync, storage)
  clearAccountActive(storage)
  useStore.setState({
    ...profile.state,
    pendingBreak: false,
    pendingOpenContinue: false,
    notice: null,
  })
  useStore.getState().reconcile(now)
  return true
}

/**
 * Conserva como perfil local el estado que estaba activo con la cuenta
 * («Conservar los datos actuales» al cerrar sesión): deja ese estado en
 * `yuyito`, `yuyito.sync` y el store, conserva la escritura pendiente de la
 * cuenta con su metadata y limpia la marca de cuenta activa.
 */
export function keepAccountProfileAsLocal(
  state: PersistedV10,
  sync: LocalSyncData,
  userId: string | null,
  storage: Storage | null = browserStorage(),
  now: number = Date.now(),
): boolean {
  const marker = readAccountActiveUserId(storage)
  const pending = readPendingWrite(storage)
  const target = marker ?? userId
  if (pending && target && pending.userId === target) {
    attachPendingSync(sync, storage)
  }
  if (!writeLocalProfile(state, sync, storage)) {
    return leaveAccountProfile(userId, storage, now)
  }
  clearAccountActive(storage)
  return restoreLocalProfile(storage, now)
}

/**
 * Al cerrar sesión (o cambiar de cuenta) devuelve el navegador al perfil local
 * previo. Si hay una escritura pendiente de la cuenta, le adjunta la metadata
 * de fusión antes de pisar `yuyito.sync` para poder retomarla al volver.
 */
export function leaveAccountProfile(
  previousUserId: string | null,
  storage: Storage | null = browserStorage(),
  now: number = Date.now(),
): boolean {
  const marker = readAccountActiveUserId(storage)
  if (marker) {
    const pending = readPendingWrite(storage)
    if (pending && pending.userId === marker) {
      attachPendingSync(readLocalSyncMeta(storage), storage)
    }
    return restoreLocalProfile(storage, now)
  }

  if (!previousUserId) {
    return false
  }
  // Si ya hay un perfil local guardado, el activo es el perfil local.
  if (readLocalProfile(storage)) {
    return false
  }
  if (readCloudOwnerId(storage) !== previousUserId) {
    return false
  }

  const active = snapshotPersisted(useStore.getState())
  const legacy = legacyLocalProfile(active, previousUserId, previousUserId, storage)
  if (!legacy) {
    return false
  }
  writeLocalProfile(legacy.state, legacy.sync, storage)
  const pending = readPendingWrite(storage)
  if (pending && pending.userId === previousUserId) {
    attachPendingSync(readLocalSyncMeta(storage), storage)
  }
  return restoreLocalProfile(storage, now)
}
