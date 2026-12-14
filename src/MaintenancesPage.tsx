import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react'
import {
  AlertTriangle,
  Calendar,
  Camera,
  Check,
  CheckCircle2,
  CircleAlert,
  Clock,
  Download,
  FileText,
  History,
  MapPin,
  Paperclip,
  Pencil,
  Plus,
  Search,
  Trash2,
  Wrench,
  X,
} from 'lucide-react'
import { apiRequest } from './api/client'
import { useLiveSync } from './api/liveSync'
import { ATechLoading } from './ATechLoading'
import {
  formatCurrencyOnBlur,
  formatCurrencyRealtime,
  parseCurrencyToNumber,
} from './utils/currency'
import './MaintenancesPage.css'

type PeriodicityUnit = 'days' | 'months' | 'years'
type MaintenanceKind = 'periodic' | 'corrective'

interface MaintenancePlan {
  id: number
  maintenanceKind: MaintenanceKind
  title: string
  locationEquipment: string
  category: string
  periodicityValue: number | null
  periodicityUnit: PeriodicityUnit | null
  description: string
  defaultProvider: string
  lastPerformedAt: string | null
  nextDueDate: string | null
  lastAlertSentAt: string | null
  isActive: boolean
  recordsCount: number
  evidencesCount: number
  daysUntilDue: number | null
}

interface MaintenanceEvidence {
  id: number
  fileName: string
  contentType: string
  fileSize: number
}

interface MaintenanceRecord {
  id: number
  performedAt: string
  provider: string
  cost: number | null
  notes: string
  createdByName: string
  createdAt: string
  evidences: MaintenanceEvidence[]
}

interface PendingEvidence {
  fileName: string
  contentType: string
  contentBase64: string
  previewUrl?: string
}

const CATEGORIES = [
  'Predial',
  'Equipamentos',
  'Veículos',
  'Elétrica / Hidráulica',
  'Geral',
]

const currency = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' })

function formatDateBr(iso: string | null | undefined): string {
  if (!iso) return '—'
  const [y, m, d] = iso.slice(0, 10).split('-')
  return `${d}/${m}/${y}`
}

function formatPeriodicity(value: number | null, unit: PeriodicityUnit | null): string {
  if (!value || !unit) return 'Pontual'
  if (unit === 'days') return value === 1 ? '1 dia' : `${value} dias`
  if (unit === 'months') return value === 1 ? '1 mês' : `${value} meses`
  return value === 1 ? '1 ano' : `${value} anos`
}

function getTodayIso(): string {
  return new Date().toISOString().slice(0, 10)
}

function shiftDateByPeriodicity(baseDateIso: string, value: number, unit: PeriodicityUnit): string {
  const [y, m, d] = baseDateIso.slice(0, 10).split('-').map(Number)
  if (!y || !m || !d) return baseDateIso
  const date = new Date(Date.UTC(y, m - 1, d, 12, 0, 0))
  if (unit === 'days') {
    date.setUTCDate(date.getUTCDate() + value)
  } else if (unit === 'months') {
    const targetMonth = date.getUTCMonth() + value
    const originalDay = date.getUTCDate()
    date.setUTCDate(1)
    date.setUTCMonth(targetMonth)
    const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate()
    date.setUTCDate(Math.min(originalDay, lastDay))
  } else if (unit === 'years') {
    const originalDay = date.getUTCDate()
    const originalMonth = date.getUTCMonth()
    date.setUTCDate(1)
    date.setUTCFullYear(date.getUTCFullYear() + value)
    date.setUTCMonth(originalMonth)
    const lastDay = new Date(Date.UTC(date.getUTCFullYear(), originalMonth + 1, 0)).getUTCDate()
    date.setUTCDate(Math.min(originalDay, lastDay))
  }
  return date.toISOString().slice(0, 10)
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result.split(',')[1] : ''
      if (result) resolve(result)
      else reject(new Error('Não foi possível ler o arquivo.'))
    }
    reader.onerror = () => reject(new Error('Não foi possível ler o arquivo.'))
    reader.readAsDataURL(file)
  })
}

export default function MaintenancesPage() {
  const [plans, setPlans] = useState<MaintenancePlan[]>([])
  const [alertDaysBefore, setAlertDaysBefore] = useState(30)
  const [alertsEnabled, setAlertsEnabled] = useState(false)
  const [loading, setLoading] = useState(true)
  const [notice, setNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null)

  // Filtros
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState<'all' | 'periodic' | 'corrective' | 'overdue' | 'upcoming' | 'ok' | 'inactive'>('all')
  const [categoryFilter, setCategoryFilter] = useState('all')

  // Modal de Plano (Criar / Editar)
  const [planModalOpen, setPlanModalOpen] = useState(false)
  const [editingPlan, setEditingPlan] = useState<MaintenancePlan | null>(null)
  const [planForm, setPlanForm] = useState({
    maintenanceKind: 'periodic' as MaintenanceKind,
    title: '',
    locationEquipment: '',
    category: 'Predial',
    periodicityValue: '6',
    periodicityUnit: 'months' as PeriodicityUnit,
    defaultProvider: '',
    nextDueDate: '',
    performedAt: getTodayIso(),
    cost: '',
    description: '',
    isActive: true,
  })
  const [planEvidences, setPlanEvidences] = useState<PendingEvidence[]>([])
  const planGalleryInputRef = useRef<HTMLInputElement>(null)
  const planCameraInputRef = useRef<HTMLInputElement>(null)
  const [nextDueDateTouched, setNextDueDateTouched] = useState(false)
  const [nextDueAutoRecalculated, setNextDueAutoRecalculated] = useState(false)
  const [savingPlan, setSavingPlan] = useState(false)

  // Modal de Registro de Execução + Evidências
  const [recordTarget, setRecordTarget] = useState<MaintenancePlan | null>(null)
  const [recordForm, setRecordForm] = useState({
    performedAt: getTodayIso(),
    provider: '',
    cost: '',
    notes: '',
    nextDueDateOverride: '',
  })
  const [pendingEvidences, setPendingEvidences] = useState<PendingEvidence[]>([])
  const [savingRecord, setSavingRecord] = useState(false)
  const galleryInputRef = useRef<HTMLInputElement>(null)
  const cameraInputRef = useRef<HTMLInputElement>(null)

  // Modal de Histórico e Evidências
  const [historyPlan, setHistoryPlan] = useState<MaintenancePlan | null>(null)
  const [historyRecords, setHistoryRecords] = useState<MaintenanceRecord[]>([])
  const [historyLoading, setHistoryLoading] = useState(false)

  const loadPlans = useCallback(async () => {
    try {
      const res = await apiRequest<{
        plans: MaintenancePlan[]
        alertDaysBefore: number
        alertsEnabled: boolean
      }>('/api/maintenances')
      setPlans(res.plans)
      setAlertDaysBefore(res.alertDaysBefore)
      setAlertsEnabled(res.alertsEnabled)
    } catch (err: unknown) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : 'Não foi possível carregar as manutenções.' })
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadPlans()
  }, [loadPlans])

  useLiveSync(['maintenances'], () => {
    void loadPlans()
  })

  function getPlanStatus(plan: MaintenancePlan): 'inactive' | 'corrective' | 'overdue' | 'upcoming' | 'ok' | 'unscheduled' {
    if (!plan.isActive) return 'inactive'
    if (plan.maintenanceKind === 'corrective') return 'corrective'
    if (plan.daysUntilDue === null) return 'unscheduled'
    if (plan.daysUntilDue < 0) return 'overdue'
    if (plan.daysUntilDue <= alertDaysBefore) return 'upcoming'
    return 'ok'
  }

  const kpis = useMemo(() => {
    let periodic = 0
    let corrective = 0
    let overdue = 0
    let upcoming = 0
    let ok = 0
    for (const p of plans) {
      const st = getPlanStatus(p)
      if (st === 'inactive') continue
      if (st === 'corrective') {
        corrective++
        continue
      }
      periodic++
      if (st === 'overdue') overdue++
      else if (st === 'upcoming') upcoming++
      else if (st === 'ok') ok++
    }
    return { periodic, corrective, overdue, upcoming, ok }
  }, [plans, alertDaysBefore])

  const filteredPlans = useMemo(() => {
    const q = search.trim().toLocaleLowerCase('pt-BR')
    return plans.filter((p) => {
      const st = getPlanStatus(p)
      if (statusFilter === 'periodic' && (!p.isActive || p.maintenanceKind !== 'periodic')) return false
      if (statusFilter === 'corrective' && (!p.isActive || p.maintenanceKind !== 'corrective')) return false
      if (statusFilter === 'overdue' && st !== 'overdue') return false
      if (statusFilter === 'upcoming' && st !== 'upcoming') return false
      if (statusFilter === 'ok' && st !== 'ok' && st !== 'unscheduled') return false
      if (statusFilter === 'inactive' && st !== 'inactive') return false
      if (statusFilter === 'all' && !p.isActive) return false
      if (categoryFilter !== 'all' && p.category !== categoryFilter) return false
      if (q) {
        const hay = `${p.title} ${p.locationEquipment} ${p.category} ${p.defaultProvider} ${p.description}`.toLocaleLowerCase('pt-BR')
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [plans, search, statusFilter, categoryFilter, alertDaysBefore])

  function openNewPlan() {
    setEditingPlan(null)
    setNextDueDateTouched(false)
    setNextDueAutoRecalculated(false)
    setPlanEvidences([])
    setPlanForm({
      maintenanceKind: 'periodic',
      title: '',
      locationEquipment: '',
      category: 'Predial',
      periodicityValue: '6',
      periodicityUnit: 'months',
      defaultProvider: '',
      nextDueDate: '',
      performedAt: getTodayIso(),
      cost: '',
      description: '',
      isActive: true,
    })
    setPlanModalOpen(true)
  }

  function openEditPlan(plan: MaintenancePlan) {
    setEditingPlan(plan)
    setNextDueDateTouched(false)
    setNextDueAutoRecalculated(false)
    setPlanEvidences([])
    setPlanForm({
      maintenanceKind: plan.maintenanceKind,
      title: plan.title,
      locationEquipment: plan.locationEquipment,
      category: plan.category || 'Geral',
      periodicityValue: plan.periodicityValue ? String(plan.periodicityValue) : '6',
      periodicityUnit: plan.periodicityUnit || 'months',
      defaultProvider: plan.defaultProvider || '',
      nextDueDate: plan.nextDueDate ? plan.nextDueDate.slice(0, 10) : '',
      performedAt: plan.lastPerformedAt ? plan.lastPerformedAt.slice(0, 10) : getTodayIso(),
      cost: '',
      description: plan.description || '',
      isActive: plan.isActive,
    })
    setPlanModalOpen(true)
  }

  function handlePeriodicityChange(nextValueStr: string, nextUnit: PeriodicityUnit) {
    const parsedVal = Number(nextValueStr)
    let recalculatedDate: string | null = null
    if (
      editingPlan &&
      editingPlan.maintenanceKind === 'periodic' &&
      !nextDueDateTouched &&
      Number.isInteger(parsedVal) &&
      parsedVal >= 1 &&
      parsedVal <= 3650
    ) {
      if (editingPlan.lastPerformedAt) {
        recalculatedDate = shiftDateByPeriodicity(editingPlan.lastPerformedAt, parsedVal, nextUnit)
      } else if (editingPlan.nextDueDate && editingPlan.periodicityValue && editingPlan.periodicityUnit) {
        const baseDate = shiftDateByPeriodicity(
          editingPlan.nextDueDate,
          -editingPlan.periodicityValue,
          editingPlan.periodicityUnit,
        )
        recalculatedDate = shiftDateByPeriodicity(baseDate, parsedVal, nextUnit)
      }
    }
    setNextDueAutoRecalculated(Boolean(recalculatedDate))
    setPlanForm((prev) => ({
      ...prev,
      periodicityValue: nextValueStr,
      periodicityUnit: nextUnit,
      nextDueDate: recalculatedDate ?? prev.nextDueDate,
    }))
  }

  async function handlePlanEvidenceFilesSelected(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? [])
    event.target.value = ''
    if (!files.length) return

    const nextItems: PendingEvidence[] = []
    for (const file of files) {
      if (planEvidences.length + nextItems.length >= 10) break
      if (file.size > 8 * 1024 * 1024) {
        setNotice({ kind: 'error', text: `O arquivo "${file.name}" excede o limite de 8 MiB.` })
        continue
      }
      try {
        const base64 = await readFileAsBase64(file)
        nextItems.push({
          fileName: file.name,
          contentType: file.type || 'application/octet-stream',
          contentBase64: base64,
          previewUrl: file.type.startsWith('image/') ? URL.createObjectURL(file) : undefined,
        })
      } catch {
        setNotice({ kind: 'error', text: `Não foi possível ler "${file.name}".` })
      }
    }
    if (nextItems.length) {
      setPlanEvidences((prev) => [...prev, ...nextItems])
    }
  }

  async function submitPlan(event: FormEvent) {
    event.preventDefault()
    setSavingPlan(true)
    setNotice(null)
    try {
      const isCorrective = planForm.maintenanceKind === 'corrective'
      const parsedCost = planForm.cost.trim() ? parseCurrencyToNumber(planForm.cost) : null
      const payload: Record<string, unknown> = {
        maintenanceKind: planForm.maintenanceKind,
        title: planForm.title.trim(),
        locationEquipment: planForm.locationEquipment.trim(),
        category: planForm.category,
        periodicityValue: isCorrective ? null : Number(planForm.periodicityValue),
        periodicityUnit: isCorrective ? null : planForm.periodicityUnit,
        defaultProvider: planForm.defaultProvider.trim(),
        nextDueDate: isCorrective ? null : (planForm.nextDueDate || null),
        description: planForm.description.trim(),
        isActive: planForm.isActive,
      }
      if (!editingPlan && isCorrective) {
        payload.initialRecord = {
          performedAt: planForm.performedAt || getTodayIso(),
          provider: planForm.defaultProvider.trim(),
          cost: parsedCost,
          notes: planForm.description.trim(),
          evidences: planEvidences.map((e) => ({
            fileName: e.fileName,
            contentType: e.contentType,
            contentBase64: e.contentBase64,
          })),
        }
      }
      if (editingPlan) {
        await apiRequest(`/api/maintenances/${editingPlan.id}`, { method: 'PUT', body: JSON.stringify(payload) })
        setNotice({ kind: 'success', text: 'Manutenção atualizada com sucesso.' })
      } else {
        await apiRequest('/api/maintenances', { method: 'POST', body: JSON.stringify(payload) })
        setNotice({
          kind: 'success',
          text: isCorrective
            ? 'Manutenção corretiva registrada com sucesso.'
            : 'Plano de manutenção periódica cadastrado com sucesso.',
        })
      }
      setPlanModalOpen(false)
      setPlanEvidences([])
      await loadPlans()
    } catch (err: unknown) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : 'Não foi possível salvar a manutenção.' })
    } finally {
      setSavingPlan(false)
    }
  }

  async function deletePlan(plan: MaintenancePlan) {
    if (!window.confirm(`Excluir o plano "${plan.title}" (${plan.locationEquipment}) e todo o seu histórico de evidências?`)) return
    try {
      await apiRequest(`/api/maintenances/${plan.id}`, { method: 'DELETE' })
      setNotice({ kind: 'success', text: 'Plano de manutenção excluído.' })
      await loadPlans()
    } catch (err: unknown) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : 'Não foi possível excluir o plano.' })
    }
  }

  function openRegisterRecord(plan: MaintenancePlan) {
    setRecordTarget(plan)
    setRecordForm({
      performedAt: getTodayIso(),
      provider: plan.defaultProvider || '',
      cost: '',
      notes: '',
      nextDueDateOverride: '',
    })
    setPendingEvidences([])
  }

  async function handleEvidenceFilesSelected(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? [])
    event.target.value = ''
    if (!files.length) return

    const nextItems: PendingEvidence[] = []
    for (const file of files) {
      if (pendingEvidences.length + nextItems.length >= 10) break
      if (file.size > 8 * 1024 * 1024) {
        setNotice({ kind: 'error', text: `O arquivo "${file.name}" excede o limite de 8 MiB.` })
        continue
      }
      try {
        const base64 = await readFileAsBase64(file)
        nextItems.push({
          fileName: file.name,
          contentType: file.type || 'application/octet-stream',
          contentBase64: base64,
          previewUrl: file.type.startsWith('image/') ? URL.createObjectURL(file) : undefined,
        })
      } catch {
        setNotice({ kind: 'error', text: `Não foi possível ler "${file.name}".` })
      }
    }
    if (nextItems.length) {
      setPendingEvidences((prev) => [...prev, ...nextItems])
    }
  }

  async function submitRecord(event: FormEvent) {
    event.preventDefault()
    if (!recordTarget) return
    setSavingRecord(true)
    setNotice(null)
    try {
      const parsedCost = recordForm.cost.trim() ? parseCurrencyToNumber(recordForm.cost) : null
      const res = await apiRequest<{ id: number; nextDueDate: string | null }>(`/api/maintenances/${recordTarget.id}/records`, {
        method: 'POST',
        body: JSON.stringify({
          performedAt: recordForm.performedAt,
          provider: recordForm.provider.trim(),
          cost: parsedCost,
          notes: recordForm.notes.trim(),
          nextDueDateOverride: recordTarget.maintenanceKind === 'periodic' ? (recordForm.nextDueDateOverride || null) : null,
          evidences: pendingEvidences.map((e) => ({
            fileName: e.fileName,
            contentType: e.contentType,
            contentBase64: e.contentBase64,
          })),
        }),
      })
      const targetId = recordTarget.id
      setRecordTarget(null)
      setPendingEvidences([])
      setNotice({
        kind: 'success',
        text: res.nextDueDate
          ? `Manutenção registrada! Próxima data prevista: ${formatDateBr(res.nextDueDate)}.`
          : 'Registro de manutenção corretiva salvo com sucesso.',
      })
      await loadPlans()
      if (historyPlan && historyPlan.id === targetId) {
        await loadHistory(historyPlan)
      }
    } catch (err: unknown) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : 'Não foi possível registrar a manutenção.' })
    } finally {
      setSavingRecord(false)
    }
  }

  async function loadHistory(plan: MaintenancePlan) {
    setHistoryPlan(plan)
    setHistoryLoading(true)
    try {
      const res = await apiRequest<{ records: MaintenanceRecord[] }>(`/api/maintenances/${plan.id}/records`)
      setHistoryRecords(res.records)
    } catch (err: unknown) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : 'Não foi possível carregar o histórico.' })
    } finally {
      setHistoryLoading(false)
    }
  }

  async function deleteRecord(planId: number, recordId: number) {
    if (!window.confirm('Excluir este registro de manutenção e suas evidências?')) return
    try {
      await apiRequest(`/api/maintenances/${planId}/records/${recordId}`, { method: 'DELETE' })
      await loadPlans()
      if (historyPlan) await loadHistory(historyPlan)
      setNotice({ kind: 'success', text: 'Registro excluído e próxima data recalculada.' })
    } catch (err: unknown) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : 'Não foi possível excluir o registro.' })
    }
  }

  return (
    <section className="maintenances-page">
      <header className="maint-header">
        <div>
          <span className="eyebrow">MANUTENÇÕES PREVENTIVAS</span>
          <h1>Controle de Manutenções</h1>
          <p>
            Cadastre tipos de manutenção, periodicidades, registre execuções com evidências e receba avisos por e-mail{' '}
            <strong>{alertDaysBefore} dia(s)</strong> antes do vencimento{alertsEnabled ? ' (envio automático ativo)' : ''}.
          </p>
        </div>
        <button type="button" className="primary-button" onClick={openNewPlan}>
          <Plus size={16} /> Nova manutenção
        </button>
      </header>

      {notice && (
        <div className={`notice notice-${notice.kind}`} role={notice.kind === 'error' ? 'alert' : 'status'}>
          <span className="notice-symbol">{notice.kind === 'success' ? <Check size={16} /> : <CircleAlert size={16} />}</span>
          {notice.text}
          <button type="button" onClick={() => setNotice(null)} aria-label="Fechar aviso">×</button>
        </div>
      )}

      {/* KPIs */}
      <div className="maint-kpis">
        <article className="maint-kpi-card" onClick={() => setStatusFilter('periodic')}>
          <span className="maint-kpi-icon is-blue"><Wrench size={19} /></span>
          <div>
            <small>Periódicas ativas</small>
            <strong>{kpis.periodic}</strong>
          </div>
        </article>
        <article className="maint-kpi-card is-danger" onClick={() => setStatusFilter('overdue')}>
          <span className="maint-kpi-icon is-red"><AlertTriangle size={19} /></span>
          <div>
            <small>Atrasadas</small>
            <strong>{kpis.overdue}</strong>
          </div>
        </article>
        <article className="maint-kpi-card is-warning" onClick={() => setStatusFilter('upcoming')}>
          <span className="maint-kpi-icon is-amber"><Clock size={19} /></span>
          <div>
            <small>Próximas (≤ {alertDaysBefore}d)</small>
            <strong>{kpis.upcoming}</strong>
          </div>
        </article>
        <article className="maint-kpi-card is-success" onClick={() => setStatusFilter('ok')}>
          <span className="maint-kpi-icon is-green"><CheckCircle2 size={19} /></span>
          <div>
            <small>Em dia</small>
            <strong>{kpis.ok}</strong>
          </div>
        </article>
        <article className="maint-kpi-card is-corrective" onClick={() => setStatusFilter('corrective')}>
          <span className="maint-kpi-icon is-purple"><FileText size={19} /></span>
          <div>
            <small>Corretivas</small>
            <strong>{kpis.corrective}</strong>
          </div>
        </article>
      </div>

      {/* Filtros */}
      <div className="maint-toolbar">
        <div className="search-box maint-search">
          <Search size={15} />
          <input
            type="search"
            placeholder="Buscar por tipo, local/equipamento ou fornecedor..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <div className="maint-filters">
          <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)} aria-label="Filtrar por situação">
            <option value="all">Todas ativas</option>
            <option value="periodic">Periódicas (preventivas)</option>
            <option value="corrective">Corretivas (pontuais)</option>
            <option value="overdue">Atrasadas</option>
            <option value="upcoming">Próximas do vencimento</option>
            <option value="ok">Em dia</option>
            <option value="inactive">Inativas</option>
          </select>
          <select value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)} aria-label="Filtrar por categoria">
            <option value="all">Todas as categorias</option>
            {CATEGORIES.map((cat) => <option key={cat} value={cat}>{cat}</option>)}
          </select>
          {(search || statusFilter !== 'all' || categoryFilter !== 'all') && (
            <button type="button" className="filter-clear-button" onClick={() => { setSearch(''); setStatusFilter('all'); setCategoryFilter('all') }}>
              <X size={14} /> Limpar
            </button>
          )}
        </div>
      </div>

      {/* Lista de Planos */}
      {loading ? (
        <ATechLoading message="Carregando manutenções..." subtitle="Calculando vencimentos e histórico..." />
      ) : filteredPlans.length === 0 ? (
        <div className="maint-empty">
          <Wrench size={30} />
          <strong>Nenhuma manutenção encontrada</strong>
          <span>Cadastre um tipo de manutenção (ex.: Limpeza de caixa d&apos;água, Revisão de veículo, Troca de filtro) para acompanhar prazos e evidências.</span>
          <button type="button" className="primary-button" onClick={openNewPlan}>
            <Plus size={15} /> Cadastrar primeira manutenção
          </button>
        </div>
      ) : (
        <div className="maint-grid">
          {filteredPlans.map((plan) => {
            const isCorrective = plan.maintenanceKind === 'corrective'
            const status = getPlanStatus(plan)
            const statusLabel =
              status === 'corrective'
                ? 'Corretiva · Pontual'
                : status === 'overdue'
                  ? `Atrasada (${Math.abs(plan.daysUntilDue ?? 0)}d)`
                  : status === 'upcoming'
                    ? plan.daysUntilDue === 0 ? 'Vence hoje' : `Vence em ${plan.daysUntilDue}d`
                    : status === 'ok'
                      ? `Em dia (${plan.daysUntilDue}d)`
                      : status === 'inactive'
                        ? 'Inativa'
                        : 'Sem data prevista'

            return (
              <article key={plan.id} className={`maint-card is-${status}`}>
                <div className="maint-card-top">
                  <span className="maint-category-pill">{plan.category}</span>
                  <span className={`maint-status-pill is-${status}`}>{statusLabel}</span>
                </div>

                <h3 className="maint-card-title">{plan.title}</h3>
                <div className="maint-card-location">
                  <MapPin size={14} /> <span>{plan.locationEquipment}</span>
                </div>

                {plan.description && <p className="maint-card-desc">{plan.description}</p>}

                {isCorrective ? (
                  <div className="maint-card-meta is-corrective">
                    <div>
                      <small>Tipo</small>
                      <strong>Corretiva (pontual)</strong>
                    </div>
                    <div>
                      <small>Data da correção</small>
                      <strong>{formatDateBr(plan.lastPerformedAt)}</strong>
                    </div>
                  </div>
                ) : (
                  <div className="maint-card-meta">
                    <div>
                      <small>Periodicidade</small>
                      <strong>A cada {formatPeriodicity(plan.periodicityValue, plan.periodicityUnit)}</strong>
                    </div>
                    <div>
                      <small>Última realização</small>
                      <strong>{formatDateBr(plan.lastPerformedAt)}</strong>
                    </div>
                    <div>
                      <small>Próxima prevista</small>
                      <strong className={status === 'overdue' ? 'is-overdue-text' : status === 'upcoming' ? 'is-upcoming-text' : ''}>
                        {formatDateBr(plan.nextDueDate)}
                      </strong>
                    </div>
                  </div>
                )}

                <div className="maint-card-counts">
                  <span><History size={13} /> {plan.recordsCount} registro(s)</span>
                  <span><Paperclip size={13} /> {plan.evidencesCount} evidência(s)</span>
                  {plan.defaultProvider && <span className="maint-provider-chip">{plan.defaultProvider}</span>}
                </div>

                <div className="maint-card-actions">
                  <button type="button" className="primary-button maint-btn-register" onClick={() => openRegisterRecord(plan)}>
                    <Check size={14} /> {isCorrective ? 'Adicionar registro' : 'Registrar manutenção'}
                  </button>
                  <button type="button" className="secondary-button" onClick={() => void loadHistory(plan)} title="Ver histórico e evidências">
                    <History size={14} /> Histórico
                  </button>
                  <button type="button" className="icon-button" onClick={() => openEditPlan(plan)} title="Editar plano" aria-label="Editar plano">
                    <Pencil size={15} />
                  </button>
                  <button type="button" className="icon-button danger-action" onClick={() => void deletePlan(plan)} title="Excluir plano" aria-label="Excluir plano">
                    <Trash2 size={15} />
                  </button>
                </div>
              </article>
            )
          })}
        </div>
      )}

      {/* MODAL: NOVA / EDITAR MANUTENÇÃO */}
      {planModalOpen && (
        <div className="maint-modal-backdrop" role="dialog" aria-modal="true" onClick={(e) => { if (e.target === e.currentTarget) setPlanModalOpen(false) }}>
          <form className="maint-modal" onSubmit={(e) => void submitPlan(e)}>
            <header className="maint-modal-header">
              <div>
                <h2>{editingPlan ? 'Editar manutenção' : 'Nova manutenção'}</h2>
                <p>
                  {planForm.maintenanceKind === 'corrective'
                    ? 'Registre uma correção pontual, sem periodicidade ou alertas recorrentes.'
                    : 'Configure o equipamento/local e a periodicidade para alertas automáticos.'}
                </p>
              </div>
              <button type="button" className="icon-button" onClick={() => setPlanModalOpen(false)} aria-label="Fechar">
                <X size={18} />
              </button>
            </header>

            <div className="maint-modal-body">
              <div className="maint-field">
                <span>Natureza da manutenção *</span>
                <div className="maint-kind-toggle" role="radiogroup" aria-label="Natureza da manutenção">
                  <button
                    type="button"
                    role="radio"
                    aria-checked={planForm.maintenanceKind === 'periodic'}
                    className={`maint-kind-option ${planForm.maintenanceKind === 'periodic' ? 'is-active' : ''}`}
                    onClick={() => setPlanForm((prev) => ({ ...prev, maintenanceKind: 'periodic' }))}
                  >
                    <strong>Periódica (Preventiva)</strong>
                    <small>Recorrente com alerta de vencimento</small>
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={planForm.maintenanceKind === 'corrective'}
                    className={`maint-kind-option ${planForm.maintenanceKind === 'corrective' ? 'is-active' : ''}`}
                    onClick={() => setPlanForm((prev) => ({ ...prev, maintenanceKind: 'corrective' }))}
                  >
                    <strong>Corretiva (Pontual)</strong>
                    <small>Correção avulsa, sem periodicidade</small>
                  </button>
                </div>
              </div>

              <label className="maint-field">
                <span>{planForm.maintenanceKind === 'corrective' ? 'Descrição resumida / Serviço *' : 'Tipo de manutenção *'}</span>
                <input
                  value={planForm.title}
                  onChange={(e) => setPlanForm({ ...planForm, title: e.target.value })}
                  placeholder={
                    planForm.maintenanceKind === 'corrective'
                      ? 'Ex.: Reparo de vazamento, Troca de pneu furado, Conserto do ar-condicionado...'
                      : "Ex.: Limpeza de caixa d'água do galpão, Troca de filtro, Revisão de veículo..."
                  }
                  maxLength={200}
                  required
                  autoFocus
                />
              </label>

              <label className="maint-field">
                <span>Local / Equipamento *</span>
                <input
                  value={planForm.locationEquipment}
                  onChange={(e) => setPlanForm({ ...planForm, locationEquipment: e.target.value })}
                  placeholder="Ex.: Galpão Santa Lúcia, Bebedouro Escritório, Fiorino ABC-1234..."
                  maxLength={200}
                  required
                />
              </label>

              {planForm.maintenanceKind === 'periodic' ? (
                <>
                  <div className="maint-field-row">
                    <label className="maint-field">
                      <span>Categoria</span>
                      <select value={planForm.category} onChange={(e) => setPlanForm({ ...planForm, category: e.target.value })}>
                        {CATEGORIES.map((cat) => <option key={cat} value={cat}>{cat}</option>)}
                      </select>
                    </label>

                    <label className="maint-field">
                      <span>Periodicidade *</span>
                      <div className="maint-periodicity-inputs">
                        <input
                          type="number"
                          min={1}
                          max={3650}
                          value={planForm.periodicityValue}
                          onChange={(e) => handlePeriodicityChange(e.target.value, planForm.periodicityUnit)}
                          required
                        />
                        <select
                          value={planForm.periodicityUnit}
                          onChange={(e) => handlePeriodicityChange(planForm.periodicityValue, e.target.value as PeriodicityUnit)}
                        >
                          <option value="days">Dia(s)</option>
                          <option value="months">Mês / Meses</option>
                          <option value="years">Ano(s)</option>
                        </select>
                      </div>
                    </label>
                  </div>

                  <div className="maint-field-row">
                    <label className="maint-field">
                      <span>Próxima data prevista</span>
                      <input
                        type="date"
                        value={planForm.nextDueDate}
                        onChange={(e) => {
                          setNextDueDateTouched(true)
                          setNextDueAutoRecalculated(false)
                          setPlanForm({ ...planForm, nextDueDate: e.target.value })
                        }}
                      />
                      {nextDueAutoRecalculated && (
                        <small className="maint-hint">Recalculada automaticamente pela nova periodicidade.</small>
                      )}
                    </label>

                    <label className="maint-field">
                      <span>Fornecedor / Responsável padrão</span>
                      <input
                        value={planForm.defaultProvider}
                        onChange={(e) => setPlanForm({ ...planForm, defaultProvider: e.target.value })}
                        placeholder="Opcional"
                        maxLength={180}
                      />
                    </label>
                  </div>
                </>
              ) : (
                <>
                  <div className="maint-field-row">
                    <label className="maint-field">
                      <span>Categoria</span>
                      <select value={planForm.category} onChange={(e) => setPlanForm({ ...planForm, category: e.target.value })}>
                        {CATEGORIES.map((cat) => <option key={cat} value={cat}>{cat}</option>)}
                      </select>
                    </label>

                    <label className="maint-field">
                      <span>Fornecedor / Executor</span>
                      <input
                        value={planForm.defaultProvider}
                        onChange={(e) => setPlanForm({ ...planForm, defaultProvider: e.target.value })}
                        placeholder="Empresa ou profissional responsável"
                        maxLength={180}
                      />
                    </label>
                  </div>

                  {!editingPlan && (
                    <div className="maint-field-row">
                      <label className="maint-field">
                        <span>Data da correção *</span>
                        <input
                          type="date"
                          value={planForm.performedAt}
                          onChange={(e) => setPlanForm({ ...planForm, performedAt: e.target.value })}
                          required
                        />
                      </label>

                      <label className="maint-field">
                        <span>Custo (R$)</span>
                        <input
                          type="text"
                          inputMode="numeric"
                          placeholder="0,00"
                          value={planForm.cost}
                          onChange={(e) => setPlanForm({ ...planForm, cost: formatCurrencyRealtime(e.target.value) })}
                          onBlur={() => {
                            if (planForm.cost) setPlanForm({ ...planForm, cost: formatCurrencyOnBlur(planForm.cost) })
                          }}
                        />
                      </label>
                    </div>
                  )}
                </>
              )}

              <label className="maint-field">
                <span>Descrição / Observações</span>
                <textarea
                  rows={3}
                  value={planForm.description}
                  onChange={(e) => setPlanForm({ ...planForm, description: e.target.value })}
                  placeholder={
                    planForm.maintenanceKind === 'corrective'
                      ? 'Descreva o problema ocorrido, o reparo executado, peças trocadas...'
                      : 'Instruções, especificações técnicas ou observações importantes...'
                  }
                  maxLength={4000}
                />
              </label>

              {!editingPlan && planForm.maintenanceKind === 'corrective' && (
                <div className="maint-field">
                  <span>Evidências da correção (fotos, laudos ou notas fiscais — até 10 arquivos, 8 MiB cada)</span>
                  <div className="maint-evidence-upload-actions">
                    <button type="button" className="secondary-button" onClick={() => planCameraInputRef.current?.click()}>
                      <Camera size={15} /> Tirar foto
                    </button>
                    <button type="button" className="secondary-button" onClick={() => planGalleryInputRef.current?.click()}>
                      <Paperclip size={15} /> Anexar foto ou PDF
                    </button>
                    <input
                      ref={planCameraInputRef}
                      type="file"
                      accept="image/*"
                      capture="environment"
                      style={{ display: 'none' }}
                      onChange={(e) => void handlePlanEvidenceFilesSelected(e)}
                    />
                    <input
                      ref={planGalleryInputRef}
                      type="file"
                      accept="image/*,application/pdf"
                      multiple
                      style={{ display: 'none' }}
                      onChange={(e) => void handlePlanEvidenceFilesSelected(e)}
                    />
                  </div>

                  {planEvidences.length > 0 && (
                    <div className="maint-pending-evidences">
                      {planEvidences.map((item, idx) => (
                        <div key={`${item.fileName}-${idx}`} className="maint-pending-item">
                          {item.previewUrl ? (
                            <img src={item.previewUrl} alt={item.fileName} className="maint-pending-thumb" />
                          ) : (
                            <span className="maint-pending-pdf"><FileText size={16} /></span>
                          )}
                          <span className="maint-pending-name" title={item.fileName}>{item.fileName}</span>
                          <button
                            type="button"
                            className="icon-button"
                            onClick={() => setPlanEvidences((prev) => prev.filter((_, i) => i !== idx))}
                            aria-label="Remover arquivo"
                          >
                            <X size={14} />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {editingPlan && planForm.maintenanceKind === 'periodic' && (
                <label className="maint-checkbox-row">
                  <input
                    type="checkbox"
                    checked={planForm.isActive}
                    onChange={(e) => setPlanForm({ ...planForm, isActive: e.target.checked })}
                  />
                  <span>Manutenção ativa (receber alertas de vencimento)</span>
                </label>
              )}
            </div>

            <footer className="maint-modal-footer">
              <button type="button" className="secondary-button" onClick={() => setPlanModalOpen(false)}>Cancelar</button>
              <button type="submit" className="primary-button" disabled={savingPlan}>
                {savingPlan
                  ? 'Salvando...'
                  : editingPlan
                    ? 'Salvar alterações'
                    : planForm.maintenanceKind === 'corrective'
                      ? 'Registrar corretiva'
                      : 'Cadastrar manutenção'}
              </button>
            </footer>
          </form>
        </div>
      )}

      {/* MODAL: REGISTRAR MANUTENÇÃO REALIZADA + EVIDÊNCIAS */}
      {recordTarget && (
        <div className="maint-modal-backdrop" role="dialog" aria-modal="true" onClick={(e) => { if (e.target === e.currentTarget) setRecordTarget(null) }}>
          <form className="maint-modal" onSubmit={(e) => void submitRecord(e)}>
            <header className="maint-modal-header">
              <div>
                <h2>Registrar manutenção realizada</h2>
                <p><strong>{recordTarget.title}</strong> · {recordTarget.locationEquipment}</p>
              </div>
              <button type="button" className="icon-button" onClick={() => setRecordTarget(null)} aria-label="Fechar">
                <X size={18} />
              </button>
            </header>

            <div className="maint-modal-body">
              <div className="maint-field-row">
                <label className="maint-field">
                  <span>Data da realização *</span>
                  <input
                    type="date"
                    value={recordForm.performedAt}
                    onChange={(e) => setRecordForm({ ...recordForm, performedAt: e.target.value })}
                    required
                  />
                </label>

                <label className="maint-field">
                  <span>Custo (R$)</span>
                  <input
                    type="text"
                    inputMode="numeric"
                    placeholder="0,00"
                    value={recordForm.cost}
                    onChange={(e) => setRecordForm({ ...recordForm, cost: formatCurrencyRealtime(e.target.value) })}
                    onBlur={() => {
                      if (recordForm.cost) setRecordForm({ ...recordForm, cost: formatCurrencyOnBlur(recordForm.cost) })
                    }}
                  />
                </label>
              </div>

              <div className="maint-field-row">
                <label className="maint-field">
                  <span>Fornecedor / Executor</span>
                  <input
                    value={recordForm.provider}
                    onChange={(e) => setRecordForm({ ...recordForm, provider: e.target.value })}
                    placeholder="Empresa ou profissional responsável"
                    maxLength={180}
                  />
                </label>

                {recordTarget.maintenanceKind === 'periodic' && (
                  <label className="maint-field">
                    <span>Próxima data (opcional)</span>
                    <input
                      type="date"
                      value={recordForm.nextDueDateOverride}
                      onChange={(e) => setRecordForm({ ...recordForm, nextDueDateOverride: e.target.value })}
                    />
                    <small className="maint-field-hint">Deixe vazio para calcular +{formatPeriodicity(recordTarget.periodicityValue, recordTarget.periodicityUnit)} automaticamente.</small>
                  </label>
                )}
              </div>

              <label className="maint-field">
                <span>Observações / Relatório do serviço</span>
                <textarea
                  rows={3}
                  value={recordForm.notes}
                  onChange={(e) => setRecordForm({ ...recordForm, notes: e.target.value })}
                  placeholder="Descreva o serviço executado, peças trocadas, número de certificado..."
                  maxLength={5000}
                />
              </label>

              <div className="maint-field">
                <span>Evidências (fotos, laudos, certificados ou notas fiscais — até 10 arquivos, 8 MiB cada)</span>
                <div className="maint-evidence-upload-actions">
                  <button type="button" className="secondary-button" onClick={() => cameraInputRef.current?.click()}>
                    <Camera size={15} /> Tirar foto
                  </button>
                  <button type="button" className="secondary-button" onClick={() => galleryInputRef.current?.click()}>
                    <Paperclip size={15} /> Anexar foto ou PDF
                  </button>
                  <input
                    ref={cameraInputRef}
                    type="file"
                    accept="image/*"
                    capture="environment"
                    style={{ display: 'none' }}
                    onChange={(e) => void handleEvidenceFilesSelected(e)}
                  />
                  <input
                    ref={galleryInputRef}
                    type="file"
                    accept="image/jpeg,image/png,image/webp,application/pdf,.pdf,.jpg,.jpeg,.png,.webp"
                    multiple
                    style={{ display: 'none' }}
                    onChange={(e) => void handleEvidenceFilesSelected(e)}
                  />
                </div>

                {pendingEvidences.length > 0 && (
                  <div className="maint-pending-evidences">
                    {pendingEvidences.map((ev, idx) => (
                      <div key={`${ev.fileName}-${idx}`} className="maint-pending-evidence-chip">
                        {ev.previewUrl ? <img src={ev.previewUrl} alt={ev.fileName} /> : <FileText size={16} />}
                        <span>{ev.fileName}</span>
                        <button
                          type="button"
                          aria-label={`Remover ${ev.fileName}`}
                          onClick={() => setPendingEvidences((prev) => prev.filter((_, i) => i !== idx))}
                        >
                          <X size={13} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <footer className="maint-modal-footer">
              <button type="button" className="secondary-button" onClick={() => setRecordTarget(null)}>Cancelar</button>
              <button type="submit" className="primary-button" disabled={savingRecord}>
                {savingRecord ? 'Salvando...' : 'Confirmar e registrar'}
              </button>
            </footer>
          </form>
        </div>
      )}

      {/* MODAL: HISTÓRICO E EVIDÊNCIAS */}
      {historyPlan && (
        <div className="maint-modal-backdrop" role="dialog" aria-modal="true" onClick={(e) => { if (e.target === e.currentTarget) setHistoryPlan(null) }}>
          <div className="maint-modal maint-history-modal">
            <header className="maint-modal-header">
              <div>
                <h2>Histórico & Evidências</h2>
                <p><strong>{historyPlan.title}</strong> · {historyPlan.locationEquipment}</p>
              </div>
              <button type="button" className="icon-button" onClick={() => setHistoryPlan(null)} aria-label="Fechar">
                <X size={18} />
              </button>
            </header>

            <div className="maint-modal-body">
              {historyLoading ? (
                <ATechLoading compact message="Carregando histórico..." />
              ) : historyRecords.length === 0 ? (
                <p className="maint-history-empty">Nenhuma manutenção realizada registrada para este plano ainda.</p>
              ) : (
                <div className="maint-history-list">
                  {historyRecords.map((rec) => (
                    <article key={rec.id} className="maint-history-item">
                      <div className="maint-history-item-top">
                        <span className="maint-history-date">
                          <Calendar size={14} /> {formatDateBr(rec.performedAt)}
                        </span>
                        {rec.provider && <span className="maint-provider-chip">{rec.provider}</span>}
                        {rec.cost !== null && <strong className="maint-history-cost">{currency.format(rec.cost)}</strong>}
                        <button
                          type="button"
                          className="icon-button danger-action"
                          style={{ marginLeft: 'auto' }}
                          title="Excluir registro"
                          onClick={() => void deleteRecord(historyPlan.id, rec.id)}
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>

                      {rec.notes && <p className="maint-history-notes">{rec.notes}</p>}

                      {rec.evidences.length > 0 && (
                        <div className="maint-evidences-list">
                          {rec.evidences.map((ev) => (
                            <a
                              key={ev.id}
                              href={`/api/maintenances/evidences/${ev.id}`}
                              target="_blank"
                              rel="noreferrer"
                              className="maint-evidence-link"
                            >
                              {ev.contentType.startsWith('image/') ? <Camera size={13} /> : <FileText size={13} />}
                              <span>{ev.fileName}</span>
                              <Download size={12} />
                            </a>
                          ))}
                        </div>
                      )}

                      <small className="maint-history-author">
                        Registrado por {rec.createdByName || 'Usuário'} em {new Date(rec.createdAt).toLocaleString('pt-BR')}
                      </small>
                    </article>
                  ))}
                </div>
              )}
            </div>

            <footer className="maint-modal-footer">
              <button
                type="button"
                className="primary-button"
                onClick={() => openRegisterRecord(historyPlan)}
              >
                <Plus size={14} /> Registrar nova manutenção
              </button>
              <button type="button" className="secondary-button" onClick={() => setHistoryPlan(null)}>Fechar</button>
            </footer>
          </div>
        </div>
      )}
    </section>
  )
}
