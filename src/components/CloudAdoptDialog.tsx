import { useEffect, useId, useRef } from 'react'
import { useCloudAdopt, type AdoptionChoice } from '@/state/cloud/adopt'

const CONFIRM_LABEL: Record<AdoptionChoice, string> = {
  merge: 'Fusionar y subir',
  'use-cloud': 'Usar los de la nube',
  'upload-local': 'Subir mis datos',
  'start-fresh': 'Empezar de cero',
}

function copyFor(
  remoteKind: 'empty' | 'data',
  otherAccount: boolean,
): { title: string; intro: string } {
  if (remoteKind === 'empty' && otherAccount) {
    return {
      title: 'Este dispositivo tiene datos de otra cuenta',
      intro: 'Este navegador guarda datos de otra cuenta de Google. ¿Qué querés hacer con ellos?',
    }
  }
  if (remoteKind === 'empty') {
    return {
      title: 'Subí tus datos a la nube',
      intro:
        'Todavía no hay datos tuyos en la nube. Podés subir los de este dispositivo para verlos en otros.',
    }
  }
  if (otherAccount) {
    return {
      title: 'Datos en dos lugares',
      intro:
        'Los datos de este dispositivo son de otra cuenta y tu cuenta de Google ya tiene datos propios. Elegí qué hacer; no se reemplaza nada hasta que confirmes.',
    }
  }
  return {
    title: 'Tus datos están en dos lugares',
    intro:
      'Este dispositivo y tu cuenta de Google tienen datos distintos. Elegí qué hacer: no se reemplaza nada hasta que confirmes.',
  }
}

/** Diálogo de primera conexión: subir, bajar o fusionar datos locales y de la nube (F2). */
export function CloudAdoptDialog() {
  const offer = useCloudAdopt((state) => state.offer)
  const selected = useCloudAdopt((state) => state.selected)
  const busy = useCloudAdopt((state) => state.busy)
  const error = useCloudAdopt((state) => state.error)
  const setSelected = useCloudAdopt((state) => state.setSelected)
  const choose = useCloudAdopt((state) => state.choose)
  const defer = useCloudAdopt((state) => state.defer)
  const titleId = useId()
  const confirmRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!offer) {
      return
    }
    confirmRef.current?.focus()

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) {
        defer()
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [offer, busy, defer])

  if (!offer) {
    return null
  }

  const copy = copyFor(offer.remoteKind, offer.otherAccount)

  return (
    <div
      className="dialog-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) {
          defer()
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
          {copy.title}
        </h2>
        <p className="type-body type-muted mt-2">{copy.intro}</p>
        {offer.recovered && (
          <p className="type-caption type-muted mt-2">
            Algunos datos de la nube estaban dañados; usamos lo que se pudo recuperar.
          </p>
        )}

        <div className="cloud-adopt-options mt-4" role="radiogroup" aria-labelledby={titleId}>
          {offer.options.map((option) => {
            const isSelected = selected === option.value
            const recommended = option.value === offer.recommended
            return (
              <label
                key={option.value}
                className={`cloud-adopt-option${isSelected ? ' is-selected' : ''}`}
              >
                <input
                  type="radio"
                  className="cloud-adopt-option__input"
                  name="cloud-adopt-choice"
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

        {error && (
          <p className="type-caption account-error mt-3" role="alert">
            {error}
          </p>
        )}

        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <button type="button" className="btn btn-secondary" onClick={defer} disabled={busy}>
            Ahora no
          </button>
          <button
            ref={confirmRef}
            type="button"
            className="btn btn-primary"
            onClick={() => void choose()}
            disabled={busy || selected === null}
          >
            {busy ? 'Guardando…' : selected ? CONFIRM_LABEL[selected] : 'Confirmar'}
          </button>
        </div>
      </div>
    </div>
  )
}
