import { useRef, useState, type FormEvent, type PointerEvent } from 'react'
import {
  ArrowDown,
  ArrowUp,
  Check,
  GripVertical,
  Pencil,
  Plus,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react'
import { STAGE_COLOR_PRESETS } from './helpers'
import type { LegalProcess, LegalStatus } from './types'

interface LegalStatusOrganizerModalProps {
  statuses: LegalStatus[]
  processes: LegalProcess[]
  isAdmin: boolean
  savingStatusId: number | null
  reorderingStatuses: boolean
  onClose: () => void
  onOpenNewStage: () => void
  onSaveStatus: (status: LegalStatus, name: string, color: string) => Promise<boolean>
  onReorderStatuses: (orderedIds: number[]) => Promise<void>
  onMoveStatus: (statusId: number, direction: -1 | 1) => Promise<void>
  onDeleteStatus: (status: LegalStatus, targetStatusId?: number) => Promise<boolean>
}

export default function LegalStatusOrganizerModal({
  statuses,
  processes,
  isAdmin,
  savingStatusId,
  reorderingStatuses,
  onClose,
  onOpenNewStage,
  onSaveStatus,
  onReorderStatuses,
  onMoveStatus,
  onDeleteStatus,
}: LegalStatusOrganizerModalProps) {
  const [editingStatusId, setEditingStatusId] = useState<number | null>(null)
  const [editingName, setEditingName] = useState('')
  const [editingColor, setEditingColor] = useState('#2877b8')

  // F3: Migração ao excluir fase em uso
  const [migratingStatus, setMigratingStatus] = useState<{ status: LegalStatus; count: number } | null>(null)
  const [migrationTargetId, setMigrationTargetId] = useState<string>('')

  // A5: Drag & drop (Web) + Long-press & move (Mobile touch)
  const [draggedId, setDraggedId] = useState<number | null>(null)
  const [dragOverId, setDragOverId] = useState<number | null>(null)
  const [touchDraggingId, setTouchDraggingId] = useState<number | null>(null)
  const longPressTimerRef = useRef<number | null>(null)
  const listRef = useRef<HTMLDivElement>(null)

  function startEdit(status: LegalStatus) {
    setEditingStatusId(status.id)
    setEditingName(status.name)
    setEditingColor(status.color || '#2877b8')
    setMigratingStatus(null)
  }

  async function submitEdit(event: FormEvent, status: LegalStatus) {
    event.preventDefault()
    const ok = await onSaveStatus(status, editingName, editingColor)
    if (ok) {
      setEditingStatusId(null)
    }
  }

  function commitReorder(sourceId: number, targetId: number) {
    if (sourceId === targetId || reorderingStatuses) return
    const currentIds = statuses.map((s) => s.id)
    const fromIdx = currentIds.indexOf(sourceId)
    const toIdx = currentIds.indexOf(targetId)
    if (fromIdx < 0 || toIdx < 0) return
    const next = [...currentIds]
    const [moved] = next.splice(fromIdx, 1)
    next.splice(toIdx, 0, moved)
    void onReorderStatuses(next)
  }

  function clearLongPressTimer() {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current)
      longPressTimerRef.current = null
    }
  }

  function handleTouchPointerDown(event: PointerEvent<HTMLDivElement>, statusId: number) {
    if (event.pointerType === 'mouse' || editingStatusId !== null || reorderingStatuses) return
    const target = event.target as HTMLElement
    if (target.closest('button, input, select')) return
    clearLongPressTimer()
    const pointerTarget = event.currentTarget
    const pointerId = event.pointerId
    longPressTimerRef.current = window.setTimeout(() => {
      setTouchDraggingId(statusId)
      setDragOverId(statusId)
      try {
        pointerTarget.setPointerCapture(pointerId)
      } catch {
        // ignore
      }
      if (navigator.vibrate) navigator.vibrate(25)
    }, 320)
  }

  function handleTouchPointerMove(event: PointerEvent<HTMLDivElement>) {
    if (touchDraggingId === null) {
      // Se o usuário estiver rolando antes do tempo de hold, cancela o long-press
      if (Math.abs(event.movementY) > 6 || Math.abs(event.movementX) > 6) {
        clearLongPressTimer()
      }
      return
    }
    event.preventDefault()
    const el = document.elementFromPoint(event.clientX, event.clientY)
    const row = el?.closest('[data-status-row-id]') as HTMLElement | null
    if (row) {
      const hoveredId = Number(row.dataset.statusRowId)
      if (Number.isFinite(hoveredId) && hoveredId !== dragOverId) {
        setDragOverId(hoveredId)
      }
    }
  }

  function handleTouchPointerUp() {
    clearLongPressTimer()
    if (touchDraggingId !== null && dragOverId !== null && touchDraggingId !== dragOverId) {
      commitReorder(touchDraggingId, dragOverId)
    }
    setTouchDraggingId(null)
    setDragOverId(null)
  }

  function requestDelete(status: LegalStatus) {
    const count = processes.filter((p) => p.status_id === status.id).length
    if (count > 0) {
      const fallback = statuses.find((s) => s.id !== status.id)
      setMigratingStatus({ status, count })
      setMigrationTargetId(fallback ? String(fallback.id) : '')
      setEditingStatusId(null)
      return
    }
    void onDeleteStatus(status)
  }

  async function confirmMigrationDelete(event: FormEvent) {
    event.preventDefault()
    if (!migratingStatus || !migrationTargetId) return
    const ok = await onDeleteStatus(migratingStatus.status, Number(migrationTargetId))
    if (ok) {
      setMigratingStatus(null)
      setMigrationTargetId('')
    }
  }

  return (
    <div
      className="legal-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="legal-status-organizer-title"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="legal-modal legal-status-organizer-modal">
        <header className="legal-modal-heading">
          <div className="legal-modal-title-wrap">
            <SlidersHorizontal size={20} className="legal-modal-icon" />
            <div>
              <h2 id="legal-status-organizer-title">Organizar fases do fluxo</h2>
              <p className="legal-organizer-hint-desktop">Arraste as fases para reordenar as colunas do Kanban, edite nomes/cores ou remova etapas.</p>
              <p className="legal-organizer-hint-mobile">Pressione e segure para mover ou use as setas ↑↓ para reordenar as fases.</p>
            </div>
          </div>
          <button type="button" className="icon-button" aria-label="Fechar organizador" onClick={onClose}>
            <X size={18} />
          </button>
        </header>

        <div className="legal-status-organizer-body" ref={listRef}>
          {migratingStatus && (
            <form className="legal-status-migration-box" onSubmit={(e) => void confirmMigrationDelete(e)}>
              <strong>Migrar processos antes de excluir “{migratingStatus.status.name}”</strong>
              <p>
                Esta fase possui <strong>{migratingStatus.count} processo(s)</strong>. Escolha para qual fase eles serão movidos automaticamente:
              </p>
              <div className="legal-status-migration-controls">
                <select value={migrationTargetId} onChange={(e) => setMigrationTargetId(e.target.value)} required>
                  {statuses
                    .filter((s) => s.id !== migratingStatus.status.id)
                    .map((s) => (
                      <option key={s.id} value={s.id}>{s.name}</option>
                    ))}
                </select>
                <button type="submit" className="primary-button" disabled={!migrationTargetId}>
                  Migrar e excluir fase
                </button>
                <button type="button" className="secondary-button" onClick={() => setMigratingStatus(null)}>
                  Cancelar
                </button>
              </div>
            </form>
          )}

          {statuses.map((status, index) => {
            const count = processes.filter((p) => p.status_id === status.id).length
            const isEditing = editingStatusId === status.id
            const isDragging = draggedId === status.id || touchDraggingId === status.id
            const isDragOver = dragOverId === status.id && (draggedId !== status.id && touchDraggingId !== status.id)

            return (
              <div
                key={status.id}
                data-status-row-id={status.id}
                draggable={!isEditing && !reorderingStatuses}
                onDragStart={(e) => {
                  setDraggedId(status.id)
                  e.dataTransfer.effectAllowed = 'move'
                }}
                onDragOver={(e) => {
                  e.preventDefault()
                  if (draggedId !== null && draggedId !== status.id) {
                    setDragOverId(status.id)
                  }
                }}
                onDragLeave={() => {
                  if (dragOverId === status.id) setDragOverId(null)
                }}
                onDrop={(e) => {
                  e.preventDefault()
                  if (draggedId !== null && draggedId !== status.id) {
                    commitReorder(draggedId, status.id)
                  }
                  setDraggedId(null)
                  setDragOverId(null)
                }}
                onDragEnd={() => {
                  setDraggedId(null)
                  setDragOverId(null)
                }}
                onPointerDown={(e) => handleTouchPointerDown(e, status.id)}
                onPointerMove={handleTouchPointerMove}
                onPointerUp={handleTouchPointerUp}
                onPointerCancel={handleTouchPointerUp}
                className={`legal-status-organizer-row${isEditing ? ' is-editing' : ''}${isDragging ? ' is-dragging' : ''}${isDragOver ? ' is-drag-over' : ''}`}
              >
                {isEditing ? (
                  <form className="legal-status-organizer-edit" onSubmit={(e) => void submitEdit(e, status)}>
                    <div className="legal-status-organizer-edit-top">
                      <span className="legal-status-organizer-dot" style={{ background: editingColor }} />
                      <input
                        value={editingName}
                        onChange={(e) => setEditingName(e.target.value)}
                        aria-label={`Novo nome para ${status.name}`}
                        maxLength={80}
                        required
                        autoFocus
                      />
                      <button
                        type="submit"
                        className="primary-button"
                        disabled={savingStatusId === status.id || !editingName.trim()}
                      >
                        <Check size={14} /> Salvar
                      </button>
                      <button
                        type="button"
                        className="secondary-button"
                        onClick={() => setEditingStatusId(null)}
                      >
                        Cancelar
                      </button>
                    </div>
                    <div className="legal-status-edit-colors">
                      <span className="legal-status-edit-color-label">Cor:</span>
                      <div className="legal-status-color-swatches">
                        {STAGE_COLOR_PRESETS.map((hex) => (
                          <button
                            key={hex}
                            type="button"
                            className={`legal-status-swatch${editingColor.toLowerCase() === hex ? ' is-selected' : ''}`}
                            style={{ backgroundColor: hex }}
                            onClick={() => setEditingColor(hex)}
                            aria-label={`Cor ${hex}`}
                          />
                        ))}
                        <label className="legal-status-custom-color" title="Cor personalizada">
                          <input
                            type="color"
                            value={editingColor}
                            onChange={(e) => setEditingColor(e.target.value)}
                          />
                        </label>
                      </div>
                    </div>
                  </form>
                ) : (
                  <>
                    <div className="legal-status-organizer-main">
                      <span className="legal-status-drag-handle" title="Arraste para reordenar">
                        <GripVertical size={15} />
                      </span>
                      <span className="legal-status-organizer-order">{index + 1}</span>
                      <span className="legal-status-organizer-dot" style={{ background: status.color }} />
                      <strong className="legal-status-organizer-name">{status.name}</strong>
                      <span className="legal-status-organizer-count" title={`${count} processo(s) nesta fase`}>
                        {count}
                      </span>
                    </div>
                    <div className="legal-status-organizer-actions">
                      {/* A5: Setas apenas no mobile; no web somente drag & drop */}
                      <button
                        type="button"
                        className="icon-button legal-mobile-order-btn"
                        disabled={index === 0 || reorderingStatuses}
                        aria-label={`Mover ${status.name} para cima`}
                        title="Subir na ordem"
                        onClick={() => void onMoveStatus(status.id, -1)}
                      >
                        <ArrowUp size={14} />
                      </button>
                      <button
                        type="button"
                        className="icon-button legal-mobile-order-btn"
                        disabled={index === statuses.length - 1 || reorderingStatuses}
                        aria-label={`Mover ${status.name} para baixo`}
                        title="Descer na ordem"
                        onClick={() => void onMoveStatus(status.id, 1)}
                      >
                        <ArrowDown size={14} />
                      </button>
                      <button
                        type="button"
                        className="icon-button"
                        aria-label={`Editar ${status.name}`}
                        title="Editar nome e cor"
                        onClick={() => startEdit(status)}
                      >
                        <Pencil size={14} />
                      </button>
                      {isAdmin && (
                        <button
                          type="button"
                          className="icon-button danger-action"
                          disabled={statuses.length <= 1}
                          aria-label={`Excluir ${status.name}`}
                          title={statuses.length <= 1 ? 'Mantenha pelo menos uma fase' : 'Excluir fase'}
                          onClick={() => requestDelete(status)}
                        >
                          <Trash2 size={14} />
                        </button>
                      )}
                    </div>
                  </>
                )}
              </div>
            )
          })}
        </div>

        <footer className="legal-status-organizer-footer">
          <button
            type="button"
            className="primary-button"
            onClick={() => {
              onClose()
              onOpenNewStage()
            }}
          >
            <Plus size={14} /> Nova etapa
          </button>
          <button type="button" className="secondary-button" onClick={onClose}>
            Concluir
          </button>
        </footer>
      </div>
    </div>
  )
}
