import { memo, type MouseEvent } from 'react'
import {
  Archive,
  Building2,
  Calendar,
  CalendarDays,
  Check,
  CheckSquare,
  Clock,
  Coins,
  Copy,
  GripVertical,
  Layers,
  Receipt,
  Timer,
  User,
} from 'lucide-react'
import {
  assigneeName,
  faceValue,
  formatCnjProcessNumber,
  getProcessAgingDays,
  getProcessDeadlineAlert,
  isConcludedStatus,
} from './helpers'
import type { FaceField, LegalProcess, LegalStatus } from './types'

interface LegalKanbanCardProps {
  process: LegalProcess
  face: FaceField[]
  today: string
  inSevenDays: string
  copiedKey: string | null
  statuses: LegalStatus[]
  compact?: boolean
  onDragStart: (id: number) => void
  onDragEnd: () => void
  onOpenDetail: (process: LegalProcess, openProgramming?: boolean) => void
  onCopy: (text: string, key: string) => void
  onChangeStatus: (process: LegalProcess, statusId: number) => void
}

const LegalKanbanCard = memo(function LegalKanbanCard({
  process,
  face,
  today,
  inSevenDays,
  copiedKey,
  statuses,
  compact = false,
  onDragStart,
  onDragEnd,
  onOpenDetail,
  onCopy,
  onChangeStatus,
}: LegalKanbanCardProps) {
  const totalTasks = (process.items_count ?? 0) + (process.children_count ?? 0)
  const doneTasks = (process.completed_items_count ?? 0) + (process.completed_children_count ?? 0)
  const taskPercent = totalTasks > 0 ? Math.round((doneTasks / totalTasks) * 100) : 0

  // C1: Alerta de prazo + SLA / aging (parado >30d âmbar, >60d vermelho)
  const deadlineAlert = getProcessDeadlineAlert(process, today, inSevenDays)
  const agingDays = !isConcludedStatus(process.status_name) && !process.archived_at ? getProcessAgingDays(process) : 0
  const agingLevel = agingDays >= 60 ? 'critical' : agingDays >= 30 ? 'warning' : null

  const formattedCnj = formatCnjProcessNumber(process.process_number)
  const copyId = `${process.id}-num`
  const isCopied = copiedKey === copyId

  const processHref = `?page=legal-processes&view=board&processId=${encodeURIComponent(String(process.id))}`
  const handleProcessLinkClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.button !== 0) {
      event.stopPropagation()
      return
    }
    event.preventDefault()
    event.stopPropagation()
    onOpenDetail(process)
  }

  return (
    <article
      className={`legal-process-card${process.archived_at ? ' is-archived' : ''}`}
      role="button"
      tabIndex={0}
      style={{ borderTopColor: process.status_color }}
      aria-label={`Abrir processo jurídico ${process.title}`}
      draggable={!compact && !process.archived_at}
      onDragStart={() => onDragStart(process.id)}
      onDragEnd={onDragEnd}
      onClick={() => onOpenDetail(process)}
      onAuxClick={(event) => {
        if (event.button === 1 && !(event.target instanceof Element && event.target.closest('a'))) {
          event.preventDefault()
          window.open(processHref, '_blank', 'noopener,noreferrer')
        }
      }}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget || (event.key !== 'Enter' && event.key !== ' ')) return
        event.preventDefault()
        onOpenDetail(process)
      }}
    >
      <div className="legal-process-card-top">
        <span className="legal-process-card-id-group">
          <a
            href={processHref}
            className="legal-process-card-id"
            draggable={false}
            onClick={handleProcessLinkClick}
          >
            #{process.id}
          </a>
          {process.archived_at && (
            <span className="legal-archived-pill" title="Processo arquivado">
              <Archive size={10} /> Arquivado
            </span>
          )}
        </span>
        <span className="legal-process-card-tools">
          {!process.archived_at && (
            <button
              type="button"
              aria-label={`Agendar atividade para ${process.title}`}
              title="Agendar atividade para este processo"
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => { event.stopPropagation(); onOpenDetail(process, true) }}
            >
              <CalendarDays size={13} />
            </button>
          )}
          <GripVertical size={14} className="legal-grip-icon" />
        </span>
      </div>

      <a
        href={processHref}
        className="legal-process-card-title"
        draggable={false}
        onClick={handleProcessLinkClick}
      >
        {process.title}
      </a>

      {/* C4: Número único formatado CNJ com cópia rápida + feedback "Copiado!" */}
      {face.includes('processNumber') && formattedCnj && (
        <div className="legal-process-card-number-badge" onClick={(event) => event.stopPropagation()}>
          <span title={formattedCnj}>{formattedCnj}</span>
          <button
            type="button"
            className={`icon-button${isCopied ? ' is-copied' : ''}`}
            title={isCopied ? 'Copiado!' : 'Copiar número CNJ'}
            aria-label="Copiar número CNJ"
            onClick={() => onCopy(formattedCnj, copyId)}
          >
            {isCopied ? <><Check size={11} className="legal-copy-success" /><small className="legal-copy-inline-label">Copiado!</small></> : <Copy size={11} />}
          </button>
        </div>
      )}

      {/* Metadados configurados (mantendo Requerente no padrão) */}
      <div className="legal-process-card-metas">
        {face.filter((field) => field !== 'processNumber' && field !== 'assignees').map((field) => (
          <div className="legal-process-card-meta-row" key={field}>
            {field === 'enterprise' && <Building2 size={12} />}
            {field === 'claimant' && <User size={12} />}
            {field === 'dates' && <Calendar size={12} />}
            {field === 'caseValue' && <Coins size={12} />}
            {field === 'paidTotal' && <Receipt size={12} />}
            {field === 'children' && <Layers size={12} />}
            {field === 'distributionDate' && <Clock size={12} />}
            <span>{faceValue(process, field)}</span>
          </div>
        ))}
      </div>

      {/* C1: Alertas de prazo e processo parado (SLA / Aging) */}
      {(deadlineAlert || agingLevel) && (
        <div className="legal-card-alerts-stack">
          {deadlineAlert && (
            <div className={`legal-card-deadline-alert ${deadlineAlert.kind === 'overdue' ? 'is-overdue' : 'is-duesoon'}`}>
              <Clock size={11} />
              <span>{deadlineAlert.label}</span>
            </div>
          )}
          {agingLevel && (
            <div className={`legal-card-aging-alert is-${agingLevel}`} title={`Sem movimentação/atualização há ${agingDays} dias`}>
              <Timer size={11} />
              <span>Parado há {agingDays} dias</span>
            </div>
          )}
        </div>
      )}

      {/* Barra de progresso de subtarefas / itens */}
      {totalTasks > 0 && (
        <div className="legal-card-progress" title={`${doneTasks} de ${totalTasks} tarefas concluídas (${taskPercent}%)`}>
          <div className="legal-card-progress-labels">
            <span className="legal-card-progress-text"><CheckSquare size={11} /> {doneTasks}/{totalTasks} tarefas</span>
            <span className="legal-card-progress-pct">{taskPercent}%</span>
          </div>
          <div className="legal-card-progress-track">
            <div className="legal-card-progress-bar" style={{ width: `${taskPercent}%` }} />
          </div>
        </div>
      )}

      {/* Tags */}
      {process.tags.length > 0 && (
        <div className="legal-process-card-tags">
          {process.tags.slice(0, 3).map((tag) => (
            <span key={tag.id} style={{ color: tag.color, borderColor: `${tag.color}55`, background: `${tag.color}14` }}>{tag.name}</span>
          ))}
          {process.tags.length > 3 && <small>+{process.tags.length - 3}</small>}
        </div>
      )}

      <footer>
        <span className="legal-process-assignee-icons">
          {face.includes('assignees') && process.assignees.slice(0, 3).map((person) => (
            <i title={assigneeName(person)} key={person.id}>{assigneeName(person).slice(0, 1).toUpperCase()}</i>
          ))}
          {face.includes('assignees') && process.assignees.length > 3 && (
            <small className="assignees-overflow">+{process.assignees.length - 3}</small>
          )}
        </span>
        <span className="legal-card-payment-counter"><Receipt size={12} /> {process.payment_count} pagto(s)</span>
      </footer>

      {compact && (
        <select
          aria-label={`Mover ${process.title} para outro status`}
          value={process.status_id}
          onClick={(event) => event.stopPropagation()}
          onChange={(event) => { event.stopPropagation(); onChangeStatus(process, Number(event.target.value)) }}
        >
          {statuses.map((status) => <option key={status.id} value={status.id}>{status.name}</option>)}
        </select>
      )}
    </article>
  )
})

export default LegalKanbanCard
