import 'express-session'
import type { AccessProfileKey, SessionUser } from '../domain/user.js'

declare module 'express-session' {
  interface SessionData {
    user?: SessionUser
    loginTime?: number
    lastActivity?: number
    lastUserValidation?: number
    pageAccess?: string[]
    accessProfiles?: AccessProfileKey[]
  }
}
