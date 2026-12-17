import { useState, type ReactNode } from 'react'
import { LogIn, LogOut } from 'lucide-react'
import { initialsFor, useCloudAuth, type CloudAccount } from '@/state/cloud/auth'
import { useCloudSync, type CloudSyncStatus } from '@/state/cloud/syncCore'
import { TrashIcon } from './icons'

const SYNC_LABELS: Record<Exclude<CloudSyncStatus, 'idle'>, string> = {
  saved: 'Guardado en la nube',
  syncing: 'Sincronizando…',
  offline: 'Sin conexión · tus cambios se guardan en este dispositivo',
  error: 'No se pudo subir · tus datos siguen en este dispositivo',
  conflict: 'Conflicto con los datos de la nube',
}

/** Indicador discreto del estado de subida (F4). */
function CloudSyncIndicator() {
  const status = useCloudSync((state) => state.status)
  const message = useCloudSync((state) => state.message)
  if (status === 'idle') {
    return null
  }
  const hasDetail = status === 'offline' || status === 'error' || status === 'conflict'
  return (
    <p
      className={`type-caption cloud-sync cloud-sync--${status}`}
      role="status"
      aria-live="polite"
      title={hasDetail && message ? message : undefined}
    >
      <span className="cloud-sync__dot" aria-hidden="true" />
      <span className="min-w-0">{SYNC_LABELS[status]}</span>
    </p>
  )
}

interface AccountActionProps {
  label: string
  hint?: string
  disabled?: boolean
  danger?: boolean
  onClick?: () => void
  children: ReactNode
}

/** Acción de la cuenta como ícono, con el texto en un tooltip al pasar el mouse. */
function AccountAction({
  label,
  hint,
  disabled = false,
  danger = false,
  onClick,
  children,
}: AccountActionProps) {
  return (
    <span className={`account-action${danger ? ' account-action--danger' : ''}`}>
      <button
        type="button"
        className="icon-button account-action__button"
        aria-label={hint ? `${label} (${hint})` : label}
        onClick={onClick}
        disabled={disabled}
      >
        {children}
      </button>
      <span className="account-action__tip" aria-hidden="true">
        {label}
        {hint && <span className="account-action__hint">{hint}</span>}
      </span>
    </span>
  )
}

function AccountAvatar({ account }: { account: CloudAccount }) {
  const [failed, setFailed] = useState(false)

  if (account.avatarUrl && !failed) {
    return (
      <img
        className="account-avatar"
        src={account.avatarUrl}
        alt=""
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
      />
    )
  }

  return (
    <span className="account-avatar account-avatar--fallback" aria-hidden="true">
      {initialsFor(account.name)}
    </span>
  )
}

/** Card de cuenta dentro de Ajustes generales (F1 del roadmap v0.2). */
export function AccountSection() {
  const status = useCloudAuth((state) => state.status)
  const account = useCloudAuth((state) => state.account)
  const busy = useCloudAuth((state) => state.busy)
  const error = useCloudAuth((state) => state.error)
  const rowState = useCloudAuth((state) => state.rowState)
  const rowError = useCloudAuth((state) => state.rowError)
  const signInWithGoogle = useCloudAuth((state) => state.signInWithGoogle)
  const signOut = useCloudAuth((state) => state.signOut)
  const dismissError = useCloudAuth((state) => state.dismissError)

  return (
    <section className="flex flex-col gap-2" aria-label="Cuenta">
      <p className="eyebrow">Cuenta</p>

      {status === 'signed-in' && account ? (
        <>
          <div className="account-row">
            <AccountAvatar key={account.avatarUrl ?? account.id} account={account} />
            <div className="min-w-0 flex-1">
              <p className="type-body account-name">{account.name}</p>
              {account.email && (
                <p className="type-caption type-muted account-email">{account.email}</p>
              )}
            </div>
            <div className="account-actions">
              <AccountAction
                label={busy ? 'Cerrando sesión…' : 'Cerrar sesión'}
                onClick={() => void signOut()}
                disabled={busy}
              >
                <LogOut />
              </AccountAction>
              <AccountAction
                label="Borrar mi cuenta y mis datos"
                hint="Próximamente"
                danger
                disabled
              >
                <TrashIcon />
              </AccountAction>
            </div>
          </div>

          <CloudSyncIndicator />

          {rowState === 'error' && rowError && (
            <p className="type-caption account-error" role="alert">
              {rowError}
            </p>
          )}
        </>
      ) : (
        <>
          <p className="type-caption type-muted">Se guarda en este dispositivo.</p>

          {status === 'disabled' ? (
            <p className="type-micro type-muted">
              La cuenta en la nube no está configurada en este entorno.
            </p>
          ) : (
            <>
              <button
                type="button"
                className="btn btn-secondary btn--sm"
                onClick={() => void signInWithGoogle()}
                disabled={busy || status === 'loading'}
              >
                <LogIn />
                {busy ? 'Conectando con Google…' : 'Entrar con Google'}
              </button>
              {!error && (
                <p className="type-micro type-muted">
                  Iniciá sesión para tener tus datos también en la nube y usarlos en otros
                  dispositivos.
                </p>
              )}
            </>
          )}
        </>
      )}

      {error && (
        <p className="type-caption account-error" role="alert">
          {error}{' '}
          <button type="button" className="account-error__dismiss" onClick={dismissError}>
            Cerrar
          </button>
        </p>
      )}
    </section>
  )
}
