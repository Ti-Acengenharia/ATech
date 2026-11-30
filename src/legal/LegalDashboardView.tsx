import { useMemo } from 'react'
import {
  AlertTriangle,
  CalendarClock,
  CircleAlert,
  Clock,
  Coins,
  FileDown,
  FolderKanban,
  Receipt,
  Timer,
  TrendingUp,
  X,
} from 'lucide-react'
import { ATechLoading } from '../ATechLoading'
import {
  currency,
  getInSevenDaysIso,
  getProcessAgingDays,
  getProcessDeadlineAlert,
  getTodayIso,
  isConcludedStatus,
} from './helpers'
import { exportLegalDashboardPdf } from './LegalDashboardPdf'
import type {
  ConclusionResult,
  EnterpriseOption,
  LegalProcess,
  LegalStatus,
  LegalTag,
} from './types'

interface DashboardDrilldownPayload {
  statusId?: string
  enterpriseKey?: string
  claimant?: string
  assigneeId?: string
}

interface LegalDashboardViewProps {
  loading: boolean
  processes: LegalProcess[]
  statuses: LegalStatus[]
  enterprises: EnterpriseOption[]
  legalTags: LegalTag[]
  claimantOptions: string[]
  dashboardProcessNumberFilter: string
  dashboardStartDate: string
  dashboardEndDate: string
  dashboardStatusFilter: string
  dashboardEnterpriseFilter: string
  dashboardClaimantFilter: string
  dashboardTagFilter: string
  onChangeProcessNumber: (val: string) => void
  onChangeStartDate: (val: string) => void
  onChangeEndDate: (val: string) => void
  onChangeStatus: (val: string) => void
  onChangeEnterprise: (val: string) => void
  onChangeClaimant: (val: string) => void
  onChangeTag: (val: string) => void
  onClearFilters: () => void
  onDrilldown: (filter: DashboardDrilldownPayload) => void
  onOpenProcess: (process: LegalProcess) => void
}

export default function LegalDashboardView({
  loading,
  processes,
  statuses,
  enterprises,
  legalTags,
  claimantOptions,
  dashboardProcessNumberFilter,
  dashboardStartDate,
  dashboardEndDate,
  dashboardStatusFilter,
  dashboardEnterpriseFilter,
  dashboardClaimantFilter,
  dashboardTagFilter,
  onChangeProcessNumber,
  onChangeStartDate,
  onChangeEndDate,
  onChangeStatus,
  onChangeEnterprise,
  onChangeClaimant,
  onChangeTag,
  onClearFilters,
  onDrilldown,
  onOpenProcess,
}: LegalDashboardViewProps) {
  const today = useMemo(() => getTodayIso(), [])
  const inSevenDays = useMemo(() => getInSevenDaysIso(), [])

  const dashboardFiltersActive = Boolean(
    dashboardProcessNumberFilter || dashboardStartDate || dashboardEndDate ||
    dashboardStatusFilter || dashboardEnterpriseFilter || dashboardClaimantFilter || dashboardTagFilter,
  )

  const dashboardProcesses = useMemo(() => {
    if (dashboardStartDate && dashboardEndDate && dashboardStartDate > dashboardEndDate) return []
    const normalizedDashNumber = dashboardProcessNumberFilter.trim().toLocaleLowerCase('pt-BR')
    return processes.filter((process) => {
      if (process.is_demo || process.archived_at) return false
      if (dashboardStatusFilter && String(process.status_id) !== dashboardStatusFilter) return false
      if (dashboardEnterpriseFilter && process.enterprise_key !== dashboardEnterpriseFilter) return false
      if (dashboardClaimantFilter && process.claimant !== dashboardClaimantFilter) return false
      if (dashboardTagFilter && !process.tags.some((tag) => String(tag.id) === dashboardTagFilter)) return false
      if (normalizedDashNumber) {
        const allNumbers = `${process.process_number ?? ''} ${(process.child_process_numbers ?? []).join(' ')}`.toLocaleLowerCase('pt-BR')
        if (!allNumbers.includes(normalizedDashNumber)) return false
      }
      if (dashboardStartDate || dashboardEndDate) {
        const refDate = (process.distribution_date || process.start_date || '').slice(0, 10)
        if (!refDate) return false
        if (dashboardStartDate && refDate < dashboardStartDate) return false
        if (dashboardEndDate && refDate > dashboardEndDate) return false
      }
      return true
    })
  }, [
    processes, dashboardProcessNumberFilter, dashboardStartDate, dashboardEndDate,
    dashboardStatusFilter, dashboardEnterpriseFilter, dashboardClaimantFilter, dashboardTagFilter,
  ])

  const dashboardConcludedCount = useMemo(
    () => dashboardProcesses.filter((p) => isConcludedStatus(p.status_name)).length,
    [dashboardProcesses],
  )

  const dashboardTotalCaseValue = useMemo(
    () => dashboardProcesses.reduce((sum, p) => (
      !isConcludedStatus(p.status_name) && p.case_value ? sum + Number(p.case_value) : sum
    ), 0),
    [dashboardProcesses],
  )

  const dashboardActiveProcessesWithCaseValue = useMemo(
    () => dashboardProcesses.filter((p) => !isConcludedStatus(p.status_name) && p.case_value !== null).length,
    [dashboardProcesses],
  )

  const dashboardMissingCaseValue = useMemo(
    () => dashboardProcesses.filter((p) => !isConcludedStatus(p.status_name) && p.case_value === null).length,
    [dashboardProcesses],
  )

  const dashboardTotalPaid = useMemo(
    () => dashboardProcesses.reduce((sum, p) => sum + Number(p.paid_total || 0), 0),
    [dashboardProcesses],
  )

  const dashboardStatuses = useMemo(() => {
    return statuses.map((status) => ({
      ...status,
      count: dashboardProcesses.filter((p) => p.status_id === status.id).length,
    }))
  }, [statuses, dashboardProcesses])

  const dashboardStatusMax = useMemo(
    () => Math.max(1, ...dashboardStatuses.map((s) => s.count)),
    [dashboardStatuses],
  )

  const conclusionStats = useMemo(() => {
    const counts: Record<ConclusionResult, number> = { full_win: 0, partial_win: 0, full_loss: 0, partial_loss: 0 }
    for (const p of dashboardProcesses) {
      if (p.conclusion_result) counts[p.conclusion_result] += 1
    }
    const totalWithConclusion = Object.values(counts).reduce((a, b) => a + b, 0)
    const wins = counts.full_win + counts.partial_win
    const winRate = totalWithConclusion ? Math.round((wins / totalWithConclusion) * 100) : 0
    return { counts, totalWithConclusion, winRate }
  }, [dashboardProcesses])

  const averageDurationDays = useMemo(() => {
    const durations: number[] = []
    for (const p of dashboardProcesses) {
      if (!isConcludedStatus(p.status_name)) continue
      const startStr = p.start_date || p.distribution_date
      const endStr = p.end_date || p.updated_at
      if (!startStr || !endStr) continue
      const diff = Math.round((new Date(endStr).getTime() - new Date(startStr).getTime()) / (1000 * 60 * 60 * 24))
      if (diff >= 0 && Number.isFinite(diff)) durations.push(diff)
    }
    if (!durations.length) return null
    return Math.round(durations.reduce((a, b) => a + b, 0) / durations.length)
  }, [dashboardProcesses])

  // D4: Exposição Financeira por Empreendimento (com Valor da Causa + Total Pago + Contagem)
  const dashboardEnterpriseGroups = useMemo(() => {
    const map = new Map<string, { key: string | null; name: string; count: number; caseValue: number; paidTotal: number; missing: number }>()
    for (const p of dashboardProcesses) {
      const name = p.enterprise_name || 'Sem empreendimento'
      const existing = map.get(name) ?? { key: p.enterprise_key, name, count: 0, caseValue: 0, paidTotal: 0, missing: 0 }
      existing.count += 1
      existing.paidTotal += Number(p.paid_total || 0)
      if (!isConcludedStatus(p.status_name)) {
        if (p.case_value !== null) existing.caseValue += Number(p.case_value)
        else existing.missing += 1
      }
      map.set(name, existing)
    }
    return [...map.values()].sort((a, b) => b.caseValue - a.caseValue || b.count - a.count).slice(0, 10)
  }, [dashboardProcesses])

  const dashboardClaimantGroups = useMemo(() => {
    const map = new Map<string, { name: string; count: number; caseValue: number; paidTotal: number; missing: number }>()
    for (const p of dashboardProcesses) {
      const name = p.claimant.trim() || 'Não informado'
      const existing = map.get(name) ?? { name, count: 0, caseValue: 0, paidTotal: 0, missing: 0 }
      existing.count += 1
      existing.paidTotal += Number(p.paid_total || 0)
      if (!isConcludedStatus(p.status_name)) {
        if (p.case_value !== null) existing.caseValue += Number(p.case_value)
        else existing.missing += 1
      }
      map.set(name, existing)
    }
    return [...map.values()].sort((a, b) => b.caseValue - a.caseValue || b.count - a.count).slice(0, 10)
  }, [dashboardProcesses])

  // D2: Top 5 processos parados há mais tempo (Gargalos)
  const topStalledProcesses = useMemo(() => {
    return dashboardProcesses
      .filter((p) => !isConcludedStatus(p.status_name))
      .map((process) => ({ process, agingDays: getProcessAgingDays(process) }))
      .filter((item) => item.agingDays >= 15)
      .sort((a, b) => b.agingDays - a.agingDays)
      .slice(0, 5)
  }, [dashboardProcesses])

  // D2: Prazos críticos e próximas movimentações
  const criticalDeadlines = useMemo(() => {
    const list: { process: LegalProcess; kind: 'overdue' | 'duesoon'; label: string; date: string }[] = []
    for (const process of dashboardProcesses) {
      const alert = getProcessDeadlineAlert(process, today, inSevenDays)
      if (alert) list.push({ process, ...alert })
    }
    return list.sort((a, b) => a.date.localeCompare(b.date)).slice(0, 6)
  }, [dashboardProcesses, today, inSevenDays])

  // D3: Evolução Mensal (últimos 6 meses: Abertos x Concluídos x Valor Pago)
  const monthlyEvolution = useMemo(() => {
    const months: { ym: string; label: string; opened: number; concluded: number; paid: number }[] = []
    const now = new Date()
    for (let i = 5; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1)
      const ym = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
      const label = d.toLocaleDateString('pt-BR', { month: 'short', year: '2-digit' })
      months.push({ ym, label, opened: 0, concluded: 0, paid: 0 })
    }
    const byYm = new Map(months.map((m) => [m.ym, m]))

    for (const p of dashboardProcesses) {
      const openRef = (p.distribution_date || p.start_date || p.created_at || '').slice(0, 7)
      const openBucket = byYm.get(openRef)
      if (openBucket) openBucket.opened += 1

      if (isConcludedStatus(p.status_name)) {
        const endRef = (p.end_date || p.updated_at || '').slice(0, 7)
        const endBucket = byYm.get(endRef)
        if (endBucket) endBucket.concluded += 1
      }

      const paidVal = Number(p.paid_total || 0)
      if (paidVal > 0) {
        const payRef = (p.updated_at || p.created_at || '').slice(0, 7)
        const payBucket = byYm.get(payRef)
        if (payBucket) payBucket.paid += paidVal
      }
    }
    return months
  }, [dashboardProcesses])

  const maxMonthlyCount = useMemo(
    () => Math.max(1, ...monthlyEvolution.map((m) => Math.max(m.opened, m.concluded))),
    [monthlyEvolution],
  )

  function handleExportPdf() {
    const activeLabels: string[] = []
    if (dashboardStartDate || dashboardEndDate) activeLabels.push(`Período: ${dashboardStartDate || '...'} até ${dashboardEndDate || '...'}`)
    if (dashboardStatusFilter) {
      const st = statuses.find((s) => String(s.id) === dashboardStatusFilter)
      if (st) activeLabels.push(`Fase: ${st.name}`)
    }
    if (dashboardEnterpriseFilter) {
      const ent = enterprises.find((e) => e.enterprise_key === dashboardEnterpriseFilter)
      if (ent) activeLabels.push(`Empreendimento: ${ent.enterprise_name}`)
    }
    if (dashboardClaimantFilter) activeLabels.push(`Requerente: ${dashboardClaimantFilter}`)

    exportLegalDashboardPdf({
      generatedAt: new Date().toLocaleString('pt-BR'),
      filterSummary: activeLabels.length ? `Filtros: ${activeLabels.join(' · ')}` : 'Recorte completo (todos os processos ativos)',
      totalProcesses: dashboardProcesses.length,
      activeCount: dashboardProcesses.length - dashboardConcludedCount,
      concludedCount: dashboardConcludedCount,
      totalCaseValue: dashboardTotalCaseValue,
      totalPaid: dashboardTotalPaid,
      winRate: conclusionStats.winRate,
      averageDurationDays,
      statuses: dashboardStatuses.map((s) => ({
        name: s.name,
        count: s.count,
        pct: dashboardProcesses.length ? Math.round((s.count / dashboardProcesses.length) * 100) : 0,
      })),
      enterprises: dashboardEnterpriseGroups,
      monthly: monthlyEvolution,
      stalled: topStalledProcesses.map((item) => ({
        id: item.process.id,
        title: item.process.title,
        statusName: item.process.status_name,
        agingDays: item.agingDays,
      })),
      deadlines: criticalDeadlines.map((item) => ({
        id: item.process.id,
        title: item.process.title,
        label: item.label,
        date: item.date,
        isOverdue: item.kind === 'overdue',
      })),
    })
  }

  return (
    <section className="legal-dashboard">
      <div className="legal-dashboard-filters-panel">
        <div className="legal-dashboard-filters-header">
          <div>
            <strong>Filtros e Recortes Analíticos</strong>
            <p>Clique em qualquer fase, empreendimento ou requerente nos gráficos para ir direto ao Quadro filtrado.</p>
          </div>
          <div className="legal-dashboard-header-actions">
            <button
              type="button"
              className="primary-button"
              disabled={loading || !dashboardProcesses.length}
              onClick={handleExportPdf}
              title="Exportar relatório executivo em PDF para reunião"
            >
              <FileDown size={15} /> Exportar PDF Executivo
            </button>
            {dashboardFiltersActive && (
              <button type="button" className="filter-clear-button" onClick={onClearFilters}>
                <X size={14} /> Limpar filtros
              </button>
            )}
          </div>
        </div>

        <div className="legal-dashboard-filters">
          <label className="legal-dashboard-filter-item">
            <span>Número único do processo</span>
            <input
              type="search"
              placeholder="0000000-00.0000.0.00.0000"
              value={dashboardProcessNumberFilter}
              onChange={(event) => onChangeProcessNumber(event.target.value)}
            />
          </label>
          <label className="legal-dashboard-filter-item">
            <span>Início a partir de</span>
            <input type="date" value={dashboardStartDate} onChange={(event) => onChangeStartDate(event.target.value)} />
          </label>
          <label className="legal-dashboard-filter-item">
            <span>Início até</span>
            <input type="date" value={dashboardEndDate} onChange={(event) => onChangeEndDate(event.target.value)} />
          </label>
          <label className="legal-dashboard-filter-item">
            <span>Fase / Status</span>
            <select value={dashboardStatusFilter} onChange={(event) => onChangeStatus(event.target.value)}>
              <option value="">Todas as fases</option>
              {statuses.map((status) => <option key={status.id} value={status.id}>{status.name}</option>)}
            </select>
          </label>
          <label className="legal-dashboard-filter-item">
            <span>Empreendimento</span>
            <select value={dashboardEnterpriseFilter} onChange={(event) => onChangeEnterprise(event.target.value)}>
              <option value="">Todos os empreendimentos</option>
              {enterprises.map((enterprise) => <option key={enterprise.enterprise_key} value={enterprise.enterprise_key}>{enterprise.enterprise_name}</option>)}
            </select>
          </label>
          <label className="legal-dashboard-filter-item">
            <span>Requerente</span>
            <select value={dashboardClaimantFilter} onChange={(event) => onChangeClaimant(event.target.value)}>
              <option value="">Todos os requerentes</option>
              {claimantOptions.map((claimant) => <option key={claimant} value={claimant}>{claimant}</option>)}
            </select>
          </label>
          <label className="legal-dashboard-filter-item">
            <span>Tag jurídica</span>
            <select value={dashboardTagFilter} onChange={(event) => onChangeTag(event.target.value)}>
              <option value="">Todas as tags</option>
              {legalTags.map((tag) => <option key={tag.id} value={tag.id}>{tag.name}</option>)}
            </select>
          </label>
        </div>
      </div>

      {dashboardStartDate && dashboardEndDate && dashboardStartDate > dashboardEndDate && (
        <p className="legal-dashboard-warning" role="alert">A data inicial deve ser anterior ou igual à data final.</p>
      )}

      {loading ? (
        <ATechLoading message="Carregando indicadores jurídicos..." subtitle="Calculando estatísticas e prazos..." />
      ) : (
        <>
          {/* KPIs Principais */}
          <div className="legal-dashboard-kpis">
            <article className="legal-dashboard-kpi-card">
              <div className="legal-kpi-icon-wrap is-primary">
                <FolderKanban size={22} />
              </div>
              <div className="legal-kpi-content">
                <span>Processos no recorte</span>
                <strong>{dashboardProcesses.length}</strong>
                <small>{dashboardFiltersActive ? 'Conforme filtros aplicados' : 'Todos os processos ativos'}</small>
              </div>
            </article>
            <article className="legal-dashboard-kpi-card">
              <div className="legal-kpi-icon-wrap is-warning">
                <Clock size={22} />
              </div>
              <div className="legal-kpi-content">
                <span>Em andamento</span>
                <strong>{dashboardProcesses.length - dashboardConcludedCount}</strong>
                <small>{dashboardConcludedCount} processo(s) concluído(s)</small>
              </div>
            </article>
            <article className="legal-dashboard-kpi-card">
              <div className="legal-kpi-icon-wrap is-info">
                <Coins size={22} />
              </div>
              <div className="legal-kpi-content">
                <span>Valor das causas ativas</span>
                <strong>{currency.format(dashboardTotalCaseValue)}</strong>
                <small>Exclui processos já concluídos</small>
              </div>
            </article>
            <article className="legal-dashboard-kpi-card">
              <div className="legal-kpi-icon-wrap is-success">
                <Receipt size={22} />
              </div>
              <div className="legal-kpi-content">
                <span>Total pago em acordos/custas</span>
                <strong>{currency.format(dashboardTotalPaid)}</strong>
                <small>Pagamentos liquidados no recorte</small>
              </div>
            </article>
          </div>

          {dashboardMissingCaseValue > 0 && (
            <div className="legal-dashboard-warning" role="status">
              <CircleAlert size={18} />
              <span>
                <strong>{dashboardMissingCaseValue} processo(s)</strong> do recorte não possuem valor da causa cadastrado; o montante das causas ativas soma apenas os processos em andamento com valor preenchido.
              </span>
            </div>
          )}

          {!dashboardProcesses.length ? (
            <div className="legal-empty-inline">Nenhum processo encontrado com os filtros selecionados.</div>
          ) : (
            <div className="legal-dashboard-grid">
              {/* D1: Distribuição por Fase (clicável -> drill-down para Quadro filtrado) */}
              <section className="legal-dashboard-panel">
                <header>
                  <div>
                    <h2>Processos por status / fase</h2>
                    <p>Clique em uma fase para filtrar diretamente no Quadro</p>
                  </div>
                  <span className="legal-panel-header-badge">{dashboardProcesses.length}</span>
                </header>
                <div className="legal-dashboard-bars">
                  {dashboardStatuses.map((status) => {
                    const pct = dashboardProcesses.length ? Math.round((status.count / dashboardProcesses.length) * 100) : 0
                    return (
                      <button
                        type="button"
                        className="legal-dashboard-bar-row is-clickable"
                        key={status.id}
                        disabled={status.count === 0}
                        title={status.count > 0 ? `Ver ${status.count} processo(s) em "${status.name}" no Quadro` : undefined}
                        onClick={() => onDrilldown({ statusId: String(status.id) })}
                      >
                        <span title={status.name}>
                          <i className="status-dot" style={{ background: status.color }} />
                          {status.name}
                        </span>
                        <div className="bar-track">
                          <i style={{ width: `${(status.count / dashboardStatusMax) * 100}%`, background: status.color }} />
                        </div>
                        <strong>
                          {status.count} <small>({pct}%)</small>
                        </strong>
                      </button>
                    )
                  })}
                </div>
              </section>

              {/* Painel de Desfecho & Taxa de Êxito */}
              <section className="legal-dashboard-panel">
                <header>
                  <div>
                    <h2>Desfecho & Taxa de Êxito</h2>
                    <p>Resultados alcançados nas conclusões de processos</p>
                  </div>
                  {conclusionStats.totalWithConclusion > 0 && (
                    <span className="legal-dashboard-winrate-pill">
                      {conclusionStats.winRate}% de êxito
                    </span>
                  )}
                </header>

                {conclusionStats.totalWithConclusion > 0 ? (
                  <div className="legal-dashboard-outcomes-grid">
                    <div className="legal-outcome-card is-full-win">
                      <small>Ganho total</small>
                      <strong>{conclusionStats.counts.full_win}</strong>
                      <span>{Math.round((conclusionStats.counts.full_win / conclusionStats.totalWithConclusion) * 100)}%</span>
                    </div>
                    <div className="legal-outcome-card is-partial-win">
                      <small>Ganho parcial</small>
                      <strong>{conclusionStats.counts.partial_win}</strong>
                      <span>{Math.round((conclusionStats.counts.partial_win / conclusionStats.totalWithConclusion) * 100)}%</span>
                    </div>
                    <div className="legal-outcome-card is-partial-loss">
                      <small>Perda parcial</small>
                      <strong>{conclusionStats.counts.partial_loss}</strong>
                      <span>{Math.round((conclusionStats.counts.partial_loss / conclusionStats.totalWithConclusion) * 100)}%</span>
                    </div>
                    <div className="legal-outcome-card is-full-loss">
                      <small>Perda total</small>
                      <strong>{conclusionStats.counts.full_loss}</strong>
                      <span>{Math.round((conclusionStats.counts.full_loss / conclusionStats.totalWithConclusion) * 100)}%</span>
                    </div>
                  </div>
                ) : (
                  <p className="legal-dashboard-empty-note">
                    Nenhum dos processos concluídos no recorte possui resultado de encerramento registrado.
                  </p>
                )}

                <div className="legal-dashboard-summary" style={{ marginTop: '16px' }}>
                  <div className="summary-stat-box">
                    <span>Tempo médio de tramitação</span>
                    <strong>{averageDurationDays !== null ? `${averageDurationDays} dias` : '—'}</strong>
                    <small>{averageDurationDays !== null ? `Aprox. ${(averageDurationDays / 30.4).toFixed(1)} meses` : 'Sem processos concluídos'}</small>
                  </div>
                  <div className="summary-stat-box">
                    <span>Valor médio por causa ativa</span>
                    <strong>{dashboardActiveProcessesWithCaseValue ? currency.format(dashboardTotalCaseValue / dashboardActiveProcessesWithCaseValue) : '—'}</strong>
                    <small>{dashboardActiveProcessesWithCaseValue} processo(s) com valor</small>
                  </div>
                  <div className="summary-stat-box">
                    <span>Taxa de conclusão</span>
                    <strong>{dashboardProcesses.length ? `${Math.round((dashboardConcludedCount / dashboardProcesses.length) * 100)}%` : '—'}</strong>
                    <small>{dashboardConcludedCount} de {dashboardProcesses.length} finalizados</small>
                  </div>
                </div>
              </section>

              {/* D2: Gargalos (Top 5 parados há mais tempo) */}
              <section className="legal-dashboard-panel">
                <header>
                  <div>
                    <h2><Timer size={16} /> Gargalos — Parados há mais tempo</h2>
                    <p>Processos ativos sem atualização há 15+ dias (clique para abrir)</p>
                  </div>
                  <span className="legal-panel-header-badge">{topStalledProcesses.length}</span>
                </header>
                {topStalledProcesses.length > 0 ? (
                  <div className="legal-dashboard-alert-list">
                    {topStalledProcesses.map(({ process, agingDays }) => (
                      <button
                        type="button"
                        key={process.id}
                        className="legal-dashboard-alert-item"
                        onClick={() => onOpenProcess(process)}
                      >
                        <div className="legal-dashboard-alert-main">
                          <strong>#{process.id} · {process.title}</strong>
                          <small>{process.status_name}{process.claimant ? ` · ${process.claimant}` : ''}</small>
                        </div>
                        <span className={`legal-aging-pill ${agingDays >= 60 ? 'is-critical' : agingDays >= 30 ? 'is-warning' : 'is-info'}`}>
                          {agingDays} dias
                        </span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <p className="legal-dashboard-empty-note">Nenhum processo parado há mais de 15 dias no recorte atual.</p>
                )}
              </section>

              {/* D2: Prazos Críticos e Próximas Movimentações */}
              <section className="legal-dashboard-panel">
                <header>
                  <div>
                    <h2><CalendarClock size={16} /> Prazos Críticos & Movimentações</h2>
                    <p>Prazos atrasados ou vencendo nos próximos 7 dias</p>
                  </div>
                  <span className="legal-panel-header-badge">{criticalDeadlines.length}</span>
                </header>
                {criticalDeadlines.length > 0 ? (
                  <div className="legal-dashboard-alert-list">
                    {criticalDeadlines.map((item) => (
                      <button
                        type="button"
                        key={item.process.id}
                        className="legal-dashboard-alert-item"
                        onClick={() => onOpenProcess(item.process)}
                      >
                        <div className="legal-dashboard-alert-main">
                          <strong>#{item.process.id} · {item.process.title}</strong>
                          <small>{item.process.enterprise_name || item.process.status_name}</small>
                        </div>
                        <span className={`legal-deadline-pill ${item.kind === 'overdue' ? 'is-overdue' : 'is-duesoon'}`}>
                          {item.kind === 'overdue' && <AlertTriangle size={11} />}
                          {item.label}
                        </span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <p className="legal-dashboard-empty-note">Nenhum prazo atrasado ou vencendo nos próximos 7 dias.</p>
                )}
              </section>

              {/* D3: Evolução Mensal (Abertos x Concluídos x Valor Pago) */}
              <section className="legal-dashboard-panel legal-dashboard-panel-wide">
                <header>
                  <div>
                    <h2><TrendingUp size={16} /> Evolução Mensal (Últimos 6 meses)</h2>
                    <p>Comparativo de processos distribuídos/abertos, concluídos e desembolso financeiro</p>
                  </div>
                  <div className="legal-monthly-legend">
                    <span><i className="is-opened" /> Abertos</span>
                    <span><i className="is-concluded" /> Concluídos</span>
                  </div>
                </header>
                <div className="legal-monthly-chart">
                  {monthlyEvolution.map((m) => (
                    <div className="legal-monthly-col" key={m.ym}>
                      <div className="legal-monthly-bars">
                        <div
                          className="legal-monthly-bar is-opened"
                          style={{ height: `${Math.max(4, Math.round((m.opened / maxMonthlyCount) * 100))}%` }}
                          title={`${m.opened} aberto(s) em ${m.label}`}
                        >
                          {m.opened > 0 && <span>{m.opened}</span>}
                        </div>
                        <div
                          className="legal-monthly-bar is-concluded"
                          style={{ height: `${Math.max(4, Math.round((m.concluded / maxMonthlyCount) * 100))}%` }}
                          title={`${m.concluded} concluído(s) em ${m.label}`}
                        >
                          {m.concluded > 0 && <span>{m.concluded}</span>}
                        </div>
                      </div>
                      <strong className="legal-monthly-label">{m.label}</strong>
                      <small className="legal-monthly-paid" title={`Pago em ${m.label}: ${currency.format(m.paid)}`}>
                        {m.paid > 0 ? currency.format(m.paid) : '—'}
                      </small>
                    </div>
                  ))}
                </div>
              </section>

              {/* D4: Exposição Financeira por Empreendimento (Valor da Causa + Total Pago + Drill-down) */}
              <section className="legal-dashboard-panel legal-dashboard-group-panel">
                <header>
                  <div>
                    <h2>Exposição Financeira por Empreendimento</h2>
                    <p>Top 10 por valor em andamento. Clique para abrir no Quadro filtrado.</p>
                  </div>
                </header>
                <div className="legal-dashboard-table-wrap">
                  <table className="legal-dashboard-table">
                    <thead>
                      <tr>
                        <th>Empreendimento</th>
                        <th>Qtd.</th>
                        <th>Valor da Causa</th>
                        <th>Total Pago</th>
                      </tr>
                    </thead>
                    <tbody>
                      {dashboardEnterpriseGroups.map((group) => (
                        <tr key={group.name}>
                          <td>
                            <button
                              type="button"
                              disabled={!group.key}
                              onClick={() => group.key && onDrilldown({ enterpriseKey: group.key })}
                            >
                              {group.name}
                            </button>
                            {group.missing > 0 && <small>{group.missing} sem valor</small>}
                          </td>
                          <td>{group.count}</td>
                          <td>{currency.format(group.caseValue)}</td>
                          <td className="is-paid-cell">{currency.format(group.paidTotal)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>

              {/* Processos por Requerente (com Drill-down) */}
              <section className="legal-dashboard-panel legal-dashboard-group-panel">
                <header>
                  <div>
                    <h2>Processos por Requerente</h2>
                    <p>Top 10 requerentes. Clique para abrir no Quadro filtrado.</p>
                  </div>
                </header>
                <div className="legal-dashboard-table-wrap">
                  <table className="legal-dashboard-table">
                    <thead>
                      <tr>
                        <th>Requerente</th>
                        <th>Qtd.</th>
                        <th>Valor em andamento</th>
                        <th>Total Pago</th>
                      </tr>
                    </thead>
                    <tbody>
                      {dashboardClaimantGroups.map((group) => (
                        <tr key={group.name}>
                          <td>
                            <button
                              type="button"
                              disabled={group.name === 'Não informado'}
                              onClick={() => onDrilldown({ claimant: group.name })}
                            >
                              {group.name}
                            </button>
                            {group.missing > 0 && <small>{group.missing} sem valor</small>}
                          </td>
                          <td>{group.count}</td>
                          <td>{currency.format(group.caseValue)}</td>
                          <td className="is-paid-cell">{currency.format(group.paidTotal)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            </div>
          )}
        </>
      )}
    </section>
  )
}
