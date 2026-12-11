import { Router } from 'express'
import { z } from 'zod'
import {
  getUserAccessProfiles,
  requireAdmin,
  requireAuth,
  resolveUserProfileScope,
  type TicketsFilterProfileScope,
} from '../auth.js'
import { APP_TIMEZONE } from '../config.js'
import { pool } from '../db.js'
import { recordAuditLog } from '../services/audit-log.js'
import { broadcastSyncEvent } from '../services/sync-events.js'

const router = Router()
const programmingTimeZone = APP_TIMEZONE

export interface HomepageTicketsFilterConfig {
  enterprises: string[]
  ticketTypes: ('client' | 'condominium')[]
  subjects: string[]
  fromYear: number | null
}

export type HomepageTicketsFilterByProfile = Record<TicketsFilterProfileScope, HomepageTicketsFilterConfig>

const defaultFilterConfig: HomepageTicketsFilterConfig = {
  enterprises: [],
  ticketTypes: [],
  subjects: [],
  fromYear: null,
}

function sanitizeFilterConfig(val: Partial<HomepageTicketsFilterConfig> | null | undefined): HomepageTicketsFilterConfig {
  if (!val || typeof val !== 'object') return { ...defaultFilterConfig }
  return {
    enterprises: Array.isArray(val.enterprises)
      ? [...new Set(val.enterprises.map(String).map((s) => s.trim()).filter(Boolean))]
      : [],
    ticketTypes: Array.isArray(val.ticketTypes)
      ? [...new Set(val.ticketTypes.filter((t): t is 'client' | 'condominium' => t === 'client' || t === 'condominium'))]
      : [],
    subjects: Array.isArray(val.subjects)
      ? [...new Set(val.subjects.map(String).map((s) => s.trim()).filter(Boolean))]
      : [],
    fromYear: typeof val.fromYear === 'number' && Number.isInteger(val.fromYear) && val.fromYear >= 1990 && val.fromYear <= 2200
      ? val.fromYear
      : null,
  }
}

// 1.2: Cache em memória de curto prazo (TTL 20s) para evitar sobrecarga simultânea de conexões
const homeSummaryCache = new Map<string, { payload: unknown; expiresAt: number }>()

export function invalidateHomeSummaryCache() {
  homeSummaryCache.clear()
}

async function getHomepageTicketsFilterConfigs(): Promise<HomepageTicketsFilterByProfile> {
  try {
    const result = await pool.query<{ setting_key: string; setting_value: unknown }>(
      `SELECT setting_key, setting_value
       FROM application_settings
       WHERE setting_key IN ('homepage_active_tickets_filter_profiles', 'homepage_active_tickets_filter')`,
    )
    const profilesRow = result.rows.find((r) => r.setting_key === 'homepage_active_tickets_filter_profiles')
    const legacyRow = result.rows.find((r) => r.setting_key === 'homepage_active_tickets_filter')
    const legacyConfig = sanitizeFilterConfig(legacyRow?.setting_value as Partial<HomepageTicketsFilterConfig> | undefined)

    if (profilesRow && profilesRow.setting_value && typeof profilesRow.setting_value === 'object') {
      const raw = profilesRow.setting_value as Partial<Record<TicketsFilterProfileScope, Partial<HomepageTicketsFilterConfig>>>
      return {
        assistencia_tecnica: raw.assistencia_tecnica ? sanitizeFilterConfig(raw.assistencia_tecnica) : legacyConfig,
        pos_obra: raw.pos_obra ? sanitizeFilterConfig(raw.pos_obra) : { ...defaultFilterConfig },
        both: raw.both ? sanitizeFilterConfig(raw.both) : legacyConfig,
      }
    }

    return {
      assistencia_tecnica: legacyConfig,
      pos_obra: { ...defaultFilterConfig },
      both: legacyConfig,
    }
  } catch (err) {
    console.error('Erro ao buscar configuração de filtro de chamados da home:', err)
    return {
      assistencia_tecnica: { ...defaultFilterConfig },
      pos_obra: { ...defaultFilterConfig },
      both: { ...defaultFilterConfig },
    }
  }
}

export interface ProfileTicketsGoalConfig {
  enabled: boolean
  targetActiveTickets: number
}

export interface HomepageTicketsGoalConfig {
  profiles: Record<TicketsFilterProfileScope, ProfileTicketsGoalConfig>
}

const DEFAULT_GOAL_CONFIG: HomepageTicketsGoalConfig = {
  profiles: {
    assistencia_tecnica: { enabled: true, targetActiveTickets: 225 },
    both: { enabled: true, targetActiveTickets: 225 },
    pos_obra: { enabled: false, targetActiveTickets: 225 },
  },
}

function clampGoalTarget(raw: unknown, fallback: number): number {
  const n = Number(raw)
  return Number.isFinite(n) && n >= 0 && n <= 100_000 ? Math.round(n) : fallback
}

function sanitizeGoalConfig(val: unknown): HomepageTicketsGoalConfig {
  if (!val || typeof val !== 'object') {
    return {
      profiles: {
        assistencia_tecnica: { ...DEFAULT_GOAL_CONFIG.profiles.assistencia_tecnica },
        both: { ...DEFAULT_GOAL_CONFIG.profiles.both },
        pos_obra: { ...DEFAULT_GOAL_CONFIG.profiles.pos_obra },
      },
    }
  }

  const obj = val as Record<string, unknown>

  // Novo formato por perfil: { profiles: { assistencia_tecnica: { enabled, targetActiveTickets }, ... } }
  if (obj.profiles && typeof obj.profiles === 'object') {
    const rawProfiles = obj.profiles as Partial<Record<TicketsFilterProfileScope, Partial<ProfileTicketsGoalConfig>>>
    const sanitizeOne = (scope: TicketsFilterProfileScope): ProfileTicketsGoalConfig => {
      const def = DEFAULT_GOAL_CONFIG.profiles[scope]
      const entry = rawProfiles[scope]
      return {
        enabled: typeof entry?.enabled === 'boolean' ? entry.enabled : def.enabled,
        targetActiveTickets: clampGoalTarget(entry?.targetActiveTickets, def.targetActiveTickets),
      }
    }
    return {
      profiles: {
        assistencia_tecnica: sanitizeOne('assistencia_tecnica'),
        both: sanitizeOne('both'),
        pos_obra: sanitizeOne('pos_obra'),
      },
    }
  }

  // Compatibilidade com formato legado: { targetActiveTickets, enabledProfiles }
  const legacyTarget = clampGoalTarget(obj.targetActiveTickets, 225)
  const legacyEnabled = (obj.enabledProfiles && typeof obj.enabledProfiles === 'object'
    ? obj.enabledProfiles
    : {}) as Partial<Record<TicketsFilterProfileScope, boolean>>

  return {
    profiles: {
      assistencia_tecnica: {
        enabled: typeof legacyEnabled.assistencia_tecnica === 'boolean' ? legacyEnabled.assistencia_tecnica : true,
        targetActiveTickets: legacyTarget,
      },
      both: {
        enabled: typeof legacyEnabled.both === 'boolean' ? legacyEnabled.both : true,
        targetActiveTickets: legacyTarget,
      },
      pos_obra: {
        enabled: typeof legacyEnabled.pos_obra === 'boolean' ? legacyEnabled.pos_obra : false,
        targetActiveTickets: legacyTarget,
      },
    },
  }
}

async function getHomepageTicketsGoalConfig(): Promise<HomepageTicketsGoalConfig> {
  try {
    const res = await pool.query<{ setting_value: unknown }>(
      `SELECT setting_value FROM application_settings WHERE setting_key = 'homepage_tickets_goal_config'`,
    )
    return sanitizeGoalConfig(res.rows[0]?.setting_value as Partial<HomepageTicketsGoalConfig> | undefined)
  } catch (err) {
    console.error('Erro ao buscar configuração da meta de chamados:', err)
    return sanitizeGoalConfig(null)
  }
}

interface MonthBusinessDayStatus {
  monthKey: string
  monthLabel: string
  todayIso: string
  lastBusinessDayIso: string
  isLastBusinessDay: boolean
  remainingBusinessDays: number
}

const MONTH_NAMES_PT = [
  'Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho',
  'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro',
]

async function computeMonthBusinessDayStatus(todayIso: string): Promise<MonthBusinessDayStatus> {
  const [yearStr, monthStr] = todayIso.split('-')
  const year = Number(yearStr)
  const month = Number(monthStr) // 1..12
  const lastDayNum = new Date(Date.UTC(year, month, 0)).getUTCDate()
  const firstIso = `${yearStr}-${monthStr}-01`
  const lastIso = `${yearStr}-${monthStr}-${String(lastDayNum).padStart(2, '0')}`

  const holidays = new Set<string>()
  const workSaturdays = new Set<string>()
  try {
    const calRes = await pool.query<{ date_str: string; type: string }>(
      `SELECT to_char(date, 'YYYY-MM-DD') AS date_str, type
       FROM work_calendar
       WHERE date >= $1::date AND date <= $2::date`,
      [firstIso, lastIso],
    )
    for (const row of calRes.rows) {
      if (row.type === 'holiday') holidays.add(row.date_str)
      else if (row.type === 'work_saturday') workSaturdays.add(row.date_str)
    }
  } catch (err) {
    console.error('Erro ao consultar work_calendar para cálculo do último dia útil:', err)
  }

  const businessDays: string[] = []
  for (let day = 1; day <= lastDayNum; day += 1) {
    const iso = `${yearStr}-${monthStr}-${String(day).padStart(2, '0')}`
    const dow = new Date(Date.UTC(year, month - 1, day)).getUTCDay() // 0=Dom .. 6=Sab
    if (holidays.has(iso)) continue
    if (dow >= 1 && dow <= 5) {
      businessDays.push(iso)
    } else if (dow === 6 && workSaturdays.has(iso)) {
      businessDays.push(iso)
    }
  }

  const lastBusinessDayIso = businessDays[businessDays.length - 1] ?? lastIso
  const remainingBusinessDays = businessDays.filter((iso) => iso >= todayIso).length
  const monthName = MONTH_NAMES_PT[month - 1] ?? monthStr

  return {
    monthKey: `${yearStr}-${monthStr}`,
    monthLabel: `${monthName}/${yearStr}`,
    todayIso,
    lastBusinessDayIso,
    isLastBusinessDay: todayIso === lastBusinessDayIso,
    remainingBusinessDays,
  }
}

async function queryTicketsSummaryForConfig(
  filterConfig: HomepageTicketsFilterConfig,
  todayDateStr: string,
) {
  const conditions: string[] = []
  const values: (string | number | string[])[] = [todayDateStr]

  if (filterConfig.enterprises.length > 0) {
    values.push(filterConfig.enterprises.map((e) => e.toLowerCase()))
    conditions.push(`lower(btrim(enterprise)) = ANY($${values.length}::text[])`)
  }

  if (filterConfig.ticketTypes.length > 0) {
    values.push(filterConfig.ticketTypes)
    conditions.push(`(
      CASE
        WHEN btrim(block) <> '' AND btrim(unit) <> '' THEN 'client'
        WHEN btrim(block) = '' AND btrim(unit) = '' AND btrim(enterprise) <> ''
          AND strpos(lower(source_creator_name), lower(btrim(enterprise))) > 0 THEN 'condominium'
        ELSE NULL
      END
    ) = ANY($${values.length}::text[])`)
  }

  if (filterConfig.subjects.length > 0) {
    values.push(filterConfig.subjects.map((s) => s.toLowerCase()))
    conditions.push(`(
      CASE WHEN source_subject_id = 16 THEN 'assistência técnica' ELSE lower(btrim(subject)) END
    ) = ANY($${values.length}::text[])`)
  }

  if (filterConfig.fromYear !== null) {
    values.push(filterConfig.fromYear)
    conditions.push(`opened_at >= make_date($${values.length}::int, 1, 1)`)
  }

  const extraWhere = conditions.length > 0 ? ` AND ${conditions.join(' AND ')}` : ''

  const queryResult = await pool.query<{ active_total: number; opened_this_month: number }>(
    `SELECT
       COUNT(*) FILTER (WHERE source_active = true)::int AS active_total,
       COUNT(*) FILTER (WHERE opened_at >= date_trunc('month', $1::date))::int AS opened_this_month
     FROM tickets
     WHERE 1 = 1 ${extraWhere}`,
    values,
  )

  const parts: string[] = []
  if (filterConfig.enterprises.length > 0) {
    parts.push(filterConfig.enterprises.length === 1 ? filterConfig.enterprises[0] : `${filterConfig.enterprises.length} obras`)
  }
  if (filterConfig.ticketTypes.length === 1) {
    parts.push(filterConfig.ticketTypes[0] === 'client' ? 'Clientes' : 'Condomínios')
  }
  if (filterConfig.subjects.length > 0) {
    parts.push(filterConfig.subjects.length === 1 ? filterConfig.subjects[0] : `${filterConfig.subjects.length} assuntos`)
  }
  if (filterConfig.fromYear !== null) {
    parts.push(`desde ${filterConfig.fromYear}`)
  }

  return {
    active_total: queryResult.rows[0]?.active_total ?? 0,
    opened_this_month: queryResult.rows[0]?.opened_this_month ?? 0,
    filter_applied: parts.length > 0,
    filter_summary: parts.length > 0 ? parts.join(' · ') : null,
  }
}

router.use(requireAuth)

router.get('/summary', async (req, res, next) => {
  const user = req.session.user!

  try {
    const accessProfiles = await getUserAccessProfiles(req)
    const profileScope = resolveUserProfileScope(accessProfiles)

    const cacheKey = `${user.id}_${user.role}_${profileScope}`
    const cached = homeSummaryCache.get(cacheKey)
    if (cached && Date.now() < cached.expiresAt) {
      res.json(cached.payload)
      return
    }
    const todayDateStr = new Intl.DateTimeFormat('en-CA', {
      timeZone: programmingTimeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date())

    // 1. Permissões do usuário
    let accessSet = new Set<string>()
    if (user.role !== 'admin') {
      const accessRows = await pool.query<{ page_key: string }>(
        'SELECT page_key FROM user_page_access WHERE user_id = $1',
        [user.id],
      )
      accessSet = new Set(accessRows.rows.map((row) => row.page_key))
    }

    const canAccess = (key: string) => user.role === 'admin' || accessSet.has(key)

    // 2. Coleta paralela de indicadores com isolamento de erros
    const [goalConfig, monthBusinessStatus] = await Promise.all([
      getHomepageTicketsGoalConfig(),
      computeMonthBusinessDayStatus(todayDateStr),
    ])
    const profileGoal = goalConfig.profiles[profileScope]
    const goalEnabledForUser = Boolean(profileGoal.enabled)

    const [
      ticketsSummary,
      scheduleCount,
      todayAppointments,
      legalSummary,
      absencesToday,
      personalTasks,
    ] = await Promise.all([
      // Tickets (coleta se usuário acessa Chamados OU se a meta está ativa para o perfil dele)
      canAccess('tickets') || goalEnabledForUser
        ? (async () => {
            const allConfigs = await getHomepageTicketsFilterConfigs()
            return queryTicketsSummaryForConfig(allConfigs[profileScope], todayDateStr)
          })().catch((err) => {
            console.error('Erro ao consultar resumo de tickets:', err)
            return { active_total: 0, opened_this_month: 0, filter_applied: false, filter_summary: null }
          })
        : Promise.resolve(null),

      // Schedule Count (filtrado pelo perfil de área do usuário)
      canAccess('schedule')
        ? pool.query<{ total_today: number; collaborators_count: number }>(
            `SELECT
               COUNT(DISTINCT p.id)::int AS total_today,
               COUNT(DISTINCT p.collaborator_id)::int AS collaborators_count
             FROM ticket_programming p
             JOIN collaborators c ON c.id = p.collaborator_id
             WHERE p.starts_at < (($1::date + interval '1 day') AT TIME ZONE '${programmingTimeZone}')
               AND p.ends_at > ($1::date AT TIME ZONE '${programmingTimeZone}')
               AND (p.cancelled = FALSE OR p.cancelled IS NULL)
               AND COALESCE(c.cost_center, 'assistencia_tecnica') = ANY($2::text[])`,
            [todayDateStr, accessProfiles],
          ).then((r) => r.rows[0] ?? { total_today: 0, collaborators_count: 0 })
          .catch((err) => {
            console.error('Erro ao consultar contagem de programação:', err)
            return { total_today: 0, collaborators_count: 0 }
          })
        : Promise.resolve(null),

      // Today Appointments List (filtrado pelo perfil de área do usuário)
      canAccess('schedule')
        ? pool.query<{
            id: string
            ticket_id: string | null
            legal_process_id: string | null
            starts_at: string
            ends_at: string
            service: string
            completed: boolean
            enterprise: string | null
            block: string | null
            unit: string | null
            standalone_location: string | null
            common_area_location: string | null
            collaborator_id: string
            collaborator_name: string
            collaborator_role: string
            ticket_protocol: string | null
            legal_process_number: string | null
            legal_process_title: string | null
          }>(
            `SELECT
               p.id, p.ticket_id, p.legal_process_id,
               p.starts_at, p.ends_at, p.activity_description AS service, p.completed,
               COALESCE(NULLIF(TRIM(p.enterprise), ''), t.enterprise) AS enterprise,
               COALESCE(NULLIF(TRIM(p.block), ''), t.block) AS block,
               COALESCE(NULLIF(TRIM(p.unit), ''), t.unit) AS unit,
               p.standalone_location, p.common_area_location,
               c.id AS collaborator_id, c.name AS collaborator_name, c.role AS collaborator_role,
               t.protocol AS ticket_protocol,
               lp.process_number AS legal_process_number, lp.title AS legal_process_title
             FROM ticket_programming p
             JOIN collaborators c ON c.id = p.collaborator_id
             LEFT JOIN tickets t ON t.source_id = p.ticket_id
             LEFT JOIN legal_processes lp ON lp.id = p.legal_process_id
             WHERE p.starts_at < (($1::date + interval '1 day') AT TIME ZONE '${programmingTimeZone}')
               AND p.ends_at > ($1::date AT TIME ZONE '${programmingTimeZone}')
               AND (p.cancelled = FALSE OR p.cancelled IS NULL)
               AND COALESCE(c.cost_center, 'assistencia_tecnica') = ANY($2::text[])
             ORDER BY p.starts_at ASC, p.id ASC`,
            [todayDateStr, accessProfiles],
          ).then((r) => r.rows)
          .catch((err) => {
            console.error('Erro ao consultar lista de agendamentos de hoje:', err)
            return []
          })
        : Promise.resolve([]),

      // Legal Processes
      canAccess('legal-processes')
        ? pool.query<{ active_total: number; upcoming_deadlines_count: number }>(
            `SELECT
               COUNT(*) FILTER (WHERE conclusion_result IS NULL)::int AS active_total,
               COUNT(*) FILTER (WHERE conclusion_result IS NULL AND end_date >= $1::date AND end_date <= ($1::date + interval '7 days'))::int AS upcoming_deadlines_count
             FROM legal_processes`,
            [todayDateStr],
          ).then((r) => r.rows[0] ?? { active_total: 0, upcoming_deadlines_count: 0 })
          .catch((err) => {
            console.error('Erro ao consultar resumo de processos jurídicos:', err)
            return { active_total: 0, upcoming_deadlines_count: 0 }
          })
        : Promise.resolve(null),

      // Absences Today
      canAccess('collaborators')
        ? pool.query<{
            id: string
            type: 'atestado' | 'falta_injustificada'
            collaborator_id: string
            collaborator_name: string
            collaborator_role: string
            start_date: string
            end_date: string
            start_time: string | null
            end_time: string | null
            cid: string | null
          }>(
            `SELECT a.id, a.type, a.start_date, a.end_date, a.start_time, a.end_time, a.cid,
                    c.id AS collaborator_id, c.name AS collaborator_name, c.role AS collaborator_role
             FROM collaborator_absences a
             JOIN collaborators c ON c.id = a.collaborator_id
             WHERE a.start_date <= $1::date AND a.end_date >= $1::date
               AND (c.termination_date IS NULL OR c.termination_date > $1::date)
               AND COALESCE(c.cost_center, 'assistencia_tecnica') = ANY($2::text[])
             ORDER BY c.name ASC`,
            [todayDateStr, accessProfiles],
          ).then((r) => r.rows)
          .catch((err) => {
            console.error('Erro ao consultar ausências de hoje:', err)
            return []
          })
        : Promise.resolve([]),

      // Personal Tasks Pending
      canAccess('personal-activities')
        ? pool.query<{ pending_tasks: number }>(
            `SELECT count(a.id)::int AS pending_tasks
             FROM personal_activities a
             JOIN personal_activity_columns c ON c.id = a.column_id AND c.user_id = a.user_id
             WHERE a.user_id = $1 AND lower(c.name) NOT LIKE '%conclu%'`,
            [user.id],
          ).then((r) => r.rows[0]?.pending_tasks ?? 0)
          .catch((err) => {
            console.error('Erro ao consultar tarefas pessoais:', err)
            return 0
          })
        : Promise.resolve(null),
    ])

    const responsePayload = {
      todayDate: todayDateStr,
      profileScope,
      accessProfiles,
      user: {
        id: user.id,
        displayName: user.displayName,
        role: user.role,
      },
      tickets: canAccess('tickets') && ticketsSummary
        ? {
            activeTotal: ticketsSummary.active_total,
            openedThisMonth: ticketsSummary.opened_this_month,
            filterApplied: ticketsSummary.filter_applied,
            filterSummary: ticketsSummary.filter_summary,
          }
        : null,
      ticketsGoal: goalEnabledForUser && ticketsSummary
        ? {
            enabled: true,
            targetActiveTickets: profileGoal.targetActiveTickets,
            currentActiveTickets: ticketsSummary.active_total,
            remainingToTarget: Math.max(0, ticketsSummary.active_total - profileGoal.targetActiveTickets),
            isAchieved: ticketsSummary.active_total <= profileGoal.targetActiveTickets,
            monthKey: monthBusinessStatus.monthKey,
            monthLabel: monthBusinessStatus.monthLabel,
            lastBusinessDayIso: monthBusinessStatus.lastBusinessDayIso,
            isLastBusinessDay: monthBusinessStatus.isLastBusinessDay,
            remainingBusinessDays: monthBusinessStatus.remainingBusinessDays,
            filterSummary: ticketsSummary.filter_summary,
          }
        : null,
      schedule: scheduleCount
        ? {
            totalToday: scheduleCount.total_today,
            collaboratorsCount: scheduleCount.collaborators_count,
            todayAppointments: todayAppointments.map((app) => ({
              id: app.id,
              ticketId: app.ticket_id,
              legalProcessId: app.legal_process_id,
              startsAt: app.starts_at,
              endsAt: app.ends_at,
              service: app.service,
              completed: app.completed,
              enterprise: app.enterprise,
              block: app.block,
              unit: app.unit,
              standaloneLocation: app.standalone_location,
              commonAreaLocation: app.common_area_location,
              location: app.standalone_location || [app.enterprise, app.block ? `Bl. ${app.block}` : null, app.unit ? `Un. ${app.unit}` : null].filter(Boolean).join(' · ') || app.common_area_location || 'Local a definir',
              collaboratorId: app.collaborator_id,
              collaboratorName: app.collaborator_name,
              collaboratorRole: app.collaborator_role,
              ticketProtocol: app.ticket_protocol,
              legalProcessNumber: app.legal_process_number,
              legalProcessTitle: app.legal_process_title,
            })),
          }
        : null,
      legal: legalSummary
        ? {
            activeTotal: legalSummary.active_total,
            upcomingDeadlinesCount: legalSummary.upcoming_deadlines_count,
          }
        : null,
      absencesToday: absencesToday.map((abs) => ({
        id: abs.id,
        type: abs.type,
        collaboratorId: abs.collaborator_id,
        collaboratorName: abs.collaborator_name,
        collaboratorRole: abs.collaborator_role,
        startDate: abs.start_date,
        endDate: abs.end_date,
        startTime: abs.start_time ?? null,
        endTime: abs.end_time ?? null,
        cid: abs.cid,
      })),
      personalTasksCount: personalTasks,
    }

    homeSummaryCache.set(cacheKey, { payload: responsePayload, expiresAt: Date.now() + 20_000 })
    res.json(responsePayload)
  } catch (error) {
    next(error)
  }
})

router.get('/tickets-goal-config', requireAdmin, async (_req, res, next) => {
  try {
    const todayDateStr = new Intl.DateTimeFormat('en-CA', {
      timeZone: programmingTimeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date())

    const [config, filterConfigs, monthStatus] = await Promise.all([
      getHomepageTicketsGoalConfig(),
      getHomepageTicketsFilterConfigs(),
      computeMonthBusinessDayStatus(todayDateStr),
    ])

    const [atSummary, bothSummary, poSummary] = await Promise.all([
      queryTicketsSummaryForConfig(filterConfigs.assistencia_tecnica, todayDateStr),
      queryTicketsSummaryForConfig(filterConfigs.both, todayDateStr),
      queryTicketsSummaryForConfig(filterConfigs.pos_obra, todayDateStr),
    ])

    res.json({
      config,
      monthStatus,
      currentActiveTicketsByProfile: {
        assistencia_tecnica: atSummary.active_total,
        both: bothSummary.active_total,
        pos_obra: poSummary.active_total,
      },
    })
  } catch (error) {
    next(error)
  }
})

const singleProfileGoalSchema = z.object({
  enabled: z.boolean(),
  targetActiveTickets: z.number().int().min(0).max(100_000),
})

const ticketsGoalConfigSchema = z.object({
  profiles: z.object({
    assistencia_tecnica: singleProfileGoalSchema,
    both: singleProfileGoalSchema,
    pos_obra: singleProfileGoalSchema,
  }),
})

router.put('/tickets-goal-config', requireAdmin, async (req, res, next) => {
  const parsed = ticketsGoalConfigSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: 'Configuração de meta inválida. Informe metas inteiras válidas para cada perfil.' })
    return
  }

  try {
    const user = req.session.user!
    const cleanConfig = sanitizeGoalConfig(parsed.data)

    await pool.query(
      `INSERT INTO application_settings (setting_key, setting_value, updated_at, updated_by)
       VALUES ('homepage_tickets_goal_config', $1::jsonb, now(), $2::bigint)
       ON CONFLICT (setting_key)
       DO UPDATE SET setting_value = EXCLUDED.setting_value, updated_at = now(), updated_by = EXCLUDED.updated_by`,
      [JSON.stringify(cleanConfig), user.id],
    )

    invalidateHomeSummaryCache()
    void broadcastSyncEvent({ scope: 'settings', action: 'homepage_tickets_goal_updated' })
    void broadcastSyncEvent({ scope: 'tickets', action: 'homepage_tickets_goal_updated' })

    const p = cleanConfig.profiles
    const summaryParts = [
      `AT: ${p.assistencia_tecnica.enabled ? `≤ ${p.assistencia_tecnica.targetActiveTickets}` : 'desativada'}`,
      `Ambos: ${p.both.enabled ? `≤ ${p.both.targetActiveTickets}` : 'desativada'}`,
      `Pós-obra: ${p.pos_obra.enabled ? `≤ ${p.pos_obra.targetActiveTickets}` : 'desativada'}`,
    ]

    await recordAuditLog({
      actorUserId: user.id,
      actorName: user.displayName,
      action: 'settings_update',
      resourceType: 'system_settings',
      resourceId: 'homepage_tickets_goal_config',
      summary: `Atualizou metas mensais de chamados ativos (${summaryParts.join(' | ')}).`,
      metadata: { ...cleanConfig },
    })

    res.json({ success: true, config: cleanConfig })
  } catch (error) {
    next(error)
  }
})

router.get('/tickets-filter-config', requireAdmin, async (_req, res, next) => {
  try {
    const configs = await getHomepageTicketsFilterConfigs()

    const [enterprisesResult, subjectsResult, yearsResult] = await Promise.all([
      pool.query<{ value: string }>(
        `SELECT min(btrim(enterprise)) AS value
         FROM tickets
         WHERE btrim(enterprise) <> ''
         GROUP BY lower(btrim(enterprise))
         ORDER BY lower(min(btrim(enterprise)))`,
      ),
      pool.query<{ value: string }>(
        `SELECT CASE WHEN source_subject_id = 16 THEN 'Assistência Técnica' ELSE min(btrim(subject)) END AS value
         FROM tickets
         WHERE (source_subject_id = 16 OR btrim(subject) <> '')
         GROUP BY (source_subject_id = 16),
                  CASE WHEN source_subject_id = 16 THEN 'Assistência Técnica' ELSE lower(btrim(subject)) END
         ORDER BY value`,
      ),
      pool.query<{ value: number }>(
        `SELECT DISTINCT EXTRACT(YEAR FROM opened_at)::int AS value
         FROM tickets
         WHERE opened_at IS NOT NULL
         ORDER BY value DESC`,
      ),
    ])

    const availableYears = yearsResult.rows.map((r) => r.value).filter(Boolean)
    if (availableYears.length === 0) {
      const currentYear = new Date().getFullYear()
      for (let y = currentYear; y >= currentYear - 6; y--) {
        availableYears.push(y)
      }
    }

    res.json({
      config: configs.both,
      configs,
      options: {
        enterprises: enterprisesResult.rows.map((r) => r.value),
        subjects: subjectsResult.rows.map((r) => r.value),
        years: availableYears,
        ticketTypes: [
          { value: 'client', label: 'Cliente' },
          { value: 'condominium', label: 'Condomínio' },
        ],
      },
    })
  } catch (error) {
    next(error)
  }
})

const singleFilterConfigSchema = z.object({
  enterprises: z.array(z.string().trim().max(240)).default([]),
  ticketTypes: z.array(z.enum(['client', 'condominium'])).default([]),
  subjects: z.array(z.string().trim().max(240)).default([]),
  fromYear: z.number().int().min(1990).max(2200).nullable().optional(),
})

const updateFilterConfigSchema = z.union([
  z.object({
    profileScope: z.enum(['assistencia_tecnica', 'pos_obra', 'both']),
    enterprises: z.array(z.string().trim().max(240)).default([]),
    ticketTypes: z.array(z.enum(['client', 'condominium'])).default([]),
    subjects: z.array(z.string().trim().max(240)).default([]),
    fromYear: z.number().int().min(1990).max(2200).nullable().optional(),
  }),
  z.object({
    configs: z.object({
      assistencia_tecnica: singleFilterConfigSchema,
      pos_obra: singleFilterConfigSchema,
      both: singleFilterConfigSchema,
    }),
  }),
  singleFilterConfigSchema,
])

router.put('/tickets-filter-config', async (req, res, next) => {
  const user = req.session.user!
  if (user.role !== 'admin') {
    res.status(403).json({ error: 'Apenas administradores podem configurar o filtro da homepage.' })
    return
  }

  const parsed = updateFilterConfigSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: 'Parâmetros de filtro inválidos. Verifique os dados enviados.' })
    return
  }

  try {
    const currentConfigs = await getHomepageTicketsFilterConfigs()
    let nextConfigs: HomepageTicketsFilterByProfile

    if ('configs' in parsed.data) {
      nextConfigs = {
        assistencia_tecnica: sanitizeFilterConfig(parsed.data.configs.assistencia_tecnica),
        pos_obra: sanitizeFilterConfig(parsed.data.configs.pos_obra),
        both: sanitizeFilterConfig(parsed.data.configs.both),
      }
    } else if ('profileScope' in parsed.data) {
      nextConfigs = {
        ...currentConfigs,
        [parsed.data.profileScope]: sanitizeFilterConfig(parsed.data),
      }
    } else {
      const clean = sanitizeFilterConfig(parsed.data)
      nextConfigs = {
        ...currentConfigs,
        both: clean,
      }
    }

    await pool.query(
      `INSERT INTO application_settings (setting_key, setting_value, updated_at, updated_by)
       VALUES ('homepage_active_tickets_filter_profiles', $1::jsonb, now(), $2)
       ON CONFLICT (setting_key) DO UPDATE
       SET setting_value = EXCLUDED.setting_value,
           updated_at = now(),
           updated_by = EXCLUDED.updated_by`,
      [JSON.stringify(nextConfigs), user.id],
    )

    invalidateHomeSummaryCache()

    await recordAuditLog({
      actorUserId: user.id,
      actorName: user.displayName,
      action: 'homepage_tickets_filter_updated',
      resourceType: 'application_setting',
      resourceId: 'homepage_active_tickets_filter_profiles',
      summary: 'Filtros de chamados ativos da Homepage por perfil atualizados',
      metadata: { ...nextConfigs },
    })

    res.json({
      success: true,
      config: nextConfigs.both,
      configs: nextConfigs,
      message: 'Filtros da homepage configurados com sucesso.',
    })
  } catch (error) {
    next(error)
  }
})

router.get('/quick-search', async (req, res, next) => {
  const user = req.session.user!
  const rawQuery = typeof req.query.q === 'string' ? req.query.q.trim() : ''
  if (rawQuery.length < 2) {
    res.json({ items: [] })
    return
  }

  try {
    const [accessResult, accessProfiles] = await Promise.all([
      pool.query<{ page_key: string }>(
        `SELECT page_key FROM user_page_access WHERE user_id = $1`,
        [user.id],
      ),
      getUserAccessProfiles(req),
    ])
    const allowedPages = new Set(accessResult.rows.map((r) => r.page_key))
    const canAccess = (pageKey: string) => user.role === 'admin' || allowedPages.has(pageKey)

    const likeTerm = `%${rawQuery.toLowerCase()}%`

    const [ticketsRows, processesRows, collaboratorsRows] = await Promise.all([
      canAccess('tickets')
        ? pool.query<{
            source_id: string
            protocol: string
            enterprise: string
            subject: string
            unit: string
          }>(
            `SELECT source_id::text, protocol, enterprise, subject, unit
             FROM tickets
             WHERE lower(protocol) LIKE $1
                OR lower(source_id::text) LIKE $1
                OR lower(enterprise) LIKE $1
                OR lower(subject) LIKE $1
                OR lower(unit) LIKE $1
             ORDER BY opened_at DESC NULLS LAST, source_id DESC
             LIMIT 6`,
            [likeTerm],
          ).then((r) => r.rows)
        : Promise.resolve([]),

      canAccess('legal-processes')
        ? pool.query<{
            id: string
            process_number: string
            title: string
            claimant: string
          }>(
            `SELECT id::text, process_number, title, claimant
             FROM legal_processes
             WHERE lower(process_number) LIKE $1
                OR regexp_replace(process_number, '\\D', '', 'g') LIKE COALESCE(NULLIF(regexp_replace($2, '\\D', '', 'g'), ''), '__no_match__')
                OR lower(title) LIKE $1
                OR lower(claimant) LIKE $1
             ORDER BY updated_at DESC, id DESC
             LIMIT 6`,
            [likeTerm, `%${rawQuery.replace(/\D/g, '')}%`],
          ).then((r) => r.rows)
        : Promise.resolve([]),

      canAccess('collaborators')
        ? pool.query<{
            id: string
            name: string
            nickname: string
            role_label: string
          }>(
            `SELECT c.id::text, c.name, c.nickname, COALESCE(r.label, c.role) AS role_label
             FROM collaborators c
             LEFT JOIN collaborator_roles r ON r.role_key = c.role
             WHERE (lower(c.name) LIKE $1
                OR lower(c.nickname) LIKE $1
                OR lower(COALESCE(c.registration_number, '')) LIKE $1)
               AND COALESCE(c.cost_center, 'assistencia_tecnica') = ANY($2::text[])
             ORDER BY lower(c.name), c.id
             LIMIT 6`,
            [likeTerm, accessProfiles],
          ).then((r) => r.rows)
        : Promise.resolve([]),
    ])

    const items = [
      ...ticketsRows.map((t) => ({
        kind: 'ticket' as const,
        id: t.source_id,
        title: `Chamado #${t.protocol || t.source_id}`,
        subtitle: [t.enterprise, t.unit, t.subject].filter(Boolean).join(' • '),
      })),
      ...processesRows.map((p) => ({
        kind: 'legal-process' as const,
        id: p.id,
        title: p.process_number || p.title,
        subtitle: [p.title, p.claimant].filter(Boolean).join(' • '),
      })),
      ...collaboratorsRows.map((c) => ({
        kind: 'collaborator' as const,
        id: c.id,
        title: c.name,
        subtitle: [c.role_label, c.nickname ? `(${c.nickname})` : ''].filter(Boolean).join(' '),
      })),
    ]

    res.json({ items })
  } catch (error) {
    next(error)
  }
})

export default router
