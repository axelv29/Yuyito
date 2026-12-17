import { create } from 'zustand'

export type CloudReadNotice =
  { kind: 'read-failed' } | { kind: 'future'; version: number } | { kind: 'recovered' }

export type CloudReadPhase = 'idle' | 'reading' | 'done' | 'error'

export interface CloudReadState {
  phase: CloudReadPhase
  /** La fila remota es de una versión más nueva: no se debe escribir en la nube. */
  writesBlocked: boolean
  notice: CloudReadNotice | null
  dismissNotice: () => void
}

export function initialCloudReadState(): Pick<
  CloudReadState,
  'phase' | 'writesBlocked' | 'notice'
> {
  return { phase: 'idle', writesBlocked: false, notice: null }
}

export const useCloudRead = create<CloudReadState>((set) => ({
  ...initialCloudReadState(),

  // La versión futura solo se resuelve actualizando la app: no se descarta.
  dismissNotice: () => set((state) => (state.notice?.kind === 'future' ? state : { notice: null })),
}))
