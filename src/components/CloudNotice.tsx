import { useCloudRead, type CloudReadNotice } from '@/state/cloud/read'

function messageFor(notice: CloudReadNotice): string {
  switch (notice.kind) {
    case 'read-failed':
      return 'No pudimos leer tus datos de la nube. Seguimos con los guardados en este dispositivo.'
    case 'future':
      return `Tus datos en la nube son de una versión más nueva de Yuyito (v${notice.version}). Para no dañarlos, esta versión no los modifica ni guarda cambios en la nube; actualizá la app y recargá.`
    case 'recovered':
      return 'Algunos datos de la nube estaban dañados. Recuperamos lo que se pudo.'
  }
}

/** Aviso de lectura de la nube (F3 del roadmap v0.2). */
export function CloudNotice() {
  const notice = useCloudRead((state) => state.notice)
  const dismiss = useCloudRead((state) => state.dismissNotice)

  if (!notice) {
    return null
  }

  const future = notice.kind === 'future'
  const tone = notice.kind === 'recovered' ? 'toast--info' : 'toast--warning'

  return (
    <div className="relative z-30 mx-auto w-full max-w-3xl px-4 pb-2">
      <div
        className={`card card--compact toast type-body flex items-start gap-3 ${tone}`}
        role="status"
        aria-live="polite"
      >
        <p className="flex-1">{messageFor(notice)}</p>
        {future ? (
          <button
            type="button"
            className="btn btn-secondary btn--sm shrink-0"
            onClick={() => window.location.reload()}
          >
            Recargar
          </button>
        ) : (
          <button type="button" className="btn btn-secondary btn--sm shrink-0" onClick={dismiss}>
            Cerrar
          </button>
        )}
      </div>
    </div>
  )
}
