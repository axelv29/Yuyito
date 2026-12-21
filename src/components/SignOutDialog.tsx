import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { SignOutChoice } from '@/state/cloud/auth'

const OPTIONS: { value: SignOutChoice; label: string; description: string }[] = [
  {
    value: 'restore',
    label: 'Volver a mis datos anteriores',
    description:
      'Vuelve al bosque que tenías en este dispositivo antes de iniciar sesión. Los datos de la cuenta quedan en la nube.',
  },
  {
    value: 'keep',
    label: 'Conservar los datos actuales',
    description:
      'Deja en este dispositivo el bosque que ves ahora, el de tu cuenta, como bosque local. La copia en la nube no cambia.',
  },
]

const CONFIRM_LABEL: Record<SignOutChoice, string> = {
  restore: 'Volver a mis datos y salir',
  keep: 'Conservar y cerrar sesión',
}

interface SignOutDialogProps {
  busy: boolean
  onClose: () => void
  onConfirm: (choice: SignOutChoice) => Promise<void> | void
}

/**
 * Elección al cerrar sesión: volver al bosque local que había antes de entrar
 * a la cuenta o conservar los datos actuales como bosque local. Mismo patrón
 * visual que `CloudAdoptDialog`.
 */
export function SignOutDialog({ busy, onClose, onConfirm }: SignOutDialogProps) {
  const [selected, setSelected] = useState<SignOutChoice>('restore')
  const titleId = useId()
  const confirmRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    confirmRef.current?.focus()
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

  // Portal al body: el panel de Ajustes vive dentro de cards con animación y
  // scroll propio; así el diálogo siempre queda centrado en la pantalla.
  return createPortal(
    <div
      className="dialog-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) {
          onClose()
        }
      }}
    >
      <div
        className="card card--roomy max-h-[calc(100dvh-2rem)] w-full max-w-md overflow-y-auto"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <h2 id={titleId} className="type-title">
          ¿Qué querés hacer con los datos de este navegador?
        </h2>
        <p className="type-body type-muted mt-2">
          Al cerrar sesión, tu progreso de la cuenta sigue guardado en la nube. Elegí con qué
          bosque querés seguir en este dispositivo.
        </p>

        <div className="cloud-adopt-options mt-4" role="radiogroup" aria-labelledby={titleId}>
          {OPTIONS.map((option) => {
            const isSelected = selected === option.value
            const recommended = option.value === 'restore'
            return (
              <label
                key={option.value}
                className={`cloud-adopt-option${isSelected ? ' is-selected' : ''}`}
              >
                <input
                  type="radio"
                  className="cloud-adopt-option__input"
                  name="sign-out-choice"
                  value={option.value}
                  checked={isSelected}
                  disabled={busy}
                  onChange={() => setSelected(option.value)}
                />
                <span className="cloud-adopt-option__body">
                  <span className="cloud-adopt-option__label">
                    {option.label}
                    {recommended && <span className="cloud-adopt-badge">Recomendado</span>}
                  </span>
                  <span className="cloud-adopt-option__desc">{option.description}</span>
                </span>
              </label>
            )
          })}
        </div>

        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>
            Cancelar
          </button>
          <button
            ref={confirmRef}
            type="button"
            className="btn btn-primary"
            onClick={() => void onConfirm(selected)}
            disabled={busy}
          >
            {busy ? 'Cerrando sesión…' : CONFIRM_LABEL[selected]}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
