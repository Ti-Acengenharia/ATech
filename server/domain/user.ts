export type UserRole = 'admin' | 'member'
export type UserStatus = 'invited' | 'active' | 'suspended'
export type AccessProfileKey = 'assistencia_tecnica' | 'pos_obra'
export type TicketsFilterProfileScope = 'assistencia_tecnica' | 'pos_obra' | 'both'

export interface SessionUser {
  id: number
  email: string
  displayName: string
  role: UserRole
}

export interface ManagedUser extends SessionUser {
  status: UserStatus
  createdAt: string
  lastLoginAt: string | null
  canAccessLegalProcesses?: boolean
  pageAccess?: string[]
  accessProfiles?: AccessProfileKey[]
  canViewOtherPersonalActivities?: boolean
  canCreateVisitTerms?: boolean
  canCreateCompletionTerms?: boolean
  hasPin?: boolean
  hasSignature?: boolean
  isPinLocked?: boolean
}
