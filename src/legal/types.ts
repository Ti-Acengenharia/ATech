import type { ActivityPriority } from '../PersonalActivityDetailModal'

export interface LegalStatus {
  id: number
  name: string
  position: number
  color: string
}

export interface LegalTag {
  id: number
  name: string
  color: string
}

export interface EnterpriseOption {
  enterprise_key: string
  enterprise_name: string
}

export interface Assignee {
  id: number
  display_name?: string
  displayName?: string
  email?: string
}

export interface ChildProcess {
  id?: number
  processNumber: string
  description: string
  statusId: number
  movementDate: string | null
  isDone: boolean
}

export interface ProcessItem {
  id?: number
  personalActivityId?: number | null
  title: string
  isDone: boolean
  priority?: ActivityPriority
  dueDate?: string | null
  commentsCount?: number
  attachmentsCount?: number
  checklistTotal?: number
  checklistDone?: number
}

export interface CsvLegalTask {
  id: string
  name: string
  status: string
  assignee: string
  priority: string
  dueDate: string
  taskContent: string
  latestComment: string
  commentCount: string
}

export interface CsvImportResult {
  importedCount: number
  skippedCount: number
  statusesCreated: number
}

export interface LegalComment {
  id: number
  body: string
  parentCommentId: number | null
  authorId: number
  authorName: string
  createdAt: string
  updatedAt: string
  mentions: { id: number; displayName: string }[]
}

export interface PaymentAttachment {
  id: number
  fileName: string
  fileSize: number
  contentType: string
}

export interface LegalPayment {
  id: number
  description: string
  amount: string
  dueDate: string | null
  isPaid: boolean
  attachments: PaymentAttachment[]
}

export type ConclusionResult = 'full_win' | 'partial_win' | 'full_loss' | 'partial_loss'

export interface LegalProcessConclusion {
  id: number
  result: ConclusionResult
  summary: string
  concludedAt: string
  concludedByName: string
}

export interface LegalProcess {
  id: number
  title: string
  process_number: string
  child_process_numbers?: string[]
  status_id: number
  status_name: string
  status_color: string
  enterprise_key: string | null
  enterprise_name: string
  start_date: string | null
  end_date: string | null
  description: string
  case_value: string | null
  claimant: string
  drive_url: string
  notebook_url: string
  distribution_date: string | null
  is_demo: boolean
  created_at?: string | null
  updated_at?: string | null
  archived_at?: string | null
  archived_by?: number | null
  archived_by_name?: string
  archive_reason?: string
  next_movement_date?: string | null
  next_payment_due_date?: string | null
  assignees: Assignee[]
  children_count: number
  completed_children_count: number
  items_count?: number
  completed_items_count?: number
  paid_total: string
  pending_payment_total?: string
  payment_count: number
  tags: LegalTag[]
  conclusion_result: ConclusionResult | null
  conclusion_summary: string
}

export interface ProcessDetail {
  id: number
  title: string
  processNumber: string
  statusId: number
  enterpriseKey: string | null
  enterpriseName: string
  startDate: string | null
  endDate: string | null
  description: string
  caseValue: string | null
  claimant: string
  driveUrl: string
  notebookUrl: string
  distributionDate: string | null
  isDemo: boolean
  archivedAt?: string | null
  archivedBy?: number | null
  archivedByName?: string
  archiveReason?: string
  createdAt?: string | null
  updatedAt?: string | null
  assigneeIds: number[]
  children: ChildProcess[]
  items: ProcessItem[]
  payments: LegalPayment[]
  paidTotal: string
  pendingPaymentTotal?: string
  comments: LegalComment[]
  conclusionResult: ConclusionResult | null
  conclusionSummary: string
  conclusionHistory: LegalProcessConclusion[]
  tags: LegalTag[]
}

export interface ProcessDraft {
  title: string
  processNumber: string
  statusId: number
  enterpriseKey: string
  startDate: string
  endDate: string
  description: string
  caseValue: string
  claimant: string
  driveUrl: string
  notebookUrl: string
  distributionDate: string
  assigneeIds: number[]
  children: ChildProcess[]
  items: ProcessItem[]
}

export interface PendingProcessSave {
  draft: ProcessDraft
  token: number
}

export type FaceField =
  | 'processNumber'
  | 'enterprise'
  | 'claimant'
  | 'assignees'
  | 'dates'
  | 'caseValue'
  | 'children'
  | 'paidTotal'
  | 'distributionDate'

export type ArchiveFilter = 'active' | 'archived' | 'all'
export type MainTab = 'board' | 'list' | 'dashboard'
export type DetailTab = 'general' | 'tasks' | 'children' | 'finances' | 'comments'
export type ListSortField = 'title' | 'processNumber' | 'enterprise' | 'status' | 'claimant' | 'dates' | 'caseValue' | 'paidTotal'
export type TimelineFilter = 'all' | 'comments' | 'movements' | 'payments' | 'attachments'
