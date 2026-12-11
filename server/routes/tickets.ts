import { Router } from 'express'
import { z } from 'zod'
import { requireAdmin, requireAuth, requirePageAccess } from '../auth.js'
import { APP_TIMEZONE, env } from '../config.js'
import { pool, safeRollback } from '../db.js'
import { decryptPersonalData, fingerprintPhoneQuery, isPersonalDataEncryptionConfigured } from '../services/personal-data.js'
import { recordTicketActivity } from '../services/ticket-activity.js'
import { recordAuditLog } from '../services/audit-log.js'
import { evaluateTicketWarranty } from '../services/warranties.js'
import { broadcastSyncEvent } from '../services/sync-events.js'
import { validateBinaryFileSignature } from '../services/file-validation.js'
import { createUnifiedTicketTask, syncPersonalActivityFromSource } from '../services/unified-tasks.js'
import { getCvcrmVisitSyncSettings, sendCvcrmAttachmentsComment, sendCvcrmVisitDocumentComment } from '../services/cvcrm-visit-sync.js'
import { notifySignedTermByEmail, notifyUsersByEmail } from '../services/email-notifications.js'
import {
  fetchAndImportCvcrmTicketByProtocol,
  fetchCvcrmTicketByProtocol,
  ensureCvcrmSubjectCatalog,
  getCvcrmIntegrationStatus,
  importAllCvcrmTickets,
  importCvcrmProtocols,
  syncCvcrmTickets,
  toggleCvcrmAutoSync,
  validateCvcrmConnection,
} from '../services/cvcrm.js'

const router = Router()
const adminOnlyPaths = new Set([
  '/integration/validate',
  '/integration/toggle-auto-sync',
  '/integration/test-protocol',
  '/integration/import-all',
  '/import-csv',
  '/sync',
])

function parseTextFilter(value: unknown, maxLength: number) {
  if (value === undefined) return []
  const parsed = z.union([
    z.string().trim().min(1).max(maxLength),
    z.array(z.string().trim().min(1).max(maxLength)).min(1).max(50),
  ]).safeParse(value)
  if (!parsed.success) return null
  return (Array.isArray(parsed.data) ? parsed.data : [parsed.data])
    .map((entry) => entry.toLocaleLowerCase('pt-BR'))
}

function parseRepeatedTextFilter(url: string, key: string, maxLength: number) {
  const queryStart = url.indexOf('?')
  const values = new URLSearchParams(queryStart < 0 ? '' : url.slice(queryStart + 1)).getAll(key)
  return values.length ? parseTextFilter(values, maxLength) : []
}

function normalizeForSearch(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
}

function tokenizeSearchPatterns(input: string): string[] {
  return normalizeForSearch(input)
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 15)
    .map((token) => `%${token.replace(/[%_\\]/g, '\\$&')}%`)
}

function tokenizeSearchWords(input: string): string[] {
  return normalizeForSearch(input)
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 15)
}

const SQL_ACCENT_FROM = 'áàâãäéèêëíìîïóòôõöúùûüçñ'
const SQL_ACCENT_TO = 'aaaaaeeeeiiiiooooouuuucn'
function sqlUnaccentLower(expr: string): string {
  return `translate(lower(${expr}), '${SQL_ACCENT_FROM}', '${SQL_ACCENT_TO}')`
}

const ticketIdSchema = z.coerce.number().int().positive()
const protocolSchema = z.object({
  protocol: z.string().trim().min(1).max(100),
})
const csvProtocolsSchema = z.object({
  protocols: z.array(z.string().trim().min(1).max(100)).min(1).max(5000),
})
const toggleAutoSyncSchema = z.object({
  enabled: z.boolean(),
})
const commentSchema = z.object({
  body: z.string().trim().min(1).max(6000),
  mentionIds: z.array(z.coerce.number().int().positive()).max(50).default([]),
  parentCommentId: z.coerce.number().int().positive().nullable().optional().default(null),
})
const subtaskSchema = z.object({
  title: z.string().trim().min(1).max(300),
  assignedTo: z.number().int().positive().nullable().default(null),
  dueAt: z.string().datetime().nullable().default(null),
})
const managementSchema = z.object({
  localDueAt: z.string().datetime().nullable(),
  estimatedCost: z.number().finite().nonnegative().nullable(),
  actualCost: z.number().finite().nonnegative().nullable(),
})
const ticketTagSchema = z.object({
  name: z.string().trim().min(1).max(60),
  color: z.string().regex(/^#[\da-f]{6}$/i).default('#3478a8'),
})
const ticketTagAssignmentSchema = z.object({
  tagIds: z.array(z.coerce.number().int().positive()).max(50),
})

router.use(requireAuth)
router.use((req, res, next) => {
  if (adminOnlyPaths.has(req.path)) {
    requireAdmin(req, res, next)
    return
  }
  requirePageAccess('tickets')(req, res, next)
})

router.get('/integration', async (_req, res, next) => {
  try {
    const status = await getCvcrmIntegrationStatus()
    res.json(status)
  } catch (error) {
    next(error)
  }
})

router.get('/integration/status', async (_req, res, next) => {
  try {
    res.json(await getCvcrmIntegrationStatus())
  } catch (error) {
    next(error)
  }
})

router.post('/integration/validate', requireAdmin, async (_req, res) => {
  try {
    const result = await validateCvcrmConnection()
    res.json(result)
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : 'Falha na validação com CVCRM.' })
  }
})

router.post('/integration/toggle-auto-sync', requireAdmin, async (req, res, next) => {
  const parsed = toggleAutoSyncSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: 'Parâmetro enabled inválido.' })
    return
  }
  try {
    const enabled = await toggleCvcrmAutoSync(parsed.data.enabled)
    res.json({ auto_sync_enabled: enabled })
  } catch (error) {
    if (error instanceof Error && /Valide a API/.test(error.message)) {
      res.status(409).json({ error: error.message })
      return
    }
    next(error)
  }
})

router.post('/integration/test-protocol', async (req, res) => {
  const parsed = protocolSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: 'Informe um número de protocolo válido.' })
    return
  }
  try {
    const ticket = await fetchCvcrmTicketByProtocol(parsed.data.protocol)
    if (!ticket) {
      res.status(404).json({ error: `Protocolo "${parsed.data.protocol}" não encontrado na base do CVCRM.` })
      return
    }
    res.json({ found: true, ticket })
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : 'Erro ao consultar protocolo no CVCRM.' })
  }
})

router.post('/by-protocol', async (req, res) => {
  const parsed = protocolSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: 'Informe um número de protocolo válido.' })
    return
  }
  try {
    const result = await fetchAndImportCvcrmTicketByProtocol(parsed.data.protocol)
    res.status(201).json(result)
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : 'Não foi possível importar o chamado.' })
  }
})

router.post('/import-csv', requireAdmin, async (req, res) => {
  const parsed = csvProtocolsSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: 'Lista de protocolos inválida ou vazia.' })
    return
  }
  try {
    const result = await importCvcrmProtocols(parsed.data.protocols)
    invalidateFilterOptionsCache()
    res.json(result)
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : 'Falha ao importar protocolos do CSV.' })
  }
})

router.post('/sync', requireAdmin, async (_req, res, next) => {
  try {
    const result = await syncCvcrmTickets()
    invalidateFilterOptionsCache()
    res.json(result)
  } catch (error) {
    if (error instanceof Error && /CVCRM não configurado|sincronização CVCRM em andamento|Valide a API/.test(error.message)) {
      res.status(409).json({ error: error.message })
      return
    }
    next(error)
  }
})

router.post('/integration/import-all', requireAdmin, async (_req, res, next) => {
  try {
    const result = await importAllCvcrmTickets()
    invalidateFilterOptionsCache()
    res.json(result)
  } catch (error) {
    if (error instanceof Error && /CVCRM não configurado|Valide a paginação|sincronização CVCRM em andamento/.test(error.message)) {
      res.status(409).json({ error: error.message })
      return
    }
    next(error)
  }
})

router.get('/workflow', async (_req, res, next) => {
  try {
    const result = await pool.query(
      `SELECT source_status_id AS id, name, position::double precision AS position,
              background_color, text_color, flags
       FROM ticket_workflow_stages
       WHERE name IS NOT NULL AND length(btrim(name)) > 0
       ORDER BY position, source_status_id`,
    )
    res.json({ stages: result.rows })
  } catch (error) {
    next(error)
  }
})

router.get('/letters/search', async (req, res, next) => {
  const parsed = z.string().trim().max(100).catch('').parse(req.query.search)
  const customerName = z.string().trim().max(240).catch('').parse(req.query.customerName)
  const searchTokens = tokenizeSearchPatterns(parsed)
  try {
    const result = await pool.query<{
      id: string
      protocol: string
      status_id: number | null
      status: string
      source_active: boolean
      opened_at: Date | null
      customer_name: string
      customer_phone_ciphertext: string | null
      source_subject_id: number | null
      opened_date: string | null
      delivery_date: string | null
      warranty_years: number | null
      enterprise: string
      work_address: string
      block: string
      unit: string
      subject: string
      subsubject: string
      description: string
      priority: string
      local_due_at: Date | null
      background_color: string | null
      text_color: string | null
      comment_count: number
      subtask_count: number
      completed_subtask_count: number
      programming_count: number
      custom_tags: Array<{ id: string; name: string; color: string }>
    }>(
      `SELECT t.source_id::text AS id, t.protocol, t.source_status_id AS status_id,
              t.source_status_name AS status, t.source_active, t.opened_at,
              t.customer_name, t.customer_phone_ciphertext, t.source_subject_id,
              t.opened_at::date::text AS opened_date,
              information.condominium_delivery_date::text AS delivery_date,
              warranty.warranty_years, t.enterprise,
              COALESCE(information.work_address, '') AS work_address,
              t.block, t.unit, t.subject, t.subsubject, t.description, t.priority,
              t.local_due_at, stage.background_color, stage.text_color,
              (SELECT count(*)::int FROM ticket_comments comment WHERE comment.ticket_id = t.source_id) AS comment_count,
              (SELECT count(*)::int FROM ticket_subtasks subtask WHERE subtask.ticket_id = t.source_id) AS subtask_count,
              (SELECT count(*)::int FROM ticket_subtasks subtask WHERE subtask.ticket_id = t.source_id AND subtask.is_done) AS completed_subtask_count,
              (SELECT count(*)::int FROM ticket_programming programming WHERE programming.ticket_id = t.source_id) AS programming_count,
              COALESCE((
                SELECT json_agg(json_build_object('id', tag.id::text, 'name', tag.name, 'color', tag.color) ORDER BY lower(tag.name))
                FROM ticket_tag_assignments assigned
                JOIN ticket_tags tag ON tag.id = assigned.tag_id
                WHERE assigned.ticket_id = t.source_id
              ), '[]'::json) AS custom_tags
       FROM tickets t
       JOIN ticket_workflow_stages stage ON stage.source_status_id = t.source_status_id
       LEFT JOIN enterprise_information information
         ON information.enterprise_key = lower(btrim(t.enterprise))
       LEFT JOIN LATERAL (
         SELECT warranty_subsubjects.warranty_years
         FROM warranty_subsubjects
         WHERE warranty_subsubjects.source_subject_id = COALESCE(t.source_subject_id, 16)
           AND ((t.source_subsubject_id IS NOT NULL
                 AND warranty_subsubjects.source_subsubject_id = t.source_subsubject_id)
                OR (t.source_subsubject_id IS NULL
                 AND lower(warranty_subsubjects.name) = lower(t.subsubject)))
         ORDER BY CASE WHEN warranty_subsubjects.source_subsubject_id = t.source_subsubject_id THEN 0 ELSE 1 END
         LIMIT 1
       ) warranty ON TRUE
       WHERE (
           stage.position = 7.1
           OR stage.name ~* '(^|[^[:digit:]])7[.,]1([^[:digit:]]|$)'
         )
         AND (cardinality($1::text[]) = 0 OR NOT EXISTS (
           SELECT 1
           FROM unnest($1::text[]) AS tok(pattern)
           WHERE ${sqlUnaccentLower(`
             COALESCE(t.source_id::text, '') || ' ' ||
             COALESCE(t.protocol, '') || ' ' ||
             COALESCE(t.customer_name, '') || ' ' ||
             COALESCE(t.enterprise, '') || ' ' ||
             COALESCE(t.block, '') || ' ' ||
             COALESCE(t.unit, '') || ' ' ||
             COALESCE(t.subject, '') || ' ' ||
             COALESCE(t.subsubject, '') || ' ' ||
             COALESCE(t.description, '')
           `)} NOT LIKE tok.pattern
         ))
       AND ($2 = '' OR lower(btrim(t.customer_name)) = lower(btrim($2)))
       ORDER BY lower(t.customer_name), t.enterprise, t.block, t.unit, t.source_id DESC
       `,
      [searchTokens, customerName],
    )
    res.json({
      tickets: result.rows.map((ticket) => ({
        id: ticket.id,
        protocol: ticket.protocol,
        statusId: ticket.status_id,
        status: ticket.status,
        sourceActive: ticket.source_active,
        openedAt: ticket.opened_at?.toISOString() ?? null,
        customerName: ticket.customer_name,
        customerPhone: ticket.customer_phone_ciphertext && isPersonalDataEncryptionConfigured()
          ? decryptPersonalData(ticket.customer_phone_ciphertext, 'ticket-phone')
          : null,
        enterprise: ticket.enterprise,
        workAddress: ticket.work_address,
        block: ticket.block,
        unit: ticket.unit,
        subject: ticket.subject,
        subsubject: ticket.subsubject,
        description: ticket.description,
        priority: ticket.priority,
        localDueAt: ticket.local_due_at?.toISOString() ?? null,
        backgroundColor: ticket.background_color,
        textColor: ticket.text_color,
        openSeconds: ticket.opened_at ? Math.max(0, Math.floor((Date.now() - ticket.opened_at.valueOf()) / 1000)) : null,
        commentCount: ticket.comment_count,
        subtaskCount: ticket.subtask_count,
        completedSubtaskCount: ticket.completed_subtask_count,
        programmingCount: ticket.programming_count,
        tags: ticket.custom_tags,
        warranty: evaluateTicketWarranty({
          subjectId: ticket.source_subject_id,
          subject: ticket.subject,
          openedDate: ticket.opened_date,
          deliveryDate: ticket.delivery_date,
          warrantyYears: ticket.warranty_years === null ? null : Number(ticket.warranty_years),
        }),
      })),
    })
  } catch (error) {
    next(error)
  }
})

router.put('/letters/enterprise-address', async (req, res, next) => {
  const parsed = z.object({
    enterpriseName: z.string().trim().min(1).max(240),
    workAddress: z.string().trim().min(3).max(500),
  }).safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Informe um endereço válido.' })
    return
  }
  try {
    const result = await pool.query(
      `INSERT INTO enterprise_information (enterprise_key, enterprise_name, work_address)
       SELECT lower(btrim(enterprise)), min(btrim(enterprise)), $2
       FROM tickets
       WHERE lower(btrim(enterprise)) = lower(btrim($1))
       GROUP BY lower(btrim(enterprise))
       ON CONFLICT (enterprise_key) DO UPDATE SET
         work_address = EXCLUDED.work_address, updated_at = now()
       RETURNING enterprise_key`,
      [parsed.data.enterpriseName, parsed.data.workAddress],
    )
    if (!result.rowCount) {
      res.status(404).json({ error: 'O empreendimento não foi encontrado nos chamados.' })
      return
    }
    void broadcastSyncEvent({ scope: 'tickets', action: 'enterprise-address' })
    res.status(204).end()
  } catch (error) {
    next(error)
  }
})

router.get('/tags', async (_req, res, next) => {
  try {
    const result = await pool.query(
      `SELECT id::text, name, color
       FROM ticket_tags ORDER BY lower(name), id`,
    )
    res.json({ tags: result.rows })
  } catch (error) {
    next(error)
  }
})

router.post('/tags', requireAdmin, async (req, res, next) => {
  const parsed = ticketTagSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: 'Informe um nome e uma cor válidos para a tag.' })
    return
  }
  try {
    const result = await pool.query<{ id: string; name: string; color: string }>(
      `INSERT INTO ticket_tags (name, color, created_by)
       VALUES ($1, $2, $3)
       ON CONFLICT (lower(btrim(name))) DO NOTHING
       RETURNING id::text, name, color`,
      [parsed.data.name, parsed.data.color, req.session.user!.id],
    )
    if (!result.rowCount) {
      res.status(409).json({ error: 'Já existe uma tag com esse nome.' })
      return
    }
    res.status(201).json({ tag: result.rows[0] })
  } catch (error) {
    next(error)
  }
})

router.delete('/tags/:tagId', requireAdmin, async (req, res, next) => {
  const tagId = ticketIdSchema.safeParse(req.params.tagId)
  if (!tagId.success) {
    res.status(400).json({ error: 'Identificador de tag inválido.' })
    return
  }
  try {
    const result = await pool.query('DELETE FROM ticket_tags WHERE id = $1', [tagId.data])
    if (!result.rowCount) {
      res.status(404).json({ error: 'Tag não encontrada.' })
      return
    }
    void broadcastSyncEvent({ scope: 'tickets', action: 'enterprise-address' })
    res.status(204).end()
  } catch (error) {
    next(error)
  }
})

router.put('/:id/tags', async (req, res, next) => {
  const ticketId = ticketIdSchema.safeParse(req.params.id)
  const parsed = ticketTagAssignmentSchema.safeParse(req.body)
  if (!ticketId.success || !parsed.success) {
    res.status(400).json({ error: 'A lista de tags é inválida.' })
    return
  }
  const tagIds = [...new Set(parsed.data.tagIds)]
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const ticket = await client.query(
      'SELECT 1 FROM tickets WHERE source_id = $1 AND source_active = TRUE FOR UPDATE',
      [ticketId.data],
    )
    if (!ticket.rowCount) {
      await client.query('ROLLBACK')
      res.status(404).json({ error: 'Chamado ativo não encontrado.' })
      return
    }
    if (tagIds.length) {
      const tags = await client.query('SELECT id FROM ticket_tags WHERE id = ANY($1::bigint[])', [tagIds])
      if (tags.rowCount !== tagIds.length) {
        await client.query('ROLLBACK')
        res.status(400).json({ error: 'Uma ou mais tags não existem.' })
        return
      }
    }
    await client.query('DELETE FROM ticket_tag_assignments WHERE ticket_id = $1', [ticketId.data])
    // 1.4: Inserção em lote (bulk insert) com unnest em vez de query individual em laço
    if (tagIds.length > 0) {
      await client.query(
        `INSERT INTO ticket_tag_assignments (ticket_id, tag_id, assigned_by)
         SELECT $1, unnest($2::bigint[]), $3`,
        [ticketId.data, tagIds, req.session.user!.id],
      )
    }
    await client.query('COMMIT')
    void broadcastSyncEvent({ scope: 'tickets', action: 'enterprise-address' })
    res.status(204).end()
  } catch (error) {
    await safeRollback(client)
    next(error)
  } finally {
    client.release()
  }
})

router.get('/:id/cv-conversation', async (req, res, next) => {
  const ticketId = ticketIdSchema.safeParse(req.params.id)
  if (!ticketId.success) {
    res.status(400).json({ error: 'Identificador de chamado inválido.' })
    return
  }
  try {
    const result = await pool.query<{ cv_responses: unknown; cv_attachments: unknown }>(
      `SELECT cv_responses, cv_attachments
       FROM tickets WHERE source_id = $1`,
      [ticketId.data],
    )
    if (!result.rowCount) {
      res.status(404).json({ error: 'Chamado não encontrado.' })
      return
    }
    res.json({
      messages: result.rows[0].cv_responses,
      attachments: result.rows[0].cv_attachments,
    })
  } catch (error) {
    next(error)
  }
})

interface FilterOptionsCacheEntry {
  expiresAt: number
  data: {
    enterprises: string[]
    blocks: string[]
    blockOptions: Array<{ value: string; label: string; meta: string }>
    units: string[]
    subjects: string[]
    subsubjects: string[]
    years: number[]
    dashboardSubjects: { value: string; label: string }[]
  }
}

const filterOptionsCache = new Map<string, FilterOptionsCacheEntry>()

interface DashboardCacheEntry {
  expiresAt: number
  data: unknown
}

const dashboardCache = new Map<string, DashboardCacheEntry>()

export function invalidateDashboardCache() {
  dashboardCache.clear()
}

export function invalidateFilterOptionsCache() {
  filterOptionsCache.clear()
  dashboardCache.clear()
}

router.get('/filter-options', async (_req, res, next) => {
  const includeInactive = z.boolean().catch(false).parse(_req.query.includeInactive === 'true')
  const dashboardFromYear = _req.query.fromYear === undefined
    ? null
    : z.coerce.number().int().min(2000).max(2200).safeParse(_req.query.fromYear)
  const selectedEnterprises = parseRepeatedTextFilter(_req.originalUrl, 'enterprise', 240)
  const selectedBlocks = parseRepeatedTextFilter(_req.originalUrl, 'block', 120)
  if (selectedEnterprises === null || selectedBlocks === null || dashboardFromYear?.success === false) {
    res.status(400).json({ error: 'Um ou mais filtros de chamados são inválidos.' })
    return
  }

  const cacheKey = [
    includeInactive ? '1' : '0',
    dashboardFromYear?.success ? dashboardFromYear.data : '',
    (selectedEnterprises ?? []).slice().sort().join(','),
    (selectedBlocks ?? []).slice().sort().join(','),
  ].join('|')

  const cached = filterOptionsCache.get(cacheKey)
  if (cached && cached.expiresAt > Date.now()) {
    res.json(cached.data)
    return
  }
  try {
    if (dashboardFromYear?.success) {
      await ensureCvcrmSubjectCatalog()
    }
    const [enterprises, blocks, units, subjects, subsubjects, years, dashboardSubjects] = await Promise.all([
      pool.query<{ value: string }>(
        `SELECT min(clean_enterprise) AS value
         FROM (
           SELECT
             CASE
               WHEN enterprise IS NULL OR btrim(enterprise) = '' THEN 'Sem empreendimento'
               ELSE btrim(enterprise)
             END AS clean_enterprise
           FROM tickets
           WHERE ($1::boolean OR source_active = TRUE)
         ) t
         GROUP BY lower(clean_enterprise)
         ORDER BY
           CASE WHEN lower(clean_enterprise) = 'sem empreendimento' THEN 1 ELSE 0 END,
           lower(min(clean_enterprise))`,
        [includeInactive],
      ),
      pool.query<{ block_name: string; enterprise_name: string }>(
        `SELECT min(btrim(block)) AS block_name,
                min(clean_enterprise) AS enterprise_name
         FROM (
           SELECT btrim(block) AS block,
                  CASE
                    WHEN enterprise IS NULL OR btrim(enterprise) = '' THEN 'Sem empreendimento'
                    ELSE btrim(enterprise)
                  END AS clean_enterprise
           FROM tickets
           WHERE ($1::boolean OR source_active = TRUE)
             AND btrim(block) <> ''
             AND (cardinality($2::text[]) = 0 OR lower(btrim(enterprise)) = ANY($2::text[]) OR ('sem empreendimento' = ANY($2::text[]) AND (enterprise IS NULL OR btrim(enterprise) = '')))
         ) t
         GROUP BY lower(btrim(block)), lower(clean_enterprise)
         ORDER BY lower(min(btrim(block))), lower(min(clean_enterprise))`,
        [includeInactive, selectedEnterprises],
      ),
      pool.query<{ value: string }>(
        `SELECT min(btrim(unit)) AS value FROM tickets
         WHERE ($1::boolean OR source_active = TRUE) AND btrim(unit) <> ''
           AND (cardinality($2::text[]) = 0 OR lower(btrim(enterprise)) = ANY($2::text[]) OR ('sem empreendimento' = ANY($2::text[]) AND (enterprise IS NULL OR btrim(enterprise) = '')))
           AND (
             cardinality($3::text[]) = 0
             OR lower(btrim(block)) = ANY($3::text[])
             OR (lower(btrim(block)) || '@@' || lower(COALESCE(NULLIF(btrim(enterprise), ''), 'sem empreendimento'))) = ANY($3::text[])
           )
         GROUP BY lower(btrim(unit)) ORDER BY lower(min(btrim(unit)))`,
        [includeInactive, selectedEnterprises, selectedBlocks],
      ),
      pool.query<{ value: string }>(
        `SELECT CASE WHEN source_subject_id = 16 THEN 'Assistência Técnica' ELSE min(btrim(subject)) END AS value
         FROM tickets
         WHERE ($1::boolean OR source_active = TRUE) AND (source_subject_id = 16 OR btrim(subject) <> '')
         GROUP BY (source_subject_id = 16),
                  CASE WHEN source_subject_id = 16 THEN 'Assistência Técnica' ELSE lower(btrim(subject)) END
         ORDER BY value`,
        [includeInactive],
      ),
      pool.query<{ value: string }>(
        `SELECT min(btrim(subsubject)) AS value FROM tickets
         WHERE ($1::boolean OR source_active = TRUE) AND btrim(subsubject) <> ''
         GROUP BY lower(btrim(subsubject)) ORDER BY lower(min(btrim(subsubject)))`,
        [includeInactive],
      ),
      pool.query<{ value: number }>(
        `SELECT generate_series(
           GREATEST(
             2000,
             LEAST(
               COALESCE(
                 (SELECT min(extract(year FROM opened_at)::int) FROM tickets WHERE opened_at <= now()),
                 extract(year FROM now())::int
               ),
               extract(year FROM now())::int
             )
           ),
           extract(year FROM now())::int
         )::int AS value`,
      ),
      dashboardFromYear
        ? pool.query<{ value: string; label: string }>(
          `SELECT value, label
           FROM (
             SELECT 'id:' || catalog.source_subject_id::text AS value,
                    catalog.source_subject_id::text || ' - ' || catalog.name AS label
             FROM cvcrm_subject_catalog catalog
             WHERE EXISTS (
               SELECT 1
               FROM tickets t
               WHERE t.source_subject_id = catalog.source_subject_id
                 AND ($1::boolean OR t.source_active = TRUE)
                 AND t.opened_at >= make_date($2::int, 1, 1)
             )
             UNION ALL
             SELECT 'no-subject', 'Chamado sem assunto'
             WHERE EXISTS (
               SELECT 1
               FROM tickets t
               WHERE ($1::boolean OR t.source_active = TRUE)
                 AND t.opened_at >= make_date($2::int, 1, 1)
                 AND NOT EXISTS (
                   SELECT 1
                   FROM cvcrm_subject_catalog catalog
                   WHERE catalog.source_subject_id = t.source_subject_id
                 )
             )
           ) available_subjects
           ORDER BY lower(label), value`,
          [includeInactive, dashboardFromYear.data],
        )
        : Promise.resolve({ rows: [] as { value: string; label: string }[] }),
    ])
    const blockCounts = new Map<string, number>()
    for (const row of blocks.rows) {
      const key = row.block_name.toLocaleLowerCase('pt-BR')
      blockCounts.set(key, (blockCounts.get(key) ?? 0) + 1)
    }
    const blockOptions = blocks.rows.map((row) => {
      const count = blockCounts.get(row.block_name.toLocaleLowerCase('pt-BR')) ?? 0
      return {
        value: count > 1 ? `${row.block_name}@@${row.enterprise_name}` : row.block_name,
        label: row.block_name,
        meta: row.enterprise_name,
      }
    })
    const distinctBlocks = Array.from(new Set(blocks.rows.map((row) => row.block_name)))
    const responsePayload = {
      enterprises: enterprises.rows.map((row) => row.value),
      blocks: distinctBlocks,
      blockOptions,
      units: units.rows.map((row) => row.value),
      subjects: subjects.rows.map((row) => row.value),
      subsubjects: subsubjects.rows.map((row) => row.value),
      years: years.rows.map((row) => row.value),
      dashboardSubjects: dashboardSubjects.rows,
    }
    filterOptionsCache.set(cacheKey, {
      expiresAt: Date.now() + 5 * 60 * 1000,
      data: responsePayload,
    })
    res.json(responsePayload)
  } catch (error) {
    next(error)
  }
})

router.get('/dashboard', async (req, res, next) => {
  const enterprises = parseRepeatedTextFilter(req.originalUrl, 'enterprise', 240)
  const blocks = parseRepeatedTextFilter(req.originalUrl, 'block', 120)
  const units = parseRepeatedTextFilter(req.originalUrl, 'unit', 120)
  const subjects = parseRepeatedTextFilter(req.originalUrl, 'subject', 240)
  const subsubjects = parseRepeatedTextFilter(req.originalUrl, 'subsubject', 240)
  const ticketTypes = parseRepeatedTextFilter(req.originalUrl, 'type', 20)
  const customer = z.string().trim().max(240).safeParse(req.query.customer ?? '')
  const fromYear = z.coerce.number().int().min(2000).max(2200).safeParse(req.query.fromYear ?? 2000)
  const referenceMonth = z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}$/)
    .optional()
    .safeParse(typeof req.query.referenceMonth === 'string' && req.query.referenceMonth ? req.query.referenceMonth : undefined)
  if ([enterprises, blocks, units, subjects, subsubjects, ticketTypes].some((filter) => filter === null) ||
    !customer.success || !fromYear.success || !referenceMonth.success ||
    (ticketTypes ?? []).some((type) => type !== 'client' && type !== 'condominium' && type !== 'internal')) {
    res.status(400).json({ error: 'Um ou mais filtros do dashboard são inválidos.' })
    return
  }
  const selectedEnterprises = enterprises ?? []
  const selectedBlocks = blocks ?? []
  const selectedUnits = units ?? []
  const selectedSubjects = subjects ?? []
  const selectedSubsubjects = subsubjects ?? []
  const selectedTicketTypes = ticketTypes ?? []
  const customerTokens = tokenizeSearchPatterns(customer.data)
  const targetMonth = referenceMonth.data ?? null
  const isFresh = req.query.fresh === 'true' || req.headers['cache-control'] === 'no-cache'

  const cacheKey = [
    selectedEnterprises.slice().sort().join(','),
    selectedBlocks.slice().sort().join(','),
    selectedUnits.slice().sort().join(','),
    customerTokens.join(','),
    selectedSubjects.slice().sort().join(','),
    selectedSubsubjects.slice().sort().join(','),
    selectedTicketTypes.slice().sort().join(','),
    fromYear.data,
    targetMonth ?? '',
  ].join('|')

  if (!isFresh) {
    const cached = dashboardCache.get(cacheKey)
    if (cached && cached.expiresAt > Date.now()) {
      res.setHeader('Server-Timing', 'db;dur=0;desc="cache hit"')
      res.json({ dashboard: cached.data })
      return
    }
  }

  const queryStart = Date.now()

  try {
    const result = await pool.query<{
      active_total: number
      created_this_month: number
      completed_this_month: number
      canceled_this_month: number
      balance_this_month: number
      average_days: number | null
      average_days_this_month: number | null
      last_updated: Date | null
      active_by_enterprise: Array<{ enterprise: string; clients: number; condominiums: number; internals: number; total: number }>
      status_summary: Array<{ enterprise: string; status: string; count: number }>
      months: Array<{ month: string; year: number; created: number; completed: number; canceled: number; balance: number }>
    }>(
      `WITH filtered AS (
         SELECT t.source_id, t.source_active, t.source_status_name, t.source_modified_at, t.opened_at,
                t.enterprise, t.block, t.unit, t.source_creator_name,
                CASE
                  WHEN btrim(t.block) <> '' AND btrim(t.unit) <> '' THEN 'client'
                  WHEN btrim(t.block) = '' AND btrim(t.unit) = '' AND btrim(t.enterprise) <> ''
                    AND strpos(lower(t.source_creator_name), lower(btrim(t.enterprise))) > 0 THEN 'condominium'
                  ELSE 'internal'
                END AS ticket_type
         FROM tickets t
         WHERE (
           t.opened_at >= make_date($8::int, 1, 1)
           OR (NOT t.source_active AND t.source_modified_at >= make_date($8::int, 1, 1))
           OR ($9::text IS NOT NULL AND $9::text <> '' AND NOT t.source_active AND t.source_modified_at >= ($9::text || '-01')::date)
         )
           AND (cardinality($1::text[]) = 0 OR lower(btrim(COALESCE(t.enterprise, ''))) = ANY($1::text[]) OR ('sem empreendimento' = ANY($1::text[]) AND (t.enterprise IS NULL OR btrim(t.enterprise) = '')))
           AND (
             cardinality($2::text[]) = 0
             OR lower(btrim(t.block)) = ANY($2::text[])
             OR (lower(btrim(t.block)) || '@@' || lower(COALESCE(NULLIF(btrim(t.enterprise), ''), 'sem empreendimento'))) = ANY($2::text[])
           )
           AND (cardinality($3::text[]) = 0 OR lower(btrim(t.unit)) = ANY($3::text[]))
           AND (
             cardinality($4::text[]) = 0
             OR NOT EXISTS (
               SELECT 1
               FROM unnest($4::text[]) AS tok(pattern)
               WHERE ${sqlUnaccentLower("COALESCE(t.customer_name, '')")} NOT LIKE tok.pattern
             )
           )
           AND (cardinality($5::text[]) = 0 OR
             (EXISTS (
               SELECT 1
               FROM cvcrm_subject_catalog catalog
               WHERE catalog.source_subject_id = t.source_subject_id
                 AND ('id:' || catalog.source_subject_id::text) = ANY($5::text[])
             )) OR
             ('no-subject' = ANY($5::text[]) AND NOT EXISTS (
               SELECT 1
               FROM cvcrm_subject_catalog catalog
               WHERE catalog.source_subject_id = t.source_subject_id
             )))
           AND (cardinality($6::text[]) = 0 OR lower(btrim(t.subsubject)) = ANY($6::text[]))
       ),
       selected_tickets AS (
         SELECT * FROM filtered
         WHERE (cardinality($7::text[]) = 0 OR ticket_type = ANY($7::text[]))
       ),
       terminal_events AS (
         SELECT h.ticket_id,
                h.created_at AT TIME ZONE '${APP_TIMEZONE}' AS event_at,
                lower(COALESCE(h.details->>'to', '')) ~ 'finalizad[oa]'
                  AND lower(COALESCE(h.details->>'to', '')) !~ 'cancelad[oa]' AS is_completed,
                lower(COALESCE(h.details->>'to', '')) ~ 'cancelad[oa]' AS is_canceled,
                t.opened_at
         FROM ticket_activity_history h
         JOIN selected_tickets t ON t.source_id = h.ticket_id
         WHERE h.event_type = 'stage_changed'
           AND lower(COALESCE(h.details->>'to', '')) ~ '(finalizad[oa]|cancelad[oa])'
           AND lower(COALESCE(h.details->>'from', '')) !~ '(finalizad[oa]|cancelad[oa])'
       ),
       snapshot_closures AS (
         SELECT t.source_id AS ticket_id,
                t.source_modified_at AS event_at,
                lower(t.source_status_name) ~ 'finalizad[oa]'
                  AND lower(t.source_status_name) !~ 'cancelad[oa]' AS is_completed,
                lower(t.source_status_name) ~ 'cancelad[oa]' AS is_canceled,
                t.opened_at
         FROM selected_tickets t
         WHERE NOT t.source_active
           AND t.source_modified_at IS NOT NULL
           AND lower(t.source_status_name) ~ '(finalizad[oa]|cancelad[oa])'
           AND t.source_id NOT IN (SELECT te.ticket_id FROM terminal_events te WHERE te.ticket_id IS NOT NULL)
       ),
       closures AS (
         SELECT ticket_id, event_at, is_completed, is_canceled, opened_at FROM terminal_events
         UNION ALL
         SELECT ticket_id, event_at, is_completed, is_canceled, opened_at FROM snapshot_closures
       ),
       active_enterprises AS (
         SELECT COALESCE(NULLIF(btrim(enterprise), ''), 'Sem empreendimento') AS enterprise,
                count(*) FILTER (WHERE ticket_type = 'client')::int AS clients,
                count(*) FILTER (WHERE ticket_type = 'condominium')::int AS condominiums,
                count(*) FILTER (WHERE ticket_type = 'internal')::int AS internals,
                count(*)::int AS total
         FROM selected_tickets
         WHERE source_active
         GROUP BY COALESCE(NULLIF(btrim(enterprise), ''), 'Sem empreendimento')
       ),
       status_counts AS (
         SELECT COALESCE(NULLIF(btrim(t.enterprise), ''), 'Sem empreendimento') AS enterprise,
                t.source_status_name AS status,
                count(*)::int AS count
         FROM selected_tickets t
         WHERE t.source_active
         GROUP BY COALESCE(NULLIF(btrim(t.enterprise), ''), 'Sem empreendimento'), t.source_status_name
       ),
       year_months AS (
         SELECT month_start::date
         FROM generate_series(
           make_date($8::int, 1, 1)::timestamp,
           date_trunc('month', now() AT TIME ZONE 'America/Sao_Paulo'),
           interval '1 month'
         ) AS months(month_start)
       ),
       monthly_flow AS (
         SELECT date_trunc('month', opened_at)::date AS month_start,
                count(*)::int AS created,
                0::int AS completed,
                0::int AS canceled
         FROM selected_tickets
         GROUP BY date_trunc('month', opened_at)::date
         UNION ALL
         SELECT date_trunc('month', event_at)::date,
                0, count(*) FILTER (WHERE is_completed)::int, count(*) FILTER (WHERE is_canceled)::int
         FROM closures
         GROUP BY date_trunc('month', event_at)::date
       ),
       monthly_totals AS (
         SELECT month_start, sum(created)::int AS created,
                sum(completed)::int AS completed, sum(canceled)::int AS canceled
         FROM monthly_flow GROUP BY month_start
       ),
       monthly_rows AS (
         SELECT m.month_start,
                COALESCE(f.created, 0)::int AS created,
                COALESCE(f.completed, 0)::int AS completed,
                COALESCE(f.canceled, 0)::int AS canceled,
                (COALESCE(f.created, 0) - COALESCE(f.completed, 0) - COALESCE(f.canceled, 0))::int AS balance
         FROM year_months m
         LEFT JOIN monthly_totals f USING (month_start)
       ),
       current_month AS (
         SELECT date_trunc('month', CASE
           WHEN $9::text IS NOT NULL AND $9::text <> '' THEN ($9::text || '-01')::date
           ELSE (now() AT TIME ZONE 'America/Sao_Paulo')::date
         END)::date AS month_start
       ),
       month_aggregates AS (
         SELECT
           count(*) FILTER (WHERE t.source_active)::int AS active_total,
           count(*) FILTER (WHERE t.opened_at >= c.month_start AND t.opened_at < c.month_start + interval '1 month')::int AS created_this_month
         FROM current_month c
         CROSS JOIN selected_tickets t
         GROUP BY c.month_start
       ),
       closures_aggregates AS (
         SELECT
           count(*) FILTER (WHERE e.is_completed AND e.event_at >= c.month_start AND e.event_at < c.month_start + interval '1 month')::int AS completed_this_month,
           count(*) FILTER (WHERE e.is_canceled AND e.event_at >= c.month_start AND e.event_at < c.month_start + interval '1 month')::int AS canceled_this_month,
           avg(GREATEST(0, extract(epoch FROM (e.event_at - e.opened_at)) / 86400)) FILTER (
             WHERE e.is_completed AND e.opened_at IS NOT NULL AND e.event_at >= e.opened_at - interval '1 day'
               AND e.event_at >= c.month_start AND e.event_at < c.month_start + interval '1 month'
           )::float AS average_days_this_month,
           avg(GREATEST(0, extract(epoch FROM (e.event_at - e.opened_at)) / 86400)) FILTER (
             WHERE e.is_completed AND e.opened_at IS NOT NULL AND e.event_at >= e.opened_at - interval '1 day'
           )::float AS average_days
         FROM current_month c
         CROSS JOIN closures e
         GROUP BY c.month_start
       )
       SELECT
         COALESCE(ma.active_total, 0)::int AS active_total,
         COALESCE(ma.created_this_month, 0)::int AS created_this_month,
         COALESCE(ca.completed_this_month, 0)::int AS completed_this_month,
         COALESCE(ca.canceled_this_month, 0)::int AS canceled_this_month,
         (COALESCE(ma.created_this_month, 0) - COALESCE(ca.completed_this_month, 0) - COALESCE(ca.canceled_this_month, 0))::int AS balance_this_month,
         ca.average_days_this_month,
         ca.average_days,
         to_char(c.month_start, 'YYYY-MM') AS selected_month_key,
         to_char(c.month_start, 'MM/YYYY') AS selected_month_label,
         (SELECT last_finished_at FROM ticket_sync_state WHERE id = 1) AS last_updated,
         COALESCE((SELECT json_agg(row_to_json(a) ORDER BY a.enterprise) FROM active_enterprises a), '[]'::json) AS active_by_enterprise,
         COALESCE((SELECT json_agg(row_to_json(s) ORDER BY s.enterprise, s.status) FROM status_counts s), '[]'::json) AS status_summary,
         COALESCE((SELECT json_agg(json_build_object(
             'month', to_char(month_start, 'YYYY-MM-DD'),
             'year', extract(year FROM month_start)::int,
             'created', created, 'completed', completed, 'canceled', canceled, 'balance', balance
           ) ORDER BY month_start) FROM monthly_rows), '[]'::json) AS months
       FROM current_month c
       LEFT JOIN month_aggregates ma ON TRUE
       LEFT JOIN closures_aggregates ca ON TRUE`,
      [
        selectedEnterprises, selectedBlocks, selectedUnits, customerTokens, selectedSubjects, selectedSubsubjects,
        selectedTicketTypes, fromYear.data, targetMonth,
      ],
    )
    const queryDuration = Date.now() - queryStart
    console.log(`[dashboard] /api/tickets/dashboard executado em ${queryDuration}ms`)
    res.setHeader('Server-Timing', `db;dur=${queryDuration}`)
    const payload = {
      ...result.rows[0],
      query_ms: queryDuration,
    }
    dashboardCache.set(cacheKey, {
      expiresAt: Date.now() + 2 * 60 * 1000,
      data: payload,
    })
    res.json({
      dashboard: payload,
    })
  } catch (error) {
    next(error)
  }
})

router.get('/', async (req, res, next) => {
  const search = z.string().trim().max(100).catch('').parse(req.query.search)
  const idSearch = req.query.searchMode === 'id'
  const keywordMode: 'any' | 'all' = req.query.keywordMode === 'all' ? 'all' : 'any'
  const rawKeywords = parseRepeatedTextFilter(req.originalUrl, 'keyword', 100)
  const includeInactive = z.boolean().catch(false).parse(req.query.includeInactive === 'true')
  const selectedEnterprises = parseTextFilter(req.query.enterprise, 240)
  const selectedBlocks = parseTextFilter(req.query.block, 120)
  const selectedUnits = parseTextFilter(req.query.unit, 120)
  const selectedSubjects = parseTextFilter(req.query.subject, 240)
  const selectedSubsubjects = parseTextFilter(req.query.subsubject, 240)
  const selectedStatuses = parseTextFilter(req.query.status, 240)
  const ticketTypes = parseRepeatedTextFilter(req.originalUrl, 'type', 20)
  if (
    rawKeywords === null ||
    selectedEnterprises === null ||
    selectedBlocks === null ||
    selectedUnits === null ||
    selectedSubjects === null ||
    selectedSubsubjects === null ||
    selectedStatuses === null ||
    ticketTypes === null ||
    ticketTypes.some((type) => type !== 'client' && type !== 'condominium' && type !== 'internal')
  ) {
    res.status(400).json({ error: 'Um ou mais filtros de chamados são inválidos.' })
    return
  }
  const keywords = rawKeywords.map((kw) => kw.trim()).filter(Boolean).slice(0, 30)
  const keywordTokenGroups = keywords
    .map((kw) => tokenizeSearchPatterns(kw))
    .filter((tokens) => tokens.length > 0)
  const keywordWordGroups = keywords
    .map((kw) => ({
      raw: kw,
      words: tokenizeSearchWords(kw),
      phoneDigits: kw.replace(/\D/g, ''),
      isPhone: !idSearch && kw.replace(/\D/g, '').length >= 3 && /^[\d\s()+.-]+$/.test(kw),
    }))
    .filter((entry) => entry.words.length > 0)

  const phoneDigits = search.replace(/\D/g, '')
  const phoneLookup = !idSearch && phoneDigits.length >= 3 && /^[\d\s()+.-]+$/.test(search)
  const keywordPhoneDigits = keywordWordGroups.filter((k) => k.isPhone).map((k) => k.phoneDigits)
  const anyPhoneLookup = phoneLookup || keywordPhoneDigits.length > 0
  if (phoneLookup && !isPersonalDataEncryptionConfigured()) {
    res.status(503).json({ error: 'A busca por telefone exige a chave de criptografia de dados pessoais no servidor.' })
    return
  }
  const customerName = z.string().trim().max(160).catch('').parse(req.query.customerName)
  const requestedId = req.query.id === undefined
    ? null
    : ticketIdSchema.safeParse(req.query.id)
  if (requestedId && !requestedId.success) {
    res.status(400).json({ error: 'Identificador de chamado inválido.' })
    return
  }
  const searchTokens = tokenizeSearchPatterns(search)
  const searchWords = tokenizeSearchWords(search)
  const customerTokens = tokenizeSearchPatterns(customerName)
  const phoneToken = phoneLookup ? fingerprintPhoneQuery(phoneDigits) : ''
  const keywordPhoneTokens =
    keywordPhoneDigits.length > 0 && isPersonalDataEncryptionConfigured()
      ? keywordPhoneDigits.map((digits) => fingerprintPhoneQuery(digits))
      : []

  const searchableTicketSql = sqlUnaccentLower(`
    COALESCE(t.source_id::text, '') || ' ' ||
    COALESCE(t.protocol, '') || ' ' ||
    COALESCE(t.customer_name, '') || ' ' ||
    COALESCE(t.enterprise, '') || ' ' ||
    COALESCE(t.block, '') || ' ' ||
    COALESCE(t.unit, '') || ' ' ||
    COALESCE(t.subject, '') || ' ' ||
    COALESCE(t.subsubject, '') || ' ' ||
    COALESCE(t.description, '')
  `)

  try {
    const result = await pool.query<{
      source_id: string
      protocol: string
      source_active: boolean
      source_status_id: number | null
      source_status_name: string
      source_modified_at: Date | null
      opened_at: Date | null
      opened_date: string | null
      source_subject_id: number | null
      source_subsubject_id: number | null
      delivery_date: string | null
      warranty_years: number | null
      customer_name: string
      customer_phone_ciphertext: string | null
      subject: string
      subsubject: string
      description: string
      enterprise: string
      block: string
      unit: string
      source_creator_name: string
      priority: string
      local_due_at: Date | null
      estimated_cost: string | null
      actual_cost: string | null
      background_color: string | null
      text_color: string | null
      comment_count: number
      subtask_count: number
      completed_subtask_count: number
      programming_count: number
      custom_tags: Array<{ id: string; name: string; color: string }>
    }>(
      `SELECT t.source_id, t.protocol, t.source_active, t.source_status_id, t.source_status_name,
              t.source_modified_at, t.opened_at, t.opened_at::date::text AS opened_date,
              t.source_subject_id, t.source_subsubject_id,
              ei.condominium_delivery_date::text AS delivery_date, warranty.warranty_years,
              t.customer_name, t.customer_phone_ciphertext,
              t.subject, t.subsubject, t.description, t.enterprise, t.block, t.unit, t.source_creator_name, t.priority,
              t.local_due_at, t.estimated_cost::text, t.actual_cost::text,
              s.background_color, s.text_color,
              (SELECT count(*)::int FROM ticket_comments c WHERE c.ticket_id = t.source_id) AS comment_count,
              (SELECT count(*)::int FROM ticket_subtasks st WHERE st.ticket_id = t.source_id) AS subtask_count,
              (SELECT count(*)::int FROM ticket_subtasks st WHERE st.ticket_id = t.source_id AND st.is_done) AS completed_subtask_count,
              (SELECT count(*)::int FROM ticket_programming p WHERE p.ticket_id = t.source_id) AS programming_count,
              COALESCE((
                SELECT json_agg(json_build_object('id', tag.id::text, 'name', tag.name, 'color', tag.color) ORDER BY lower(tag.name))
                FROM ticket_tag_assignments assigned
                JOIN ticket_tags tag ON tag.id = assigned.tag_id
                WHERE assigned.ticket_id = t.source_id
              ), '[]'::json) AS custom_tags
       FROM tickets t
       LEFT JOIN ticket_workflow_stages s ON s.source_status_id = t.source_status_id
       LEFT JOIN enterprise_information ei ON ei.enterprise_key = lower(btrim(t.enterprise))
       LEFT JOIN LATERAL (
         SELECT w.warranty_years
         FROM warranty_subsubjects w
         WHERE w.source_subject_id = COALESCE(t.source_subject_id, 16)
           AND (
             (t.source_subsubject_id IS NOT NULL AND w.source_subsubject_id = t.source_subsubject_id)
             OR (t.source_subsubject_id IS NULL AND lower(w.name) = lower(t.subsubject))
           )
         ORDER BY CASE WHEN w.source_subsubject_id = t.source_subsubject_id THEN 0 ELSE 1 END
         LIMIT 1
       ) warranty ON TRUE
       WHERE ($9::boolean OR t.source_active = TRUE)
         AND (
           cardinality($1::text[]) = 0
           OR NOT EXISTS (
             SELECT 1
             FROM unnest($1::text[]) AS tok(pattern)
             WHERE ${searchableTicketSql} NOT LIKE tok.pattern
           )
           OR ($10::boolean AND (t.customer_phone_tokens @> ARRAY[$14::text]
             OR (t.customer_phone_tokens IS NULL AND t.customer_phone_ciphertext IS NOT NULL)))
         )
         AND (
           jsonb_array_length($16::jsonb) = 0
           OR (
             $17::text = 'any'
             AND (
               EXISTS (
                 SELECT 1
                 FROM jsonb_array_elements($16::jsonb) AS grp(tokens)
                 WHERE NOT EXISTS (
                   SELECT 1
                   FROM jsonb_array_elements_text(grp.tokens) AS tok(pattern)
                   WHERE ${searchableTicketSql} NOT LIKE tok.pattern
                 )
               )
               OR (cardinality($18::text[]) > 0 AND (
                 t.customer_phone_tokens && $18::text[]
                 OR (t.customer_phone_tokens IS NULL AND t.customer_phone_ciphertext IS NOT NULL)
               ))
             )
           )
           OR (
             $17::text = 'all'
             AND NOT EXISTS (
               SELECT 1
               FROM jsonb_array_elements($16::jsonb) AS grp(tokens)
               WHERE EXISTS (
                 SELECT 1
                 FROM jsonb_array_elements_text(grp.tokens) AS tok(pattern)
                 WHERE ${searchableTicketSql} NOT LIKE tok.pattern
               )
             )
           )
         )
         AND (
           $13 <> 'id'
           OR cardinality($1::text[]) = 0
           OR NOT EXISTS (
             SELECT 1
             FROM unnest($1::text[]) AS tok(pattern)
             WHERE ${sqlUnaccentLower("COALESCE(t.source_id::text, '') || ' ' || COALESCE(t.protocol, '')")} NOT LIKE tok.pattern
           )
         )
         AND (cardinality($11::text[]) = 0 OR
           CASE
             WHEN btrim(t.block) <> '' AND btrim(t.unit) <> '' THEN 'client'
             WHEN btrim(t.block) = '' AND btrim(t.unit) = '' AND btrim(t.enterprise) <> ''
               AND strpos(lower(t.source_creator_name), lower(btrim(t.enterprise))) > 0 THEN 'condominium'
             ELSE 'internal'
           END = ANY($11::text[]))
         AND (cardinality($2::text[]) = 0 OR lower(btrim(COALESCE(t.enterprise, ''))) = ANY($2::text[]) OR ('sem empreendimento' = ANY($2::text[]) AND (t.enterprise IS NULL OR btrim(t.enterprise) = '')))
         AND (
           cardinality($3::text[]) = 0
           OR lower(btrim(t.block)) = ANY($3::text[])
           OR (lower(btrim(t.block)) || '@@' || lower(COALESCE(NULLIF(btrim(t.enterprise), ''), 'sem empreendimento'))) = ANY($3::text[])
         )
         AND (cardinality($4::text[]) = 0 OR lower(btrim(t.unit)) = ANY($4::text[]))
         AND (
           cardinality($5::text[]) = 0
           OR NOT EXISTS (
             SELECT 1
             FROM unnest($5::text[]) AS tok(pattern)
             WHERE ${sqlUnaccentLower("COALESCE(t.customer_name, '')")} NOT LIKE tok.pattern
           )
         )
         AND (cardinality($6::text[]) = 0 OR (t.source_subject_id = 16 AND 'assistência técnica' = ANY($6::text[]))
           OR lower(btrim(t.subject)) = ANY($6::text[]))
         AND (cardinality($7::text[]) = 0 OR lower(btrim(t.subsubject)) = ANY($7::text[]))
         AND (cardinality($15::text[]) = 0 OR t.source_status_id::text = ANY($15::text[]) OR lower(btrim(t.source_status_name)) = ANY($15::text[]))
         AND ($8::bigint IS NULL OR t.source_id = $8)
       ORDER BY CASE WHEN $12 <> '' AND t.source_id::text = $12 THEN 0 ELSE 1 END,
                t.opened_at ASC NULLS LAST, t.protocol
       LIMIT 3500`,
      [
        searchTokens, selectedEnterprises, selectedBlocks, selectedUnits, customerTokens, selectedSubjects, selectedSubsubjects,
        requestedId?.success ? requestedId.data : null,
        includeInactive,
        phoneLookup,
        ticketTypes,
        search,
        idSearch ? 'id' : '',
        phoneToken,
        selectedStatuses,
        JSON.stringify(keywordTokenGroups),
        keywordMode,
        keywordPhoneTokens,
      ],
    )

    const matchedTickets = anyPhoneLookup
      ? result.rows.filter((ticket) => {
        const haystack = normalizeForSearch(
          [
            ticket.source_id,
            ticket.protocol,
            ticket.customer_name,
            ticket.enterprise,
            ticket.block,
            ticket.unit,
            ticket.subject,
            ticket.subsubject,
            ticket.description,
          ].join(' '),
        )
        const decryptedPhone = ticket.customer_phone_ciphertext && isPersonalDataEncryptionConfigured()
          ? decryptPersonalData(ticket.customer_phone_ciphertext, 'ticket-phone').replace(/\D/g, '')
          : ''

        if (phoneLookup) {
          const matchesText = searchWords.length > 0 && searchWords.every((word) => haystack.includes(word))
          const matchesPhone = Boolean(decryptedPhone && decryptedPhone.includes(phoneDigits))
          if (!matchesText && !matchesPhone) return false
        }

        if (keywordWordGroups.length > 0) {
          const matchesChip = (chip: (typeof keywordWordGroups)[number]) => {
            const matchesChipText = chip.words.every((w) => haystack.includes(w))
            const matchesChipPhone = chip.isPhone && Boolean(decryptedPhone && decryptedPhone.includes(chip.phoneDigits))
            return matchesChipText || matchesChipPhone
          }
          const ok = keywordMode === 'all'
            ? keywordWordGroups.every(matchesChip)
            : keywordWordGroups.some(matchesChip)
          if (!ok) return false
        }

        return true
      })
      : result.rows

    res.json({
      tickets: matchedTickets.map((ticket) => ({
        id: ticket.source_id,
        protocol: ticket.protocol,
        statusId: ticket.source_status_id,
        status: ticket.source_status_name,
        sourceActive: ticket.source_active,
        sourceModifiedAt: ticket.source_modified_at,
        openedAt: ticket.opened_at,
        openSeconds: ticket.opened_at ? Math.max(0, Math.floor((Date.now() - ticket.opened_at.valueOf()) / 1000)) : null,
        customerName: ticket.customer_name,
        customerPhone: ticket.customer_phone_ciphertext && isPersonalDataEncryptionConfigured()
          ? decryptPersonalData(ticket.customer_phone_ciphertext, 'ticket-phone')
          : null,
        subject: ticket.source_subject_id === 16 ? 'Assistência Técnica' : ticket.subject,
        subsubject: ticket.subsubject,
        warranty: evaluateTicketWarranty({
          subjectId: ticket.source_subject_id,
          subject: ticket.subject,
          openedDate: ticket.opened_date,
          deliveryDate: ticket.delivery_date,
          warrantyYears: ticket.warranty_years === null ? null : Number(ticket.warranty_years),
        }),
        description: ticket.description,
        enterprise: ticket.enterprise,
        block: ticket.block,
        unit: ticket.unit,
        tags: [
          ...(ticket.block.trim() && ticket.unit.trim()
            ? [{ id: 'system-client', name: 'Cliente', color: '#3178a8' }]
            : !ticket.block.trim() && !ticket.unit.trim() && ticket.enterprise.trim() &&
              ticket.source_creator_name.toLocaleLowerCase('pt-BR').includes(ticket.enterprise.toLocaleLowerCase('pt-BR'))
              ? [{ id: 'system-condominium', name: 'Condomínio', color: '#7862a8' }]
              : [{ id: 'system-internal', name: 'Interno', color: '#64748b' }]),
          ...ticket.custom_tags,
        ],
        priority: ticket.priority,
        localDueAt: ticket.local_due_at,
        estimatedCost: ticket.estimated_cost,
        actualCost: ticket.actual_cost,
        backgroundColor: ticket.background_color,
        textColor: ticket.text_color,
        commentCount: ticket.comment_count,
        subtaskCount: ticket.subtask_count,
        completedSubtaskCount: ticket.completed_subtask_count,
        programmingCount: ticket.programming_count,
      })),
    })
  } catch (error) {
    next(error)
  }
})

router.get('/completion-terms', async (_req, res, next) => {
  try {
    const result = await pool.query(
      `SELECT a.id, a.ticket_id, a.file_name, a.file_size, a.created_at, a.uploaded_by,
              COALESCE(u.display_name, 'Usuário removido') AS uploaded_by_name
       FROM ticket_attachments a
       JOIN tickets t ON t.source_id = a.ticket_id
       LEFT JOIN users u ON u.id = a.uploaded_by
       WHERE a.file_name LIKE 'termo-finalizacao-%' AND a.content_type = 'application/pdf'
       ORDER BY a.created_at DESC, a.id`,
    )
    res.json({ terms: result.rows })
  } catch (error) {
    next(error)
  }
})

router.patch('/:id/management', async (req, res, next) => {
  const ticketId = ticketIdSchema.safeParse(req.params.id)
  const parsed = managementSchema.safeParse(req.body)
  if (!ticketId.success || !parsed.success) {
    res.status(400).json({ error: 'Prazo ou custos inválidos.' })
    return
  }

  try {
    const result = await pool.query(
      `UPDATE tickets SET local_due_at = $1, estimated_cost = $2, actual_cost = $3, updated_at = now()
       WHERE source_id = $4 AND source_active = TRUE RETURNING source_id`,
      [parsed.data.localDueAt, parsed.data.estimatedCost, parsed.data.actualCost, ticketId.data],
    )
    if (!result.rowCount) {
      res.status(404).json({ error: 'Chamado ativo não encontrado.' })
      return
    }
    void broadcastSyncEvent({ scope: 'tickets', action: 'enterprise-address' })
    res.status(204).end()
  } catch (error) {
    next(error)
  }
})

router.get('/:id/comments', async (req, res, next) => {
  const ticketId = ticketIdSchema.safeParse(req.params.id)
  if (!ticketId.success) {
    res.status(400).json({ error: 'Identificador de chamado inválido.' })
    return
  }

  try {
    const result = await pool.query<{
      id: string
      body: string
      created_at: Date
      updated_at: Date
      parent_comment_id: string | null
      author_id: string
      author_name: string
      mentions: Array<{ id: string; name: string; email: string }>
    }>(
      `SELECT c.id, c.body, c.created_at, c.updated_at, c.parent_comment_id,
              u.id AS author_id, u.display_name AS author_name,
              COALESCE((
                SELECT json_agg(json_build_object('id', mentioned.id, 'name', mentioned.display_name, 'email', mentioned.email))
                FROM ticket_comment_mentions cm
                JOIN users mentioned ON mentioned.id = cm.user_id
                WHERE cm.comment_id = c.id
              ), '[]'::json) AS mentions
       FROM ticket_comments c
       JOIN users u ON u.id = c.author_id
       WHERE c.ticket_id = $1
       ORDER BY c.created_at, c.id`,
      [ticketId.data],
    )
    res.json({ comments: result.rows })
  } catch (error) {
    next(error)
  }
})

router.get('/:id/history', async (req, res, next) => {
  const ticketId = ticketIdSchema.safeParse(req.params.id)
  if (!ticketId.success) {
    res.status(400).json({ error: 'Identificador de chamado inválido.' })
    return
  }
  try {
    const result = await pool.query(
      `SELECT h.id, h.event_type, h.summary, h.details, h.created_at,
              COALESCE(u.display_name, 'Sistema CVCRM') AS actor_name
       FROM ticket_activity_history h
       LEFT JOIN users u ON u.id = h.actor_id
       WHERE h.ticket_id = $1
       ORDER BY h.created_at DESC, h.id DESC
       LIMIT 100`,
      [ticketId.data],
    )
    res.json({ history: result.rows })
  } catch (error) {
    next(error)
  }
})

router.get('/:id/attachments', async (req, res, next) => {
  const ticketId = ticketIdSchema.safeParse(req.params.id)
  if (!ticketId.success) {
    res.status(400).json({ error: 'Identificador de chamado inválido.' })
    return
  }
  try {
    const result = await pool.query(
      `SELECT a.id, a.file_name, a.content_type, a.file_size, a.created_at, a.uploaded_by,
              COALESCE(u.display_name, 'Usuário removido') AS uploaded_by_name
       FROM ticket_attachments a
       LEFT JOIN users u ON u.id = a.uploaded_by
       WHERE a.ticket_id = $1
         AND NOT (a.file_name LIKE 'termo-finalizacao-%' AND a.content_type = 'application/pdf')
         AND NOT EXISTS (
           SELECT 1
           FROM ticket_visits v
           WHERE v.ticket_id = a.ticket_id
             AND (v.declaration_attachment_id = a.id OR v.report_attachment_id = a.id)
         )
       ORDER BY a.created_at, a.id`,
      [ticketId.data],
    )
    res.json({ attachments: result.rows })
  } catch (error) {
    next(error)
  }
})

router.post('/:id/attachments', async (req, res, next) => {
  const ticketId = ticketIdSchema.safeParse(req.params.id)
  const parsed = z.object({
    fileName: z.string().trim().min(1).max(255),
    contentType: z.string().trim().min(1).max(150),
    contentBase64: z.string().min(4).max(7_000_000),
  }).safeParse(req.body)
  if (!ticketId.success || !parsed.success) {
    res.status(400).json({ error: 'Arquivo inválido ou maior que o limite permitido.' })
    return
  }

  const safeName = parsed.data.fileName.replace(/[^\p{L}\p{N}._ ()-]/gu, '_')
  const contentType = parsed.data.contentType.toLowerCase()
  const allowedTypes = new Set([
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'text/plain',
    'text/csv',
    'image/jpeg',
    'image/png',
    'image/webp',
    'application/zip',
    'application/octet-stream',
  ])
  const content = Buffer.from(parsed.data.contentBase64, 'base64')
  if (!safeName || !allowedTypes.has(contentType) || content.length === 0 ||
    content.length > 5 * 1024 * 1024 ||
    content.toString('base64') !== parsed.data.contentBase64) {
    res.status(400).json({ error: 'Tipo de arquivo não permitido ou arquivo maior que 5 MiB.' })
    return
  }

  // 2.3: Validação de assinatura binária (magic bytes) para prevenir arquivos maliciosos mascarados
  const binaryTypes = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'] as const
  if (binaryTypes.includes(contentType as any)) {
    const signatureCheck = validateBinaryFileSignature(content, contentType, binaryTypes)
    if (!signatureCheck.valid) {
      res.status(400).json({ error: 'O conteúdo binário do arquivo não corresponde ao formato declarado.' })
      return
    }
  }

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const ticket = await client.query<{ protocol: string }>(
      'SELECT protocol FROM tickets WHERE source_id = $1 AND source_active = TRUE FOR UPDATE',
      [ticketId.data],
    )
    if (!ticket.rowCount) {
      await client.query('ROLLBACK')
      res.status(404).json({ error: 'Chamado ativo não encontrado.' })
      return
    }
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO ticket_attachments
         (ticket_id, uploaded_by, file_name, content_type, file_size, content)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id`,
      [ticketId.data, req.session.user!.id, safeName, contentType, content.length, content],
    )
    await recordTicketActivity(client, ticketId.data, req.session.user!.id, 'attachment_added', `Anexou o arquivo "${safeName}".`, {
      attachmentId: inserted.rows[0].id,
      fileName: safeName,
      fileSize: content.length,
    })
    await client.query('COMMIT')
    res.status(201).json({ id: inserted.rows[0].id })
  } catch (error) {
    await client.query('ROLLBACK')
    next(error)
  } finally {
    client.release()
  }
})

router.get('/:id/attachments/:attachmentId', async (req, res, next) => {
  const ticketId = ticketIdSchema.safeParse(req.params.id)
  const attachmentId = ticketIdSchema.safeParse(req.params.attachmentId)
  if (!ticketId.success || !attachmentId.success) {
    res.status(400).json({ error: 'Identificador inválido.' })
    return
  }
  try {
    const result = await pool.query<{
      file_name: string
      content_type: string
      content: Buffer
    }>(
      `SELECT file_name, content_type, content FROM ticket_attachments
       WHERE id = $1 AND ticket_id = $2`,
      [attachmentId.data, ticketId.data],
    )
    const attachment = result.rows[0]
    if (!attachment) {
      res.status(404).json({ error: 'Anexo não encontrado.' })
      return
    }
    const asciiName = attachment.file_name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_')
    const isDownload = req.query.download === '1'
    res.setHeader('Content-Type', attachment.content_type)
    res.setHeader('Content-Disposition', `${isDownload ? 'attachment' : 'inline'}; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(attachment.file_name)}`)
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.send(attachment.content)
  } catch (error) {
    next(error)
  }
})

router.get('/:id/cv-attachment-view', async (req, res, next) => {
  const ticketId = ticketIdSchema.safeParse(req.params.id)
  if (!ticketId.success) {
    res.status(400).json({ error: 'Identificador de chamado inválido.' })
    return
  }
  const fileUrl = typeof req.query.url === 'string' ? req.query.url.trim() : ''
  if (!fileUrl) {
    res.status(400).json({ error: 'URL do anexo não informada.' })
    return
  }
  let parsedUrl: URL
  try {
    parsedUrl = new URL(fileUrl)
  } catch {
    res.status(400).json({ error: 'URL inválida.' })
    return
  }
  if (parsedUrl.protocol !== 'https:' || (!parsedUrl.hostname.endsWith('.cvcrm.com.br') && parsedUrl.hostname !== 'cvcrm.com.br')) {
    res.status(400).json({ error: 'Origem do anexo não permitida.' })
    return
  }
  try {
    const headers: Record<string, string> = {
      'User-Agent': 'ATech/2.5',
    }
    if (env.CVCRM_API_EMAIL && env.CVCRM_API_TOKEN) {
      headers.email = env.CVCRM_API_EMAIL
      headers.token = env.CVCRM_API_TOKEN
    }
    const cvResponse = await fetch(parsedUrl.toString(), {
      headers,
      signal: AbortSignal.timeout(60_000),
    })
    if (!cvResponse.ok) {
      res.status(cvResponse.status).json({ error: 'Não foi possível carregar o anexo do CVCRM.' })
      return
    }
    const contentType = cvResponse.headers.get('content-type') || 'application/octet-stream'
    const fileName = typeof req.query.fileName === 'string' && req.query.fileName.trim()
      ? req.query.fileName.trim()
      : parsedUrl.pathname.split('/').pop() || 'anexo'
    const asciiName = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_')
    const isDownload = req.query.download === '1'
    res.setHeader('Content-Type', contentType)
    res.setHeader('Content-Disposition', `${isDownload ? 'attachment' : 'inline'}; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(fileName)}`)
    res.setHeader('X-Content-Type-Options', 'nosniff')

    const arrayBuffer = await cvResponse.arrayBuffer()
    res.send(Buffer.from(arrayBuffer))
  } catch (error) {
    next(error)
  }
})

router.delete('/:id/attachments/:attachmentId', async (req, res, next) => {
  const ticketId = ticketIdSchema.safeParse(req.params.id)
  const attachmentId = ticketIdSchema.safeParse(req.params.attachmentId)
  if (!ticketId.success || !attachmentId.success) {
    res.status(400).json({ error: 'Identificador inválido.' })
    return
  }

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const result = await client.query<{
      file_name: string
      uploaded_by: number | null
    }>(
      `SELECT file_name, uploaded_by
       FROM ticket_attachments
       WHERE id = $1 AND ticket_id = $2
       FOR UPDATE`,
      [attachmentId.data, ticketId.data],
    )
    const attachment = result.rows[0]
    if (!attachment) {
      await client.query('ROLLBACK')
      res.status(404).json({ error: 'Anexo não encontrado.' })
      return
    }

    if (req.session.user?.role !== 'admin' && String(attachment.uploaded_by ?? '') !== String(req.session.user?.id ?? '')) {
      await client.query('ROLLBACK')
      res.status(403).json({ error: 'Você só pode excluir anexos enviados por você.' })
      return
    }

    await recordTicketActivity(client, ticketId.data, req.session.user!.id, 'attachment_deleted', `Excluiu o anexo "${attachment.file_name}".`, {
      attachmentId: attachmentId.data,
      fileName: attachment.file_name,
    })
    await client.query('DELETE FROM ticket_attachments WHERE id = $1', [attachmentId.data])
    await client.query('COMMIT')
    res.status(204).end()
  } catch (error) {
    await client.query('ROLLBACK')
    next(error)
  } finally {
    client.release()
  }
})

router.get('/:id/completion-terms/draft', async (req, res, next) => {
  const ticketId = ticketIdSchema.safeParse(req.params.id)
  if (!ticketId.success) {
    res.status(400).json({ error: 'Identificador de chamado inválido.' })
    return
  }
  try {
    const result = await pool.query<{
      service_start_date: string
      activities: string
      client_name: string
      client_document: string
      updated_at: string
    }>(
      `SELECT service_start_date, activities, client_name, client_document, updated_at::text
       FROM ticket_completion_term_drafts
       WHERE ticket_id = $1`,
      [ticketId.data],
    )
    const row = result.rows[0]
    res.json({
      draft: row
        ? {
            serviceStartDate: row.service_start_date,
            activities: row.activities,
            clientName: row.client_name,
            clientDocument: row.client_document,
            updatedAt: row.updated_at,
          }
        : null,
    })
  } catch (error) {
    next(error)
  }
})

async function hasCompletionTermPermission(userId: number, role: string): Promise<boolean> {
  if (role === 'admin') return true
  const res = await pool.query<{ allowed: boolean }>(
    `SELECT COALESCE(can_create_completion_terms, FALSE) AS allowed FROM users WHERE id = $1 AND status = 'active'`,
    [userId],
  )
  return Boolean(res.rows[0]?.allowed)
}

router.put('/:id/completion-terms/draft', async (req, res, next) => {
  if (!(await hasCompletionTermPermission(req.session.user!.id, req.session.user!.role))) {
    res.status(403).json({ error: 'Você não tem permissão para emitir ou editar Termos de Finalização.' })
    return
  }
  const ticketId = ticketIdSchema.safeParse(req.params.id)
  const parsed = z.object({
    serviceStartDate: z.string().max(20).default(''),
    activities: z.string().max(5000).default(''),
    clientName: z.string().max(160).default(''),
    clientDocument: z.string().max(32).default(''),
  }).safeParse(req.body)
  if (!ticketId.success || !parsed.success) {
    res.status(400).json({ error: 'Dados inválidos para o rascunho do termo.' })
    return
  }
  try {
    const { serviceStartDate, activities, clientName, clientDocument } = parsed.data
    const result = await pool.query<{ updated_at: string }>(
      `INSERT INTO ticket_completion_term_drafts
         (ticket_id, service_start_date, activities, client_name, client_document, updated_by, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, now())
       ON CONFLICT (ticket_id)
       DO UPDATE SET
         service_start_date = EXCLUDED.service_start_date,
         activities = EXCLUDED.activities,
         client_name = EXCLUDED.client_name,
         client_document = EXCLUDED.client_document,
         updated_by = EXCLUDED.updated_by,
         updated_at = now()
       RETURNING updated_at::text`,
      [ticketId.data, serviceStartDate, activities, clientName, clientDocument, req.session.user!.id],
    )
    res.json({ updatedAt: result.rows[0].updated_at })
  } catch (error) {
    next(error)
  }
})

router.post('/:id/completion-terms', async (req, res, next) => {
  if (!(await hasCompletionTermPermission(req.session.user!.id, req.session.user!.role))) {
    res.status(403).json({ error: 'Você não tem permissão para emitir ou assinar Termos de Finalização.' })
    return
  }
  const ticketId = ticketIdSchema.safeParse(req.params.id)
  const parsed = z.object({
    contentBase64: z.string().min(8).max(7_000_000),
    signedDateBr: z.string().regex(/^\d{2}\/\d{2}\/\d{4}$/).optional(),
  }).safeParse(req.body)
  if (!ticketId.success || !parsed.success) {
    res.status(400).json({ error: 'Termo inválido ou maior que o limite permitido.' })
    return
  }

  const content = Buffer.from(parsed.data.contentBase64, 'base64')
  if (content.length === 0 || content.length > 5 * 1024 * 1024 ||
    content.toString('base64') !== parsed.data.contentBase64 ||
    content.subarray(0, 5).toString('ascii') !== '%PDF-') {
    res.status(400).json({ error: 'O termo precisa ser um PDF válido de até 5 MiB.' })
    return
  }

  const client = await pool.connect()
  let savedId = ''
  let fileName = ''
  let rawProtocol = ''
  try {
    await client.query('BEGIN')
    const ticket = await client.query<{ protocol: string }>(
      'SELECT protocol FROM tickets WHERE source_id = $1 AND source_active = TRUE FOR UPDATE',
      [ticketId.data],
    )
    if (!ticket.rowCount) {
      await client.query('ROLLBACK')
      res.status(404).json({ error: 'Chamado ativo não encontrado.' })
      return
    }
    rawProtocol = ticket.rows[0].protocol
    const protocol = rawProtocol.replace(/[^\p{L}\p{N}._-]/gu, '_').slice(0, 100)
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-')
    fileName = `termo-finalizacao-${protocol}-${timestamp}.pdf`
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO ticket_attachments
         (ticket_id, uploaded_by, file_name, content_type, file_size, content)
       VALUES ($1, $2, $3, 'application/pdf', $4, $5)
       RETURNING id`,
      [ticketId.data, req.session.user!.id, fileName, content.length, content],
    )
    savedId = inserted.rows[0].id
    await recordTicketActivity(client, ticketId.data, req.session.user!.id, 'completion_term_added', `Salvou o termo de finalização "${fileName}".`, {
      attachmentId: savedId,
      fileName,
      fileSize: content.length,
    })
    await client.query('DELETE FROM ticket_completion_term_drafts WHERE ticket_id = $1', [ticketId.data])
    await client.query('COMMIT')
    void broadcastSyncEvent({ scope: 'tickets', action: 'completion-term', entityId: ticketId.data })
  } catch (error) {
    await client.query('ROLLBACK')
    next(error)
    return
  } finally {
    client.release()
  }

  // Enviar automaticamente ao Construtor de Vendas (CVCRM) respeitando visibilidade configurada no admin
  const signedDateBr = parsed.data.signedDateBr ?? new Intl.DateTimeFormat('pt-BR', {
    timeZone: APP_TIMEZONE,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(new Date())

  let cvcrmStatus: 'sent' | 'disabled' | 'error' = 'disabled'
  let cvcrmError: string | null = null
  let termReceipt: Record<string, unknown> = { status: 'disabled' }
  const syncSettings = await getCvcrmVisitSyncSettings()
  const isPublic = syncSettings.completionTermVisibility === 'public'
  const termMessage = `Segue o termo de finalização assinado em ${signedDateBr}.`
  if (syncSettings.completionTermEnabled) {
    try {
      const receipt = await sendCvcrmVisitDocumentComment({
        ticketId: ticketId.data,
        protocol: rawProtocol,
        message: termMessage,
        isPublic,
        fileName,
        fileBuffer: content,
      })
      cvcrmStatus = 'sent'
      termReceipt = { ...receipt, status: 'sent' }
    } catch (err) {
      cvcrmStatus = 'error'
      cvcrmError = err instanceof Error ? err.message : 'Falha ao enviar o termo de finalização ao CVCRM.'
      termReceipt = {
        status: 'error',
        error: cvcrmError,
        payload: {
          idatendimento: Number(ticketId.data),
          mensagem: termMessage,
          cliente_visualiza: isPublic ? 'S' : 'N',
          arquivos: [{ nome: fileName, tamanho_bytes: String(content.length), tipo: 'application/pdf', base64: `<base64 omitido (${content.length} bytes)>` }],
        },
      }
    }
  }

  // Enviar segundo comentário ao CVCRM com todas as fotos de execução/finalização em ordem cronológica (se habilitado)
  const photosDispatch = syncSettings.executionPhotosEnabled
    ? await sendExecutionPhotosCommentToCvcrm({
        ticketId: ticketId.data,
        protocol: rawProtocol,
        actorUserId: req.session.user!.id,
        signedDateBr,
      })
    : { status: 'disabled' as const, count: 0, error: null, receipt: { status: 'disabled' } }

  await recordAuditLog({
    actorUserId: req.session.user!.id,
    actorName: req.session.user!.displayName,
    action: 'completion_term_sent_cvcrm',
    resourceType: 'completion_term',
    resourceId: String(savedId),
    summary: `Termo de finalização do chamado #${rawProtocol} (AT003: ${cvcrmStatus}${photosDispatch.count > 0 ? `, Fotos: ${photosDispatch.status} (${photosDispatch.count})` : ''}).`,
    metadata: {
      ticketId: Number(ticketId.data),
      protocol: rawProtocol,
      fileName,
      signedDateBr,
      completionTermAT003: termReceipt,
      executionPhotos: photosDispatch.receipt ?? {
        status: photosDispatch.status,
        count: photosDispatch.count,
        error: photosDispatch.error,
      },
    },
  })

  void notifySignedTermByEmail({
    ticketId: ticketId.data,
    protocol: rawProtocol,
    termType: 'completion',
    signedDateBr,
    actorName: req.session.user!.displayName,
    appUrl: typeof req.headers.origin === 'string' ? req.headers.origin : undefined,
  })

  res.status(201).json({
    id: savedId,
    fileName,
    cvcrmStatus,
    cvcrmError,
    photosCvcrmStatus: photosDispatch.status,
    photosSentCount: photosDispatch.count,
    photosCvcrmError: photosDispatch.error,
  })
})

const allowedExecutionPhotoTypes = ['image/jpeg', 'image/png', 'image/webp'] as const

async function sendExecutionPhotosCommentToCvcrm(params: {
  ticketId: number
  protocol: string
  actorUserId: number
  visibilityOverride?: 'private' | 'public'
  signedDateBr?: string
}): Promise<{ status: 'sent' | 'skipped' | 'error'; count: number; error: string | null; receipt?: Record<string, unknown> }> {
  try {
    const photosRes = await pool.query<{
      id: string
      file_name: string
      content_type: string
      content: Buffer
    }>(
      `SELECT id::text, file_name, content_type, content
       FROM ticket_execution_photos
       WHERE ticket_id = $1
       ORDER BY created_at ASC, id ASC`,
      [params.ticketId],
    )
    if (!photosRes.rows.length) {
      return { status: 'skipped', count: 0, error: null }
    }

    const syncSettings = await getCvcrmVisitSyncSettings()
    const visibility = params.visibilityOverride ?? syncSettings.executionPhotosVisibility ?? 'private'
    const dateBr = params.signedDateBr ?? new Intl.DateTimeFormat('pt-BR', {
      timeZone: APP_TIMEZONE,
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    }).format(new Date())

    const photosReceipt = await sendCvcrmAttachmentsComment({
      ticketId: params.ticketId,
      protocol: params.protocol,
      message: `Registro fotográfico de execução e finalização do chamado (${photosRes.rows.length} foto(s)) enviado em ${dateBr}.`,
      isPublic: visibility === 'public',
      files: photosRes.rows.map((p) => ({
        fileName: p.file_name,
        contentType: p.content_type,
        fileBuffer: p.content,
      })),
    })

    const photoIds = photosRes.rows.map((p) => Number(p.id))
    await pool.query(
      `UPDATE ticket_execution_photos SET cvcrm_sent_at = now() WHERE id = ANY($1::bigint[])`,
      [photoIds],
    )

    const actClient = await pool.connect()
    try {
      await recordTicketActivity(
        actClient,
        params.ticketId,
        params.actorUserId,
        'execution_photos_sent_cvcrm',
        `Enviou ${photosRes.rows.length} foto(s) de execução/finalização ao CVCRM (${visibility === 'public' ? 'Público' : 'Privado/Interno'}).`,
        { count: photosRes.rows.length, visibility },
      )
    } finally {
      actClient.release()
    }

    void broadcastSyncEvent({ scope: 'tickets', action: 'execution-photos', entityId: params.ticketId })
    return { status: 'sent', count: photosRes.rows.length, error: null, receipt: { ...photosReceipt, status: 'sent', count: photosRes.rows.length } }
  } catch (err) {
    return {
      status: 'error',
      count: 0,
      error: err instanceof Error ? err.message : 'Falha ao enviar fotos de execução ao CVCRM.',
    }
  }
}

router.get('/:id/execution-photos', async (req, res, next) => {
  const ticketId = ticketIdSchema.safeParse(req.params.id)
  if (!ticketId.success) {
    res.status(400).json({ error: 'Identificador inválido.' })
    return
  }
  try {
    const [photosRes, syncSettings] = await Promise.all([
      pool.query<{
        id: string
        file_name: string
        content_type: string
        file_size: number
        caption: string
        uploaded_by: string | null
        uploaded_by_name: string
        cvcrm_sent_at: string | null
        created_at: string
      }>(
        `SELECT p.id::text, p.file_name, p.content_type, p.file_size, p.caption,
                p.uploaded_by::text, COALESCE(u.display_name, '') AS uploaded_by_name,
                p.cvcrm_sent_at::text, p.created_at::text
         FROM ticket_execution_photos p
         LEFT JOIN users u ON u.id = p.uploaded_by
         WHERE p.ticket_id = $1
         ORDER BY p.created_at ASC, p.id ASC`,
        [ticketId.data],
      ),
      getCvcrmVisitSyncSettings(),
    ])
    res.json({
      defaultVisibility: syncSettings.executionPhotosVisibility ?? 'private',
      photos: photosRes.rows.map((row) => ({
        id: row.id,
        fileName: row.file_name,
        contentType: row.content_type,
        fileSize: row.file_size,
        caption: row.caption,
        uploadedBy: row.uploaded_by,
        uploadedByName: row.uploaded_by_name,
        cvcrmSentAt: row.cvcrm_sent_at,
        createdAt: row.created_at,
      })),
    })
  } catch (error) {
    next(error)
  }
})

router.post('/:id/execution-photos', async (req, res, next) => {
  const ticketId = ticketIdSchema.safeParse(req.params.id)
  const parsed = z.object({
    photos: z.array(z.object({
      fileName: z.string().trim().min(1).max(255),
      contentType: z.string().trim().min(1).max(120),
      contentBase64: z.string().min(4).max(9_000_000),
      caption: z.string().trim().max(300).optional().default(''),
    })).min(1).max(15),
  }).safeParse(req.body)

  if (!ticketId.success || !parsed.success) {
    res.status(400).json({ error: parsed.success ? 'Identificador inválido.' : 'Envie entre 1 e 15 fotos válidas (JPEG, PNG ou WebP).' })
    return
  }

  const validated: Array<{ safeName: string; contentType: string; content: Buffer; caption: string }> = []
  for (const item of parsed.data.photos) {
    const safeName = item.fileName.replace(/[^\p{L}\p{N}._ ()-]/gu, '_')
    const contentType = item.contentType.toLowerCase()
    const content = Buffer.from(item.contentBase64, 'base64')
    const sig = validateBinaryFileSignature(content, contentType, allowedExecutionPhotoTypes)
    if (!safeName || !sig.valid || !content.length || content.length > 6 * 1024 * 1024) {
      res.status(400).json({ error: `Foto inválida (${item.fileName}). Envie imagens JPEG, PNG ou WebP de até 6 MiB.` })
      return
    }
    validated.push({ safeName, contentType, content, caption: item.caption || '' })
  }

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const exists = await client.query('SELECT 1 FROM tickets WHERE source_id = $1 AND source_active = TRUE', [ticketId.data])
    if (!exists.rowCount) {
      await client.query('ROLLBACK')
      res.status(404).json({ error: 'Chamado ativo não encontrado.' })
      return
    }
    const insertedIds: string[] = []
    for (const file of validated) {
      const ins = await client.query<{ id: string }>(
        `INSERT INTO ticket_execution_photos (ticket_id, file_name, content_type, file_size, content, caption, uploaded_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id::text`,
        [ticketId.data, file.safeName, file.contentType, file.content.length, file.content, file.caption, req.session.user!.id],
      )
      insertedIds.push(ins.rows[0].id)
    }
    await recordTicketActivity(
      client,
      ticketId.data,
      req.session.user!.id,
      'execution_photos_added',
      `Adicionou ${validated.length} foto(s) de execução/finalização.`,
      { count: validated.length },
    )
    await client.query('COMMIT')
    void broadcastSyncEvent({ scope: 'tickets', action: 'execution-photos', entityId: ticketId.data })
    res.status(201).json({ ids: insertedIds, count: insertedIds.length })
  } catch (error) {
    await client.query('ROLLBACK')
    next(error)
  } finally {
    client.release()
  }
})

router.get('/:id/execution-photos/:photoId', async (req, res, next) => {
  const ticketId = ticketIdSchema.safeParse(req.params.id)
  const photoId = ticketIdSchema.safeParse(req.params.photoId)
  if (!ticketId.success || !photoId.success) {
    res.status(400).json({ error: 'Identificador inválido.' })
    return
  }
  try {
    const result = await pool.query<{ file_name: string; content_type: string; content: Buffer }>(
      `SELECT file_name, content_type, content FROM ticket_execution_photos WHERE id = $1 AND ticket_id = $2`,
      [photoId.data, ticketId.data],
    )
    const file = result.rows[0]
    if (!file) {
      res.status(404).json({ error: 'Foto não encontrada.' })
      return
    }
    const asciiName = file.file_name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_')
    const disposition = req.query.download === '1' ? 'attachment' : 'inline'
    res.setHeader('Content-Type', file.content_type)
    res.setHeader('Content-Disposition', `${disposition}; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(file.file_name)}`)
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.send(file.content)
  } catch (error) {
    next(error)
  }
})

router.delete('/:id/execution-photos/:photoId', async (req, res, next) => {
  const ticketId = ticketIdSchema.safeParse(req.params.id)
  const photoId = ticketIdSchema.safeParse(req.params.photoId)
  if (!ticketId.success || !photoId.success) {
    res.status(400).json({ error: 'Identificador inválido.' })
    return
  }
  try {
    const existing = await pool.query<{ uploaded_by: string | null }>(
      `SELECT uploaded_by::text FROM ticket_execution_photos WHERE id = $1 AND ticket_id = $2`,
      [photoId.data, ticketId.data],
    )
    if (!existing.rowCount) {
      res.status(404).json({ error: 'Foto não encontrada.' })
      return
    }
    const ownerId = existing.rows[0].uploaded_by
    if (req.session.user!.role !== 'admin' && ownerId && ownerId !== String(req.session.user!.id)) {
      res.status(403).json({ error: 'Sem permissão para excluir esta foto.' })
      return
    }
    await pool.query(`DELETE FROM ticket_execution_photos WHERE id = $1 AND ticket_id = $2`, [photoId.data, ticketId.data])
    void broadcastSyncEvent({ scope: 'tickets', action: 'execution-photos', entityId: ticketId.data })
    res.status(204).end()
  } catch (error) {
    next(error)
  }
})

router.post('/:id/execution-photos/send-cvcrm', async (req, res, next) => {
  const ticketId = ticketIdSchema.safeParse(req.params.id)
  const parsed = z.object({
    visibility: z.enum(['private', 'public']).optional(),
  }).safeParse(req.body ?? {})
  if (!ticketId.success || !parsed.success) {
    res.status(400).json({ error: 'Parâmetros inválidos.' })
    return
  }
  try {
    const ticketRes = await pool.query<{ protocol: string }>(
      'SELECT protocol FROM tickets WHERE source_id = $1 AND source_active = TRUE',
      [ticketId.data],
    )
    if (!ticketRes.rowCount) {
      res.status(404).json({ error: 'Chamado ativo não encontrado.' })
      return
    }
    const dispatch = await sendExecutionPhotosCommentToCvcrm({
      ticketId: ticketId.data,
      protocol: ticketRes.rows[0].protocol,
      actorUserId: req.session.user!.id,
      visibilityOverride: parsed.data.visibility,
    })
    if (dispatch.status === 'skipped') {
      res.status(400).json({ error: 'Não há fotos de execução cadastradas neste chamado para enviar.' })
      return
    }
    if (dispatch.status === 'error') {
      res.status(502).json({ error: dispatch.error || 'Falha ao enviar fotos ao CVCRM.' })
      return
    }
    res.json({ sent: true, count: dispatch.count })
  } catch (error) {
    next(error)
  }
})

router.delete('/:id/completion-terms/:attachmentId', async (req, res, next) => {
  const ticketId = ticketIdSchema.safeParse(req.params.id)
  const attachmentId = ticketIdSchema.safeParse(req.params.attachmentId)
  if (!ticketId.success || !attachmentId.success) {
    res.status(400).json({ error: 'Identificador inválido.' })
    return
  }

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const result = await client.query<{
      file_name: string
      uploaded_by: number | null
    }>(
      `SELECT file_name, uploaded_by
       FROM ticket_attachments
       WHERE id = $1 AND ticket_id = $2 AND content_type = 'application/pdf'
         AND file_name LIKE 'termo-finalizacao-%'
       FOR UPDATE`,
      [attachmentId.data, ticketId.data],
    )
    const term = result.rows[0]
    if (!term) {
      await client.query('ROLLBACK')
      res.status(404).json({ error: 'Termo de finalização não encontrado.' })
      return
    }
    if (String(term.uploaded_by) !== String(req.session.user!.id) && req.session.user!.role !== 'admin') {
      await client.query('ROLLBACK')
      res.status(403).json({ error: 'Somente quem salvou o termo ou a administração pode excluí-lo.' })
      return
    }
    await recordTicketActivity(client, ticketId.data, req.session.user!.id, 'completion_term_deleted', `Excluiu o termo de finalização "${term.file_name}".`, {
      attachmentId: attachmentId.data,
      fileName: term.file_name,
    })
    await client.query('DELETE FROM ticket_attachments WHERE id = $1', [attachmentId.data])
    await client.query('COMMIT')
    void broadcastSyncEvent({ scope: 'tickets', action: 'enterprise-address' })
    res.status(204).end()
  } catch (error) {
    await client.query('ROLLBACK')
    next(error)
  } finally {
    client.release()
  }
})

router.post('/:id/comments', async (req, res, next) => {
  const ticketId = ticketIdSchema.safeParse(req.params.id)
  const parsed = commentSchema.safeParse(req.body)
  if (!ticketId.success || !parsed.success) {
    res.status(400).json({ error: parsed.success ? 'Identificador inválido.' : parsed.error.issues[0]?.message })
    return
  }

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const ticket = await client.query<{ protocol: string }>(
      'SELECT protocol FROM tickets WHERE source_id = $1 AND source_active = TRUE',
      [ticketId.data],
    )
    if (!ticket.rowCount) {
      await client.query('ROLLBACK')
      res.status(404).json({ error: 'Chamado ativo não encontrado.' })
      return
    }

    const mentions = [...new Set(parsed.data.mentionIds)]
    if (mentions.length) {
      const mentionedUsers = await client.query(
        `SELECT id FROM users WHERE id = ANY($1::bigint[]) AND status = 'active'`,
        [mentions],
      )
      if (mentionedUsers.rowCount !== mentions.length) {
        await client.query('ROLLBACK')
        res.status(400).json({ error: 'Uma ou mais pessoas mencionadas não estão ativas.' })
        return
      }
    }

    if (parsed.data.parentCommentId) {
      const parent = await client.query(
        'SELECT id FROM ticket_comments WHERE id = $1 AND ticket_id = $2 FOR UPDATE',
        [parsed.data.parentCommentId, ticketId.data],
      )
      if (!parent.rowCount) {
        await client.query('ROLLBACK')
        res.status(404).json({ error: 'Comentário respondido não encontrado neste chamado.' })
        return
      }
    }

    const inserted = await client.query<{ id: string }>(
      `INSERT INTO ticket_comments (ticket_id, author_id, body, parent_comment_id)
       VALUES ($1, $2, $3, $4) RETURNING id`,
      [ticketId.data, req.session.user!.id, parsed.data.body, parsed.data.parentCommentId],
    )
    for (const mentionId of mentions) {
      await client.query(
        'INSERT INTO ticket_comment_mentions (comment_id, user_id) VALUES ($1, $2)',
        [inserted.rows[0].id, mentionId],
      )
    }
    await recordTicketActivity(
      client,
      ticketId.data,
      req.session.user!.id,
      parsed.data.parentCommentId ? 'comment_reply' : 'comment_added',
      parsed.data.parentCommentId ? 'Respondeu a um comentário.' : 'Adicionou um comentário.',
      { commentId: inserted.rows[0].id, mentionCount: mentions.length },
    )

    const replyRecipientIds: string[] = []
    if (parsed.data.parentCommentId) {
      const recipients = await client.query<{ user_id: string }>(
        `SELECT user_id FROM ticket_comment_mentions WHERE comment_id = $1
         UNION
         SELECT author_id AS user_id FROM ticket_comments WHERE id = $1`,
        [parsed.data.parentCommentId],
      )
      for (const recipient of recipients.rows) {
        if (recipient.user_id === String(req.session.user!.id)) continue
        replyRecipientIds.push(recipient.user_id)
        await client.query(
          `INSERT INTO user_notifications (user_id, ticket_id, comment_id, kind, message)
           SELECT $1, $2, $3, 'mention_reply', $4
           WHERE EXISTS (SELECT 1 FROM users WHERE id = $1 AND status = 'active')`,
          [
            recipient.user_id,
            ticketId.data,
            inserted.rows[0].id,
            `Nova resposta no protocolo ${ticket.rows[0].protocol}.`,
          ],
        )
      }
    }
    const mentionedUserIds: number[] = []
    for (const mentionId of mentions) {
      if (mentionId === req.session.user!.id) continue
      mentionedUserIds.push(mentionId)
      await client.query(
        `INSERT INTO user_notifications (user_id, ticket_id, comment_id, kind, message)
         VALUES ($1, $2, $3, 'mention', $4)`,
        [
          mentionId,
          ticketId.data,
          inserted.rows[0].id,
          `Você foi mencionado no protocolo ${ticket.rows[0].protocol}.`,
        ],
      )
    }
    await client.query('COMMIT')

    const allNotifiedIds = [...new Set([...replyRecipientIds, ...mentionedUserIds.map(String)])]
    if (allNotifiedIds.length > 0) {
      const originBase = (typeof req.headers.origin === 'string' ? req.headers.origin : env.APP_URL || '').replace(/\/+$/, '')
      const ticketLink = originBase ? `${originBase}/?page=tickets&ticketId=${encodeURIComponent(ticketId.data)}` : undefined
      const preview = parsed.data.body.slice(0, 320).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      void notifyUsersByEmail({
        userIds: allNotifiedIds,
        preferenceKey: 'ticketMentions',
        eyebrow: 'MENÇÃO EM CHAMADO · ATECH',
        subject: `[ATech] Nova menção/resposta no Protocolo #${ticket.rows[0].protocol}`,
        heading: `${req.session.user!.displayName} mencionou você no Protocolo #${ticket.rows[0].protocol}`,
        bodyHtml: `
          <p style="margin-top:0;"><strong>${req.session.user!.displayName}</strong> publicou um comentário no chamado <strong>#${ticket.rows[0].protocol}</strong>:</p>
          <blockquote style="margin:12px 0;padding:10px 14px;background:#f8fafc;border-left:3px solid #1d4ed8;color:#334155;">${preview}</blockquote>
        `,
        ctaLabel: ticketLink ? 'Abrir chamado' : undefined,
        ctaUrl: ticketLink,
      })
    }

    res.status(201).json({ id: inserted.rows[0].id })
  } catch (error) {
    await client.query('ROLLBACK')
    next(error)
  } finally {
    client.release()
  }
})

router.patch('/:id/comments/:commentId', async (req, res, next) => {
  const ticketId = ticketIdSchema.safeParse(req.params.id)
  const commentId = ticketIdSchema.safeParse(req.params.commentId)
  const parsed = z.object({ body: z.string().trim().min(1).max(6000) }).safeParse(req.body)
  if (!ticketId.success || !commentId.success || !parsed.success) {
    res.status(400).json({ error: 'Comentário inválido.' })
    return
  }
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const existing = await client.query<{ author_id: string }>(
      'SELECT author_id FROM ticket_comments WHERE id = $1 AND ticket_id = $2 FOR UPDATE',
      [commentId.data, ticketId.data],
    )
    if (!existing.rowCount) {
      await client.query('ROLLBACK')
      res.status(404).json({ error: 'Comentário não encontrado.' })
      return
    }
    if (existing.rows[0].author_id !== String(req.session.user!.id) && req.session.user!.role !== 'admin') {
      await client.query('ROLLBACK')
      res.status(403).json({ error: 'Somente quem escreveu o comentário ou a administração pode editá-lo.' })
      return
    }
    await client.query(
      'UPDATE ticket_comments SET body = $1, updated_at = now() WHERE id = $2',
      [parsed.data.body, commentId.data],
    )
    await recordTicketActivity(client, ticketId.data, req.session.user!.id, 'comment_edited', 'Editou um comentário.', {
      commentId: commentId.data,
    })
    await client.query('COMMIT')
    void broadcastSyncEvent({ scope: 'tickets', action: 'enterprise-address' })
    res.status(204).end()
  } catch (error) {
    await client.query('ROLLBACK')
    next(error)
  } finally {
    client.release()
  }
})

router.delete('/:id/comments/:commentId', async (req, res, next) => {
  const ticketId = ticketIdSchema.safeParse(req.params.id)
  const commentId = ticketIdSchema.safeParse(req.params.commentId)
  if (!ticketId.success || !commentId.success) {
    res.status(400).json({ error: 'Identificador inválido.' })
    return
  }
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const existing = await client.query<{ author_id: string }>(
      'SELECT author_id FROM ticket_comments WHERE id = $1 AND ticket_id = $2 FOR UPDATE',
      [commentId.data, ticketId.data],
    )
    if (!existing.rowCount) {
      await client.query('ROLLBACK')
      res.status(404).json({ error: 'Comentário não encontrado.' })
      return
    }
    if (existing.rows[0].author_id !== String(req.session.user!.id) && req.session.user!.role !== 'admin') {
      await client.query('ROLLBACK')
      res.status(403).json({ error: 'Somente quem escreveu o comentário ou a administração pode excluí-lo.' })
      return
    }
    await recordTicketActivity(client, ticketId.data, req.session.user!.id, 'comment_deleted', 'Excluiu um comentário.', {
      commentId: commentId.data,
    })
    await client.query('DELETE FROM ticket_comments WHERE id = $1', [commentId.data])
    await client.query('COMMIT')
    void broadcastSyncEvent({ scope: 'tickets', action: 'enterprise-address' })
    res.status(204).end()
  } catch (error) {
    await client.query('ROLLBACK')
    next(error)
  } finally {
    client.release()
  }
})

router.get('/:id/subtasks', async (req, res, next) => {
  const ticketId = ticketIdSchema.safeParse(req.params.id)
  if (!ticketId.success) {
    res.status(400).json({ error: 'Identificador de chamado inválido.' })
    return
  }
  const client = await pool.connect()
  try {
    // Se houver alguma tarefa legada sem vínculo de atividade pessoal, garante o vínculo automaticamente
    const unlinked = await client.query<{
      id: string
      title: string
      due_at: Date | null
      is_done: boolean
      created_by: string | null
    }>(
      `SELECT id::text, title, due_at, is_done, created_by::text
       FROM ticket_subtasks
       WHERE ticket_id = $1 AND personal_activity_id IS NULL`,
      [ticketId.data],
    )
    if (unlinked.rowCount) {
      await client.query('BEGIN')
      const ticketInfo = await client.query<{ protocol: string }>(
        'SELECT protocol FROM tickets WHERE source_id = $1',
        [ticketId.data],
      )
      const protocol = String(ticketInfo.rows[0]?.protocol || ticketId.data)
      const tag = `Chamado #${protocol.trim() || ticketId.data}`.slice(0, 40)
      for (const row of unlinked.rows) {
        const ownerId = Number(row.created_by || req.session.user!.id)
        await client.query(
          `INSERT INTO personal_activity_columns (user_id, name, position)
           SELECT $1, defaults.name, defaults.position
           FROM (VALUES ('Novo', 0), ('Em andamento', 1), ('Pendente Validação', 2), ('Concluído', 3)) AS defaults(name, position)
           WHERE NOT EXISTS (SELECT 1 FROM personal_activity_columns WHERE user_id = $1)`,
          [ownerId],
        )
        await client.query(
          `INSERT INTO personal_activity_tags (user_id, name) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
          [ownerId, tag],
        )
        const colRes = await client.query<{ id: string }>(
          row.is_done
            ? `SELECT id::text FROM personal_activity_columns WHERE user_id = $1 ORDER BY (name ~* 'conclu') DESC, position DESC, id DESC LIMIT 1`
            : `SELECT id::text FROM personal_activity_columns WHERE user_id = $1 ORDER BY position, id LIMIT 1`,
          [ownerId],
        )
        if (colRes.rowCount) {
          const actInsert = await client.query<{ id: string }>(
            `INSERT INTO personal_activities (user_id, column_id, title, description, priority, due_date, tags, ticket_id)
             VALUES ($1, $2, $3, '', 'medium', $4, $5, $6)
             RETURNING id::text`,
            [
              ownerId,
              colRes.rows[0].id,
              row.title.trim().slice(0, 240),
              row.due_at ? row.due_at.toISOString().slice(0, 10) : null,
              [tag],
              ticketId.data,
            ],
          )
          await client.query(
            `UPDATE ticket_subtasks SET personal_activity_id = $1 WHERE id = $2`,
            [actInsert.rows[0].id, row.id],
          )
        }
      }
      await client.query('COMMIT')
    }

    const result = await client.query(
      `SELECT st.id, st.title, st.assigned_to, st.due_at, st.is_done, st.created_at,
              st.personal_activity_id::int AS personal_activity_id,
              u.display_name AS assignee_name,
              creator.display_name AS creator_name,
              COALESCE(pa.priority, 'medium') AS priority,
              COALESCE((SELECT count(*)::int FROM personal_activity_comments c WHERE c.activity_id = st.personal_activity_id), 0) AS comments_count,
              COALESCE((SELECT count(*)::int FROM personal_activity_attachments f WHERE f.activity_id = st.personal_activity_id), 0) AS attachments_count,
              COALESCE((SELECT count(*)::int FROM personal_activity_checklists ch WHERE ch.activity_id = st.personal_activity_id), 0) AS checklist_total,
              COALESCE((SELECT count(*)::int FROM personal_activity_checklists ch WHERE ch.activity_id = st.personal_activity_id AND ch.is_done = TRUE), 0) AS checklist_done
       FROM ticket_subtasks st
       LEFT JOIN users u ON u.id = st.assigned_to
       LEFT JOIN users creator ON creator.id = st.created_by
       LEFT JOIN personal_activities pa ON pa.id = st.personal_activity_id
       WHERE st.ticket_id = $1
       ORDER BY st.created_at, st.id`,
      [ticketId.data],
    )
    res.json({ subtasks: result.rows })
  } catch (error) {
    await safeRollback(client)
    next(error)
  } finally {
    client.release()
  }
})

router.post('/:id/subtasks', async (req, res, next) => {
  const ticketId = ticketIdSchema.safeParse(req.params.id)
  const parsed = subtaskSchema.safeParse(req.body)
  if (!ticketId.success || !parsed.success) {
    res.status(400).json({ error: parsed.success ? 'Identificador inválido.' : parsed.error.issues[0]?.message })
    return
  }
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const ticketCheck = await client.query<{ protocol: string }>(
      'SELECT protocol FROM tickets WHERE source_id = $1 AND source_active = TRUE',
      [ticketId.data],
    )
    if (!ticketCheck.rowCount) {
      await client.query('ROLLBACK')
      res.status(404).json({ error: 'Chamado ativo não encontrado.' })
      return
    }
    const { subtaskId, personalActivityId } = await createUnifiedTicketTask(client, {
      ticketId: ticketId.data,
      protocol: ticketCheck.rows[0].protocol,
      title: parsed.data.title,
      assignedTo: parsed.data.assignedTo,
      dueAt: parsed.data.dueAt,
      createdBy: req.session.user!.id,
    })
    await recordTicketActivity(client, ticketId.data, req.session.user!.id, 'subtask_added', `Criou a tarefa "${parsed.data.title}".`, {
      subtaskId,
      personalActivityId,
      title: parsed.data.title,
    })
    await client.query('COMMIT')
    void broadcastSyncEvent({ scope: 'tickets', action: 'subtask-added', entityId: ticketId.data })
    void broadcastSyncEvent({ scope: 'personal-activities', action: 'create' })
    res.status(201).json({ id: subtaskId, personalActivityId })
  } catch (error) {
    await client.query('ROLLBACK')
    next(error)
  } finally {
    client.release()
  }
})

router.patch('/:id/subtasks/:subtaskId', async (req, res, next) => {
  const ticketId = ticketIdSchema.safeParse(req.params.id)
  const subtaskId = ticketIdSchema.safeParse(req.params.subtaskId)
  const isDone = z.boolean().optional().safeParse(req.body?.isDone)
  const title = z.string().trim().min(1).max(300).optional().safeParse(req.body?.title)
  if (!ticketId.success || !subtaskId.success || !isDone.success || !title.success || (isDone.data === undefined && title.data === undefined)) {
    res.status(400).json({ error: 'Atualização de tarefa inválida.' })
    return
  }
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const result = await client.query<{ title: string; is_done: boolean; personal_activity_id: string | null }>(
      `UPDATE ticket_subtasks
       SET is_done = COALESCE($1, is_done),
           title = COALESCE($2, title),
           updated_at = now()
       WHERE id = $3 AND ticket_id = $4
       RETURNING title, is_done, personal_activity_id::text`,
      [isDone.data ?? null, title.data ?? null, subtaskId.data, ticketId.data],
    )
    if (!result.rowCount) {
      await client.query('ROLLBACK')
      res.status(404).json({ error: 'Tarefa não encontrada.' })
      return
    }
    const row = result.rows[0]
    if (row.personal_activity_id) {
      await syncPersonalActivityFromSource(client, {
        personalActivityId: row.personal_activity_id,
        title: title.data,
        isDone: isDone.data,
      })
    }
    if (isDone.data !== undefined) {
      await recordTicketActivity(
        client,
        ticketId.data,
        req.session.user!.id,
        'subtask_updated',
        `${row.is_done ? 'Concluiu' : 'Reabriu'} a tarefa "${row.title}".`,
        { subtaskId: subtaskId.data, isDone: row.is_done },
      )
    }
    await client.query('COMMIT')
    void broadcastSyncEvent({ scope: 'tickets', action: 'enterprise-address' })
    void broadcastSyncEvent({ scope: 'personal-activities', action: 'update' })
    res.status(204).end()
  } catch (error) {
    await client.query('ROLLBACK')
    next(error)
  } finally {
    client.release()
  }
})

router.delete('/:id/subtasks/:subtaskId', async (req, res, next) => {
  const ticketId = ticketIdSchema.safeParse(req.params.id)
  const subtaskId = ticketIdSchema.safeParse(req.params.subtaskId)
  if (!ticketId.success || !subtaskId.success) {
    res.status(400).json({ error: 'Identificador de tarefa inválido.' })
    return
  }
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const result = await client.query<{ title: string; personal_activity_id: string | null }>(
      `DELETE FROM ticket_subtasks
       WHERE id = $1 AND ticket_id = $2
       RETURNING title, personal_activity_id::text`,
      [subtaskId.data, ticketId.data],
    )
    if (!result.rowCount) {
      await client.query('ROLLBACK')
      res.status(404).json({ error: 'Tarefa não encontrada.' })
      return
    }
    const row = result.rows[0]
    if (row.personal_activity_id) {
      await client.query('DELETE FROM personal_activities WHERE id = $1', [row.personal_activity_id])
    }
    await recordTicketActivity(
      client,
      ticketId.data,
      req.session.user!.id,
      'subtask_updated',
      `Excluiu a tarefa "${row.title}".`,
      { subtaskId: subtaskId.data },
    )
    await client.query('COMMIT')
    void broadcastSyncEvent({ scope: 'tickets', action: 'enterprise-address' })
    void broadcastSyncEvent({ scope: 'personal-activities', action: 'update' })
    res.status(204).end()
  } catch (error) {
    await client.query('ROLLBACK')
    next(error)
  } finally {
    client.release()
  }
})

export default router