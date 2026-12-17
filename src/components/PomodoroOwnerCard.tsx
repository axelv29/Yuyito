import { useEffect, useId, useRef } from 'react'
import {
  classifyOwnership,
  describeRemotePomodoro,
  isFollowerMode,
  ownerDisplayLabel,
  promptKey,
  useOwnership,
} from '@/state/cloud/ownershipCore'
import { abandonRemote, leaveItThere, takeControl } from '@/state/cloud/ownership'
import { useStore } from '@/state/store'

interface PomodoroOwnerCardProps {
  now: number
}

/**
 * Tarjeta de decisión de F6 (§9.4): hay un pomodoro activo de otro dispositivo.
 * Vivo: [Seguir acá] / [Dejar que siga allá]. Vencido: [Tomar el control] /
 * [Abandonarlo]. Sigue el patrón visual y de foco de CloudAdoptDialog.
 */
export function PomodoroOwnerCard({ now }: PomodoroOwnerCardProps) {
  const localActive = useStore((state) => state.active)
  const remoteActive = useOwnership((state) => state.remoteActive)
  const device = useOwnership((state) => state.device)
  const contract = useOwnership((state) => state.contract)
  const detached = useOwnership((state) => state.detached)
  const dismissedKey = useOwnership((state) => state.dismissedKey)
  const busy = useOwnership((state) => state.busy)
  const error = useOwnership((state) => state.error)
  const titleId = useId()
  const primaryRef = useRef<HTMLButtonElement>(null)

  const active = localActive ?? remoteActive
  const mode = classifyOwnership({
    deviceId: device.id,
    ownerDeviceId: contract.ownerDeviceId,
    hasRemoteActive: contract.hasRemoteActive,
    fresh: contract.fresh,
    paused: active?.pausedAt !== null && active?.pausedAt !== undefined,
    detached,
  })
  const follower = isFollowerMode(mode)
  const key = active !== null ? promptKey(active, contract) : null
  const open =
    active !== null && follower && (localActive !== null || detached) && dismissedKey !== key

  useEffect(() => {
    if (!open) {
      return
    }
    primaryRef.current?.focus()

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) {
        leaveItThere()
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, busy, localActive, remoteActive])

  if (!open || active === null) {
    return null
  }

  const stale = mode === 'follower-stale'
  const label = ownerDisplayLabel(contract.ownerLabel, contract.ownerDeviceId)
  const summary = describeRemotePomodoro(active, now)
  const working = busy !== null

  return (
    <div
      className="dialog-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !working) {
          leaveItThere()
        }
      }}
    >
      <div
        className="card card--roomy max-h-[calc(100dvh-2rem)] w-full max-w-md overflow-y-auto"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <p className="eyebrow">{stale ? 'Pomodoro sin dueño' : 'Sesión en curso'}</p>
        <h2 id={titleId} className="type-title mt-1">
          {stale
            ? `El pomodoro quedó sin dueño en «${label}»`
            : `Ya hay un pomodoro corriendo en «${label}»`}
        </h2>
        <p className="type-body type-muted mt-2">{summary.summary}</p>
        <p className="type-caption type-muted mt-2">
          {stale
            ? 'El otro dispositivo dejó de responder. Podés tomar el control y seguir desde el tiempo restante, o abandonar el pomodoro.'
            : 'El reloj corre en ese dispositivo. Podés seguir acá desde el tiempo restante o dejar que siga allá y mirar sin tocarlo.'}
        </p>

        {error && (
          <p className="type-caption account-error mt-3" role="alert">
            {error}
          </p>
        )}

        <div className="mt-5 flex flex-wrap justify-end gap-2">
          {stale ? (
            <>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => void abandonRemote()}
                disabled={working}
              >
                {busy === 'abandoning' ? 'Abandonando…' : 'Abandonarlo'}
              </button>
              <button
                ref={primaryRef}
                type="button"
                className="btn btn-primary"
                onClick={() => void takeControl()}
                disabled={working}
              >
                {busy === 'claiming' ? 'Tomando el control…' : 'Tomar el control'}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={leaveItThere}
                disabled={working}
              >
                Dejar que siga allá
              </button>
              <button
                ref={primaryRef}
                type="button"
                className="btn btn-primary"
                onClick={() => void takeControl()}
                disabled={working}
              >
                {busy === 'claiming' ? 'Tomando el control…' : 'Seguir acá'}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
