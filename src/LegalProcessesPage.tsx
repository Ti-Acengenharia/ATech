import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
  type MouseEvent,
  type PointerEvent,
} from 'react'
import {
  Archive,
  ArchiveRestore,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpDown,
  AtSign,
  BarChart3,
  CalendarDays,
  Check,
  CheckSquare,
  CircleAlert,
  Coins,
  Columns3,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Filter,
  Layers,
  List,
  MessageCircle,
  Paperclip,
  Pencil,
  Plus,
  Receipt,
  Search,
  SlidersHorizontal,
  Trash2,
  UploadCloud,
  X,
} from 'lucide-react'
import { apiRequest } from './api/client'
import SearchableMultiSelect from './SearchableMultiSelect'
import TicketProgrammingForm from './tickets/TicketProgrammingForm'
import { ATechLoading } from './ATechLoading'
import PersonalActivityDetailModal from './PersonalActivityDetailModal'
import type { LegalProcessOption } from './tickets/types'
import {
  formatCurrencyOnBlur,
  formatCurrencyRealtime,
  normalizePastedCurrency,
  parseCurrencyToNumber,
} from './utils/currency'
import {
  assigneeName,
  blankDraft,
  conclusionLabels,
  currency,
  dateInput,
  defaultFaceFields,
  exportProcessesToCsv,
  faceFields,
  fileBase64,
  formatCnjProcessNumber,
  getInSevenDaysIso,
  getProcessAgingDays,
  getTodayIso,
  isConcludedStatus,
  showDate,
  STAGE_COLOR_PRESETS,
  toDraft,
} from './legal/helpers'
import LegalKanbanCard from './legal/LegalKanbanCard'
import LegalStatusOrganizerModal from './legal/LegalStatusOrganizerModal'
import type {
  ArchiveFilter,
  Assignee,
  ConclusionResult,
  CsvImportResult,
  DetailTab,
  EnterpriseOption,
  FaceField,
  LegalComment,
  LegalPayment,
  LegalProcess,
  LegalStatus,
  LegalTag,
  ListSortField,
  MainTab,
  PaymentAttachment,
  PendingProcessSave,
  ProcessDetail,
  ProcessDraft,
  TimelineFilter,
} from './legal/types'
import './LegalProcessesPage.css'

const LegalDashboardView = lazy(() => import('./legal/LegalDashboardView'))
const LegalCsvImportModal = lazy(() => import('./legal/LegalCsvImportModal'))

const kanbanPageSize = 8
const listPageSize = 50
const LEGAL_DASHBOARD_STORAGE_KEY = 'atech-legal-dashboard-filters-v1'

interface SavedLegalDashboardFilters {
  statusFilter: string
  enterpriseFilter: string
  claimantFilter: string
  processNumberFilter: string
  startDate: string
  endDate: string
  tagFilter: string
}

function loadSavedLegalDashboardFilters(): Partial<SavedLegalDashboardFilters> {
  try {
    const raw = localStorage.getItem(LEGAL_DASHBOARD_STORAGE_KEY)
    if (!raw) return {}
    return JSON.parse(raw) as Partial<SavedLegalDashboardFilters>
  } catch {
    return {}
  }
}

function resolveInitialLegalTab(): MainTab {
  if (typeof window === 'undefined') return 'board'
  const params = new URLSearchParams(window.location.search)
  const viewParam = params.get('view')?.toLowerCase()
  const pageParam = params.get('page')?.toLowerCase()
  const pathname = window.location.pathname.toLowerCase()

  if (
    viewParam === 'dashboard' ||
    pageParam === 'legal-dashboard' ||
    pathname.includes('/legal-dashboard') ||
    pathname.includes('/legal-processes/dashboard')
  ) {
    return 'dashboard'
  }
  if (viewParam === 'list') return 'list'
  if (viewParam === 'board' || viewParam === 'kanban' || viewParam === 'quadro') return 'board'

  try {
    const saved = localStorage.getItem('atech-legal-active-tab')
    if (saved === 'list' || saved === 'dashboard' || saved === 'board') return saved
  } catch {
    // ignore
  }
  return 'board'
}

function LegalListPagination({ total, page, pageCount, pageSize, onPageChange }: {
  total: number
  page: number
  pageCount: number
  pageSize: number
  onPageChange: (page: number) => void
}) {
  if (total <= pageSize) return null
  const first = (page - 1) * pageSize + 1
  const last = Math.min(page * pageSize, total)
  return (
    <nav className="list-pagination" aria-label="Paginação da lista de processos">
      <span>{first}–{last} de {total}</span>
      <div>
        <button type="button" disabled={page <= 1} onClick={() => onPageChange(page - 1)}>Anterior</button>
        <span>Página {page} de {pageCount}</span>
        <button type="button" disabled={page >= pageCount} onClick={() => onPageChange(page + 1)}>Próxima</button>
      </div>
    </nav>
  )
}

export default function LegalProcessesPage({
  currentUser,
  initialProcessId = null,
  onProcessOpened,
}: {
  currentUser: { id: number; role: 'admin' | 'member' }
  initialProcessId?: string | null
  onProcessOpened?: () => void
}) {
  const [statuses, setStatuses] = useState<LegalStatus[]>([])
  const [processes, setProcesses] = useState<LegalProcess[]>([])
  const [legalTags, setLegalTags] = useState<LegalTag[]>([])
  const [enterprises, setEnterprises] = useState<EnterpriseOption[]>([])
  const [processPagination, setProcessPagination] = useState<{ key: string; counts: Record<string, number> }>({ key: '', counts: {} })
  const [people, setPeople] = useState<Assignee[]>([])
  const [loading, setLoading] = useState(true)

  const [today] = useState(getTodayIso)
  const [inSevenDays] = useState(getInSevenDaysIso)
  const [activeTab, setActiveTab] = useState<MainTab>(resolveInitialLegalTab)
  const [detailTab, setDetailTab] = useState<DetailTab>('general')

  // Dashboard filters
  const [initialLegalDashFilters] = useState(() => loadSavedLegalDashboardFilters())
  const [dashboardStatusFilter, setDashboardStatusFilter] = useState(() => initialLegalDashFilters.statusFilter ?? '')
  const [dashboardEnterpriseFilter, setDashboardEnterpriseFilter] = useState(() => initialLegalDashFilters.enterpriseFilter ?? '')
  const [dashboardClaimantFilter, setDashboardClaimantFilter] = useState(() => initialLegalDashFilters.claimantFilter ?? '')
  const [dashboardProcessNumberFilter, setDashboardProcessNumberFilter] = useState(() => initialLegalDashFilters.processNumberFilter ?? '')
  const [dashboardStartDate, setDashboardStartDate] = useState(() => initialLegalDashFilters.startDate ?? '')
  const [dashboardEndDate, setDashboardEndDate] = useState(() => initialLegalDashFilters.endDate ?? '')
  const [dashboardTagFilter, setDashboardTagFilter] = useState(() => initialLegalDashFilters.tagFilter ?? '')

  useEffect(() => {
    try {
      const stateToSave: SavedLegalDashboardFilters = {
        statusFilter: dashboardStatusFilter,
        enterpriseFilter: dashboardEnterpriseFilter,
        claimantFilter: dashboardClaimantFilter,
        processNumberFilter: dashboardProcessNumberFilter,
        startDate: dashboardStartDate,
        endDate: dashboardEndDate,
        tagFilter: dashboardTagFilter,
      }
      localStorage.setItem(LEGAL_DASHBOARD_STORAGE_KEY, JSON.stringify(stateToSave))
    } catch {
      // ignore
    }
  }, [
    dashboardStatusFilter,
    dashboardEnterpriseFilter,
    dashboardClaimantFilter,
    dashboardProcessNumberFilter,
    dashboardStartDate,
    dashboardEndDate,
    dashboardTagFilter,
  ])

  // Board/List filters (A1: modal compacto + F1: filtro de arquivados)
  const [faceMenu, setFaceMenu] = useState(false)
  const [filtersModalOpen, setFiltersModalOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [processNumberFilter, setProcessNumberFilter] = useState('')
  const [statusFilter, setStatusFilter] = useState('')
  const [enterpriseFilter, setEnterpriseFilter] = useState('')
  const [tagFilter, setTagFilter] = useState<string[]>([])
  const [assigneeFilter, setAssigneeFilter] = useState('')
  const [claimantFilter, setClaimantFilter] = useState('')
  const [valueFilter, setValueFilter] = useState<'all' | 'with_value' | 'without_value'>('all')
  const [archiveFilter, setArchiveFilter] = useState<ArchiveFilter>('active')

  // List sorting & pagination
  const [listSortField, setListSortField] = useState<ListSortField>('title')
  const [listSortDirection, setListSortDirection] = useState<'asc' | 'desc'>('asc')
  const [legalListPageState, setLegalListPageState] = useState<{ key: string; page: number }>({ key: '', page: 1 })
  const [copiedKey, setCopiedKey] = useState<string | null>(null)

  // Status & Tag managers
  const [showStatusForm, setShowStatusForm] = useState(false)
  const [statusManagerOpen, setStatusManagerOpen] = useState(false)
  const [statusName, setStatusName] = useState('')
  const [statusColor, setStatusColor] = useState('#2877b8')
  const [savingStatusId, setSavingStatusId] = useState<number | null>(null)
  const [savingStatusOrder, setSavingStatusOrder] = useState(false)
  const [legalTagName, setLegalTagName] = useState('')
  const [legalTagColor, setLegalTagColor] = useState('#2877b8')
  const [creatingLegalTag, setCreatingLegalTag] = useState(false)

  // Process editor & details
  const [newProcess, setNewProcess] = useState(false)
  const [showProgrammingForm, setShowProgrammingForm] = useState(false)
  const [showConclusionForm, setShowConclusionForm] = useState(false)
  const [showReopenForm, setShowReopenForm] = useState(false)
  const [reopenStatusId, setReopenStatusId] = useState('')
  const [conclusionResult, setConclusionResult] = useState<ConclusionResult | ''>('')
  const [conclusionSummary, setConclusionSummary] = useState('')
  const [savingConclusion, setSavingConclusion] = useState(false)
  const [selected, setSelected] = useState<ProcessDetail | null>(null)

  // C3: Filtros e busca na linha do tempo do processo
  const [timelineFilter, setTimelineFilter] = useState<TimelineFilter>('all')
  const [timelineQuery, setTimelineQuery] = useState('')

  const scheduleProcess = useMemo<LegalProcessOption | undefined>(() => selected ? ({
    id: String(selected.id),
    title: selected.title,
    enterprise_name: selected.enterpriseName,
    claimant: selected.claimant,
    child_process_numbers: selected.children.map((child) => child.processNumber),
  }) : undefined, [selected])

  const detailPageOpen = newProcess || Boolean(selected)
  const selectedConclusionHistory = selected
    ? selected.conclusionHistory.length
      ? selected.conclusionHistory
      : selected.conclusionResult
        ? [{ id: 0, result: selected.conclusionResult, summary: selected.conclusionSummary, concludedAt: '', concludedByName: '' }]
        : []
    : []

  const [draft, setDraft] = useState<ProcessDraft | null>(null)
  const [autoSaveState, setAutoSaveState] = useState<'idle' | 'pending' | 'saving' | 'saved' | 'error'>('idle')
  const [autoSaveError, setAutoSaveError] = useState('')
  const [paymentDraft, setPaymentDraft] = useState({ description: '', amount: '', dueDate: '', isPaid: false })
  const [paymentFile, setPaymentFile] = useState<File | null>(null)
  const [savingPayment, setSavingPayment] = useState(false)
  const [busyPayment, setBusyPayment] = useState<number | null>(null)
  const [comment, setComment] = useState('')
  const [mentions, setMentions] = useState<number[]>([])
  const [mentionQuery, setMentionQuery] = useState<string | null>(null)
  const [mentionStart, setMentionStart] = useState<number | null>(null)
  const [mentionCursor, setMentionCursor] = useState<number | null>(null)
  const [replyingTo, setReplyingTo] = useState<number | null>(null)
  const [editingComment, setEditingComment] = useState<LegalComment | null>(null)
  const [busyComment, setBusyComment] = useState(false)
  const [dragged, setDragged] = useState<number | null>(null)
  const [activePersonalActivityId, setActivePersonalActivityId] = useState<number | null>(null)
  const [csvModalOpen, setCsvModalOpen] = useState(false)

  const boardRef = useRef<HTMLDivElement>(null)
  const processDetailRef = useRef<HTMLElement>(null)
  const draftRef = useRef<ProcessDraft | null>(draft)
  const processIdRef = useRef<number | null>(selected?.id ?? null)
  const savedDraftRef = useRef('')
  const editTokenRef = useRef(0)
  const autoSaveTimerRef = useRef<number | null>(null)
  const pendingProcessSaveRef = useRef<PendingProcessSave | null>(null)
  const autoSavePromiseRef = useRef<Promise<boolean> | null>(null)
  const queueProcessSaveRef = useRef<(snapshot: ProcessDraft) => Promise<boolean>>(() => Promise.resolve(false))
  const boardDragRef = useRef<{ pointerId: number; startX: number; scrollLeft: number; moved: boolean } | null>(null)
  const suppressBoardClickRef = useRef(false)
  const [peopleLoaded, setPeopleLoaded] = useState(false)
  const [notice, setNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null)

  const [face, setFace] = useState<FaceField[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('legal-process-card-face-v3') ?? 'null') as FaceField[] | null
      return saved && saved.every((item) => faceFields.some((field) => field.id === item)) ? saved : defaultFaceFields
    } catch {
      return defaultFaceFields
    }
  })

  const selectedProcessId = selected?.id ?? null

  const handleTabChange = useCallback((tab: MainTab, historyAction: 'push' | 'replace' = 'push') => {
    setActiveTab(tab)
    try {
      localStorage.setItem('atech-legal-active-tab', tab)
    } catch {
      // ignore
    }
    if (typeof window === 'undefined') return
    const url = new URL(window.location.href)
    url.searchParams.set('page', 'legal-processes')
    url.searchParams.set('view', tab)
    if (tab === 'dashboard') url.searchParams.delete('processId')
    const target = `${url.pathname}${url.search}${url.hash}`
    const current = `${window.location.pathname}${window.location.search}${window.location.hash}`
    if (current !== target) {
      if (historyAction === 'replace') {
        window.history.replaceState({ page: 'legal-processes', view: tab }, '', target)
      } else {
        window.history.pushState({ page: 'legal-processes', view: tab }, '', target)
      }
    }
    window.dispatchEvent(new CustomEvent('atech:legal-view-changed', { detail: { view: tab } }))
  }, [])

  useEffect(() => {
    const currentParam = new URLSearchParams(window.location.search).get('view')?.toLowerCase()
    if (currentParam !== activeTab) handleTabChange(activeTab, 'replace')
  }, [])

  useEffect(() => {
    function handlePopState() {
      const tab = resolveInitialLegalTab()
      setActiveTab(tab)
      const queryProcessId = new URLSearchParams(window.location.search).get('processId')
      if (!queryProcessId && selected) setSelected(null)
    }
    function handleNavigate(event: Event) {
      const detail = (event as CustomEvent<{ view?: MainTab }>).detail
      if (detail?.view) handleTabChange(detail.view, 'push')
    }
    window.addEventListener('popstate', handlePopState)
    window.addEventListener('atech:legal-view-navigate', handleNavigate)
    return () => {
      window.removeEventListener('popstate', handlePopState)
      window.removeEventListener('atech:legal-view-navigate', handleNavigate)
    }
  }, [selected, handleTabChange])

  const copyToClipboard = useCallback((text: string, key: string) => {
    if (!text) return
    navigator.clipboard.writeText(text).then(() => {
      setCopiedKey(key)
      window.setTimeout(() => {
        setCopiedKey((current) => (current === key ? null : current))
      }, 2000)
    }).catch(() => {
      setNotice({ kind: 'error', text: 'Não foi possível copiar o texto.' })
    })
  }, [])

  useEffect(() => {
    draftRef.current = draft
    if (selectedProcessId !== null) processIdRef.current = selectedProcessId
  }, [draft, selectedProcessId])

  useEffect(() => {
    if (!draft || (!newProcess && selectedProcessId === null)) return
    const serialized = JSON.stringify(draft)
    if (serialized === savedDraftRef.current) return
    if (!draft.title.trim()) return
    const statusTimer = window.setTimeout(() => {
      setAutoSaveState('pending')
      setAutoSaveError('')
    }, 0)
    const timer = window.setTimeout(() => {
      void queueProcessSaveRef.current(draft)
    }, 650)
    autoSaveTimerRef.current = timer
    return () => {
      window.clearTimeout(statusTimer)
      window.clearTimeout(timer)
      if (autoSaveTimerRef.current === timer) autoSaveTimerRef.current = null
    }
  }, [draft, newProcess, selectedProcessId])

  const load = useCallback(async (overrideArchive?: ArchiveFilter) => {
    const mode = overrideArchive ?? archiveFilter
    const [statusResult, processResult, enterpriseResult, tagResult] = await Promise.all([
      apiRequest<{ statuses: LegalStatus[] }>('/api/legal-processes/statuses'),
      apiRequest<{ processes: LegalProcess[] }>(`/api/legal-processes?archived=${encodeURIComponent(mode)}`),
      apiRequest<{ enterprises: EnterpriseOption[] }>('/api/legal-processes/enterprises'),
      apiRequest<{ tags: LegalTag[] }>('/api/legal-processes/tags'),
    ])
    setStatuses(statusResult.statuses)
    setProcesses(processResult.processes)
    setEnterprises(enterpriseResult.enterprises)
    setLegalTags(tagResult.tags)
  }, [archiveFilter])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    Promise.all([
      apiRequest<{ statuses: LegalStatus[] }>('/api/legal-processes/statuses'),
      apiRequest<{ processes: LegalProcess[] }>(`/api/legal-processes?archived=${encodeURIComponent(archiveFilter)}`),
      apiRequest<{ enterprises: EnterpriseOption[] }>('/api/legal-processes/enterprises'),
      apiRequest<{ tags: LegalTag[] }>('/api/legal-processes/tags'),
    ]).then((results) => {
      if (cancelled) return
      setStatuses(results[0].statuses)
      setProcesses(results[1].processes)
      setEnterprises(results[2].enterprises)
      setLegalTags(results[3].tags)
    }).catch((error: unknown) => {
      if (!cancelled) setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'Não foi possível carregar os processos jurídicos.' })
    }).finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [archiveFilter])

  useEffect(() => {
    if (peopleLoaded) return
    let cancelled = false
    apiRequest<{ people: Assignee[] }>('/api/team/mentions')
      .then((result) => {
        if (cancelled) return
        setPeople(result.people)
        setPeopleLoaded(true)
      })
      .catch((error: unknown) => {
        if (!cancelled) setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'Não foi possível carregar as pessoas para responsáveis e menções.' })
      })
    return () => { cancelled = true }
  }, [peopleLoaded])

  const claimantOptions = useMemo(() =>
    [...new Set(processes.filter((p) => !p.is_demo).map((p) => p.claimant.trim()).filter(Boolean))]
      .sort((a, b) => a.localeCompare(b, 'pt-BR')),
  [processes])

  const legalTagFilterOptions = useMemo(() => [
    { value: '__no_tags__', label: 'Sem tags' },
    ...[...legalTags]
      .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'))
      .map((tag) => ({ value: String(tag.id), label: tag.name })),
  ], [legalTags])

  const filtered = useMemo(() => {
    const normalizedQuery = query.trim().toLocaleLowerCase('pt-BR')
    const normalizedProcessNumber = processNumberFilter.trim().toLocaleLowerCase('pt-BR')
    return processes.filter((process) => {
      if (process.is_demo) return false
      if (statusFilter && String(process.status_id) !== statusFilter) return false
      if (enterpriseFilter && process.enterprise_key !== enterpriseFilter) return false
      if (tagFilter.length > 0) {
        const processTagIds = (process.tags ?? []).map((tag) => String(tag.id))
        const matchesNoTags = tagFilter.includes('__no_tags__') && processTagIds.length === 0
        const matchesSelected = processTagIds.some((id) => tagFilter.includes(id))
        if (!matchesNoTags && !matchesSelected) return false
      }
      if (assigneeFilter && !process.assignees.some((assignee) => String(assignee.id) === assigneeFilter)) return false
      if (claimantFilter && process.claimant !== claimantFilter) return false
      if (valueFilter === 'with_value' && process.case_value === null) return false
      if (valueFilter === 'without_value' && process.case_value !== null) return false
      if (normalizedProcessNumber) {
        const allNumbers = `${process.process_number ?? ''} ${(process.child_process_numbers ?? []).join(' ')}`.toLocaleLowerCase('pt-BR')
        if (!allNumbers.includes(normalizedProcessNumber)) return false
      }
      if (normalizedQuery) {
        const haystack = `${process.title} ${process.process_number ?? ''} ${(process.child_process_numbers ?? []).join(' ')} ${process.enterprise_name} ${process.claimant} ${process.assignees.map(assigneeName).join(' ')}`
          .toLocaleLowerCase('pt-BR')
        if (!haystack.includes(normalizedQuery)) return false
      }
      return true
    })
  }, [processes, query, processNumberFilter, statusFilter, enterpriseFilter, tagFilter, assigneeFilter, claimantFilter, valueFilter])

  const sortedProcesses = useMemo(() => {
    return [...filtered].sort((left, right) => {
      let comparison = 0
      switch (listSortField) {
        case 'title': comparison = left.title.localeCompare(right.title, 'pt-BR'); break
        case 'processNumber': comparison = (left.process_number || '').localeCompare(right.process_number || '', 'pt-BR'); break
        case 'enterprise': comparison = (left.enterprise_name || '').localeCompare(right.enterprise_name || '', 'pt-BR'); break
        case 'status': comparison = left.status_name.localeCompare(right.status_name, 'pt-BR'); break
        case 'claimant': comparison = (left.claimant || '').localeCompare(right.claimant || '', 'pt-BR'); break
        case 'dates': comparison = (left.start_date || '').localeCompare(right.start_date || ''); break
        case 'caseValue': {
          const lVal = left.case_value !== null ? Number(left.case_value) : -1
          const rVal = right.case_value !== null ? Number(right.case_value) : -1
          comparison = lVal - rVal
          break
        }
        case 'paidTotal': comparison = Number(left.paid_total || 0) - Number(right.paid_total || 0); break
      }
      return listSortDirection === 'asc' ? comparison : -comparison
    })
  }, [filtered, listSortField, listSortDirection])

  const toggleSort = (field: ListSortField) => {
    if (listSortField === field) {
      setListSortDirection((current) => (current === 'asc' ? 'desc' : 'asc'))
    } else {
      setListSortField(field)
      setListSortDirection('asc')
    }
  }

  const legalListKey = `${query}|${processNumberFilter}|${statusFilter}|${enterpriseFilter}|${tagFilter.join(',')}|${assigneeFilter}|${claimantFilter}|${valueFilter}|${archiveFilter}|${listSortField}|${listSortDirection}`
  const legalListPageCount = Math.max(1, Math.ceil(sortedProcesses.length / listPageSize))
  const legalListPage = legalListPageState.key === legalListKey ? Math.min(legalListPageState.page, legalListPageCount) : 1
  const pagedProcesses = useMemo(
    () => sortedProcesses.slice((legalListPage - 1) * listPageSize, legalListPage * listPageSize),
    [sortedProcesses, legalListPage],
  )

  const paginationKey = `${query}|${processNumberFilter}|${statusFilter}|${enterpriseFilter}|${tagFilter.join(',')}|${assigneeFilter}|${claimantFilter}|${valueFilter}|${archiveFilter}`
  const visibleProcessCounts = processPagination.key === paginationKey ? processPagination.counts : {}

  function loadMoreProcesses(statusKey: string, currentCount: number) {
    setProcessPagination((current) => ({
      key: paginationKey,
      counts: {
        ...(current.key === paginationKey ? current.counts : {}),
        [statusKey]: currentCount + kanbanPageSize,
      },
    }))
  }

  function moveBoard(direction: -1 | 1) {
    const board = boardRef.current
    if (!board) return
    const width = board.querySelector<HTMLElement>('.legal-column')?.offsetWidth ?? 320
    board.scrollBy({ left: direction * (width + 14), behavior: 'smooth' })
  }

  function startBoardDrag(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || event.pointerType !== 'mouse') return
    const target = event.target
    if (target instanceof Element && target.closest('.legal-process-card, .legal-new-column, button, input, select, a')) return
    boardDragRef.current = { pointerId: event.pointerId, startX: event.clientX, scrollLeft: event.currentTarget.scrollLeft, moved: false }
  }

  function moveBoardDrag(event: PointerEvent<HTMLDivElement>) {
    const drag = boardDragRef.current
    if (!drag || drag.pointerId !== event.pointerId || !(event.buttons & 1)) return
    const delta = event.clientX - drag.startX
    if (Math.abs(delta) > 5) {
      if (!drag.moved) event.currentTarget.setPointerCapture(event.pointerId)
      drag.moved = true
      event.currentTarget.classList.add('is-dragging')
    }
    if (drag.moved) event.currentTarget.scrollLeft = drag.scrollLeft - delta
  }

  function endBoardDrag(event: PointerEvent<HTMLDivElement>) {
    const drag = boardDragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    if (drag.moved) {
      suppressBoardClickRef.current = true
      window.setTimeout(() => { suppressBoardClickRef.current = false }, 100)
    }
    boardDragRef.current = null
    event.currentTarget.classList.remove('is-dragging')
  }

  function toggleFaceField(field: FaceField) {
    const updated = face.includes(field) ? face.filter((item) => item !== field) : [...face, field]
    setFace(updated)
    localStorage.setItem('legal-process-card-face-v3', JSON.stringify(updated))
  }

  const openDetail = useCallback(async (
    item: Pick<LegalProcess, 'id'>,
    openScheduler = false,
    openConclusion = false,
    openReopen = false,
    requestedReopenStatusId?: number,
  ) => {
    setNotice(null)
    const token = ++editTokenRef.current
    try {
      const result = await apiRequest<{ process: ProcessDetail }>(`/api/legal-processes/${item.id}`)
      if (token !== editTokenRef.current) return
      processIdRef.current = result.process.id
      setSelected(result.process)
      setDetailTab('general')
      setTimelineFilter('all')
      setTimelineQuery('')
      setShowProgrammingForm(openScheduler)
      const eligibleReopenStatuses = statuses.filter((status) => !isConcludedStatus(status.name))
      const selectedReopenStatus = eligibleReopenStatuses.find((status) => status.id === requestedReopenStatusId) ?? eligibleReopenStatuses[0]
      setShowReopenForm(openReopen && isConcludedStatus(statuses.find((status) => status.id === result.process.statusId)?.name ?? ''))
      setReopenStatusId(selectedReopenStatus ? String(selectedReopenStatus.id) : '')
      setShowConclusionForm(openConclusion && !isConcludedStatus(statuses.find((status) => status.id === result.process.statusId)?.name ?? ''))
      setConclusionResult('')
      setConclusionSummary('')
      const initialDraft = toDraft(result.process)
      savedDraftRef.current = JSON.stringify(initialDraft)
      setDraft(initialDraft)
      setAutoSaveState('saved')
      setAutoSaveError('')
      setPaymentDraft({ description: '', amount: '', dueDate: '', isPaid: false })
      setPaymentFile(null)
      const url = new URL(window.location.href)
      url.searchParams.set('processId', String(result.process.id))
      window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`)
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'Não foi possível abrir o processo.' })
    }
  }, [statuses])

  useEffect(() => {
    const queryProcessId = initialProcessId || new URLSearchParams(window.location.search).get('processId')
    if (!queryProcessId) return
    const numericId = Number(queryProcessId)
    if (Number.isInteger(numericId) && numericId > 0 && processIdRef.current !== numericId) {
      void openDetail({ id: numericId })
      onProcessOpened?.()
    }
  }, [initialProcessId, onProcessOpened, openDetail])

  function startCreate(statusId = statuses.find((status) => !isConcludedStatus(status.name))?.id ?? statuses[0]?.id ?? 0) {
    editTokenRef.current += 1
    processIdRef.current = null
    setSelected(null)
    setDetailTab('general')
    setShowProgrammingForm(false)
    setShowConclusionForm(false)
    setShowReopenForm(false)
    setReopenStatusId('')
    const initialStatusId = isConcludedStatus(statuses.find((status) => status.id === statusId)?.name ?? '')
      ? statuses.find((status) => !isConcludedStatus(status.name))?.id ?? statusId
      : statusId
    const initialDraft = blankDraft(initialStatusId)
    savedDraftRef.current = JSON.stringify(initialDraft)
    setDraft(initialDraft)
    setNewProcess(true)
    setAutoSaveState('idle')
    setAutoSaveError('')
    setNotice(null)
  }

  async function closeEditor() {
    editTokenRef.current += 1
    if (autoSaveTimerRef.current !== null) {
      window.clearTimeout(autoSaveTimerRef.current)
      autoSaveTimerRef.current = null
    }
    if (draft && draft.title.trim() && JSON.stringify(draft) !== savedDraftRef.current) {
      try {
        await queueProcessSave(draft)
      } catch {
        // ignore
      }
    }
    setNewProcess(false)
    setSelected(null)
    setShowProgrammingForm(false)
    setShowConclusionForm(false)
    setShowReopenForm(false)
    setReopenStatusId('')
    setConclusionResult('')
    setConclusionSummary('')
    processIdRef.current = null
    setDraft(null)
    setReplyingTo(null)
    setEditingComment(null)
    setAutoSaveState('idle')
    setAutoSaveError('')
    const url = new URL(window.location.href)
    url.searchParams.delete('processId')
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`)
  }

  const queueProcessSave = useCallback((snapshot: ProcessDraft): Promise<boolean> => {
    pendingProcessSaveRef.current = { draft: snapshot, token: editTokenRef.current }
    if (autoSavePromiseRef.current) return autoSavePromiseRef.current

    const saveTask = (async () => {
      while (pendingProcessSaveRef.current) {
        const job = pendingProcessSaveRef.current
        pendingProcessSaveRef.current = null
        if (job.token !== editTokenRef.current) continue

        if (job.draft.children.some((child) =>
          (child.id !== undefined || child.processNumber.trim() || child.description.trim()) &&
          (!child.processNumber.trim() || !child.description.trim()))) {
          setAutoSaveState('error')
          setAutoSaveError('Preencha o número e a descrição de cada processo filho para salvar.')
          return false
        }
        if (job.draft.items.some((item) => item.id !== undefined && !item.title.trim())) {
          setAutoSaveState('error')
          setAutoSaveError('Preencha a descrição dos itens existentes antes de salvar.')
          return false
        }
        const caseValue = job.draft.caseValue.trim() ? parseCurrencyToNumber(job.draft.caseValue) : null
        if (caseValue !== null && !Number.isFinite(caseValue)) {
          setAutoSaveState('error')
          setAutoSaveError('Informe um valor válido para a causa.')
          return false
        }
        if (job.draft.startDate && job.draft.endDate && job.draft.endDate < job.draft.startDate) {
          setAutoSaveState('error')
          setAutoSaveError('A data de finalização deve ser igual ou posterior à data de início.')
          return false
        }

        const body = {
          ...job.draft,
          title: job.draft.title.trim(),
          processNumber: formatCnjProcessNumber(job.draft.processNumber).trim(),
          enterpriseKey: job.draft.enterpriseKey || null,
          startDate: job.draft.startDate || null,
          endDate: job.draft.endDate || null,
          caseValue,
          distributionDate: job.draft.distributionDate || null,
          children: job.draft.children
            .filter((child) => child.processNumber.trim() && child.description.trim())
            .map((child) => ({ ...child, processNumber: child.processNumber.trim() })),
          items: job.draft.items.filter((item) => item.title.trim()),
        }
        setAutoSaveState('saving')
        setAutoSaveError('')
        try {
          let processId = processIdRef.current
          if (processId === null) {
            const created = await apiRequest<{ id: number }>('/api/legal-processes', { method: 'POST', body: JSON.stringify(body) })
            processId = created.id
            processIdRef.current = processId
            if (job.token === editTokenRef.current) setNewProcess(false)
          } else {
            await apiRequest(`/api/legal-processes/${processId}`, { method: 'PUT', body: JSON.stringify(body) })
          }
          await load()
          const detail = await apiRequest<{ process: ProcessDetail }>(`/api/legal-processes/${processId}`)
          const syncedDraft = toDraft(detail.process)
          savedDraftRef.current = JSON.stringify(syncedDraft)
          if (job.token === editTokenRef.current) {
            setSelected(detail.process)
            setDraft((current) => {
              if (!current) return syncedDraft
              const emptyTrailingItems = current.items.filter((it) => !it.id && !it.title.trim())
              if (JSON.stringify({ ...current, items: current.items.filter((it) => it.title.trim()) }) === JSON.stringify({ ...job.draft, items: job.draft.items.filter((it) => it.title.trim()) })) {
                return { ...syncedDraft, items: [...syncedDraft.items, ...emptyTrailingItems] }
              }
              return current
            })
            setAutoSaveState('saved')
          }
        } catch (error) {
          if (job.token === editTokenRef.current) {
            setAutoSaveState('error')
            setAutoSaveError(error instanceof Error ? error.message : 'Não foi possível salvar as alterações do processo.')
          }
          return false
        }
      }
      return true
    })()
    autoSavePromiseRef.current = saveTask
    void saveTask.finally(() => {
      if (autoSavePromiseRef.current === saveTask) autoSavePromiseRef.current = null
      if (pendingProcessSaveRef.current && pendingProcessSaveRef.current.token === editTokenRef.current) {
        void queueProcessSaveRef.current(pendingProcessSaveRef.current.draft)
      }
    })
    return saveTask
  }, [load])

  useEffect(() => {
    queueProcessSaveRef.current = queueProcessSave
  }, [queueProcessSave])

  function updateCommentText(value: string, cursor: number) {
    setComment(value)
    setMentionCursor(cursor)
    setMentions((current) => current.filter((id) => {
      const person = people.find((entry) => Number(entry.id) === id)
      return person && value.includes(`@${assigneeName(person)}`)
    }))
    const atIndex = value.lastIndexOf('@', cursor - 1)
    if (atIndex >= 0 && !/\s/.test(value.slice(atIndex + 1, cursor))) {
      setMentionStart(atIndex)
      setMentionQuery(value.slice(atIndex + 1, cursor).toLocaleLowerCase('pt-BR'))
    } else {
      setMentionStart(null)
      setMentionQuery(null)
    }
  }

  function insertMention(person: Assignee) {
    if (mentionStart === null || mentionCursor === null) return
    const token = `@${assigneeName(person)} `
    setComment(`${comment.slice(0, mentionStart)}${token}${comment.slice(mentionCursor)}`)
    setMentions((current) => [...new Set([...current, Number(person.id)])])
    setMentionStart(null)
    setMentionQuery(null)
    setMentionCursor(null)
  }

  async function refreshSelected(id: number) {
    const result = await apiRequest<{ process: ProcessDetail }>(`/api/legal-processes/${id}`)
    setSelected(result.process)
    const currentDraft = draftRef.current
    if (currentDraft && JSON.stringify(currentDraft) === savedDraftRef.current) {
      const refreshedDraft = toDraft(result.process)
      savedDraftRef.current = JSON.stringify(refreshedDraft)
      setDraft(refreshedDraft)
    }
  }

  async function postComment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!selected || !comment.trim()) return
    setBusyComment(true)
    try {
      await apiRequest(`/api/legal-processes/${selected.id}/comments`, {
        method: 'POST',
        body: JSON.stringify({
          body: comment,
          mentionIds: mentions.filter((id) => {
            const person = people.find((entry) => Number(entry.id) === id)
            return person && comment.includes(`@${assigneeName(person)}`)
          }),
          parentCommentId: replyingTo,
        }),
      })
      setComment('')
      setMentions([])
      setReplyingTo(null)
      setMentionQuery(null)
      await refreshSelected(selected.id)
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'Não foi possível adicionar o comentário.' })
    } finally { setBusyComment(false) }
  }

  async function saveComment(commentId: number, body: string) {
    if (!selected) return
    setBusyComment(true)
    try {
      await apiRequest(`/api/legal-processes/${selected.id}/comments/${commentId}`, {
        method: 'PATCH',
        body: JSON.stringify({ body }),
      })
      setEditingComment(null)
      await refreshSelected(selected.id)
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'Não foi possível editar o comentário.' })
    } finally { setBusyComment(false) }
  }

  async function deleteComment(commentId: number) {
    if (!selected || !window.confirm('Excluir este comentário e suas respostas?')) return
    try {
      await apiRequest(`/api/legal-processes/${selected.id}/comments/${commentId}`, { method: 'DELETE' })
      await refreshSelected(selected.id)
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'Não foi possível excluir o comentário.' })
    }
  }

  const changeStatus = useCallback(async (process: LegalProcess, statusId: number) => {
    const targetStatus = statuses.find((status) => status.id === statusId)
    if (targetStatus && isConcludedStatus(targetStatus.name) && !isConcludedStatus(process.status_name)) {
      void openDetail(process, false, true)
      return
    }
    if (targetStatus && !isConcludedStatus(targetStatus.name) && isConcludedStatus(process.status_name)) {
      void openDetail(process, false, false, true, statusId)
      return
    }
    const original = process.status_id
    setProcesses((items) => items.map((item) => item.id === process.id
      ? { ...item, status_id: statusId, status_name: statuses.find((status) => status.id === statusId)?.name ?? item.status_name }
      : item))
    try {
      await apiRequest(`/api/legal-processes/${process.id}/status`, { method: 'PATCH', body: JSON.stringify({ statusId }) })
      await load()
    } catch (error) {
      setProcesses((items) => items.map((item) => item.id === process.id ? { ...item, status_id: original } : item))
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'Não foi possível mover o processo.' })
    }
  }, [statuses, openDetail, load])

  // C2: Ação rápida para alterar responsável direto na lista
  async function quickChangeAssignee(process: LegalProcess, newUserId: string) {
    const assigneeIds = newUserId ? [Number(newUserId)] : []
    try {
      await apiRequest(`/api/legal-processes/${process.id}/assignees`, {
        method: 'PATCH',
        body: JSON.stringify({ assigneeIds }),
      })
      await load()
      setNotice({ kind: 'success', text: 'Responsável atualizado.' })
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'Não foi possível atualizar o responsável.' })
    }
  }

  async function completeSelectedProcess(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!selected || !conclusionResult || savingConclusion) return
    setSavingConclusion(true)
    setNotice(null)
    try {
      if (draft && JSON.stringify(draft) !== savedDraftRef.current) {
        const saved = await queueProcessSave(draft)
        if (!saved) throw new Error('Salve as alterações pendentes antes de concluir o processo.')
      }
      await apiRequest(`/api/legal-processes/${selected.id}/complete`, {
        method: 'PATCH',
        body: JSON.stringify({ result: conclusionResult, summary: conclusionSummary }),
      })
      await load()
      await openDetail({ id: selected.id })
      setNotice({ kind: 'success', text: 'Processo concluído e resultado registrado.' })
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'Não foi possível concluir o processo.' })
    } finally { setSavingConclusion(false) }
  }

  async function reopenSelectedProcess(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!selected || !reopenStatusId || savingConclusion) return
    setSavingConclusion(true)
    setNotice(null)
    try {
      if (draft && JSON.stringify(draft) !== savedDraftRef.current) {
        const saved = await queueProcessSave(draft)
        if (!saved) throw new Error('Salve as alterações pendentes antes de reabrir o processo.')
      }
      await apiRequest(`/api/legal-processes/${selected.id}/reopen`, {
        method: 'PATCH',
        body: JSON.stringify({ statusId: Number(reopenStatusId) }),
      })
      await load()
      await openDetail({ id: selected.id })
      setNotice({ kind: 'success', text: 'Processo reaberto. Os dados da conclusão anterior foram mantidos no histórico.' })
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'Não foi possível reabrir o processo.' })
    } finally { setSavingConclusion(false) }
  }

  // F1: Arquivar e Desarquivar processo
  async function archiveSelectedProcess() {
    if (!selected) return
    const reason = window.prompt('Motivo do arquivamento (opcional):', '')
    if (reason === null) return
    try {
      await apiRequest(`/api/legal-processes/${selected.id}/archive`, {
        method: 'PATCH',
        body: JSON.stringify({ reason: reason.trim() }),
      })
      await closeEditor()
      await load()
      setNotice({ kind: 'success', text: 'Processo arquivado com sucesso. Você pode consultá-lo no filtro de Arquivados.' })
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'Não foi possível arquivar o processo.' })
    }
  }

  async function unarchiveSelectedProcess() {
    if (!selected) return
    try {
      await apiRequest(`/api/legal-processes/${selected.id}/unarchive`, { method: 'PATCH' })
      await refreshSelected(selected.id)
      await load()
      setNotice({ kind: 'success', text: 'Processo restaurado para os processos ativos.' })
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'Não foi possível desarquivar o processo.' })
    }
  }

  async function saveProcessTags(tagIds: number[]) {
    if (!selected) return
    try {
      const result = await apiRequest<{ tags: LegalTag[] }>(`/api/legal-processes/${selected.id}/tags`, {
        method: 'PUT',
        body: JSON.stringify({ tagIds }),
      })
      setSelected((current) => (current ? { ...current, tags: result.tags } : current))
      setProcesses((current) => current.map((p) => (p.id === selected.id ? { ...p, tags: result.tags } : p)))
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'Não foi possível atualizar as tags do processo.' })
    }
  }

  async function toggleProcessTag(tagId: number, checked: boolean) {
    if (!selected) return
    const currentTagIds = selected.tags.map((tag) => tag.id)
    await saveProcessTags(checked ? [...new Set([...currentTagIds, tagId])] : currentTagIds.filter((id) => id !== tagId))
  }

  async function createLegalTag(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!legalTagName.trim() || creatingLegalTag) return
    setCreatingLegalTag(true)
    try {
      const result = await apiRequest<{ tag: LegalTag }>('/api/legal-processes/tags', {
        method: 'POST',
        body: JSON.stringify({ name: legalTagName, color: legalTagColor }),
      })
      setLegalTags((current) => [...current, result.tag].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR')))
      setLegalTagName('')
      setNotice({ kind: 'success', text: 'Tag jurídica criada com sucesso.' })
      if (selected) await saveProcessTags([...selected.tags.map((tag) => tag.id), result.tag.id])
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'Não foi possível criar a tag jurídica.' })
    } finally { setCreatingLegalTag(false) }
  }

  async function createStatus(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setNotice(null)
    try {
      await apiRequest('/api/legal-processes/statuses', {
        method: 'POST',
        body: JSON.stringify({ name: statusName, color: statusColor }),
      })
      setStatusName('')
      setShowStatusForm(false)
      await load()
      setNotice({ kind: 'success', text: 'Etapa criada com sucesso.' })
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'Não foi possível criar a etapa.' })
    }
  }

  // A3: Editar nome E cor da fase existente
  async function saveStatus(status: LegalStatus, name: string, color: string): Promise<boolean> {
    setSavingStatusId(status.id)
    try {
      const result = await apiRequest<{ status: LegalStatus }>(`/api/legal-processes/statuses/${status.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ name: name.trim(), color }),
      })
      setStatuses((current) => current.map((item) => (item.id === status.id ? result.status : item)))
      setProcesses((current) => current.map((p) => (p.status_id === status.id ? { ...p, status_name: result.status.name, status_color: result.status.color } : p)))
      setNotice({ kind: 'success', text: 'Fase atualizada com sucesso.' })
      return true
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'Não foi possível atualizar a fase.' })
      return false
    } finally { setSavingStatusId(null) }
  }

  async function reorderStatuses(orderedIds: number[]) {
    if (savingStatusOrder) return
    setSavingStatusOrder(true)
    const previous = statuses
    const reordered = orderedIds.map((id, idx) => {
      const item = statuses.find((s) => s.id === id)!
      return { ...item, position: idx }
    })
    setStatuses(reordered)
    try {
      const result = await apiRequest<{ statuses: LegalStatus[] }>('/api/legal-processes/statuses/order', {
        method: 'PUT',
        body: JSON.stringify({ statusIds: orderedIds }),
      })
      setStatuses(result.statuses)
    } catch (error) {
      setStatuses(previous)
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'Não foi possível reordenar as fases.' })
    } finally { setSavingStatusOrder(false) }
  }

  async function moveStatus(statusId: number, direction: -1 | 1) {
    const idx = statuses.findIndex((s) => s.id === statusId)
    const targetIdx = idx + direction
    if (idx < 0 || targetIdx < 0 || targetIdx >= statuses.length) return
    const nextIds = statuses.map((s) => s.id)
    ;[nextIds[idx], nextIds[targetIdx]] = [nextIds[targetIdx], nextIds[idx]]
    await reorderStatuses(nextIds)
  }

  // F3: Excluir fase com migração segura
  async function deleteStatus(status: LegalStatus, targetStatusId?: number): Promise<boolean> {
    if (!targetStatusId && !window.confirm(`Excluir a fase “${status.name}”?`)) return false
    try {
      const queryStr = targetStatusId ? `?targetStatusId=${encodeURIComponent(String(targetStatusId))}` : ''
      await apiRequest(`/api/legal-processes/statuses/${status.id}${queryStr}`, { method: 'DELETE' })
      await load()
      setNotice({ kind: 'success', text: targetStatusId ? 'Processos migrados e fase excluída com sucesso.' : 'Fase excluída com sucesso.' })
      return true
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'Não foi possível excluir a fase.' })
      return false
    }
  }

  async function deleteProcess() {
    if (!selected || !window.confirm('Excluir DEFINITIVAMENTE este processo e todos os pagamentos, comprovantes e programações vinculados?')) return
    try {
      await apiRequest(`/api/legal-processes/${selected.id}`, { method: 'DELETE' })
      await closeEditor()
      await load()
      setNotice({ kind: 'success', text: 'Processo excluído definitivamente.' })
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'Não foi possível excluir o processo.' })
    }
  }

  async function addPayment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!selected || !paymentDraft.description.trim() || !paymentDraft.amount.trim()) return
    const amountNumber = parseCurrencyToNumber(paymentDraft.amount)
    if (amountNumber === null || amountNumber <= 0) {
      setNotice({ kind: 'error', text: 'Informe um valor válido maior que zero para o pagamento.' })
      return
    }
    setSavingPayment(true)
    try {
      const created = await apiRequest<{ id: number }>(`/api/legal-processes/${selected.id}/payments`, {
        method: 'POST',
        body: JSON.stringify({
          ...paymentDraft,
          amount: amountNumber,
          dueDate: paymentDraft.dueDate || null,
        }),
      })
      if (paymentFile) {
        await apiRequest(`/api/legal-processes/${selected.id}/payments/${created.id}/attachments`, {
          method: 'POST',
          body: JSON.stringify({
            fileName: paymentFile.name,
            contentType: paymentFile.type || 'application/octet-stream',
            contentBase64: await fileBase64(paymentFile),
          }),
        })
      }
      setPaymentDraft({ description: '', amount: '', dueDate: '', isPaid: false })
      setPaymentFile(null)
      await openDetail({ id: selected.id })
      await load()
      setNotice({ kind: 'success', text: 'Pagamento adicionado com sucesso.' })
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'Não foi possível adicionar o pagamento.' })
    } finally { setSavingPayment(false) }
  }

  async function updatePayment(payment: LegalPayment, patch: Partial<LegalPayment>) {
    if (!selected) return
    setBusyPayment(payment.id)
    const next = { ...payment, ...patch }
    try {
      await apiRequest(`/api/legal-processes/${selected.id}/payments/${payment.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          description: next.description,
          amount: parseCurrencyToNumber(next.amount) ?? 0,
          dueDate: next.dueDate,
          isPaid: next.isPaid,
        }),
      })
      await openDetail({ id: selected.id })
      await load()
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'Não foi possível atualizar o pagamento.' })
    } finally { setBusyPayment(null) }
  }

  async function deletePayment(payment: LegalPayment) {
    if (!selected || !window.confirm(`Excluir o pagamento “${payment.description}” e seus comprovantes?`)) return
    try {
      await apiRequest(`/api/legal-processes/${selected.id}/payments/${payment.id}`, { method: 'DELETE' })
      await openDetail({ id: selected.id })
      await load()
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'Não foi possível excluir o pagamento.' })
    }
  }

  async function downloadProof(payment: LegalPayment, attachment: PaymentAttachment) {
    if (!selected) return
    try {
      const response = await fetch(`/api/legal-processes/${selected.id}/payments/${payment.id}/attachments/${attachment.id}`, { credentials: 'include' })
      if (!response.ok) throw new Error('Não foi possível baixar o comprovante.')
      const url = URL.createObjectURL(await response.blob())
      const link = document.createElement('a')
      link.href = url
      link.download = attachment.fileName
      link.click()
      URL.revokeObjectURL(url)
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'Falha ao baixar o comprovante.' })
    }
  }

  const assigneeOptions = useMemo(
    () => people.map((person) => ({ value: String(person.id), label: assigneeName(person) })),
    [people],
  )

  // Tecla Escape para fechar modais
  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape') return
      if (activePersonalActivityId !== null || document.querySelector('.personal-sheet-backdrop')) return
      if (csvModalOpen) { setCsvModalOpen(false); return }
      if (filtersModalOpen) { setFiltersModalOpen(false); return }
      if (statusManagerOpen) { setStatusManagerOpen(false); return }
      if (showStatusForm) { setShowStatusForm(false); return }
      if (faceMenu) { setFaceMenu(false); return }
      if (mentionQuery !== null) { setMentionQuery(null); setMentionStart(null); return }
      if (editingComment) { setEditingComment(null); return }
      if (showConclusionForm) { setShowConclusionForm(false); return }
      if (showReopenForm) { setShowReopenForm(false); return }
      if (showProgrammingForm) { setShowProgrammingForm(false); return }
      if (detailPageOpen) { void closeEditor() }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  })

  const activeFiltersCount = [
    query,
    processNumberFilter,
    statusFilter,
    enterpriseFilter,
    ...tagFilter,
    assigneeFilter,
    claimantFilter,
    valueFilter !== 'all' ? valueFilter : '',
    archiveFilter !== 'active' ? archiveFilter : '',
  ].filter(Boolean).length

  function clearAllFilters() {
    setQuery('')
    setProcessNumberFilter('')
    setStatusFilter('')
    setEnterpriseFilter('')
    setTagFilter([])
    setAssigneeFilter('')
    setClaimantFilter('')
    setValueFilter('all')
    setArchiveFilter('active')
  }

  // D1: Drill-down vindo do Dashboard
  function handleDashboardDrilldown(filter: { statusId?: string; enterpriseKey?: string; claimant?: string; assigneeId?: string }) {
    clearAllFilters()
    if (filter.statusId) setStatusFilter(filter.statusId)
    if (filter.enterpriseKey) setEnterpriseFilter(filter.enterpriseKey)
    if (filter.claimant) setClaimantFilter(filter.claimant)
    if (filter.assigneeId) setAssigneeFilter(filter.assigneeId)
    handleTabChange('board')
  }

  const [mobileSelectedLegalStatusId, setMobileSelectedLegalStatusId] = useState<number | null>(null)

  const visibleLegalStatuses = useMemo(() => {
    return statuses.filter((status) => {
      if (activeFiltersCount === 0) return true
      return filtered.some((process) => process.status_id === status.id)
    })
  }, [statuses, activeFiltersCount, filtered])

  useEffect(() => {
    if (visibleLegalStatuses.length === 0) return
    if (!mobileSelectedLegalStatusId || !visibleLegalStatuses.some((s) => s.id === mobileSelectedLegalStatusId)) {
      const firstWithItems = visibleLegalStatuses.find((s) => filtered.some((p) => p.status_id === s.id))
      setMobileSelectedLegalStatusId(firstWithItems?.id ?? visibleLegalStatuses[0].id)
    }
  }, [visibleLegalStatuses, filtered, mobileSelectedLegalStatusId])

  const detailCaseValue = draft?.caseValue ? parseCurrencyToNumber(draft.caseValue) : null
  const detailPaidTotal = selected ? Number(selected.paidTotal || 0) : 0
  const detailPendingTotal = selected ? Number(selected.pendingPaymentTotal || 0) : 0
  const detailBalance = detailCaseValue !== null ? detailCaseValue - detailPaidTotal : null
  const checklistItems = draft?.items ?? []
  const completedChecklistCount = checklistItems.filter((item) => item.isDone).length
  const checklistPercent = checklistItems.length ? Math.round((completedChecklistCount / checklistItems.length) * 100) : 0

  // C3: Itens filtrados do histórico / linha do tempo do processo
  const timelineSearch = timelineQuery.trim().toLocaleLowerCase('pt-BR')
  const filteredComments = useMemo(() => {
    if (!selected) return []
    const roots = selected.comments.filter((entry) => !entry.parentCommentId)
    if (!timelineSearch) return roots
    return roots.filter((entry) => {
      const replies = selected.comments.filter((r) => r.parentCommentId === entry.id)
      const text = [entry.authorName, entry.body, ...replies.map((r) => `${r.authorName} ${r.body}`)].join(' ').toLocaleLowerCase('pt-BR')
      return text.includes(timelineSearch)
    })
  }, [selected, timelineSearch])

  const filteredTimelineMovements = useMemo(() => {
    if (!selected) return []
    return selected.children.filter((c) => {
      if (!timelineSearch) return true
      return `${c.processNumber} ${c.description}`.toLocaleLowerCase('pt-BR').includes(timelineSearch)
    })
  }, [selected, timelineSearch])

  const filteredTimelinePayments = useMemo(() => {
    if (!selected) return []
    return selected.payments.filter((p) => {
      if (!timelineSearch) return true
      return `${p.description} ${p.amount}`.toLocaleLowerCase('pt-BR').includes(timelineSearch)
    })
  }, [selected, timelineSearch])

  const filteredTimelineAttachments = useMemo(() => {
    if (!selected) return []
    const all: { payment: LegalPayment; attachment: PaymentAttachment }[] = []
    for (const pay of selected.payments) {
      for (const att of pay.attachments) {
        if (!timelineSearch || `${att.fileName} ${pay.description}`.toLocaleLowerCase('pt-BR').includes(timelineSearch)) {
          all.push({ payment: pay, attachment: att })
        }
      }
    }
    return all
  }, [selected, timelineSearch])

  const handleCardOpen = useCallback((process: LegalProcess, openScheduler = false) => {
    void openDetail(process, openScheduler)
  }, [openDetail])

  const handleCardDragStart = useCallback((id: number) => setDragged(id), [])
  const handleCardDragEnd = useCallback(() => setDragged(null), [])

  return (
    <section className={`legal-page${!detailPageOpen && activeTab === 'board' ? ' legal-board-page' : ''}`}>
      {/* Cabeçalho superior (oculto na página de detalhe, que possui seu próprio Hero Header) */}
      {!detailPageOpen && (
      <header className="legal-heading">
        <div className="legal-heading-text">
          <span className="eyebrow">GESTÃO JURÍDICA</span>
          <h1>
            {detailPageOpen
              ? (newProcess ? 'Novo processo' : selected?.title ?? 'Processo jurídico')
              : activeTab === 'dashboard' ? 'Dashboard Jurídico' : 'Processos Jurídicos'}
          </h1>
          <p>
            {detailPageOpen
              ? 'Consulte dados, checklist, incidentes, financeiro e histórico do processo.'
              : activeTab === 'dashboard'
                ? 'Indicadores analíticos de causas, exposição financeira, gargalos e tramitação.'
                : 'Acompanhe processos, responsáveis, prazos, comprovantes e pagamentos em tempo real.'}
          </p>
        </div>

        <div className="legal-heading-actions">
          {detailPageOpen ? (
            <>
              {autoSaveState !== 'idle' && (
                <span className={`legal-autosave-pill is-${autoSaveState}`} role="status" aria-live="polite" title={autoSaveError || undefined}>
                  {(autoSaveState === 'pending' || autoSaveState === 'saving') && 'Salvando alterações...'}
                  {autoSaveState === 'saved' && '✓ Salvo automaticamente'}
                  {autoSaveState === 'error' && (autoSaveError || 'Erro ao salvar')}
                </span>
              )}
              <button type="button" className="secondary-button" onClick={() => void closeEditor()}>
                <ArrowLeft size={15} /> Voltar ao painel
              </button>
            </>
          ) : (
            <>
              <div className="legal-main-tabs" role="tablist" aria-label="Visualizações principais">
                <button type="button" role="tab" aria-selected={activeTab === 'board'} className={`legal-main-tab ${activeTab === 'board' ? 'is-active' : ''}`} onClick={() => handleTabChange('board')}>
                  <Columns3 size={15} /> Quadro
                </button>
                <button type="button" role="tab" aria-selected={activeTab === 'list'} className={`legal-main-tab ${activeTab === 'list' ? 'is-active' : ''}`} onClick={() => handleTabChange('list')}>
                  <List size={15} /> Lista
                </button>
                <button type="button" role="tab" aria-selected={activeTab === 'dashboard'} className={`legal-main-tab ${activeTab === 'dashboard' ? 'is-active' : ''}`} onClick={() => handleTabChange('dashboard')}>
                  <BarChart3 size={15} /> Dashboard
                </button>
              </div>

              {currentUser.role === 'admin' && (
                <button type="button" className="secondary-button" onClick={() => setCsvModalOpen(true)}>
                  <UploadCloud size={15} /> Importar ClickUp
                </button>
              )}

              <button type="button" className="primary-button" onClick={() => startCreate()} disabled={!statuses.length}>
                <Plus size={16} /> Novo processo
              </button>
            </>
          )}
        </div>
      </header>
      )}

      {/* Avisos */}
      {notice && (
        <div className={`notice notice-${notice.kind}`} role={notice.kind === 'error' ? 'alert' : 'status'}>
          <span className="notice-symbol">{notice.kind === 'success' ? <Check size={16} /> : <CircleAlert size={16} />}</span>
          {notice.text}
          <button type="button" onClick={() => setNotice(null)} aria-label="Fechar aviso">×</button>
        </div>
      )}

      {/* E1: MODAL CSV LAZY */}
      {csvModalOpen && (
        <Suspense fallback={<ATechLoading compact message="Carregando importador CSV..." />}>
          <LegalCsvImportModal
            onClose={() => setCsvModalOpen(false)}
            onError={(msg) => setNotice({ kind: 'error', text: msg })}
            onImported={(result: CsvImportResult) => {
              void load()
              clearAllFilters()
              setCsvModalOpen(false)
              setActiveTab('board')
              setNotice({
                kind: 'success',
                text: `Importação concluída: ${result.importedCount} ${result.importedCount === 1 ? 'cartão criado' : 'cartões criados'}, ${result.skippedCount} ${result.skippedCount === 1 ? 'ignorado' : 'ignorados'} e ${result.statusesCreated} ${result.statusesCreated === 1 ? 'fase criada' : 'fases criadas'}.`,
              })
            }}
          />
        </Suspense>
      )}

      {/* A1: MODAL DE FILTROS AVANÇADOS (Web + Mobile) */}
      {filtersModalOpen && (
        <div
          className="legal-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="legal-filters-modal-title"
          onClick={(e) => { if (e.target === e.currentTarget) setFiltersModalOpen(false) }}
        >
          <div className="legal-modal legal-filters-modal">
            <header className="legal-modal-heading">
              <div className="legal-modal-title-wrap">
                <Filter size={18} className="legal-modal-icon" />
                <div>
                  <h2 id="legal-filters-modal-title">Filtros de Processos Jurídicos</h2>
                  <p>Combine filtros para refinar o quadro e a lista.</p>
                </div>
              </div>
              <button type="button" className="icon-button" aria-label="Fechar filtros" onClick={() => setFiltersModalOpen(false)}>
                <X size={18} />
              </button>
            </header>

            <div className="legal-filters-modal-body">
              <label className="legal-filter-item">
                <span>Número único do processo (CNJ)</span>
                <input
                  type="search"
                  placeholder="0000000-00.0000.0.00.0000"
                  value={processNumberFilter}
                  onChange={(event) => setProcessNumberFilter(event.target.value)}
                />
              </label>
              <label className="legal-filter-item">
                <span>Situação / Fase</span>
                <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
                  <option value="">Todas as situações</option>
                  {statuses.map((status) => <option key={status.id} value={status.id}>{status.name}</option>)}
                </select>
              </label>
              <label className="legal-filter-item">
                <span>Empreendimento</span>
                <select value={enterpriseFilter} onChange={(event) => setEnterpriseFilter(event.target.value)}>
                  <option value="">Todos os empreendimentos</option>
                  {enterprises.map((ent) => <option key={ent.enterprise_key} value={ent.enterprise_key}>{ent.enterprise_name}</option>)}
                </select>
              </label>
              <label className="legal-filter-item">
                <span>Responsável</span>
                <select value={assigneeFilter} onChange={(event) => setAssigneeFilter(event.target.value)}>
                  <option value="">Todos os responsáveis</option>
                  {people.map((person) => <option key={person.id} value={person.id}>{assigneeName(person)}</option>)}
                </select>
              </label>
              <label className="legal-filter-item">
                <span>Requerente</span>
                <select value={claimantFilter} onChange={(event) => setClaimantFilter(event.target.value)}>
                  <option value="">Todos os requerentes</option>
                  {claimantOptions.map((claimant) => <option key={claimant} value={claimant}>{claimant}</option>)}
                </select>
              </label>
              <label className="legal-filter-item">
                <span>Valor da causa</span>
                <select value={valueFilter} onChange={(event) => setValueFilter(event.target.value as typeof valueFilter)}>
                  <option value="all">Todos os valores</option>
                  <option value="with_value">Com valor informado</option>
                  <option value="without_value">Sem valor informado</option>
                </select>
              </label>
              <div className="legal-filter-item">
                <SearchableMultiSelect
                  label="Tags jurídicas"
                  options={legalTagFilterOptions}
                  value={tagFilter}
                  onChange={setTagFilter}
                />
              </div>
              {/* F1: Filtro de Arquivamento */}
              <label className="legal-filter-item">
                <span>Status de arquivamento</span>
                <select value={archiveFilter} onChange={(event) => setArchiveFilter(event.target.value as ArchiveFilter)}>
                  <option value="active">Somente ativos</option>
                  <option value="archived">Somente arquivados</option>
                  <option value="all">Ativos e arquivados</option>
                </select>
              </label>
            </div>

            <footer className="legal-status-organizer-footer">
              <button type="button" className="secondary-button" onClick={clearAllFilters}>
                <X size={14} /> Limpar tudo
              </button>
              <button type="button" className="primary-button" onClick={() => setFiltersModalOpen(false)}>
                Aplicar filtros ({filtered.length})
              </button>
            </footer>
          </div>
        </div>
      )}

      {/* A3 + A5 + F3: MODAL ORGANIZADOR DE FASES */}
      {statusManagerOpen && (
        <LegalStatusOrganizerModal
          statuses={statuses}
          processes={processes}
          isAdmin={currentUser.role === 'admin'}
          savingStatusId={savingStatusId}
          reorderingStatuses={savingStatusOrder}
          onClose={() => setStatusManagerOpen(false)}
          onOpenNewStage={() => setShowStatusForm(true)}
          onSaveStatus={saveStatus}
          onReorderStatuses={reorderStatuses}
          onMoveStatus={moveStatus}
          onDeleteStatus={deleteStatus}
        />
      )}

      {/* MODAL NOVA ETAPA */}
      {showStatusForm && (
        <div
          className="legal-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="legal-new-status-title"
          onClick={(event) => { if (event.target === event.currentTarget) setShowStatusForm(false) }}
        >
          <form className="legal-status-modal" onSubmit={(event) => void createStatus(event)}>
            <div className="legal-status-modal-header">
              <div>
                <h3 id="legal-new-status-title">Nova etapa do Kanban</h3>
                <p>Defina o nome e a cor de destaque da nova coluna de processos jurídicos.</p>
              </div>
              <button type="button" className="icon-button" aria-label="Fechar" onClick={() => setShowStatusForm(false)}>
                <X size={16} />
              </button>
            </div>

            <label className="legal-field">
              <span>Nome da etapa *</span>
              <input
                value={statusName}
                onChange={(event) => setStatusName(event.target.value)}
                placeholder="Ex: Aguardando Perícia, Em Acordo..."
                maxLength={80}
                required
                autoFocus
              />
            </label>

            <div className="legal-field">
              <span>Cor de identificação</span>
              <div className="legal-status-color-swatches">
                {STAGE_COLOR_PRESETS.map((hex) => (
                  <button
                    key={hex}
                    type="button"
                    className={`legal-status-swatch${statusColor.toLowerCase() === hex ? ' is-selected' : ''}`}
                    style={{ backgroundColor: hex }}
                    onClick={() => setStatusColor(hex)}
                    aria-label={`Selecionar cor ${hex}`}
                  />
                ))}
                <label className="legal-status-custom-color" title="Escolher cor personalizada">
                  <input type="color" value={statusColor} onChange={(event) => setStatusColor(event.target.value)} />
                  <span>Outra</span>
                </label>
              </div>
            </div>

            <div className="legal-status-preview" style={{ '--preview-color': statusColor } as CSSProperties}>
              <span className="legal-status-preview-title">
                <span className="legal-status-preview-dot" />
                {statusName.trim() || 'Pré-visualização da etapa'}
              </span>
              <span className="legal-status-preview-count">0</span>
            </div>

            <div className="legal-status-modal-footer">
              <button className="secondary-button" type="button" onClick={() => setShowStatusForm(false)}>Cancelar</button>
              <button className="primary-button" type="submit">Criar etapa</button>
            </div>
          </form>
        </div>
      )}

      {/* VISTA DE PROCESSOS (QUADRO OU LISTA) */}
      {!detailPageOpen && activeTab !== 'dashboard' && (
        <>
          {/* A1 + B2: Barra compacta única (Busca rápida + Filtros em Modal + Organizar Fases + Setas) */}
          <div className="legal-compact-toolbar">
            <div className="legal-compact-toolbar-left">
              <div className="search-box legal-compact-search">
                <Search size={15} />
                <input
                  type="search"
                  placeholder="Buscar por nome, CNJ, requerente ou responsável..."
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
              </div>
              <button
                type="button"
                className={`legal-filter-toggle ${activeFiltersCount > 0 ? 'has-active' : ''}`}
                onClick={() => setFiltersModalOpen(true)}
              >
                <Filter size={14} />
                <span>Filtros</span>
                {activeFiltersCount > 0 && <span className="legal-filter-badge">{activeFiltersCount}</span>}
              </button>
              {archiveFilter !== 'active' && (
                <span className="legal-archive-mode-chip">
                  <Archive size={12} /> {archiveFilter === 'archived' ? 'Arquivados' : 'Ativos + Arquivados'}
                </span>
              )}
              {activeFiltersCount > 0 && (
                <button type="button" className="filter-clear-button legal-quick-clear-btn" onClick={clearAllFilters} title="Limpar todos os filtros">
                  <X size={14} /> <span className="desktop-text">Limpar</span>
                </button>
              )}
            </div>

            <div className="legal-compact-toolbar-right">
              {activeTab === 'list' && (
                <button
                  type="button"
                  className="secondary-button"
                  disabled={!filtered.length}
                  onClick={() => exportProcessesToCsv(sortedProcesses)}
                  title="Exportar processos filtrados para CSV"
                >
                  <Download size={14} /> Exportar CSV
                </button>
              )}

              {activeTab === 'board' && (
                <>
                  <button type="button" className="secondary-button" onClick={() => setStatusManagerOpen(true)} title="Organizar fases do fluxo">
                    <SlidersHorizontal size={14} /> <span className="desktop-text">Fases ({statuses.length})</span>
                  </button>

                  <div className="legal-face-menu-wrap">
                    <button type="button" className="secondary-button" aria-expanded={faceMenu} onClick={() => setFaceMenu((v) => !v)}>
                      Campos do cartão
                    </button>
                    {faceMenu && (
                      <div className="legal-face-menu">
                        {faceFields.map((field) => (
                          <label key={field.id}>
                            <input type="checkbox" checked={face.includes(field.id)} onChange={() => toggleFaceField(field.id)} />
                            {field.label}
                          </label>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* B2: Setas integradas na barra, sem linha extra desperdiçada */}
                  <div className="kanban-board-nav-buttons desktop-only-nav">
                    <button type="button" aria-label="Rolar quadro para a esquerda" title="Fases anteriores" onClick={() => moveBoard(-1)}>
                      <ArrowLeft size={16} />
                    </button>
                    <button type="button" aria-label="Rolar quadro para a direita" title="Próximas fases" onClick={() => moveBoard(1)}>
                      <ArrowRight size={16} />
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>

          {loading ? (
            <ATechLoading message="Carregando processos jurídicos..." subtitle="Sincronizando processos e fases..." />
          ) : !processes.length && activeTab === 'list' ? (
            <div className="legal-empty">
              <FileText size={29} />
              <strong>{archiveFilter === 'archived' ? 'Nenhum processo arquivado' : 'Ainda não há processos jurídicos cadastrados'}</strong>
              <span>{archiveFilter === 'archived' ? 'Os processos que você arquivar aparecerão aqui.' : 'Crie o primeiro processo jurídico para começar o acompanhamento.'}</span>
              <div>
                {archiveFilter === 'archived' ? (
                  <button className="secondary-button" type="button" onClick={() => setArchiveFilter('active')}>Ver processos ativos</button>
                ) : (
                  <button className="primary-button" type="button" onClick={() => startCreate()}><Plus size={15} /> Novo processo</button>
                )}
              </div>
            </div>
          ) : activeTab === 'board' && activeFiltersCount > 0 && !filtered.length ? (
            <div className="legal-empty">
              <FileText size={29} />
              <strong>Nenhum processo encontrado</strong>
              <span>Nenhum processo corresponde aos filtros de busca aplicados.</span>
              <div>
                <button className="secondary-button" type="button" onClick={clearAllFilters}><X size={14} /> Limpar filtros</button>
              </div>
            </div>
          ) : activeTab === 'board' ? (
            <>
              {/* A4: Seletor de Fases Mobile (Pílulas touch-friendly no topo) */}
              <div className="mobile-stage-selector legal-mobile-stage-selector" role="tablist" aria-label="Fases do processo jurídico">
                {visibleLegalStatuses.map((status) => {
                  const statusItemsCount = filtered.filter((process) => process.status_id === status.id).length
                  const isActive = mobileSelectedLegalStatusId === status.id
                  return (
                    <button
                      key={status.id}
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      className={`mobile-stage-pill ${isActive ? 'is-active' : ''}`}
                      onClick={() => setMobileSelectedLegalStatusId(status.id)}
                    >
                      <span className="mobile-stage-dot" style={{ backgroundColor: status.color || '#2877b8' }} />
                      <span className="mobile-stage-label">{status.name}</span>
                      <span className="mobile-stage-badge">{statusItemsCount}</span>
                    </button>
                  )
                })}
              </div>

              {/* A2: Kanban Desktop com altura fixa e rolagem interna por coluna */}
              <div
                className="legal-board"
                ref={boardRef}
                onPointerDown={startBoardDrag}
                onPointerMove={moveBoardDrag}
                onPointerUp={endBoardDrag}
                onPointerCancel={endBoardDrag}
                onClickCapture={(event) => {
                  if (suppressBoardClickRef.current) {
                    event.preventDefault()
                    event.stopPropagation()
                    suppressBoardClickRef.current = false
                  }
                }}
              >
                {visibleLegalStatuses.map((status) => {
                  const items = filtered.filter((process) => process.status_id === status.id)
                  const visibleCount = visibleProcessCounts[String(status.id)] ?? kanbanPageSize
                  const itemsToShow = items.slice(0, visibleCount)
                  const columnTotalValue = items.reduce((sum, p) => sum + (p.case_value ? Number(p.case_value) : 0), 0)
                  const isMobileActive = mobileSelectedLegalStatusId === status.id

                  return (
                    <section
                      className={`legal-column ${isMobileActive ? 'is-mobile-active' : ''}`}
                      key={status.id}
                      onDragOver={(event) => event.preventDefault()}
                      onDrop={(event) => {
                        event.preventDefault()
                        const item = processes.find((process) => process.id === dragged)
                        if (item && item.status_id !== status.id) void changeStatus(item, status.id)
                        setDragged(null)
                      }}
                    >
                      <header style={{ borderTopColor: status.color }}>
                        <div className="legal-column-header-main">
                          <i style={{ background: status.color }} />
                          <strong>{status.name}</strong>
                          <span>{items.length}</span>
                        </div>
                        {columnTotalValue > 0 && (
                          <div className="legal-column-total-val" title={`Soma do valor das causas nesta fase: ${currency.format(columnTotalValue)}`}>
                            {currency.format(columnTotalValue)}
                          </div>
                        )}
                      </header>

                      <div className="legal-column-body">
                        {itemsToShow.map((process) => (
                          <LegalKanbanCard
                            key={process.id}
                            process={process}
                            face={face}
                            today={today}
                            inSevenDays={inSevenDays}
                            copiedKey={copiedKey}
                            statuses={statuses}
                            onDragStart={handleCardDragStart}
                            onDragEnd={handleCardDragEnd}
                            onOpenDetail={handleCardOpen}
                            onCopy={copyToClipboard}
                            onChangeStatus={changeStatus}
                          />
                        ))}
                        {itemsToShow.length < items.length && (
                          <button type="button" className="kanban-load-more" onClick={() => loadMoreProcesses(String(status.id), visibleCount)}>
                            Carregar mais ({Math.min(kanbanPageSize, items.length - visibleCount)})
                          </button>
                        )}
                        <button type="button" className="legal-add-card" onClick={() => startCreate(status.id)}>
                          <Plus size={14} /> Adicionar processo
                        </button>
                      </div>
                    </section>
                  )
                })}
                {activeFiltersCount === 0 && (
                  <section className="legal-new-column">
                    <button type="button" onClick={() => setShowStatusForm(true)}>
                      <Plus size={15} /> Nova etapa
                    </button>
                  </section>
                )}
              </div>
            </>
          ) : (
            /* C2: VISUALIZAÇÃO EM LISTA COM AÇÕES RÁPIDAS INLINE (Situação + Responsável) */
            <>
              <div className="legal-list-wrap">
                <table className="legal-list">
                  <thead>
                    <tr>
                      <th onClick={() => toggleSort('title')} className="is-sortable">
                        <span className="th-content">
                          PROCESSO {listSortField === 'title' ? (listSortDirection === 'asc' ? <ArrowUp size={12} /> : <ArrowDown size={12} />) : <ArrowUpDown size={11} className="th-sort-hint" />}
                        </span>
                      </th>
                      <th onClick={() => toggleSort('processNumber')} className="is-sortable">
                        <span className="th-content">
                          Nº ÚNICO {listSortField === 'processNumber' ? (listSortDirection === 'asc' ? <ArrowUp size={12} /> : <ArrowDown size={12} />) : <ArrowUpDown size={11} className="th-sort-hint" />}
                        </span>
                      </th>
                      <th onClick={() => toggleSort('enterprise')} className="is-sortable">
                        <span className="th-content">
                          EMPREENDIMENTO {listSortField === 'enterprise' ? (listSortDirection === 'asc' ? <ArrowUp size={12} /> : <ArrowDown size={12} />) : <ArrowUpDown size={11} className="th-sort-hint" />}
                        </span>
                      </th>
                      <th onClick={() => toggleSort('status')} className="is-sortable">
                        <span className="th-content">
                          SITUAÇÃO / FASE {listSortField === 'status' ? (listSortDirection === 'asc' ? <ArrowUp size={12} /> : <ArrowDown size={12} />) : <ArrowUpDown size={11} className="th-sort-hint" />}
                        </span>
                      </th>
                      <th onClick={() => toggleSort('claimant')} className="is-sortable">
                        <span className="th-content">
                          REQUERENTE {listSortField === 'claimant' ? (listSortDirection === 'asc' ? <ArrowUp size={12} /> : <ArrowDown size={12} />) : <ArrowUpDown size={11} className="th-sort-hint" />}
                        </span>
                      </th>
                      <th>RESPONSÁVEL</th>
                      <th onClick={() => toggleSort('dates')} className="is-sortable">
                        <span className="th-content">
                          PERÍODO {listSortField === 'dates' ? (listSortDirection === 'asc' ? <ArrowUp size={12} /> : <ArrowDown size={12} />) : <ArrowUpDown size={11} className="th-sort-hint" />}
                        </span>
                      </th>
                      <th onClick={() => toggleSort('caseValue')} className="is-sortable">
                        <span className="th-content">
                          VALOR {listSortField === 'caseValue' ? (listSortDirection === 'asc' ? <ArrowUp size={12} /> : <ArrowDown size={12} />) : <ArrowUpDown size={11} className="th-sort-hint" />}
                        </span>
                      </th>
                      <th onClick={() => toggleSort('paidTotal')} className="is-sortable">
                        <span className="th-content">
                          PAGO {listSortField === 'paidTotal' ? (listSortDirection === 'asc' ? <ArrowUp size={12} /> : <ArrowDown size={12} />) : <ArrowUpDown size={11} className="th-sort-hint" />}
                        </span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {pagedProcesses.map((process) => {
                      const processHref = `?page=legal-processes&view=list&processId=${encodeURIComponent(String(process.id))}`
                      const formattedCnj = formatCnjProcessNumber(process.process_number)
                      const agingDays = !isConcludedStatus(process.status_name) && !process.archived_at ? getProcessAgingDays(process) : 0
                      const primaryAssigneeId = process.assignees[0]?.id ? String(process.assignees[0].id) : ''
                      const handleRowLinkClick = (event: MouseEvent<HTMLAnchorElement>) => {
                        if (event.ctrlKey || event.metaKey || event.shiftKey || event.button !== 0) {
                          event.stopPropagation()
                          return
                        }
                        event.preventDefault()
                        event.stopPropagation()
                        void openDetail(process)
                      }
                      return (
                        <tr
                          key={process.id}
                          className={process.archived_at ? 'is-archived-row' : undefined}
                          onClick={() => void openDetail(process)}
                          onAuxClick={(event) => {
                            if (event.button === 1 && !(event.target instanceof Element && event.target.closest('a, select, button'))) {
                              event.preventDefault()
                              window.open(processHref, '_blank', 'noopener,noreferrer')
                            }
                          }}
                        >
                          <td>
                            <a href={processHref} className="legal-list-title-link" onClick={handleRowLinkClick}>
                              <strong>{process.title}</strong>
                            </a>
                            <small className="legal-list-submeta">
                              <a href={processHref} className="legal-list-id-link" onClick={handleRowLinkClick}>#{process.id}</a>
                              {process.archived_at && <span className="legal-archived-pill"><Archive size={10} /> Arquivado</span>}
                              {agingDays >= 30 && (
                                <span className={`legal-aging-mini ${agingDays >= 60 ? 'is-critical' : 'is-warning'}`}>
                                  {agingDays}d parado
                                </span>
                              )}
                            </small>
                          </td>
                          <td className="legal-list-number">
                            {formattedCnj ? (
                              <span className="legal-list-number-flex">
                                <span>{formattedCnj}</span>
                                <button
                                  type="button"
                                  className="icon-button"
                                  title={copiedKey === `${process.id}-tbl-num` ? 'Copiado!' : 'Copiar número CNJ'}
                                  onClick={(e) => { e.stopPropagation(); copyToClipboard(formattedCnj, `${process.id}-tbl-num`) }}
                                >
                                  {copiedKey === `${process.id}-tbl-num` ? <Check size={12} className="legal-copy-success" /> : <Copy size={12} />}
                                </button>
                              </span>
                            ) : '—'}
                          </td>
                          <td>{process.enterprise_name || '—'}</td>
                          <td>
                            <span className="legal-status-label">
                              <i style={{ background: process.status_color }} />
                              {process.status_name}
                              <select
                                aria-label={`Mover ${process.title} para outro status`}
                                value={process.status_id}
                                onClick={(event) => event.stopPropagation()}
                                onChange={(event) => { event.stopPropagation(); void changeStatus(process, Number(event.target.value)) }}
                              >
                                {statuses.map((status) => <option key={status.id} value={status.id}>{status.name}</option>)}
                              </select>
                            </span>
                          </td>
                          <td>{process.claimant || '—'}</td>
                          <td onClick={(e) => e.stopPropagation()}>
                            <select
                              className="legal-list-inline-select"
                              aria-label={`Alterar responsável de ${process.title}`}
                              value={primaryAssigneeId}
                              onChange={(e) => void quickChangeAssignee(process, e.target.value)}
                            >
                              <option value="">Sem responsável</option>
                              {people.map((person) => (
                                <option key={person.id} value={person.id}>{assigneeName(person)}</option>
                              ))}
                            </select>
                            {process.assignees.length > 1 && (
                              <small className="legal-list-extra-assignees">+{process.assignees.length - 1} outro(s)</small>
                            )}
                          </td>
                          <td>{showDate(process.start_date)} – {showDate(process.end_date)}</td>
                          <td>{process.case_value ? currency.format(Number(process.case_value)) : '—'}</td>
                          <td>{currency.format(Number(process.paid_total))}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
              <div className="legal-list-footer">
                <LegalListPagination
                  total={filtered.length}
                  page={legalListPage}
                  pageCount={legalListPageCount}
                  pageSize={listPageSize}
                  onPageChange={(page) => setLegalListPageState({ key: legalListKey, page })}
                />
              </div>
            </>
          )}

          {processes.length > 0 && !filtered.length && activeTab === 'list' && (
            <div className="legal-empty-inline">
              Nenhum processo encontrado com os filtros aplicados.
              <button type="button" className="text-action-btn" onClick={clearAllFilters}>Limpar todos os filtros</button>
            </div>
          )}
        </>
      )}

      {/* E1 + D1-D5: DASHBOARD EXECUTIVO LAZY */}
      {!detailPageOpen && activeTab === 'dashboard' && (
        <Suspense fallback={<ATechLoading message="Carregando Dashboard Jurídico..." subtitle="Preparando gráficos e indicadores..." />}>
          <LegalDashboardView
            loading={loading}
            processes={processes}
            statuses={statuses}
            enterprises={enterprises}
            legalTags={legalTags}
            claimantOptions={claimantOptions}
            dashboardProcessNumberFilter={dashboardProcessNumberFilter}
            dashboardStartDate={dashboardStartDate}
            dashboardEndDate={dashboardEndDate}
            dashboardStatusFilter={dashboardStatusFilter}
            dashboardEnterpriseFilter={dashboardEnterpriseFilter}
            dashboardClaimantFilter={dashboardClaimantFilter}
            dashboardTagFilter={dashboardTagFilter}
            onChangeProcessNumber={setDashboardProcessNumberFilter}
            onChangeStartDate={setDashboardStartDate}
            onChangeEndDate={setDashboardEndDate}
            onChangeStatus={setDashboardStatusFilter}
            onChangeEnterprise={setDashboardEnterpriseFilter}
            onChangeClaimant={setDashboardClaimantFilter}
            onChangeTag={setDashboardTagFilter}
            onClearFilters={() => {
              setDashboardProcessNumberFilter('')
              setDashboardStartDate('')
              setDashboardEndDate('')
              setDashboardStatusFilter('')
              setDashboardEnterpriseFilter('')
              setDashboardClaimantFilter('')
              setDashboardTagFilter('')
              try { localStorage.removeItem(LEGAL_DASHBOARD_STORAGE_KEY) } catch { /* ignore */ }
            }}
            onDrilldown={handleDashboardDrilldown}
            onOpenProcess={(p) => void openDetail(p)}
          />
        </Suspense>
      )}

      {/* DETALHE DO PROCESSO — PÁGINA REVITALIZADA */}
      {detailPageOpen && draft && (() => {
        const currentStatusObj = statuses.find((s) => s.id === draft.statusId)
        const currentStatusColor = currentStatusObj?.color || '#2877b8'
        const currentStatusName = currentStatusObj?.name || 'Sem fase'
        const currentEnterpriseName = enterprises.find((e) => e.enterprise_key === draft.enterpriseKey)?.enterprise_name || selected?.enterpriseName || ''
        return (
        <section
          ref={processDetailRef}
          className="legal-detail-layout legal-detail-revitalized"
          aria-labelledby="legal-editor-title"
          style={{ '--detail-phase-color': currentStatusColor } as CSSProperties}
        >
          {/* Banner de processo arquivado (F1) */}
          {selected?.archivedAt && (
            <div className="legal-archived-banner" role="status">
              <div className="legal-archived-banner-text">
                <Archive size={16} />
                <span>
                  <strong>Processo arquivado</strong> em {new Date(selected.archivedAt).toLocaleString('pt-BR')}
                  {selected.archivedByName ? ` por ${selected.archivedByName}` : ''}
                  {selected.archiveReason ? ` · Motivo: ${selected.archiveReason}` : ''}
                </span>
              </div>
              <button type="button" className="secondary-button" onClick={() => void unarchiveSelectedProcess()}>
                <ArchiveRestore size={14} /> Restaurar para ativos
              </button>
            </div>
          )}

          {/* HERO HEADER UNIFICADO DO PROCESSO */}
          <header className="legal-detail-hero">
            <div className="legal-detail-hero-top">
              <div className="legal-detail-topbar-left">
                <button type="button" className="secondary-button legal-detail-back-btn" onClick={() => void closeEditor()}>
                  <ArrowLeft size={15} /> Voltar
                </button>
                <span className="legal-detail-phase-pill" style={{ '--phase-dot': currentStatusColor } as CSSProperties}>
                  <i /> {currentStatusName}
                </span>
                {selected && <span className="legal-detail-id-chip">#{selected.id}</span>}
                <div className={`legal-autosave-status is-${autoSaveState}`} role={autoSaveState === 'error' ? 'alert' : 'status'} aria-live="polite">
                  {autoSaveState === 'saving' ? 'Salvando...' :
                    autoSaveState === 'pending' ? 'Alterações pendentes...' :
                      autoSaveState === 'error' ? autoSaveError :
                        autoSaveState === 'saved' ? 'Salvo automaticamente' :
                          newProcess ? 'Preencha o título para criar' : 'Salvamento automático'}
                </div>
              </div>

              <div className="legal-detail-topbar-right">
                {selected && !selected.archivedAt && (
                  <button type="button" className="secondary-button" onClick={() => void archiveSelectedProcess()} title="Arquivar processo (mantém todo histórico)">
                    <Archive size={14} /> Arquivar
                  </button>
                )}
                {selected && !selected.isDemo && (
                  isConcludedStatus(statuses.find((status) => status.id === selected.statusId)?.name ?? '') ? (
                    <button
                      type="button"
                      className="secondary-button legal-reopen-btn"
                      disabled={!statuses.some((status) => !isConcludedStatus(status.name))}
                      onClick={() => {
                        setReopenStatusId(String(statuses.find((status) => !isConcludedStatus(status.name))?.id ?? ''))
                        setShowReopenForm((open) => !open)
                        setShowConclusionForm(false)
                      }}
                    >
                      <ArrowRight size={14} /> Reabrir processo
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="primary-button legal-complete-btn"
                      onClick={() => {
                        setConclusionResult('')
                        setConclusionSummary('')
                        setShowConclusionForm((open) => !open)
                        setShowReopenForm(false)
                      }}
                    >
                      <Check size={14} /> Concluir processo
                    </button>
                  )
                )}
              </div>
            </div>

            <div className="legal-detail-hero-title-wrap">
              <input
                id="legal-editor-title"
                className="legal-detail-hero-title-input"
                value={draft.title}
                onChange={(event) => {
                  setDraft({ ...draft, title: event.target.value })
                  if (!event.target.value.trim()) { setAutoSaveState('idle'); setAutoSaveError('') }
                }}
                placeholder="Digite o título ou objeto do processo..."
                maxLength={240}
                required
                autoFocus={newProcess}
              />
            </div>

            {/* Faixa de resumo rápido do processo */}
            <div className="legal-detail-hero-ribbon">
              {draft.processNumber && (
                <button
                  type="button"
                  className={`legal-detail-cnj-chip${copiedKey === 'header-cnj' ? ' is-copied' : ''}`}
                  onClick={() => copyToClipboard(formatCnjProcessNumber(draft.processNumber), 'header-cnj')}
                  title="Copiar número CNJ formatado"
                >
                  <span>CNJ: {formatCnjProcessNumber(draft.processNumber)}</span>
                  {copiedKey === 'header-cnj' ? <><Check size={12} /> Copiado!</> : <Copy size={12} />}
                </button>
              )}
              {draft.claimant && (
                <span className="legal-hero-meta-chip">
                  <small>Requerente</small>
                  <strong>{draft.claimant}</strong>
                </span>
              )}
              {currentEnterpriseName && (
                <span className="legal-hero-meta-chip">
                  <small>Empreendimento</small>
                  <strong>{currentEnterpriseName}</strong>
                </span>
              )}
              <span className="legal-hero-meta-chip">
                <small>Valor da causa</small>
                <strong>{detailCaseValue !== null ? currency.format(detailCaseValue) : 'Não informado'}</strong>
              </span>
              {selected && detailPaidTotal > 0 && (
                <span className="legal-hero-meta-chip is-paid">
                  <small>Total pago</small>
                  <strong>{currency.format(detailPaidTotal)}</strong>
                </span>
              )}
            </div>
          </header>

          {selected && showConclusionForm && (
            <form className="legal-conclusion-form" onSubmit={(event) => void completeSelectedProcess(event)}>
              <div>
                <strong>Conclusão do processo</strong>
                <small>Registre o resultado jurídico para mover o processo ao status Concluído.</small>
              </div>
              <label className="legal-field">
                <span>Resultado para a empresa *</span>
                <select value={conclusionResult} onChange={(event) => setConclusionResult(event.target.value as ConclusionResult | '')} required>
                  <option value="">Selecione o resultado</option>
                  {(Object.entries(conclusionLabels) as [ConclusionResult, string][]).map(([value, label]) => (
                    <option key={value} value={value}>{label}</option>
                  ))}
                </select>
              </label>
              <label className="legal-field legal-field-full">
                <span>Resumo do desfecho / Termos da finalização *</span>
                <textarea rows={3} value={conclusionSummary} onChange={(event) => setConclusionSummary(event.target.value)} maxLength={2000} required />
              </label>
              <div className="legal-form-actions legal-field-full">
                <button type="button" className="secondary-button" onClick={() => setShowConclusionForm(false)}>Cancelar</button>
                <button type="submit" className="primary-button" disabled={savingConclusion || !conclusionResult}>
                  {savingConclusion ? 'Concluindo...' : 'Confirmar conclusão'}
                </button>
              </div>
            </form>
          )}

          {selected && showReopenForm && (
            <form className="legal-conclusion-form" onSubmit={(event) => void reopenSelectedProcess(event)}>
              <div>
                <strong>Reabrir processo jurídico</strong>
                <small>Escolha para qual fase o processo retornará. O histórico de conclusão anterior será preservado.</small>
              </div>
              <label className="legal-field">
                <span>Nova fase do processo *</span>
                <select value={reopenStatusId} onChange={(event) => setReopenStatusId(event.target.value)} required>
                  {statuses.filter((status) => !isConcludedStatus(status.name)).map((status) => (
                    <option key={status.id} value={status.id}>{status.name}</option>
                  ))}
                </select>
              </label>
              <div className="legal-form-actions legal-field-full">
                <button type="button" className="secondary-button" onClick={() => setShowReopenForm(false)}>Cancelar</button>
                <button type="submit" className="primary-button" disabled={savingConclusion || !reopenStatusId}>
                  {savingConclusion ? 'Reabrindo...' : 'Confirmar reabertura'}
                </button>
              </div>
            </form>
          )}

          <div className="legal-detail-columns">
            <main className="legal-detail-main">
              {/* Barra de abas internas */}
              <div
                className="legal-detail-tabs-bar"
                role="tablist"
                aria-label="Seções do processo"
                onWheel={(event) => {
                  if (event.deltaY !== 0 && event.currentTarget.scrollWidth > event.currentTarget.clientWidth) {
                    event.currentTarget.scrollLeft += event.deltaY
                  }
                }}
              >
                <button type="button" role="tab" aria-selected={detailTab === 'general'} className={`legal-detail-tab-btn ${detailTab === 'general' ? 'is-active' : ''}`} onClick={() => setDetailTab('general')}>
                  <FileText size={15} /> Dados & Descrição
                </button>
                <button type="button" role="tab" aria-selected={detailTab === 'tasks'} className={`legal-detail-tab-btn ${detailTab === 'tasks' ? 'is-active' : ''}`} onClick={() => setDetailTab('tasks')}>
                  <CheckSquare size={15} /> Checklist & Tarefas
                  {draft.items.length > 0 && <span className="tab-pill">{completedChecklistCount}/{draft.items.length}</span>}
                </button>
                <button type="button" role="tab" aria-selected={detailTab === 'children'} className={`legal-detail-tab-btn ${detailTab === 'children' ? 'is-active' : ''}`} onClick={() => setDetailTab('children')}>
                  <Layers size={15} /> Incidentes & Filhos
                  {draft.children.length > 0 && <span className="tab-pill">{draft.children.length}</span>}
                </button>
                <button type="button" role="tab" aria-selected={detailTab === 'finances'} className={`legal-detail-tab-btn ${detailTab === 'finances' ? 'is-active' : ''}`} onClick={() => setDetailTab('finances')}>
                  <Coins size={15} /> Financeiro
                  {selected && selected.payments.length > 0 && <span className="tab-pill">{selected.payments.length}</span>}
                </button>
                <button type="button" role="tab" aria-selected={detailTab === 'comments'} className={`legal-detail-tab-btn ${detailTab === 'comments' ? 'is-active' : ''}`} onClick={() => setDetailTab('comments')}>
                  <MessageCircle size={15} /> Histórico & Comentários
                  {selected && selected.comments.length > 0 && <span className="tab-pill">{selected.comments.length}</span>}
                </button>
              </div>

              {/* ABA 1: DADOS & DESCRIÇÃO */}
              {detailTab === 'general' && (
                <div className="legal-tab-pane">
                  <div className="legal-pane-card">
                    <div className="legal-pane-header">
                      <div>
                        <h3>Informações Gerais do Litígio</h3>
                        <p>Valores em discussão, data de distribuição inicial e relatório de teses.</p>
                      </div>
                      <span className="legal-pane-icon-badge"><FileText size={17} /></span>
                    </div>

                    <div className="legal-general-grid">
                      <label className="legal-field">
                        <span>Valor da causa</span>
                        <div className="legal-input-group">
                          <span className="legal-input-addon">R$</span>
                          <input
                            type="text"
                            inputMode="numeric"
                            placeholder="0,00"
                            value={draft.caseValue}
                            onChange={(event) => setDraft({ ...draft, caseValue: formatCurrencyRealtime(event.target.value) })}
                            onBlur={() => { if (draft.caseValue) setDraft({ ...draft, caseValue: formatCurrencyOnBlur(draft.caseValue) }) }}
                            onFocus={(event) => event.target.select()}
                            onPaste={(event) => {
                              event.preventDefault()
                              const formatted = normalizePastedCurrency(event.clipboardData.getData('text'))
                              if (formatted) setDraft({ ...draft, caseValue: formatted })
                            }}
                          />
                        </div>
                      </label>
                      <label className="legal-field">
                        <span>Data de distribuição</span>
                        <div className="legal-input-group">
                          <input type="date" value={draft.distributionDate} onChange={(event) => setDraft({ ...draft, distributionDate: event.target.value })} />
                        </div>
                      </label>
                    </div>

                    <label className="legal-field legal-field-full" style={{ marginTop: '16px' }}>
                      <span>Descrição detalhada e notas do processo</span>
                      <textarea
                        rows={8}
                        value={draft.description}
                        onChange={(event) => setDraft({ ...draft, description: event.target.value })}
                        maxLength={20_000}
                        placeholder="Descreva o histórico, teses, petições e orientações jurídicas deste processo..."
                      />
                    </label>
                  </div>

                  {selectedConclusionHistory.length > 0 && (
                    <section className="legal-conclusion-record">
                      <div className="legal-conclusion-record-header">
                        <Check size={16} />
                        <strong>{isConcludedStatus(statuses.find((status) => status.id === selected?.statusId)?.name ?? '') ? 'Histórico de Conclusão do Processo' : 'Conclusões Anteriores Registradas'}</strong>
                      </div>
                      {selectedConclusionHistory.map((conclusion) => (
                        <article key={conclusion.id} className="legal-conclusion-item">
                          <div className="legal-conclusion-item-top">
                            <span className={`legal-outcome-tag is-${conclusion.result.replace('_', '-')}`}>
                              {conclusionLabels[conclusion.result]}
                            </span>
                            {conclusion.concludedAt && (
                              <time>{new Date(conclusion.concludedAt).toLocaleString('pt-BR')}{conclusion.concludedByName ? ` · Por ${conclusion.concludedByName}` : ''}</time>
                            )}
                          </div>
                          <p>{conclusion.summary}</p>
                        </article>
                      ))}
                    </section>
                  )}
                </div>
              )}

              {/* ABA 2: CHECKLIST & TAREFAS */}
              {detailTab === 'tasks' && (
                <div className="legal-tab-pane">
                  <div className="legal-pane-card">
                    <div className="legal-checklist-header">
                      <div>
                        <h3>Itens e Providências do Processo</h3>
                        <p>Controle prazos, juntadas de petição, custas e documentos pendentes.</p>
                      </div>
                      <button
                        type="button"
                        className="secondary-button"
                        disabled={draft.items.length >= 100}
                        onClick={() => setDraft({ ...draft, items: [...draft.items, { title: '', isDone: false }] })}
                      >
                        <Plus size={14} /> Adicionar tarefa
                      </button>
                    </div>

                    {draft.items.length > 0 && (
                      <div className="legal-progress-wrap">
                        <div className="legal-progress-info">
                          <span>{completedChecklistCount} de {draft.items.length} providências concluídas</span>
                          <strong>{checklistPercent}%</strong>
                        </div>
                        <div className="legal-progress-track">
                          <div className="legal-progress-fill" style={{ width: `${checklistPercent}%` }} />
                        </div>
                      </div>
                    )}

                    <div className="legal-items-list">
                      {draft.items.map((item, index) => (
                        <div className="legal-item-row" key={item.id ?? `item-${index}`}>
                          <label className="legal-item-check">
                            <input
                              type="checkbox"
                              checked={item.isDone}
                              onChange={(event) => setDraft({
                                ...draft,
                                items: draft.items.map((entry, i) => (i === index ? { ...entry, isDone: event.target.checked } : entry)),
                              })}
                            />
                            <span>{item.isDone ? 'Concluído' : 'Pendente'}</span>
                          </label>
                          <input
                            value={item.title}
                            onChange={(event) => setDraft({
                              ...draft,
                              items: draft.items.map((entry, i) => (i === index ? { ...entry, title: event.target.value } : entry)),
                            })}
                            placeholder="Descreva a providência ou tarefa jurídica..."
                            maxLength={500}
                            className={item.isDone ? 'is-strikethrough' : ''}
                            aria-label={`Descrição do item ${index + 1}`}
                          />
                          {item.personalActivityId ? (
                            <div className="legal-item-linked-meta">
                              {(item.checklistTotal ?? 0) > 0 && (
                                <small title="Checklist da tarefa"><CheckSquare size={12} /> {item.checklistDone ?? 0}/{item.checklistTotal}</small>
                              )}
                              {(item.commentsCount ?? 0) > 0 && (
                                <small title="Comentários na tarefa"><MessageCircle size={12} /> {item.commentsCount}</small>
                              )}
                              {(item.attachmentsCount ?? 0) > 0 && (
                                <small title="Anexos na tarefa"><Paperclip size={12} /> {item.attachmentsCount}</small>
                              )}
                              <button type="button" className="secondary-button legal-open-task-btn" onClick={() => setActivePersonalActivityId(item.personalActivityId!)}>
                                Abrir tarefa
                              </button>
                            </div>
                          ) : !item.id && item.title.trim() ? (
                            <small className="legal-item-saving-hint">Salvando vínculo...</small>
                          ) : null}
                          <button type="button" className="icon-button" aria-label={`Remover item ${index + 1}`} onClick={() => setDraft({ ...draft, items: draft.items.filter((_, i) => i !== index) })}>
                            <Trash2 size={14} />
                          </button>
                        </div>
                      ))}
                      {!draft.items.length && <p className="legal-items-empty">Nenhum item ou tarefa cadastrado neste processo ainda.</p>}
                    </div>
                  </div>
                </div>
              )}

              {/* ABA 3: PROCESSOS FILHOS */}
              {detailTab === 'children' && (
                <div className="legal-tab-pane">
                  <div className="legal-pane-card">
                    <div className="legal-checklist-header">
                      <div>
                        <h3>Processos Filhos & Incidentes</h3>
                        <p>Recursos, embargos, agravos, cumprimentos de sentença e execuções vinculadas.</p>
                      </div>
                      <button
                        type="button"
                        className="secondary-button"
                        onClick={() => setDraft({
                          ...draft,
                          children: [...draft.children, { processNumber: '', description: '', statusId: draft.statusId, movementDate: '', isDone: false }],
                        })}
                      >
                        <Plus size={14} /> Adicionar processo filho
                      </button>
                    </div>

                    <div className="legal-children-list">
                      {draft.children.map((child, index) => (
                        <div className="legal-child-card" key={child.id ?? `new-${index}`}>
                          <div className="legal-child-row">
                            <label className="legal-child-done">
                              <input
                                type="checkbox"
                                checked={child.isDone}
                                onChange={(event) => setDraft({
                                  ...draft,
                                  children: draft.children.map((entry, i) => (i === index ? { ...entry, isDone: event.target.checked } : entry)),
                                })}
                              />
                              <span>{child.isDone ? 'Concluído' : 'Em andamento'}</span>
                            </label>
                            <input
                              value={child.processNumber}
                              onChange={(event) => setDraft({
                                ...draft,
                                children: draft.children.map((entry, i) => (i === index ? { ...entry, processNumber: event.target.value } : entry)),
                              })}
                              placeholder="Número do processo (CNJ ou número normal)"
                              maxLength={100}
                              required
                            />
                            <button type="button" className="icon-button" aria-label="Remover processo filho" onClick={() => setDraft({ ...draft, children: draft.children.filter((_, i) => i !== index) })}>
                              <Trash2 size={14} />
                            </button>
                          </div>
                          <textarea
                            value={child.description}
                            onChange={(event) => setDraft({
                              ...draft,
                              children: draft.children.map((entry, i) => (i === index ? { ...entry, description: event.target.value } : entry)),
                            })}
                            placeholder="Descrição e objeto do processo filho ou incidente..."
                            maxLength={2000}
                            required
                          />
                          <div className="legal-child-meta">
                            <label className="legal-field">
                              <span>Status da fase</span>
                              <select
                                value={child.statusId}
                                onChange={(event) => setDraft({
                                  ...draft,
                                  children: draft.children.map((entry, i) => (i === index ? { ...entry, statusId: Number(event.target.value) } : entry)),
                                })}
                              >
                                {statuses.map((status) => <option key={status.id} value={status.id}>{status.name}</option>)}
                              </select>
                            </label>
                            <label className="legal-field">
                              <span>Última movimentação</span>
                              <input
                                type="date"
                                value={dateInput(child.movementDate)}
                                onChange={(event) => setDraft({
                                  ...draft,
                                  children: draft.children.map((entry, i) => (i === index ? { ...entry, movementDate: event.target.value || null } : entry)),
                                })}
                              />
                            </label>
                          </div>
                        </div>
                      ))}
                      {!draft.children.length && <p className="legal-items-empty">Nenhum processo filho ou incidente cadastrado.</p>}
                    </div>
                  </div>
                </div>
              )}

              {/* ABA 4: FINANCEIRO & PAGAMENTOS */}
              {detailTab === 'finances' && (
                <div className="legal-tab-pane">
                  <div className="legal-financial-summary">
                    <div className="legal-financial-card">
                      <small>Valor da Causa</small>
                      <strong>{detailCaseValue !== null ? currency.format(detailCaseValue) : 'Não informado'}</strong>
                      <span>Valor em discussão</span>
                    </div>
                    <div className="legal-financial-card is-success">
                      <small>Total Pago</small>
                      <strong>{currency.format(detailPaidTotal)}</strong>
                      <span>Liquidados e comprovados</span>
                    </div>
                    <div className="legal-financial-card is-warning">
                      <small>Total Pendente / Previsto</small>
                      <strong>{currency.format(detailPendingTotal)}</strong>
                      <span>Aguardando quitação</span>
                    </div>
                    <div className="legal-financial-card">
                      <small>Saldo Restante</small>
                      <strong>{detailBalance !== null ? currency.format(detailBalance) : '—'}</strong>
                      <span>Causa menos pagamentos</span>
                    </div>
                  </div>

                  {selected && (
                    <div className="legal-pane-card" style={{ marginTop: '16px' }}>
                      <header className="legal-payments-heading">
                        <div>
                          <h3>Lançamentos & Pagamentos</h3>
                          <p>Gerencie acordos, honorários periciais, depósitos judiciais e custas.</p>
                        </div>
                        <span className="legal-pane-icon-badge"><Receipt size={17} /></span>
                      </header>

                      <div className="legal-payments-list">
                        {selected.payments.map((payment) => (
                          <article className="legal-payment-card" key={payment.id}>
                            <div className="legal-payment-main">
                              <label className="legal-payment-check">
                                <input
                                  type="checkbox"
                                  checked={payment.isPaid}
                                  disabled={busyPayment === payment.id}
                                  onChange={(event) => void updatePayment(payment, { isPaid: event.target.checked })}
                                />
                                <span className={`payment-status-pill ${payment.isPaid ? 'is-paid' : 'is-pending'}`}>
                                  {payment.isPaid ? 'Pago' : 'Pendente'}
                                </span>
                              </label>
                              <strong>{payment.description}</strong>
                              <span className="payment-amount">{currency.format(Number(payment.amount))}</span>
                              <small>Vencimento / Data: {showDate(payment.dueDate)}</small>
                            </div>

                            <div className="legal-payment-attachments">
                              {payment.attachments.map((attachment) => (
                                <button type="button" key={attachment.id} onClick={() => void downloadProof(payment, attachment)} title="Baixar comprovante">
                                  <Download size={13} /> {attachment.fileName}
                                </button>
                              ))}
                            </div>

                            <button type="button" className="text-action-btn danger-action" onClick={() => void deletePayment(payment)} title="Excluir pagamento">
                              <Trash2 size={14} /> Excluir
                            </button>
                          </article>
                        ))}
                        {!selected.payments.length && <p className="legal-items-empty">Nenhum pagamento registrado neste processo.</p>}
                      </div>

                      <form className="legal-payment-form" onSubmit={(event) => void addPayment(event)}>
                        <strong>Novo lançamento financeiro</strong>
                        <label className="legal-field">
                          <span>Descrição / Finalidade *</span>
                          <input value={paymentDraft.description} onChange={(event) => setPaymentDraft({ ...paymentDraft, description: event.target.value })} placeholder="Ex: Acordo 1ª parcela, Honorários periciais..." maxLength={500} required />
                        </label>
                        <label className="legal-field">
                          <span>Valor (R$) *</span>
                          <div className="legal-input-group">
                            <span className="legal-input-addon">R$</span>
                            <input
                              type="text"
                              inputMode="numeric"
                              value={paymentDraft.amount}
                              onChange={(event) => setPaymentDraft({ ...paymentDraft, amount: formatCurrencyRealtime(event.target.value) })}
                              onBlur={() => { if (paymentDraft.amount) setPaymentDraft({ ...paymentDraft, amount: formatCurrencyOnBlur(paymentDraft.amount) }) }}
                              onFocus={(event) => event.target.select()}
                              onPaste={(event) => {
                                event.preventDefault()
                                const formatted = normalizePastedCurrency(event.clipboardData.getData('text'))
                                if (formatted) setPaymentDraft({ ...paymentDraft, amount: formatted })
                              }}
                              placeholder="0,00"
                              required
                            />
                          </div>
                        </label>
                        <label className="legal-field">
                          <span>Data para pagamento / vencimento</span>
                          <input type="date" value={paymentDraft.dueDate} onChange={(event) => setPaymentDraft({ ...paymentDraft, dueDate: event.target.value })} />
                        </label>
                        <label className="legal-payment-check legal-field-center">
                          <input type="checkbox" checked={paymentDraft.isPaid} onChange={(event) => setPaymentDraft({ ...paymentDraft, isPaid: event.target.checked })} />
                          <span>Marcar como já pago / quitado</span>
                        </label>
                        <label className="legal-field legal-field-full">
                          <span>Comprovante (PDF, JPG, PNG ou WebP até 5 MiB)</span>
                          <input type="file" accept=".pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/jpeg,image/png,image/webp" onChange={(event) => setPaymentFile(event.target.files?.[0] ?? null)} />
                        </label>
                        <button type="submit" className="primary-button legal-field-full" disabled={savingPayment}>
                          {savingPayment ? 'Salvando...' : <><Plus size={14} /> Cadastrar pagamento</>}
                        </button>
                      </form>
                    </div>
                  )}
                </div>
              )}

              {/* C3: ABA 5 — HISTÓRICO & COMENTÁRIOS COM FILTROS E BUSCA */}
              {detailTab === 'comments' && selected && (
                <div className="legal-tab-pane">
                  <div className="legal-pane-card">
                    <header className="legal-payments-heading">
                      <div>
                        <h3>Histórico & Comentários</h3>
                        <p>Filtre comentários, movimentações de incidentes, pagamentos e comprovantes em um só lugar.</p>
                      </div>
                      <span className="legal-pane-icon-badge"><MessageCircle size={17} /></span>
                    </header>

                    {/* C3: Barra de filtros da linha do tempo */}
                    <div className="legal-timeline-controls">
                      <div className="legal-timeline-pills" role="tablist" aria-label="Filtrar histórico">
                        {([
                          { id: 'all', label: 'Tudo' },
                          { id: 'comments', label: `Comentários (${selected.comments.length})` },
                          { id: 'movements', label: `Movimentações (${selected.children.length})` },
                          { id: 'payments', label: `Pagamentos (${selected.payments.length})` },
                          { id: 'attachments', label: `Anexos (${selected.payments.reduce((s, p) => s + p.attachments.length, 0)})` },
                        ] as { id: TimelineFilter; label: string }[]).map((pill) => (
                          <button
                            key={pill.id}
                            type="button"
                            role="tab"
                            aria-selected={timelineFilter === pill.id}
                            className={`legal-timeline-pill${timelineFilter === pill.id ? ' is-active' : ''}`}
                            onClick={() => setTimelineFilter(pill.id)}
                          >
                            {pill.label}
                          </button>
                        ))}
                      </div>
                      <div className="search-box legal-timeline-search">
                        <Search size={14} />
                        <input
                          type="search"
                          placeholder="Buscar no histórico..."
                          value={timelineQuery}
                          onChange={(e) => setTimelineQuery(e.target.value)}
                        />
                      </div>
                    </div>

                    {/* Movimentações filtradas */}
                    {(timelineFilter === 'all' || timelineFilter === 'movements') && filteredTimelineMovements.length > 0 && (
                      <div className="legal-timeline-section">
                        <h4 className="legal-timeline-section-title"><Layers size={13} /> Movimentações & Incidentes</h4>
                        {filteredTimelineMovements.map((child, idx) => (
                          <div className="legal-timeline-event-card" key={child.id ?? `mv-${idx}`}>
                            <div className="legal-timeline-event-top">
                              <strong>{child.processNumber || 'Incidente'}</strong>
                              <span className={`payment-status-pill ${child.isDone ? 'is-paid' : 'is-pending'}`}>
                                {child.isDone ? 'Concluído' : 'Em andamento'}
                              </span>
                              {child.movementDate && <time>{showDate(child.movementDate)}</time>}
                            </div>
                            <p>{child.description}</p>
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Pagamentos filtrados */}
                    {(timelineFilter === 'all' || timelineFilter === 'payments') && filteredTimelinePayments.length > 0 && (
                      <div className="legal-timeline-section">
                        <h4 className="legal-timeline-section-title"><Receipt size={13} /> Pagamentos</h4>
                        {filteredTimelinePayments.map((pay) => (
                          <div className="legal-timeline-event-card" key={`tl-pay-${pay.id}`}>
                            <div className="legal-timeline-event-top">
                              <strong>{pay.description}</strong>
                              <span className="payment-amount">{currency.format(Number(pay.amount))}</span>
                              <span className={`payment-status-pill ${pay.isPaid ? 'is-paid' : 'is-pending'}`}>
                                {pay.isPaid ? 'Pago' : 'Pendente'}
                              </span>
                              {pay.dueDate && <time>{showDate(pay.dueDate)}</time>}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Anexos filtrados */}
                    {(timelineFilter === 'all' || timelineFilter === 'attachments') && filteredTimelineAttachments.length > 0 && (
                      <div className="legal-timeline-section">
                        <h4 className="legal-timeline-section-title"><Paperclip size={13} /> Comprovantes & Anexos</h4>
                        <div className="legal-payment-attachments">
                          {filteredTimelineAttachments.map(({ payment, attachment }) => (
                            <button type="button" key={`tl-att-${attachment.id}`} onClick={() => void downloadProof(payment, attachment)}>
                              <Download size={13} /> {attachment.fileName} <small>({payment.description})</small>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Comentários */}
                    {(timelineFilter === 'all' || timelineFilter === 'comments') && (
                      <div className="legal-comment-list">
                        {filteredComments.map((entry) => {
                          const replies = selected.comments.filter((reply) => reply.parentCommentId === entry.id)
                          return (
                            <article className="legal-comment-thread" key={entry.id}>
                              {[entry, ...replies].map((item) => {
                                const editable = currentUser.role === 'admin' || item.authorId === currentUser.id
                                return (
                                  <div className={`legal-comment ${item.parentCommentId ? 'legal-comment-reply' : ''}`} key={item.id}>
                                    <span className="legal-comment-avatar">{item.authorName.slice(0, 1).toUpperCase()}</span>
                                    <div className="legal-comment-content">
                                      <header>
                                        <strong>{item.authorName}</strong>
                                        <time>{new Date(item.createdAt).toLocaleString('pt-BR')}{item.updatedAt !== item.createdAt ? ' · editado' : ''}</time>
                                      </header>
                                      {editingComment?.id === item.id ? (
                                        <form className="legal-comment-edit" onSubmit={(event) => { event.preventDefault(); void saveComment(item.id, editingComment.body) }}>
                                          <textarea value={editingComment.body} onChange={(event) => setEditingComment({ ...editingComment, body: event.target.value })} maxLength={6000} required />
                                          <button type="submit" className="primary-button" disabled={busyComment}>Salvar</button>
                                          <button type="button" className="secondary-button" onClick={() => setEditingComment(null)}>Cancelar</button>
                                        </form>
                                      ) : (
                                        <p>{item.body}</p>
                                      )}
                                      {item.mentions.length > 0 && (
                                        <small>Marcados: {item.mentions.map((person) => person.displayName).join(', ')}</small>
                                      )}
                                      <div className="legal-comment-actions">
                                        {!item.parentCommentId && (
                                          <button type="button" className="text-action-btn" onClick={() => { setReplyingTo(item.id); setComment('') }}>
                                            <MessageCircle size={13} /> Responder
                                          </button>
                                        )}
                                        {editable && (
                                          <>
                                            <button type="button" className="text-action-btn" onClick={() => setEditingComment(item)}>
                                              <Pencil size={13} /> Editar
                                            </button>
                                            <button type="button" className="text-action-btn danger-action" onClick={() => void deleteComment(item.id)}>
                                              <Trash2 size={13} /> Excluir
                                            </button>
                                          </>
                                        )}
                                      </div>
                                    </div>
                                  </div>
                                )
                              })}
                            </article>
                          )
                        })}
                        {!filteredComments.length && <p className="legal-empty-inline">Nenhum comentário encontrado.</p>}
                      </div>
                    )}

                    {replyingTo && (
                      <div className="legal-replying-banner">
                        Respondendo a {selected.comments.find((entry) => entry.id === replyingTo)?.authorName ?? 'comentário'}
                        <button type="button" className="text-action-btn" onClick={() => setReplyingTo(null)}>Cancelar</button>
                      </div>
                    )}

                    <form className="legal-comment-form" onSubmit={(event) => void postComment(event)}>
                      <div className="legal-mention-composer">
                        <textarea
                          value={comment}
                          onChange={(event) => updateCommentText(event.target.value, event.currentTarget.selectionStart)}
                          rows={3}
                          maxLength={6000}
                          placeholder={replyingTo ? 'Escreva uma resposta...' : 'Escreva um comentário ou atualização jurídica... Use @ para marcar alguém'}
                          required
                        />
                        {mentionQuery !== null && (
                          <div className="legal-mention-suggestions" role="listbox">
                            {people.filter((person) => assigneeName(person).toLocaleLowerCase('pt-BR').includes(mentionQuery)).slice(0, 6).map((person) => (
                              <button key={person.id} type="button" role="option" onMouseDown={(event) => event.preventDefault()} onClick={() => insertMention(person)}>
                                <AtSign size={13} />{assigneeName(person)}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                      <div className="legal-comment-form-footer">
                        <small>{mentions.length ? `${mentions.length} pessoa(s) marcada(s)` : 'As menções notificam os envolvidos.'}</small>
                        <button className="primary-button" type="submit" disabled={busyComment || !comment.trim()}>
                          {busyComment ? 'Enviando...' : replyingTo ? 'Responder' : 'Comentar'}
                        </button>
                      </div>
                    </form>
                  </div>
                </div>
              )}
            </main>

            {/* SIDEBAR LATERAL REVITALIZADA */}
            <aside className="legal-detail-sidebar">
              <div className="legal-sidebar-card">
                <span className="legal-sidebar-card-label">SITUAÇÃO / FASE</span>
                <div className="legal-sidebar-status-select-wrap">
                  <select value={draft.statusId} onChange={(event) => setDraft({ ...draft, statusId: Number(event.target.value) })} required>
                    {statuses.map((status) => (
                      <option
                        key={status.id}
                        value={status.id}
                        disabled={selected
                          ? isConcludedStatus(statuses.find((item) => item.id === selected.statusId)?.name ?? '')
                            ? status.id !== selected.statusId
                            : isConcludedStatus(status.name)
                          : isConcludedStatus(status.name)}
                      >
                        {status.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="legal-sidebar-card">
                <span className="legal-sidebar-card-label">NÚMERO ÚNICO DO PROCESSO</span>
                <div className="legal-sidebar-number-input">
                  <input
                    value={draft.processNumber}
                    onChange={(event) => setDraft({ ...draft, processNumber: formatCnjProcessNumber(event.target.value) })}
                    placeholder="0000000-00.0000.0.00.0000"
                    maxLength={25}
                  />
                  {draft.processNumber && (
                    <button
                      type="button"
                      className="icon-button"
                      title="Copiar número único"
                      onClick={() => copyToClipboard(formatCnjProcessNumber(draft.processNumber), 'detail-number')}
                    >
                      {copiedKey === 'detail-number' ? <Check size={14} className="legal-copy-success" /> : <Copy size={14} />}
                    </button>
                  )}
                </div>
                {copiedKey === 'detail-number' && (
                  <span className="legal-copy-feedback">Copiado!</span>
                )}
              </div>

              <div className="legal-sidebar-card">
                <span className="legal-sidebar-card-label">RELACIONAMENTO</span>
                <label className="legal-field">
                  <span>Empreendimento</span>
                  <select value={draft.enterpriseKey} onChange={(event) => setDraft({ ...draft, enterpriseKey: event.target.value })}>
                    <option value="">Sem empreendimento associado</option>
                    {enterprises.map((enterprise) => <option key={enterprise.enterprise_key} value={enterprise.enterprise_key}>{enterprise.enterprise_name}</option>)}
                  </select>
                </label>
                <label className="legal-field" style={{ marginTop: '8px' }}>
                  <span>Requerente / Autor</span>
                  <input value={draft.claimant} onChange={(event) => setDraft({ ...draft, claimant: event.target.value })} maxLength={240} placeholder="Nome do cliente ou requerente..." />
                </label>
              </div>

              <div className="legal-sidebar-card">
                <span className="legal-sidebar-card-label">RESPONSÁVEIS JURÍDICOS</span>
                <div className="legal-field legal-assignee-field">
                  <SearchableMultiSelect
                    label="Selecionar responsáveis"
                    options={assigneeOptions}
                    value={draft.assigneeIds.map(String)}
                    onChange={(values) => setDraft({ ...draft, assigneeIds: values.map(Number) })}
                    emptyLabel="Nenhum responsável cadastrado."
                  />
                  {draft.assigneeIds.length > 0 && (
                    <div className="legal-assignee-selected" aria-label="Responsáveis selecionados">
                      {people.filter((person) => draft.assigneeIds.includes(person.id)).map((person) => (
                        <span key={person.id}>
                          {assigneeName(person)}
                          <button type="button" aria-label={`Remover ${assigneeName(person)}`} onClick={() => setDraft({ ...draft, assigneeIds: draft.assigneeIds.filter((id) => id !== person.id) })}>
                            <X size={12} />
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              <div className="legal-sidebar-card">
                <span className="legal-sidebar-card-label">PRAZOS E DATAS</span>
                <div className="legal-dates-grid">
                  <label className="legal-field">
                    <span>Data de início</span>
                    <input type="date" value={draft.startDate} onChange={(event) => setDraft({ ...draft, startDate: event.target.value })} />
                  </label>
                  <label className="legal-field">
                    <span>Data de finalização</span>
                    <input type="date" value={draft.endDate} min={draft.startDate || undefined} onChange={(event) => setDraft({ ...draft, endDate: event.target.value })} />
                  </label>
                </div>
              </div>

              <div className="legal-sidebar-card">
                <span className="legal-sidebar-card-label">LINKS EXTERNOS</span>
                {(['driveUrl', 'notebookUrl'] as const).map((field) => {
                  const label = field === 'driveUrl' ? 'Google Drive' : 'Notebook'
                  return (
                    <div className="legal-resource-row" key={field}>
                      <div className="legal-resource-title-row">
                        <span className="legal-resource-title">{label}</span>
                        {draft[field] && (
                          <a href={draft[field]} target="_blank" rel="noreferrer" className="legal-resource-link-btn" title={`Acessar ${label}`}>
                            <ExternalLink size={12} /> Acessar
                          </a>
                        )}
                      </div>
                      <input type="url" value={draft[field]} onChange={(event) => setDraft({ ...draft, [field]: event.target.value })} placeholder="https://" />
                    </div>
                  )
                })}
              </div>

              {selected && !selected.isDemo && (
                <div className="legal-sidebar-card">
                  <span className="legal-sidebar-card-label">TAGS JURÍDICAS</span>
                  {legalTags.length > 0 ? (
                    <div className="legal-process-tag-options">
                      {legalTags.map((tag) => (
                        <label key={tag.id} style={{ '--legal-tag-color': tag.color } as CSSProperties}>
                          <input type="checkbox" checked={selected.tags.some((current) => current.id === tag.id)} onChange={(event) => void toggleProcessTag(tag.id, event.target.checked)} />
                          <span>{tag.name}</span>
                        </label>
                      ))}
                    </div>
                  ) : (
                    <p className="legal-tag-empty">Nenhuma tag cadastrada.</p>
                  )}
                  <form className="legal-create-tag-form" onSubmit={(event) => void createLegalTag(event)}>
                    <input aria-label="Nome da nova tag" placeholder="Nova tag..." value={legalTagName} onChange={(event) => setLegalTagName(event.target.value)} maxLength={60} required />
                    <input type="color" aria-label="Cor da tag" value={legalTagColor} onChange={(event) => setLegalTagColor(event.target.value)} />
                    <button type="submit" className="secondary-button" disabled={creatingLegalTag}>
                      {creatingLegalTag ? 'Criando...' : <Plus size={13} />}
                    </button>
                  </form>
                </div>
              )}

              {selected && scheduleProcess && (
                <div className="legal-sidebar-card">
                  <span className="legal-sidebar-card-label">PROGRAMAÇÃO & AGENDA</span>
                  {!showProgrammingForm ? (
                    <button type="button" className="secondary-button legal-schedule-trigger-btn" onClick={() => setShowProgrammingForm(true)}>
                      <CalendarDays size={14} /> Agendar atividade neste processo
                    </button>
                  ) : (
                    <div className="legal-schedule-form-wrap">
                      <TicketProgrammingForm
                        tickets={[]}
                        initialLegalProcessId={scheduleProcess.id}
                        initialLegalProcess={scheduleProcess}
                        programmingType="general"
                        allowMixedCollaborators
                        onCancel={() => setShowProgrammingForm(false)}
                        onSaved={() => { setShowProgrammingForm(false); void load() }}
                      />
                    </div>
                  )}
                </div>
              )}

              {/* F1: Arquivar para todos; Excluir definitivo apenas para Admin */}
              <div className="legal-sidebar-footer">
                <button type="button" className="secondary-button" onClick={() => void closeEditor()}>
                  <ArrowLeft size={14} /> Voltar
                </button>
                {selected && !selected.archivedAt && (
                  <button type="button" className="text-action-btn" onClick={() => void archiveSelectedProcess()}>
                    <Archive size={14} /> Arquivar
                  </button>
                )}
                {selected && currentUser.role === 'admin' && (
                  <button type="button" className="text-action-btn danger-action" onClick={() => void deleteProcess()}>
                    <Trash2 size={14} /> Excluir
                  </button>
                )}
              </div>
            </aside>
          </div>
        </section>
        )
      })()}

      {activePersonalActivityId !== null && (
        <PersonalActivityDetailModal
          activityId={activePersonalActivityId}
          onClose={() => {
            setActivePersonalActivityId(null)
            if (selected) {
              void refreshSelected(selected.id)
              void load()
            }
          }}
          onChanged={() => {
            if (selected) {
              void refreshSelected(selected.id)
              void load()
            }
          }}
        />
      )}
    </section>
  )
}
