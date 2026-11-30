import { formatToBrl } from '../utils/currency'
import type { Assignee, ConclusionResult, FaceField, LegalProcess, ProcessDetail, ProcessDraft } from './types'

export const faceFields: { id: FaceField; label: string }[] = [
  { id: 'processNumber', label: 'Número único do processo' },
  { id: 'enterprise', label: 'Empreendimento' },
  { id: 'claimant', label: 'Requerente' },
  { id: 'assignees', label: 'Responsáveis' },
  { id: 'dates', label: 'Início e finalização' },
  { id: 'caseValue', label: 'Valor da causa' },
  { id: 'children', label: 'Processos filhos' },
  { id: 'paidTotal', label: 'Total pago' },
  { id: 'distributionDate', label: 'Data de distribuição' },
]

// B3: Cartões mais limpos por padrão mantendo o Requerente visível
export const defaultFaceFields: FaceField[] = ['processNumber', 'enterprise', 'claimant', 'assignees']

export const STAGE_COLOR_PRESETS = [
  '#2877b8',
  '#0f766e',
  '#16a34a',
  '#ca8a04',
  '#ea580c',
  '#dc2626',
  '#7c3aed',
  '#db2777',
  '#475569',
]

export const currency = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' })

export function isConcludedStatus(name: string) {
  return name.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase('pt-BR') === 'concluido'
}

export const conclusionLabels: Record<ConclusionResult, string> = {
  full_win: 'Ganho total',
  partial_win: 'Ganho parcial',
  full_loss: 'Perda total',
  partial_loss: 'Perda parcial',
}

export function assigneeName(person: Assignee) {
  return person.displayName ?? person.display_name ?? ''
}

export function formatCnjProcessNumber(value: string | null | undefined): string {
  if (!value) return ''
  if (/[a-zA-Z]/.test(value)) return value
  const d = value.replace(/\D/g, '').slice(0, 20)
  if (!d) return ''
  let r = d.slice(0, 7)
  if (d.length > 7) r += '-' + d.slice(7, 9)
  if (d.length > 9) r += '.' + d.slice(9, 13)
  if (d.length > 13) r += '.' + d.slice(13, 14)
  if (d.length > 14) r += '.' + d.slice(14, 16)
  if (d.length > 16) r += '.' + d.slice(16, 20)
  return r
}

export function dateInput(value: string | null | undefined) {
  return value ? value.slice(0, 10) : ''
}

export function showDate(value: string | null | undefined) {
  if (!value) return '—'
  const [year, month, day] = value.slice(0, 10).split('-')
  return `${day}/${month}/${year}`
}

export function getTodayIso() {
  return new Date().toISOString().slice(0, 10)
}

export function getInSevenDaysIso() {
  return new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
}

/** Calcula quantos dias o processo está sem atualização (SLA / Aging) */
export function getProcessAgingDays(process: LegalProcess): number {
  const refDate = process.updated_at || process.created_at
  if (!refDate) return 0
  const parsed = new Date(refDate).getTime()
  if (Number.isNaN(parsed)) return 0
  return Math.max(0, Math.floor((Date.now() - parsed) / (1000 * 60 * 60 * 24)))
}

/** Retorna alerta de prazo mais urgente entre end_date, next_movement_date e next_payment_due_date */
export function getProcessDeadlineAlert(
  process: LegalProcess,
  today: string,
  inSevenDays: string,
): { kind: 'overdue' | 'duesoon'; label: string; date: string } | null {
  if (isConcludedStatus(process.status_name) || process.archived_at) return null

  const candidates: { date: string; prefix: string }[] = []
  if (process.end_date) candidates.push({ date: process.end_date.slice(0, 10), prefix: 'Prazo' })
  if (process.next_movement_date) candidates.push({ date: process.next_movement_date.slice(0, 10), prefix: 'Movimentação' })
  if (process.next_payment_due_date) candidates.push({ date: process.next_payment_due_date.slice(0, 10), prefix: 'Pagamento' })

  if (!candidates.length) return null
  candidates.sort((a, b) => a.date.localeCompare(b.date))
  const earliest = candidates[0]
  if (earliest.date < today) {
    return { kind: 'overdue', label: `${earliest.prefix} atrasado (${showDate(earliest.date)})`, date: earliest.date }
  }
  if (earliest.date <= inSevenDays) {
    return { kind: 'duesoon', label: `${earliest.prefix} em ${showDate(earliest.date)}`, date: earliest.date }
  }
  return null
}

export function faceValue(process: LegalProcess, field: FaceField) {
  switch (field) {
    case 'processNumber': return process.process_number || 'Sem número único'
    case 'enterprise': return process.enterprise_name || 'Empreendimento não associado'
    case 'claimant': return process.claimant || 'Requerente não informado'
    case 'assignees': return process.assignees.map(assigneeName).join(', ') || 'Sem responsável'
    case 'dates': return `${showDate(process.start_date)} – ${showDate(process.end_date)}`
    case 'caseValue': return process.case_value ? currency.format(Number(process.case_value)) : 'Valor não informado'
    case 'children': return `${process.completed_children_count}/${process.children_count} processos filhos`
    case 'paidTotal': return `${currency.format(Number(process.paid_total))} pago`
    case 'distributionDate': return `Distribuído em ${showDate(process.distribution_date)}`
  }
}

export function blankDraft(statusId: number): ProcessDraft {
  return {
    title: '',
    processNumber: '',
    statusId,
    enterpriseKey: '',
    startDate: '',
    endDate: '',
    description: '',
    caseValue: '',
    claimant: '',
    driveUrl: '',
    notebookUrl: '',
    distributionDate: '',
    assigneeIds: [],
    children: [],
    items: [],
  }
}

export function toDraft(process: ProcessDetail): ProcessDraft {
  return {
    title: process.title,
    processNumber: formatCnjProcessNumber(process.processNumber),
    statusId: process.statusId,
    enterpriseKey: process.enterpriseKey ?? '',
    startDate: dateInput(process.startDate),
    endDate: dateInput(process.endDate),
    description: process.description,
    caseValue: process.caseValue ? formatToBrl(process.caseValue) : '',
    claimant: process.claimant,
    driveUrl: process.driveUrl,
    notebookUrl: process.notebookUrl,
    distributionDate: dateInput(process.distributionDate),
    assigneeIds: process.assigneeIds,
    children: process.children.map((c) => ({ ...c, processNumber: formatCnjProcessNumber(c.processNumber) })),
    items: process.items,
  }
}

export function fileBase64(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result.split(',')[1] : undefined
      if (result) resolve(result)
      else reject(new Error('Não foi possível ler o arquivo.'))
    }
    reader.onerror = () => reject(new Error('Não foi possível ler o arquivo.'))
    reader.readAsDataURL(file)
  })
}

export function decodeCsvFile(file: File) {
  return file.arrayBuffer().then((buffer) => {
    const bytes = new Uint8Array(buffer)
    if (bytes[0] === 0xff && bytes[1] === 0xfe) {
      return new TextDecoder('utf-16le').decode(bytes.subarray(2))
    }
    if (bytes[0] === 0xfe && bytes[1] === 0xff) {
      return new TextDecoder('utf-16be').decode(bytes.subarray(2))
    }
    if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
      return new TextDecoder('utf-8').decode(bytes.subarray(3))
    }

    const utf8 = new TextDecoder('utf-8', { fatal: false }).decode(bytes)
    return utf8.includes('\uFFFD') ? new TextDecoder('windows-1252').decode(bytes) : utf8
  })
}

export function exportProcessesToCsv(items: LegalProcess[]) {
  const headers = [
    'ID', 'Título', 'Número Único', 'Empreendimento', 'Situação', 'Arquivado',
    'Requerente', 'Responsáveis', 'Início', 'Finalização', 'Distribuição',
    'Valor da Causa', 'Total Pago', 'Pendente', 'Tags', 'Dias sem atualização',
  ]
  const escapeCsv = (val: string | number | null | undefined) => {
    const str = String(val ?? '')
    return `"${str.replace(/"/g, '""')}"`
  }
  const rows = items.map((p) => [
    p.id,
    p.title,
    p.process_number || '',
    p.enterprise_name || '',
    p.status_name,
    p.archived_at ? 'Sim' : 'Não',
    p.claimant || '',
    p.assignees.map(assigneeName).join('; '),
    showDate(p.start_date),
    showDate(p.end_date),
    showDate(p.distribution_date),
    p.case_value ? Number(p.case_value).toFixed(2).replace('.', ',') : '',
    Number(p.paid_total || 0).toFixed(2).replace('.', ','),
    Number(p.pending_payment_total || 0).toFixed(2).replace('.', ','),
    p.tags.map((t) => t.name).join('; '),
    getProcessAgingDays(p),
  ].map(escapeCsv).join(';'))

  const csvContent = '\uFEFF' + [headers.map(escapeCsv).join(';'), ...rows].join('\r\n')
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `processos-juridicos-${new Date().toISOString().slice(0, 10)}.csv`
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
}
