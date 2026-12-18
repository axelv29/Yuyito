import { useEffect, useId, useRef, useState } from 'react'
import { deleteCloudAccount } from '@/state/cloud/deleteAccount'

interface DeleteAccountDialogProps {
  email?: string | null
  onClose: () => void
  onDeleted: () => void
}

/**
 * Confirmación del borrado de cuenta (F8, v0.2). Explica qué se borra en la
 * nube, que la cuenta de Google no se toca y que el progreso local queda.
 *
 * Se monta solo mientras está abierto, así cada apertura arranca limpia.
 */
export function DeleteAccountDialog({ email, onClose, onDeleted }: DeleteAccountDialogProps) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const titleId = useId()
  const descriptionId = useId()
  const cancelRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    cancelRef.current?.focus()
  }, [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) {
        onClose()
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [busy, onClose])

  const close = () => {
    if (busy) {
      return
    }
    onClose()
  }

  const confirm = async () => {
    if (busy) {
      return
    }
    setBusy(true)
    setError(null)
    const result = await deleteCloudAccount()
    if (result.ok) {
      setBusy(false)
      onDeleted()
      return
    }
    setBusy(false)
    setError(result.error)
  }

  return (
    <div
      className="dialog-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          close()
        }
      }}
    >
      <div
        className="card card--roomy w-full max-w-md"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
      >
        <h2 id={titleId} className="type-title">
          ¿Borrar tu cuenta y tus datos en la nube?
        </h2>
        <div id={descriptionId}>
          <p className="type-body type-muted mt-2">
            Esta acción es irreversible.{' '}
            {email ? (
              <>
                Se borrará la cuenta <strong>{email}</strong> en Yuyito y todo lo que sincronizaste
                con ella.
              </>
            ) : (
              <>Se borrará tu cuenta en Yuyito y todo lo que sincronizaste con ella.</>
            )}
          </p>
          <ul className="delete-account-list">
            <li>Se borra tu usuario en Supabase Auth (no afecta a tu cuenta de Google).</li>
            <li>Se borran tu progreso en la nube, sus respaldos y los dispositivos registrados.</li>
            <li>
              Se cierra la sesión en este dispositivo. El progreso local guardado en el navegador se
              conserva.
            </li>
          </ul>
        </div>

        {error && (
          <p className="type-caption account-error mt-3" role="alert">
            {error}
          </p>
        )}

        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <button
            ref={cancelRef}
            type="button"
            className="btn btn-secondary"
            onClick={close}
            disabled={busy}
          >
            Cancelar
          </button>
          <button
            type="button"
            className="btn btn-danger"
            onClick={() => void confirm()}
            disabled={busy}
            aria-busy={busy || undefined}
          >
            {busy ? 'Borrando…' : 'Borrar cuenta'}
          </button>
        </div>
      </div>
    </div>
  )
}
