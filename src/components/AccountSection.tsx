import { useState } from 'react'
import { LogIn, LogOut } from 'lucide-react'
import { initialsFor, useCloudAuth, type CloudAccount } from '@/state/cloud/auth'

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
          </div>

          {rowState === 'error' && rowError && (
            <p className="type-caption account-error" role="alert">
              {rowError}
            </p>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="btn btn-secondary btn--sm"
              onClick={() => void signOut()}
              disabled={busy}
            >
              <LogOut />
              {busy ? 'Cerrando sesión…' : 'Cerrar sesión'}
            </button>
            <button
              type="button"
              className="btn btn-ghost-danger btn--sm account-delete"
              disabled
              title="Próximamente: se habilita junto con el borrado de cuenta."
            >
              Borrar mi cuenta y mis datos
            </button>
          </div>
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
