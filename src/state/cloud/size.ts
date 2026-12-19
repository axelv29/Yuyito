import { snapshotPersisted } from './state'
import type { PersistedV10 } from '@/state/types'

/** Tope de documento que aplica `save_user_state` (4 MB). */
export const CLOUD_DOCUMENT_LIMIT_BYTES = 4 * 1024 * 1024
/** Aviso preventivo al acercarse al tope (80 %). */
export const CLOUD_DOCUMENT_WARN_BYTES = Math.floor(CLOUD_DOCUMENT_LIMIT_BYTES * 0.8)

/** Bytes UTF-8 de un texto, igual que los cuenta Postgres con `octet_length`. */
export function utf8ByteLength(value: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(value).length
  }
  let bytes = 0
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code < 0x80) {
      bytes += 1
    } else if (code < 0x800) {
      bytes += 2
    } else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4
      index += 1
    } else {
      bytes += 3
    }
  }
  return bytes
}

/**
 * Tamaño estimado del documento que se sube: el JSON compacto del snapshot.
 * El servidor vuelve a medir el `jsonb` real y sigue siendo la autoridad final.
 */
export function cloudDocumentBytes(state: PersistedV10): number {
  return utf8ByteLength(JSON.stringify(snapshotPersisted(state)))
}

export function formatCloudMegabytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`
}

export function tooLargeMessage(bytes: number, limit: number = CLOUD_DOCUMENT_LIMIT_BYTES): string {
  return `Tus datos ocupan ${formatCloudMegabytes(bytes)} y la nube admite hasta ${formatCloudMegabytes(limit)}. No se subió nada; este dispositivo conserva tus datos. Para liberar espacio, eliminá bosques o sesiones antiguas que ya no necesités y volvé a intentar.`
}

export interface CloudSizeNotice {
  level: 'warning' | 'exceeded'
  text: string
}

export function cloudSizeNotice(
  bytes: number,
  warnBytes: number = CLOUD_DOCUMENT_WARN_BYTES,
  limitBytes: number = CLOUD_DOCUMENT_LIMIT_BYTES,
): CloudSizeNotice | null {
  if (bytes > limitBytes) {
    return {
      level: 'exceeded',
      text: tooLargeMessage(bytes, limitBytes),
    }
  }
  if (bytes >= warnBytes) {
    return {
      level: 'warning',
      text: `Tus datos ocupan ${formatCloudMegabytes(bytes)} de los ${formatCloudMegabytes(limitBytes)} que admite la nube. Si seguís acumulando bosques y sesiones, vas a superar el tope y dejaremos de subirlos: eliminá bosques o sesiones antiguas que ya no necesités para liberar espacio.`,
    }
  }
  return null
}
