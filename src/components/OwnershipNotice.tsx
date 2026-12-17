import { dismissOwnershipNotice } from '@/state/cloud/ownership'
import { useOwnership } from '@/state/cloud/ownershipCore'

/** Aviso compacto del contrato del pomodoro (F6): control perdido o migración faltante. */
export function OwnershipNotice() {
  const notice = useOwnership((state) => state.notice)

  if (!notice) {
    return null
  }

  const tone =
    notice.kind === 'error'
      ? 'toast--danger'
      : notice.kind === 'warning'
        ? 'toast--warning'
        : 'toast--info'

  return (
    <div className="relative z-30 mx-auto w-full max-w-3xl px-4 pb-2">
      <div
        className={`card card--compact toast type-body flex items-start gap-3 ${tone}`}
        role="status"
        aria-live="polite"
      >
        <p className="flex-1">{notice.text}</p>
        <button
          type="button"
          className="btn btn-secondary btn--sm shrink-0"
          onClick={dismissOwnershipNotice}
        >
          Cerrar
        </button>
      </div>
    </div>
  )
}
