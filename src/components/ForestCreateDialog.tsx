import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from 'react'
import {
  FOREST_DESCRIPTION_MAX_LENGTH,
  FOREST_GOAL_HOURS_MAX,
  FOREST_NAME_MAX_LENGTH,
  FOREST_SIZES,
  type ForestSize,
} from '@/config/forest'
import { useEdgeScrollbar } from '@/hooks/useEdgeScrollbar'
import { describeForestCountdown, formatDateKey, shiftDateKey, todayKey } from '@/logic/forest'
import { useStore } from '@/state/store'
import type { Forest, NewForestInput } from '@/state/types'
import { DatePicker } from './DatePicker'
import { ForestPreviewCanvas } from './ForestPreviewCanvas'
import { Select } from './Select'
import { CloseIcon, MinusIcon, PineIcon, PlusIcon } from './icons'

interface ForestCreateDialogProps {
  open: boolean
  onClose: () => void
  onCreate: (input: NewForestInput, forestId?: string) => string | null
  /** Cuando está presente, el diálogo edita ese bosque en vez de crear uno. */
  forest?: Forest | null
  night?: boolean
}

const DEFAULT_GOAL_HOURS = 40
const DEFAULT_WEEKLY_GOAL_HOURS = 5
const SIZE_OPTIONS = FOREST_SIZES.map((option) => ({
  value: String(option),
  label: `${option}×${option}`,
}))

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value)))
}

interface GoalFieldProps {
  label: string
  value: number
  max: number
  unit: string
  onChange: (value: number) => void
}

/** Número compacto con −/+ y edición a mano, igual que los campos de sesión. */
function NumberField({ label, value, max, unit, onChange }: GoalFieldProps) {
  const [draft, setDraft] = useState(String(value))
  const editing = useRef(false)
  const maxDigits = String(max).length

  useEffect(() => {
    if (!editing.current) {
      setDraft(String(value))
    }
  }, [value])

  const commit = (raw: string) => {
    const parsed = Number.parseInt(raw, 10)
    const next = Number.isFinite(parsed) ? clamp(parsed, 1, max) : value
    if (next !== value) {
      onChange(next)
    }
    setDraft(String(next))
  }

  const handleChange = (event: ChangeEvent<HTMLInputElement>) => {
    const digits = event.target.value.replace(/\D/g, '').slice(0, maxDigits)
    setDraft(digits)
    if (digits !== '') {
      onChange(clamp(Number(digits), 1, max))
    }
  }

  return (
    <span className="num-field">
      <button
        type="button"
        className="num-field__btn"
        onClick={() => onChange(clamp(value - 1, 1, max))}
        disabled={value <= 1}
        aria-label={`Reducir ${label}`}
      >
        <MinusIcon />
      </button>

      <span className="num-field__value">
        <input
          className="num-field__input"
          value={draft}
          inputMode="numeric"
          pattern="[0-9]*"
          aria-label={label}
          style={{ width: `${Math.max(1, draft.length)}ch` }}
          onFocus={() => {
            editing.current = true
          }}
          onChange={handleChange}
          onBlur={() => {
            editing.current = false
            commit(draft)
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.currentTarget.blur()
            }
          }}
        />
        <span className="num-field__unit">{unit}</span>
      </span>

      <button
        type="button"
        className="num-field__btn"
        onClick={() => onChange(clamp(value + 1, 1, max))}
        disabled={value >= max}
        aria-label={`Aumentar ${label}`}
      >
        <PlusIcon />
      </button>
    </span>
  )
}

interface SwitchProps {
  checked: boolean
  label: string
  onChange: (checked: boolean) => void
}

function Switch({ checked, label, onChange }: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className="session-switch-control"
      onClick={() => onChange(!checked)}
    >
      <span className="session-switch-control__knob" aria-hidden="true" />
    </button>
  )
}

export const ForestCreateDialog = memo(function ForestCreateDialog({
  open,
  onClose,
  onCreate,
  forest,
  night = false,
}: ForestCreateDialogProps) {
  const nameRef = useRef<HTMLInputElement>(null)
  const bodyScrollbar = useEdgeScrollbar<HTMLFormElement>()
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [size, setSize] = useState<ForestSize>(8)
  const [hasEndDate, setHasEndDate] = useState(false)
  const [endDate, setEndDate] = useState<string | null>(null)
  const [hasGoal, setHasGoal] = useState(false)
  const [goalHours, setGoalHours] = useState(DEFAULT_GOAL_HOURS)
  const [hasWeeklyGoal, setHasWeeklyGoal] = useState(false)
  const [weeklyGoalHours, setWeeklyGoalHours] = useState(DEFAULT_WEEKLY_GOAL_HOURS)
  const [error, setError] = useState<string | null>(null)

  const allTrees = useStore((state) => state.trees)
  const isEditing = forest != null
  // En edición la vista previa muestra los árboles reales, igual que el selector.
  const forestTrees = useMemo(
    () => (forest ? allTrees.filter((tree) => tree.forestId === forest.id) : null),
    [allTrees, forest],
  )

  const reset = useCallback((target?: Forest | null) => {
    setName(target?.name ?? '')
    setDescription(target?.description ?? '')
    setSize(target?.size ?? 8)
    setHasEndDate(target?.endsOn != null)
    setEndDate(target?.endsOn ?? null)
    setHasGoal(target?.goalHours != null)
    setGoalHours(target?.goalHours ?? DEFAULT_GOAL_HOURS)
    setHasWeeklyGoal(target?.weeklyGoalHours != null)
    setWeeklyGoalHours(target?.weeklyGoalHours ?? DEFAULT_WEEKLY_GOAL_HOURS)
    setError(null)
  }, [])

  const forestKey = open ? (forest?.id ?? 'new') : null
  const [appliedKey, setAppliedKey] = useState<string | null>(null)
  if (forestKey !== appliedKey) {
    setAppliedKey(forestKey)
    reset(forest ?? null)
  }

  const handleClose = useCallback(() => {
    reset(null)
    setAppliedKey(null)
    onClose()
  }, [onClose, reset])

  useEffect(() => {
    if (!open) {
      return
    }

    const frame = window.requestAnimationFrame(() => nameRef.current?.focus())
    return () => window.cancelAnimationFrame(frame)
  }, [open])

  useEffect(() => {
    if (!open) {
      return
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        handleClose()
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [open, handleClose])

  if (!open) {
    return null
  }

  const countdown = endDate ? describeForestCountdown(endDate) : null
  const capacity = size * size
  const treeCount = forestTrees?.length ?? 0
  const goal = hasGoal ? goalHours : null
  const weeklyGoal = hasWeeklyGoal ? weeklyGoalHours : null

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()

    if (!name.trim()) {
      setError('Poné un nombre para reconocer el bosque.')
      nameRef.current?.focus()
      return
    }

    if (hasEndDate && !endDate) {
      setError('Elegí la fecha de finalización o desmarcá la opción.')
      return
    }

    const created = onCreate(
      {
        name,
        description,
        size,
        endsOn: hasEndDate ? endDate : null,
        goalHours: goal,
        weeklyGoalHours: weeklyGoal,
      },
      forest?.id,
    )

    if (created) {
      handleClose()
    }
  }

  return (
    <div
      className="dialog-backdrop fixed inset-0 z-50 flex items-center justify-center overflow-y-auto p-4"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) {
          handleClose()
        }
      }}
    >
      <div
        className="card card--roomy forest-dialog session-dialog my-auto w-full max-w-5xl"
        role="dialog"
        aria-modal="true"
        aria-labelledby="forest-dialog-title"
      >
        <div className="forest-dialog__head">
          <div className="flex min-w-0 items-start gap-3">
            <span className="session-icon forest-dialog__icon">
              <PineIcon />
            </span>
            <div className="min-w-0">
              <p className="eyebrow">{forest ? forest.name : 'Tus objetivos'}</p>
              <h2 id="forest-dialog-title" className="type-title-lg">
                {forest ? 'Editar bosque' : 'Nuevo bosque'}
              </h2>
            </div>
          </div>
          <button
            type="button"
            className="icon-button forest-dialog__close"
            onClick={handleClose}
            aria-label="Cerrar"
          >
            <CloseIcon />
          </button>
        </div>

        <form
          id="forest-form"
          className={`forest-dialog__body edge-scrollbar${bodyScrollbar.nearEdge ? ' is-scrollbar-visible' : ''}`}
          onSubmit={handleSubmit}
          onPointerMove={bodyScrollbar.onPointerMove}
          onPointerLeave={bodyScrollbar.onPointerLeave}
        >
          <div className="forest-dialog__form">
          <section className="session-section" aria-label="Datos del bosque">
            <div className="forest-field">
              <label className="settings-label" htmlFor="forest-name">
                <span className="type-body">Nombre del bosque</span>
              </label>
              <input
                ref={nameRef}
                id="forest-name"
                className="field-input"
                value={name}
                onChange={(event) => {
                  setName(event.target.value)
                  if (error) {
                    setError(null)
                  }
                }}
                maxLength={FOREST_NAME_MAX_LENGTH}
                placeholder="Semestre 2026, Cálculo I, Examen final…"
                autoComplete="off"
              />
            </div>

            <div className="forest-field">
              <div className="forest-field__label-row">
                <label className="settings-label" htmlFor="forest-description">
                  <span className="type-body">Descripción</span>
                </label>
                <span className="type-micro type-muted">
                  {description.length}/{FOREST_DESCRIPTION_MAX_LENGTH}
                </span>
              </div>
              <textarea
                id="forest-description"
                className="field-textarea"
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                maxLength={FOREST_DESCRIPTION_MAX_LENGTH}
                placeholder="Qué querés sostener en este bosque."
              />
            </div>
          </section>

          <section className="session-section" aria-label="Tamaño del bosque">
            <div className="session-section__head">
              <h3 className="type-title">Tamaño</h3>
              <span className="type-micro type-muted">{capacity} espacios</span>
            </div>

            <Select
              className="select--block"
              value={String(size)}
              options={SIZE_OPTIONS}
              onChange={(value) => {
                setSize(Number(value) as ForestSize)
                if (error) {
                  setError(null)
                }
              }}
              ariaLabel="Tamaño del bosque"
              disabled={isEditing}
            />

            <span className="forest-field__hint type-caption type-muted">
              {isEditing
                ? 'El tamaño no se puede cambiar una vez creado.'
                : `${capacity} celdas para plantar árboles.`}
            </span>
          </section>

          <section className="session-section" aria-label="Metas del bosque">
            <div className="session-section__head">
              <h3 className="type-title">Metas</h3>
              <span className="type-micro type-muted">Opcionales</span>
            </div>

            <div className="session-settings">
              <div className="session-setting">
                <span className="session-setting__label">Fecha de finalización</span>
                <Switch
                  checked={hasEndDate}
                  label="Fecha de finalización"
                  onChange={(checked) => {
                    setHasEndDate(checked)
                    if (checked && !endDate) {
                      setEndDate(shiftDateKey(todayKey(), 30))
                    }
                    if (error) {
                      setError(null)
                    }
                  }}
                />
              </div>

              {hasEndDate && (
                <div className="session-setting session-setting--sub forest-setting-row">
                  <DatePicker
                    value={endDate}
                    onChange={(value) => {
                      setEndDate(value)
                      if (error) {
                        setError(null)
                      }
                    }}
                    min={todayKey()}
                    ariaLabel="Fecha de finalización del bosque"
                  />
                  {endDate && countdown && (
                    <span
                      className={countdown.past ? 'forest-chip forest-chip--past' : 'forest-chip'}
                    >
                      {countdown.label}
                    </span>
                  )}
                </div>
              )}

              <div className="session-setting">
                <span className="session-setting__label">Meta global</span>
                <Switch
                  checked={hasGoal}
                  label="Meta global"
                  onChange={(checked) => {
                    setHasGoal(checked)
                    if (error) {
                      setError(null)
                    }
                  }}
                />
              </div>

              {hasGoal && (
                <div className="session-setting session-setting--sub">
                  <span className="session-setting__label">Horas de enfoque</span>
                  <NumberField
                    label="Horas de la meta global"
                    value={goalHours}
                    max={FOREST_GOAL_HOURS_MAX}
                    unit="h"
                    onChange={setGoalHours}
                  />
                </div>
              )}

              <div className="session-setting">
                <span className="session-setting__label">Meta semanal</span>
                <Switch
                  checked={hasWeeklyGoal}
                  label="Meta semanal"
                  onChange={(checked) => {
                    setHasWeeklyGoal(checked)
                    if (error) {
                      setError(null)
                    }
                  }}
                />
              </div>

              {hasWeeklyGoal && (
                <>
                  <div className="session-setting session-setting--sub">
                    <span className="session-setting__label">Horas por semana</span>
                    <NumberField
                      label="Horas de la meta semanal"
                      value={weeklyGoalHours}
                      max={FOREST_GOAL_HOURS_MAX}
                      unit="h"
                      onChange={setWeeklyGoalHours}
                    />
                  </div>
                  <div className="session-setting session-setting--sub">
                    <span className="session-setting__hint">
                      La semana empieza el lunes y el avance se reinicia cada lunes.
                    </span>
                  </div>
                </>
              )}
            </div>

            <span className="forest-field__hint type-caption type-muted">
              Las metas solo miden tu avance; no bloquean las sesiones.
            </span>
          </section>

          {error && (
            <p className="forest-form__error type-caption" role="alert">
              {error}
            </p>
          )}
          </div>

          <aside className="forest-preview-column" aria-label="Vista previa del bosque">
            <div className="session-section__head">
              <h3 className="type-title">Vista previa</h3>
              <span className="type-micro type-muted">
                {isEditing
                  ? `${treeCount} ${treeCount === 1 ? 'árbol' : 'árboles'}`
                  : 'Árboles de ejemplo'}
              </span>
            </div>
            <div className="forest-preview">
              <div className="forest-preview__canvas-wrap">
                <ForestPreviewCanvas
                  size={size}
                  trees={forestTrees ?? undefined}
                  example={!isEditing}
                  night={night}
                />
              </div>
              <div className="forest-preview__body">
                <div className="forest-preview__title-row">
                  <h4 className="type-title">{name.trim() || 'Tu bosque'}</h4>
                  <span className="forest-preview__size">
                    {size}×{size}
                  </span>
                </div>
                <p className="forest-preview__description type-caption type-muted">
                  {description.trim() || 'Sin descripción todavía.'}
                </p>
                <div className="forest-preview__meta">
                  <span className="type-micro type-muted">
                    Cada árbol crece con tu enfoque
                  </span>
                  <span className="forest-chip forest-chip--soft">{capacity} espacios</span>
                </div>
                {(hasEndDate || goal !== null || weeklyGoal !== null) && (
                  <>
                    <div className="forest-preview__divider" />
                    <div className="forest-preview__details">
                      {hasEndDate && endDate && (
                        <span className="forest-preview__detail type-caption type-muted">
                          Hasta el {formatDateKey(endDate)}
                        </span>
                      )}
                      {hasEndDate && countdown && (
                        <span
                          className={
                            countdown.past ? 'forest-chip forest-chip--past' : 'forest-chip'
                          }
                        >
                          {countdown.label}
                        </span>
                      )}
                      {goal !== null && (
                        <span className="forest-chip forest-chip--soft">Meta · {goal} h</span>
                      )}
                      {weeklyGoal !== null && (
                        <span className="forest-chip forest-chip--soft">
                          Semanal · {weeklyGoal} h
                        </span>
                      )}
                    </div>
                  </>
                )}
              </div>
            </div>
          </aside>
        </form>

        <div className="forest-dialog__actions">
          <button type="button" className="btn btn-secondary" onClick={handleClose}>
            Cancelar
          </button>
          <button
            type="submit"
            form="forest-form"
            className="btn btn-primary"
            disabled={!name.trim()}
          >
            {isEditing ? 'Guardar cambios' : 'Crear bosque'}
          </button>
        </div>
      </div>
    </div>
  )
})
