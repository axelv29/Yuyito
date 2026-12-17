import { useCloudAdopt } from '@/state/cloud/adopt'

/** Aviso de la copia local previa a la primera escritura en la nube (F2). */
export function PreCloudBackupNotice() {
  const backupKey = useCloudAdopt((state) => state.backupKey)
  const restoreBackup = useCloudAdopt((state) => state.restoreBackup)
  const discardBackup = useCloudAdopt((state) => state.discardBackup)

  if (!backupKey) {
    return null
  }

  return (
    <div className="relative z-30 mx-auto w-full max-w-3xl px-4 pb-2">
      <div
        className="card card--compact toast type-body toast--info flex items-start gap-3"
        role="status"
        aria-live="polite"
      >
        <p className="flex-1">
          Antes de conectar la nube guardamos una copia de tus datos de este dispositivo. Podés
          volver atrás cuando quieras.
        </p>
        <div className="flex shrink-0 flex-wrap justify-end gap-1">
          <button
            type="button"
            className="btn btn-secondary btn--sm"
            onClick={() => void restoreBackup()}
          >
            Volver atrás
          </button>
          <button type="button" className="btn btn-secondary btn--sm" onClick={discardBackup}>
            Descartar copia
          </button>
        </div>
      </div>
    </div>
  )
}
