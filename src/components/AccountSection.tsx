import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { LogIn, LogOut } from 'lucide-react'
import { SYNC_STATUS_LABELS, lastUploadText } from '@/state/cloud/accountPanel'
import { cloudSizeNotice } from '@/state/cloud/size'
import { initialsFor, useCloudAuth, type CloudAccount } from '@/state/cloud/auth'
import {
  DEVICE_LABEL_MAX_LENGTH,
  ensureDeviceIdentity,
  type DeviceIdentity,
} from '@/state/cloud/device'
import { updateDeviceLabel } from '@/state/cloud/ownership'
import { useOwnership } from '@/state/cloud/ownershipCore'
import { useCloudSync } from '@/state/cloud/syncCore'
import { DeleteAccountDialog } from './DeleteAccountDialog'
import { SignOutDialog } from './SignOutDialog'
import { PencilIcon, TrashIcon } from './icons'

/** Aviso preventivo y de tope de tamaño del documento en la nube (F9). */
function CloudSizeNotice() {
  const documentBytes = useCloudSync((state) => state.documentBytes)
  const notice = cloudSizeNotice(documentBytes)
  if (!notice) {
    return null
  }
  const exceeded = notice.level === 'exceeded'
  return (
    <p
      className={exceeded ? 'type-caption account-error' : 'type-caption type-muted'}
      role={exceeded ? 'alert' : 'status'}
      aria-live="polite"
    >
      {notice.text}
    </p>
  )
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
      <span className="min-w-0">{SYNC_STATUS_LABELS[status]}</span>
    </p>
  )
}

/** Nombre del dispositivo actual (F7): local, editable con un lápiz. */
function DeviceNameRow({ signedIn }: { signedIn: boolean }) {
  const ownershipDevice = useOwnership((state) => state.device)
  const [initialDevice] = useState<DeviceIdentity>(() => ensureDeviceIdentity())
  const device = ownershipDevice.id.length > 0 ? ownershipDevice : initialDevice
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [error, setError] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const editButtonRef = useRef<HTMLButtonElement>(null)
  const wasEditing = useRef(false)
  const errorId = useId()

  useEffect(() => {
    if (editing) {
      wasEditing.current = true
      inputRef.current?.focus()
      inputRef.current?.select()
      return
    }
    if (wasEditing.current) {
      wasEditing.current = false
      editButtonRef.current?.focus()
    }
  }, [editing])

  const startEditing = () => {
    setDraft(device.label)
    setError(null)
    setEditing(true)
  }

  const cancelEditing = () => {
    setError(null)
    setEditing(false)
  }

  const saveLabel = () => {
    if (!draft.trim()) {
      setError('Escribí un nombre para el dispositivo.')
      inputRef.current?.focus()
      return
    }
    const next = updateDeviceLabel(draft, { syncToCloud: signedIn })
    if (!next) {
      setError('Escribí un nombre para el dispositivo.')
      return
    }
    setDraft(next.label)
    setError(null)
    setEditing(false)
  }

  return (
    <div className="account-device">
      <div className="min-w-0 flex-1">
        <p className="type-caption type-muted">Este dispositivo</p>
        {editing ? (
          <form
            className="mt-1 flex flex-col gap-2"
            onSubmit={(event) => {
              event.preventDefault()
              saveLabel()
            }}
          >
            <input
              ref={inputRef}
              type="text"
              className="field-input"
              value={draft}
              onChange={(event) => {
                setDraft(event.target.value)
                if (error) {
                  setError(null)
                }
              }}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.preventDefault()
                  cancelEditing()
                }
              }}
              maxLength={DEVICE_LABEL_MAX_LENGTH}
              aria-label="Nombre del dispositivo"
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? errorId : undefined}
              autoComplete="off"
              spellCheck={false}
            />
            <div className="flex flex-wrap items-center gap-2">
              <button type="submit" className="btn btn-primary btn--sm">
                Guardar
              </button>
              <button type="button" className="btn btn-secondary btn--sm" onClick={cancelEditing}>
                Cancelar
              </button>
            </div>
          </form>
        ) : (
          <p className="type-body account-device__name">{device.label}</p>
        )}
        {error && (
          <p id={errorId} className="type-caption account-error" role="alert">
            {error}
          </p>
        )}
      </div>
      {!editing && (
        <button
          ref={editButtonRef}
          type="button"
          className="icon-button"
          onClick={startEditing}
          aria-label="Editar nombre del dispositivo"
          title="Editar nombre"
        >
          <PencilIcon />
        </button>
      )}
    </div>
  )
}

interface AccountActionProps {
  label: string
  hint?: string
  disabled?: boolean
  danger?: boolean
  hasPopup?: boolean
  onClick?: () => void
  children: ReactNode
}

/** Acción de la cuenta como ícono, con el texto en un tooltip al pasar el mouse. */
function AccountAction({
  label,
  hint,
  disabled = false,
  danger = false,
  hasPopup = false,
  onClick,
  children,
}: AccountActionProps) {
  return (
    <span className={`account-action${danger ? ' account-action--danger' : ''}`}>
      <button
        type="button"
        className="icon-button account-action__button"
        aria-label={hint ? `${label} (${hint})` : label}
        aria-haspopup={hasPopup ? 'dialog' : undefined}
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
  const lastUpload = useCloudSync((state) => state.lastUpload)
  const [now] = useState(() => Date.now())
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [signOutOpen, setSignOutOpen] = useState(false)
  const [deletedNotice, setDeletedNotice] = useState<string | null>(null)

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
                hasPopup
                onClick={() => setSignOutOpen(true)}
                disabled={busy}
              >
                <LogOut />
              </AccountAction>
              <AccountAction
                label="Borrar mi cuenta y mis datos"
                danger
                hasPopup
                onClick={() => setDeleteOpen(true)}
                disabled={busy}
              >
                <TrashIcon />
              </AccountAction>
            </div>
          </div>

          <CloudSyncIndicator />

          <p className="type-caption type-muted account-last-upload">
            {lastUploadText(lastUpload, account.id, now)}
          </p>

          <CloudSizeNotice />

          {rowState === 'error' && rowError && (
            <p className="type-caption account-error" role="alert">
              {rowError}
            </p>
          )}
        </>
      ) : (
        <>
          <p className="type-caption type-muted">Sin cuenta, todo se guarda en este dispositivo.</p>

          {deletedNotice && (
            <p className="type-caption delete-account-notice" role="status" aria-live="polite">
              {deletedNotice}
            </p>
          )}

          {status === 'disabled' ? (
            <p className="type-micro type-muted">
              La cuenta en la nube no está configurada en este entorno.
            </p>
          ) : (
            <>
              <button
                type="button"
                className="btn btn-secondary btn--sm"
                onClick={() => {
                  setDeletedNotice(null)
                  setSignOutOpen(false)
                  void signInWithGoogle()
                }}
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

      <DeviceNameRow signedIn={status === 'signed-in'} />

      <p className="type-caption account-privacy">
        <a
          className="account-privacy__link"
          href="/privacidad.html"
          target="_blank"
          rel="noopener noreferrer"
        >
          Privacidad y datos
        </a>{' '}
        ·{' '}
        <a
          className="account-privacy__link"
          href="/terminos.html"
          target="_blank"
          rel="noopener noreferrer"
        >
          Condiciones del servicio
        </a>
      </p>

      {signOutOpen && status === 'signed-in' && account && (
        <SignOutDialog
          busy={busy}
          onClose={() => {
            if (!busy) {
              setSignOutOpen(false)
            }
          }}
          onConfirm={async (choice) => {
            await signOut(choice)
            setSignOutOpen(false)
          }}
        />
      )}

      {deleteOpen && (
        <DeleteAccountDialog
          email={account?.email}
          onClose={() => setDeleteOpen(false)}
          onDeleted={() => {
            setDeleteOpen(false)
            setDeletedNotice(
              'Borramos tu cuenta y tus datos en la nube. El progreso local de este dispositivo quedó guardado.',
            )
          }}
        />
      )}
    </section>
  )
}
