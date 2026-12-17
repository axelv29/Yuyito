import type { CloudSyncStatus, LastUploadRecord } from './syncCore'

/**
 * Textos y formato del panel de cuenta y sincronización (F7), fuera del
 * componente para poder probarlos en node.
 */

export const SYNC_STATUS_LABELS: Record<Exclude<CloudSyncStatus, 'idle'>, string> = {
  saved: 'Guardado en la nube',
  syncing: 'Sincronizando…',
  offline: 'Sin conexión · tus cambios se guardan en este dispositivo',
  error: 'No se pudo subir · tus datos siguen en este dispositivo',
  conflict: 'Conflicto con los datos de la nube',
}

export const LAST_UPLOAD_NEVER = 'Todavía no se subió'

const MONTHS = [
  'enero',
  'febrero',
  'marzo',
  'abril',
  'mayo',
  'junio',
  'julio',
  'agosto',
  'septiembre',
  'octubre',
  'noviembre',
  'diciembre',
]

function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value)
}

function sameLocalDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  )
}

/** Hora local legible en español: "hoy a las 14:32", "16 de diciembre a las 09:05". */
export function formatUploadTime(at: number, now: number): string {
  const date = new Date(at)
  const current = new Date(now)
  const time = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`

  if (sameLocalDay(date, current)) {
    return `hoy a las ${time}`
  }

  const yesterday = new Date(current.getFullYear(), current.getMonth(), current.getDate() - 1)
  if (sameLocalDay(date, yesterday)) {
    return `ayer a las ${time}`
  }

  const dayMonth = `${date.getDate()} de ${MONTHS[date.getMonth()] ?? ''}`
  if (date.getFullYear() === current.getFullYear()) {
    return `${dayMonth} a las ${time}`
  }
  return `${dayMonth} de ${date.getFullYear()} a las ${time}`
}

/** Línea de última subida de la cuenta; si no hubo, lo dice explícitamente. */
export function lastUploadText(
  record: LastUploadRecord | null,
  userId: string | null,
  now: number,
): string {
  if (!record || !userId || record.userId !== userId) {
    return LAST_UPLOAD_NEVER
  }
  return `Última subida: ${formatUploadTime(record.at, now)}`
}
