import { Router } from 'express'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import { requireAuth, requirePageAccess } from '../auth.js'
import { pool } from '../db.js'
import { recordAuditLog } from '../services/audit-log.js'
import { validateBinaryFileSignature } from '../services/file-validation.js'
import { broadcastSyncEvent } from '../services/sync-events.js'
import { createUnifiedLegalTask, syncPersonalActivityFromSource } from '../services/unified-tasks.js'
import { notifyUsersByEmail } from '../services/email-notifications.js'

const router = Router()
const idSchema = z.coerce.number().int().positive()
const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable()
function isConcludedStatus(name: string) {
  return name.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase('pt-BR') === 'concluido'
}

const externalUrlSchema = z.string().trim().max(2000).refine((value) => {
  if (!value) return true
  try {
    return ['http:', 'https:'].includes(new URL(value).protocol)
  } catch {
    return false
  }
})
const processSchema = z.object({
  title: z.string().trim().min(1).max(240),
  processNumber: z.string().trim().max(100).default(''),
  statusId: z.number().int().positive(),
  enterpriseKey: z.string().trim().toLowerCase().max(240).nullable(),
  startDate: dateSchema,
  endDate: dateSchema,
  description: z.string().max(20_000),
  caseValue: z.number().finite().nonnegative().max(99_999_999_999.99).nullable(),
  claimant: z.string().trim().max(240),
  driveUrl: externalUrlSchema,
  notebookUrl: externalUrlSchema,
  distributionDate: dateSchema,
  assigneeIds: z.array(z.number().int().positive()).max(100),
  children: z.array(z.object({
    id: z.number().int().positive().optional(),
    processNumber: z.string().trim().min(1).max(100),
    description: z.string().trim().min(1).max(2000),
    statusId: z.number().int().positive(),
    movementDate: dateSchema,
    isDone: z.boolean(),
  })).max(100),
  items: z.array(z.object({
    id: z.number().int().positive().optional(),
    personalActivityId: z.number().int().positive().nullable().optional(),
    title: z.string().trim().min(1).max(500),
    isDone: z.boolean(),
  })).max(100),
}).refine((value) => !value.startDate || !value.endDate || value.startDate <= value.endDate, {
  message: 'A data de início deve ser anterior ou igual à data de finalização.',
  path: ['endDate'],
})
const statusSchema = z.object({
  name: z.string().trim().min(1).max(80),
  color: z.string().regex(/^#[\da-f]{6}$/i),
})
const statusOrderSchema = z.object({
  statusIds: z.array(idSchema).min(1).max(100),
}).refine(({ statusIds }) => new Set(statusIds).size === statusIds.length, {
  message: 'A ordem contém status duplicados.',
})
const conclusionSchema = z.object({
  result: z.enum(['full_win', 'partial_win', 'full_loss', 'partial_loss']),
  summary: z.string().trim().min(1).max(2000),
})
const legalTagSchema = z.object({
  name: z.string().trim().min(1).max(60),
  color: z.string().regex(/^#[\da-f]{6}$/i),
})
const legalTagAssignmentsSchema = z.object({
  tagIds: z.array(idSchema).max(100),
}).refine(({ tagIds }) => new Set(tagIds).size === tagIds.length, {
  message: 'A lista de tags contém itens duplicados.',
})
const paymentSchema = z.object({
  description: z.string().trim().min(1).max(500),
  amount: z.number().finite().nonnegative().max(99_999_999_999.99),
  dueDate: dateSchema,
  isPaid: z.boolean(),
})
const uploadSchema = z.object({
  fileName: z.string().trim().min(1).max(255),
  contentType: z.string().trim().min(1).max(150),
  contentBase64: z.string().min(4).max(7_000_000),
})
const commentSchema = z.object({
  body: z.string().trim().min(1).max(6000),
  mentionIds: z.array(z.coerce.number().int().positive()).max(50).default([]),
  parentCommentId: z.coerce.number().int().positive().nullable().optional().default(null),
})
const csvImportTaskSchema = z.object({
  id: z.string().trim().min(1).max(100),
  name: z.string().trim().min(1).max(240),
  status: z.string().trim().min(1).max(80),
  assignee: z.string().trim().max(500),
  priority: z.string().trim().max(100),
  dueDate: z.string().trim().max(200),
  taskContent: z.string().max(20_000),
  latestComment: z.string().max(6_000),
  commentCount: z.string().trim().max(20),
})
type CsvImportTask = z.infer<typeof csvImportTaskSchema>

function csvTaskDescription(task: CsvImportTask) {
  return [
    `Task ID ClickUp: ${task.id}`,
    `Responsável: ${task.assignee || 'Não informado'}`,
    `Prioridade: ${task.priority || 'Não informada'}`,
    `Prazo: ${task.dueDate || 'Não informado'}`,
    `Comentários no ClickUp: ${task.commentCount || '0'}`,
    task.taskContent ? `Descrição:\n${task.taskContent}` : '',
    task.latestComment ? `Último comentário:\n${task.latestComment}` : '',
  ].filter(Boolean).join('\n\n')
}

const csvImportSchema = z.object({
  tasks: z.array(csvImportTaskSchema).min(1).max(5000),
}).refine(({ tasks }) => new Set(tasks.map((task) => task.id)).size === tasks.length, {
  message: 'O CSV contém Task IDs duplicados.',
}).refine(({ tasks }) => Buffer.byteLength(JSON.stringify(tasks), 'utf8') <= 7_000_000, {
  message: 'O conteúdo do CSV é grande demais para importar em uma única operação.',
}).refine(({ tasks }) => tasks.every((task) => {
  return csvTaskDescription(task).length <= 20_000
}), {
  message: 'Uma ou mais tarefas têm descrição e comentário acima do limite permitido por cartão.',
})

router.use(requireAuth)
async function validateChildStatuses(client: PoolClient, children: z.infer<typeof processSchema>['children']) {
  const statusIds = [...new Set(children.map((child) => child.statusId))]
  if (!statusIds.length) return true
  const result = await client.query(
    'SELECT id FROM legal_process_statuses WHERE id = ANY($1::bigint[])',
    [statusIds],
  )
  return result.rowCount === statusIds.length
}

async function validateEnterpriseKey(client: PoolClient, enterpriseKey: string | null) {
  if (!enterpriseKey) return true
  const result = await client.query(
    `SELECT 1
     FROM (
       SELECT lower(btrim(enterprise)) AS enterprise_key
       FROM tickets
       WHERE btrim(enterprise) <> ''
       UNION
       SELECT enterprise_key FROM enterprise_information
     ) enterprises
     WHERE enterprise_key = $1`,
    [enterpriseKey],
  )
  return Boolean(result.rowCount)
}

router.use(requirePageAccess('legal-processes'))

router.get('/tags', async (_req, res, next) => {
  try {
    const result = await pool.query(
      `SELECT id::int AS id, name, color
       FROM legal_process_tags
       ORDER BY lower(name), id`,
    )
    res.json({ tags: result.rows })
  } catch (error) {
    next(error)
  }
})

router.post('/tags', async (req, res, next) => {
  const parsed = legalTagSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Tag inválida.' })
    return
  }
  try {
    const result = await pool.query(
      `INSERT INTO legal_process_tags (name, color, created_by)
       VALUES ($1, $2, $3)
       RETURNING id::int AS id, name, color`,
      [parsed.data.name, parsed.data.color, req.session.user!.id],
    )
    res.status(201).json({ tag: result.rows[0] })
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === '23505') {
      res.status(409).json({ error: 'Já existe uma tag jurídica com esse nome.' })
      return
    }
    next(error)
  }
})

router.put('/:id/tags', async (req, res, next) => {
  const processId = idSchema.safeParse(req.params.id)
  const parsed = legalTagAssignmentsSchema.safeParse(req.body)
  if (!processId.success || !parsed.success) {
    res.status(400).json({ error: parsed.success ? 'Identificador de processo inválido.' : parsed.error.issues[0]?.message ?? 'Tags inválidas.' })
    return
  }
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const process = await client.query('SELECT id FROM legal_processes WHERE id = $1 FOR UPDATE', [processId.data])
    if (!process.rowCount) {
      await client.query('ROLLBACK')
      res.status(404).json({ error: 'Processo não encontrado.' })
      return
    }
    if (parsed.data.tagIds.length) {
      const tags = await client.query('SELECT id FROM legal_process_tags WHERE id = ANY($1::bigint[])', [parsed.data.tagIds])
      if (tags.rowCount !== parsed.data.tagIds.length) {
        await client.query('ROLLBACK')
        res.status(400).json({ error: 'Uma ou mais tags jurídicas não existem.' })
        return
      }
    }
    await client.query('DELETE FROM legal_process_tag_assignments WHERE process_id = $1', [processId.data])
    for (const tagId of parsed.data.tagIds) {
      await client.query(
        `INSERT INTO legal_process_tag_assignments (process_id, tag_id, assigned_by)
         VALUES ($1, $2, $3)`,
        [processId.data, tagId, req.session.user!.id],
      )
    }
    const tags = await client.query(
      `SELECT tag.id::int AS id, tag.name, tag.color
       FROM legal_process_tag_assignments assignment
       JOIN legal_process_tags tag ON tag.id = assignment.tag_id
       WHERE assignment.process_id = $1
       ORDER BY lower(tag.name), tag.id`,
      [processId.data],
    )
    await client.query('COMMIT')
    res.json({ tags: tags.rows })
  } catch (error) {
    await client.query('ROLLBACK')
    next(error)
  } finally {
    client.release()
  }
})

router.post('/import-csv', (req, res, next) => {
  if (req.session.user?.role !== 'admin') {
    res.status(403).json({ error: 'A importação do CSV é restrita à administração.' })
    return
  }
  next()
}, async (req, res, next) => {
  const parsed = csvImportSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados do CSV inválidos.' })
    return
  }

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query('LOCK TABLE legal_process_csv_imports IN SHARE ROW EXCLUSIVE MODE')
    await client.query('LOCK TABLE legal_process_statuses IN SHARE ROW EXCLUSIVE MODE')

    const existingStatuses = await client.query<{ id: string; name: string }>(
      'SELECT id, name FROM legal_process_statuses ORDER BY position, id',
    )
    const statusIds = new Map(existingStatuses.rows.map((status) => [status.name.trim().toLocaleLowerCase(), status.id]))
    let nextPosition = existingStatuses.rows.length
    let statusesCreated = 0
    let importedCount = 0
    let skippedCount = 0
    const palette = ['#3478a8', '#a67824', '#7557a5', '#43805b', '#a44f4f', '#5c7183']

    for (const task of parsed.data.tasks) {
      const alreadyImported = await client.query(
        'SELECT 1 FROM legal_process_csv_imports WHERE external_task_id = $1',
        [task.id],
      )
      if (alreadyImported.rowCount) {
        skippedCount += 1
        continue
      }

      const normalizedStatus = task.status.trim()
      let statusId = statusIds.get(normalizedStatus.toLocaleLowerCase())
      if (!statusId) {
        const created = await client.query<{ id: string; name: string }>(
          `INSERT INTO legal_process_statuses (name, position, color, created_by)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (lower(name)) DO NOTHING
           RETURNING id, name`,
          [normalizedStatus, nextPosition, palette[statusesCreated % palette.length], req.session.user!.id],
        )
        if (created.rowCount) {
          statusId = created.rows[0].id
          nextPosition += 1
          statusesCreated += 1
        } else {
          const existing = await client.query<{ id: string; name: string }>(
            'SELECT id, name FROM legal_process_statuses WHERE lower(name) = lower($1)',
            [normalizedStatus],
          )
          statusId = existing.rows[0]?.id
        }
        if (!statusId) throw new Error(`Não foi possível obter a fase "${normalizedStatus}" do CSV.`)
        statusIds.set(normalizedStatus.toLocaleLowerCase(), statusId)
      }

      const inserted = await client.query<{ id: string }>(
        `INSERT INTO legal_processes (title, status_id, description, created_by)
         VALUES ($1, $2, $3, $4)
         RETURNING id`,
        [task.name, statusId, csvTaskDescription(task), req.session.user!.id],
      )
      await client.query(
        `INSERT INTO legal_process_csv_imports (external_task_id, process_id, imported_by)
         VALUES ($1, $2, $3)`,
        [task.id, inserted.rows[0].id, req.session.user!.id],
      )
      importedCount += 1
    }

    await client.query('COMMIT')
    res.status(201).json({ importedCount, skippedCount, statusesCreated })
  } catch (error) {
    await client.query('ROLLBACK')
    if (
      error !== null &&
      typeof error === 'object' &&
      'code' in error &&
      error.code === '42P01' &&
      'message' in error &&
      typeof error.message === 'string' &&
      error.message.includes('legal_process_csv_imports')
    ) {
      res.status(503).json({ error: 'A estrutura para importar CSV ainda não foi aplicada neste banco. Execute "npm run db:migrate" no servidor e tente novamente.' })
      return
    }
    next(error)
  } finally {
    client.release()
  }
})

router.get('/statuses', async (_req, res, next) => {
  try {
    const result = await pool.query(
      'SELECT id::int AS id, name, position, color FROM legal_process_statuses ORDER BY position, id',
    )
    res.json({ statuses: result.rows })
  } catch (error) {
    next(error)
  }
})

router.get('/enterprises', async (_req, res, next) => {
  try {
    const result = await pool.query(
      `WITH enterprise_sources AS (
         SELECT lower(btrim(enterprise)) AS enterprise_key, btrim(enterprise) AS enterprise_name
         FROM tickets
         WHERE btrim(enterprise) <> ''
         UNION ALL
         SELECT enterprise_key, enterprise_name
         FROM enterprise_information
       )
       SELECT enterprise_key, min(enterprise_name) AS enterprise_name
       FROM enterprise_sources
       GROUP BY enterprise_key
       ORDER BY lower(min(enterprise_name))`,
    )
    res.json({ enterprises: result.rows })
  } catch (error) {
    next(error)
  }
})

router.patch('/statuses/:id', async (req, res, next) => {
  const statusId = idSchema.safeParse(req.params.id)
  const parsed = statusSchema.safeParse(req.body)
  if (!statusId.success || !parsed.success) {
    res.status(400).json({ error: parsed.success ? 'Identificador de status inválido.' : parsed.error.issues[0]?.message ?? 'Status inválido.' })
    return
  }
  try {
    const result = await pool.query(
      `UPDATE legal_process_statuses
       SET name = $1, color = $2
       WHERE id = $3
       RETURNING id::int AS id, name, position, color`,
      [parsed.data.name, parsed.data.color, statusId.data],
    )
    if (!result.rowCount) {
      res.status(404).json({ error: 'Situação não encontrada.' })
      return
    }
    res.json({ status: result.rows[0] })
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === '23505') {
      res.status(409).json({ error: 'Já existe uma situação com esse nome.' })
      return
    }
    next(error)
  }
})

router.put('/statuses/order', async (req, res, next) => {
  const parsed = statusOrderSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Ordem dos status inválida.' })
    return
  }
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query('LOCK TABLE legal_process_statuses IN SHARE ROW EXCLUSIVE MODE')
    const existing = await client.query<{ id: number }>(
      'SELECT id::int AS id FROM legal_process_statuses ORDER BY position, id',
    )
    const expectedIds = existing.rows.map((status) => status.id)
    if (
      parsed.data.statusIds.length !== expectedIds.length ||
      parsed.data.statusIds.some((id) => !expectedIds.includes(id))
    ) {
      await client.query('ROLLBACK')
      res.status(409).json({ error: 'A lista de status mudou. Atualize a página e tente novamente.' })
      return
    }
    for (const [position, id] of parsed.data.statusIds.entries()) {
      await client.query('UPDATE legal_process_statuses SET position = $1 WHERE id = $2', [position, id])
    }
    const statuses = await client.query(
      'SELECT id::int AS id, name, position, color FROM legal_process_statuses ORDER BY position, id',
    )
    await client.query('COMMIT')
    res.json({ statuses: statuses.rows })
  } catch (error) {
    await client.query('ROLLBACK')
    next(error)
  } finally {
    client.release()
  }
})

router.post('/statuses', async (req, res, next) => {
  const parsed = statusSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Status inválido.' })
    return
  }
  try {
    const position = await pool.query<{ position: number }>(
      'SELECT COALESCE(max(position), -1) + 1 AS position FROM legal_process_statuses',
    )
    const result = await pool.query(
      `INSERT INTO legal_process_statuses (name, position, color, created_by)
       VALUES ($1, $2, $3, $4) RETURNING id::int AS id, name, position, color`,
      [parsed.data.name, position.rows[0].position, parsed.data.color, req.session.user!.id],
    )
    res.status(201).json({ status: result.rows[0] })
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === '23505') {
      res.status(409).json({ error: 'Já existe um status com esse nome.' })
      return
    }
    next(error)
  }
})

router.delete('/statuses/:id', async (req, res, next) => {
  if (req.session.user?.role !== 'admin') {
    res.status(403).json({ error: 'Apenas administradores podem excluir fases do fluxo jurídico.' })
    return
  }
  const statusId = idSchema.safeParse(req.params.id)
  if (!statusId.success) {
    res.status(400).json({ error: 'Identificador de status inválido.' })
    return
  }
  const rawTarget = req.body?.targetStatusId ?? req.query.targetStatusId
  const targetParsed = rawTarget !== undefined && rawTarget !== '' && rawTarget !== null
    ? idSchema.safeParse(rawTarget)
    : null
  if (targetParsed && !targetParsed.success) {
    res.status(400).json({ error: 'Fase de destino inválida.' })
    return
  }
  const targetStatusId = targetParsed?.success ? targetParsed.data : null
  if (targetStatusId && targetStatusId === statusId.data) {
    res.status(400).json({ error: 'Escolha uma fase de destino diferente da fase excluída.' })
    return
  }
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query('LOCK TABLE legal_process_statuses IN SHARE ROW EXCLUSIVE MODE')
    const count = await client.query<{ count: number }>('SELECT count(*)::int AS count FROM legal_process_statuses')
    if (count.rows[0].count <= 1) {
      await client.query('ROLLBACK')
      res.status(409).json({ error: 'Mantenha pelo menos um status cadastrado.' })
      return
    }
    const existingStatus = await client.query<{ id: number; name: string }>(
      'SELECT id::int AS id, name FROM legal_process_statuses WHERE id = $1',
      [statusId.data],
    )
    if (!existingStatus.rowCount) {
      await client.query('ROLLBACK')
      res.status(404).json({ error: 'Status não encontrado.' })
      return
    }
    const usage = await client.query<{ process_count: number; child_count: number }>(
      `SELECT
         (SELECT count(*)::int FROM legal_processes WHERE status_id = $1) AS process_count,
         (SELECT count(*)::int FROM legal_process_children WHERE status_id = $1) AS child_count`,
      [statusId.data],
    )
    const inUseCount = (usage.rows[0]?.process_count ?? 0) + (usage.rows[0]?.child_count ?? 0)
    if (inUseCount > 0) {
      if (!targetStatusId) {
        await client.query('ROLLBACK')
        res.status(409).json({
          error: `Existem ${inUseCount} processo(s) vinculado(s) a esta fase. Escolha uma fase de destino para migrá-los antes de excluir.`,
          inUseCount,
          requiresMigration: true,
        })
        return
      }
      const targetExists = await client.query<{ id: number; name: string }>(
        'SELECT id::int AS id, name FROM legal_process_statuses WHERE id = $1',
        [targetStatusId],
      )
      if (!targetExists.rowCount) {
        await client.query('ROLLBACK')
        res.status(404).json({ error: 'Fase de destino não encontrada.' })
        return
      }
      await client.query(
        'UPDATE legal_processes SET status_id = $1, updated_at = now() WHERE status_id = $2',
        [targetStatusId, statusId.data],
      )
      await client.query(
        'UPDATE legal_process_children SET status_id = $1 WHERE status_id = $2',
        [targetStatusId, statusId.data],
      )
    }
    await client.query('DELETE FROM legal_process_statuses WHERE id = $1', [statusId.data])
    await client.query('COMMIT')
    await recordAuditLog({
      actorUserId: req.session.user!.id,
      actorName: req.session.user!.displayName,
      action: 'legal_status_deleted',
      resourceType: 'legal_process_status',
      resourceId: String(statusId.data),
      summary: `Fase jurídica excluída: ${existingStatus.rows[0].name}${targetStatusId ? ` (${inUseCount === 1 ? 'migrado 1 registro' : `migrados ${inUseCount} registros`})` : ''}`,
      metadata: { statusName: existingStatus.rows[0].name, targetStatusId, migratedCount: inUseCount },
    })
    res.status(204).end()
  } catch (error) {
    await client.query('ROLLBACK')
    next(error)
  } finally {
    client.release()
  }
})

router.get('/', async (req, res, next) => {
  try {
    const archivedFilter = typeof req.query.archived === 'string' ? req.query.archived : 'active'
    const limitRaw = typeof req.query.limit === 'string' ? Number(req.query.limit) : null
    const offsetRaw = typeof req.query.offset === 'string' ? Number(req.query.offset) : 0
    const limit = limitRaw && Number.isInteger(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 500) : null
    const offset = Number.isInteger(offsetRaw) && offsetRaw >= 0 ? offsetRaw : 0

    const whereClauses: string[] = []
    if (archivedFilter === 'active') {
      whereClauses.push('p.archived_at IS NULL')
    } else if (archivedFilter === 'archived') {
      whereClauses.push('p.archived_at IS NOT NULL')
    }
    const whereSql = whereClauses.length ? `WHERE ${whereClauses.join(' AND ')}` : ''
    const params: unknown[] = []
    let paginationSql = ''
    if (limit !== null) {
      params.push(limit, offset)
      paginationSql = `LIMIT $${params.length - 1} OFFSET $${params.length}`
    }

    const result = await pool.query(
      `SELECT p.id::int AS id, p.title, p.process_number, p.status_id::int AS status_id, s.name AS status_name, s.color AS status_color,
              p.enterprise_key,
              COALESCE(enterprise.enterprise_name, p.enterprise_key, '') AS enterprise_name,
              p.start_date, p.end_date, p.description, p.case_value::text, p.claimant,
              p.drive_url, p.notebook_url, p.distribution_date, p.is_demo,
              p.created_at, p.updated_at, p.conclusion_result, p.conclusion_summary,
              p.archived_at, p.archived_by::int AS archived_by, p.archive_reason,
              COALESCE(archiver.display_name, '') AS archived_by_name,
              (SELECT min(c.movement_date) FROM legal_process_children c WHERE c.process_id = p.id AND NOT c.is_done AND c.movement_date IS NOT NULL) AS next_movement_date,
              (SELECT min(pay.due_date) FROM legal_process_payments pay WHERE pay.process_id = p.id AND NOT pay.is_paid AND pay.due_date IS NOT NULL) AS next_payment_due_date,
              COALESCE((
                SELECT json_agg(json_build_object('id', tag.id::int, 'name', tag.name, 'color', tag.color)
                                ORDER BY lower(tag.name), tag.id)
                FROM legal_process_tag_assignments assignment
                JOIN legal_process_tags tag ON tag.id = assignment.tag_id
                WHERE assignment.process_id = p.id
              ), '[]'::json) AS tags,
              COALESCE((
                SELECT json_agg(json_build_object('id', u.id::int, 'displayName', u.display_name)
                                ORDER BY lower(u.display_name))
                FROM legal_process_assignees a JOIN users u ON u.id = a.user_id
                WHERE a.process_id = p.id
              ), '[]'::json) AS assignees,
              COALESCE((
                SELECT array_agg(c.process_number ORDER BY c.position, c.id)
                FROM legal_process_children c
                WHERE c.process_id = p.id AND btrim(c.process_number) <> ''
              ), ARRAY[]::text[]) AS child_process_numbers,
              (SELECT count(*)::int FROM legal_process_children c WHERE c.process_id = p.id) AS children_count,
              (SELECT count(*)::int FROM legal_process_children c WHERE c.process_id = p.id AND c.is_done) AS completed_children_count,
              (SELECT count(*)::int FROM legal_process_items it WHERE it.process_id = p.id) AS items_count,
              (SELECT count(*)::int FROM legal_process_items it WHERE it.process_id = p.id AND it.is_done) AS completed_items_count,
              COALESCE((SELECT sum(pay.amount) FROM legal_process_payments pay
                        WHERE pay.process_id = p.id AND pay.is_paid), 0)::text AS paid_total,
              COALESCE((SELECT sum(pay.amount) FROM legal_process_payments pay WHERE pay.process_id = p.id AND NOT pay.is_paid), 0)::text AS pending_payment_total,
              (SELECT count(*)::int FROM legal_process_payments pay WHERE pay.process_id = p.id) AS payment_count
       FROM legal_processes p
       JOIN legal_process_statuses s ON s.id = p.status_id
       LEFT JOIN users archiver ON archiver.id = p.archived_by
       LEFT JOIN LATERAL (
         SELECT min(source.enterprise_name) AS enterprise_name
         FROM (
           SELECT btrim(t.enterprise) AS enterprise_name
           FROM tickets t
           WHERE lower(btrim(t.enterprise)) = p.enterprise_key
           UNION ALL
           SELECT i.enterprise_name
           FROM enterprise_information i
           WHERE i.enterprise_key = p.enterprise_key
         ) source
       ) enterprise ON TRUE
       ${whereSql}
       ORDER BY s.position, p.updated_at DESC, p.id DESC
       ${paginationSql}`,
      params,
    )
    res.json({ processes: result.rows })
  } catch (error) {
    next(error)
  }
})

router.post('/demo', async (req, res, next) => {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const status = await client.query<{ id: string }>(
      'SELECT id FROM legal_process_statuses ORDER BY position, id LIMIT 1',
    )
    if (!status.rowCount) {
      await client.query('ROLLBACK')
      res.status(409).json({ error: 'Crie uma situação antes de carregar o exemplo.' })
      return
    }
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO legal_processes
         (title, process_number, status_id, start_date, end_date, description, case_value, claimant,
          drive_url, notebook_url, distribution_date, is_demo, created_by)
       VALUES ('DEMONSTRAÇÃO — Processo cível', '0001234-56.2026.8.02.0001', $1, CURRENT_DATE, CURRENT_DATE + 30,
          'Registro fictício para conhecer a tela. Exclua este processo após a demonstração.',
          25000, 'Parte requerente fictícia', '', '', CURRENT_DATE, TRUE, $2)
       ON CONFLICT (is_demo) WHERE is_demo DO NOTHING
       RETURNING id`,
      [status.rows[0].id, req.session.user!.id],
    )
    if (!inserted.rowCount) {
      const existing = await client.query<{ id: string }>('SELECT id FROM legal_processes WHERE is_demo')
      await client.query('COMMIT')
      res.json({ id: existing.rows[0].id })
      return
    }
    const processId = inserted.rows[0].id
    await client.query(
      `INSERT INTO legal_process_children (process_id, process_number, description, status_id, movement_date, position)
       VALUES ($1, 'EX-001', 'Revisar documentos do processo', $2, CURRENT_DATE, 0),
              ($1, 'EX-002', 'Preparar manifestação inicial', $2, CURRENT_DATE, 1)`,
      [processId, status.rows[0].id],
    )
    await client.query(
      `INSERT INTO legal_process_payments (process_id, description, amount, due_date, is_paid, created_by)
       VALUES ($1, 'Custas iniciais — exemplo', 350.00, CURRENT_DATE, TRUE, $2)`,
      [processId, req.session.user!.id],
    )
    await client.query('COMMIT')
    res.status(201).json({ id: processId })
  } catch (error) {
    await client.query('ROLLBACK')
    next(error)
  } finally {
    client.release()
  }
})

router.get('/:id', async (req, res, next) => {
  const processId = idSchema.safeParse(req.params.id)
  if (!processId.success) {
    res.status(400).json({ error: 'Identificador de processo inválido.' })
    return
  }
  try {
    const process = await pool.query(
      `SELECT p.id::int AS id, p.title, p.process_number AS "processNumber", p.status_id::int AS "statusId",
              p.enterprise_key AS "enterpriseKey",
              COALESCE(enterprise.enterprise_name, p.enterprise_key, '') AS "enterpriseName",
              p.start_date AS "startDate",
              p.end_date AS "endDate", p.description, p.case_value::text AS "caseValue",
              p.claimant, p.drive_url AS "driveUrl", p.notebook_url AS "notebookUrl",
              p.distribution_date AS "distributionDate", p.is_demo AS "isDemo",
              p.conclusion_result AS "conclusionResult", p.conclusion_summary AS "conclusionSummary",
              p.archived_at AS "archivedAt", p.archived_by::int AS "archivedBy", p.archive_reason AS "archiveReason",
              COALESCE(archiver.display_name, '') AS "archivedByName",
              p.created_at AS "createdAt", p.updated_at AS "updatedAt",
              COALESCE((SELECT json_agg(json_build_object(
                'id', tag.id::int, 'name', tag.name, 'color', tag.color
              ) ORDER BY lower(tag.name), tag.id)
                FROM legal_process_tag_assignments assignment
                JOIN legal_process_tags tag ON tag.id = assignment.tag_id
                WHERE assignment.process_id = p.id), '[]'::json) AS tags,
              COALESCE((SELECT json_agg(json_build_object(
                'id', history.id::int,
                'result', history.result,
                'summary', history.summary,
                'concludedAt', history.concluded_at,
                'concludedByName', COALESCE(conclusion_author.display_name, '')
              ) ORDER BY history.concluded_at DESC, history.id DESC)
                FROM legal_process_conclusion_history history
                LEFT JOIN users conclusion_author ON conclusion_author.id = history.concluded_by
                WHERE history.process_id = p.id), '[]'::json) AS "conclusionHistory",
              COALESCE((SELECT array_agg(user_id::int ORDER BY user_id)
                        FROM legal_process_assignees WHERE process_id = p.id), '{}') AS "assigneeIds",
              COALESCE((SELECT json_agg(json_build_object(
                                        'id', c.id::int,
                                        'processNumber', c.process_number,
                                        'description', c.description,
                                        'statusId', c.status_id::int,
                                        'movementDate', c.movement_date,
                                        'isDone', c.is_done)
                                        ORDER BY c.position, c.id)
                        FROM legal_process_children c WHERE c.process_id = p.id), '[]'::json) AS children,
              COALESCE((SELECT json_agg(json_build_object(
                                        'id', i.id::int,
                                        'personalActivityId', i.personal_activity_id::int,
                                        'title', i.title,
                                        'isDone', i.is_done,
                                        'priority', COALESCE(pa.priority, 'medium'),
                                        'dueDate', pa.due_date::text,
                                        'commentsCount', COALESCE((SELECT count(*)::int FROM personal_activity_comments pac WHERE pac.activity_id = i.personal_activity_id), 0),
                                        'attachmentsCount', COALESCE((SELECT count(*)::int FROM personal_activity_attachments paa WHERE paa.activity_id = i.personal_activity_id), 0),
                                        'checklistTotal', COALESCE((SELECT count(*)::int FROM personal_activity_checklists pach WHERE pach.activity_id = i.personal_activity_id), 0),
                                        'checklistDone', COALESCE((SELECT count(*)::int FROM personal_activity_checklists pach WHERE pach.activity_id = i.personal_activity_id AND pach.is_done = TRUE), 0))
                                        ORDER BY i.position, i.id)
                        FROM legal_process_items i
                        LEFT JOIN personal_activities pa ON pa.id = i.personal_activity_id
                        WHERE i.process_id = p.id), '[]'::json) AS items,
              COALESCE((SELECT json_agg(json_build_object(
                'id', c.id::int, 'body', c.body, 'parentCommentId', c.parent_comment_id::int,
                'authorId', c.author_id::int, 'authorName', u.display_name,
                'createdAt', c.created_at, 'updatedAt', c.updated_at,
                'mentions', COALESCE((SELECT json_agg(json_build_object('id', mu.id::int, 'displayName', mu.display_name))
                                      FROM legal_process_comment_mentions m
                                      JOIN users mu ON mu.id = m.user_id
                                      WHERE m.comment_id = c.id), '[]'::json)
              ) ORDER BY c.created_at, c.id)
                FROM legal_process_comments c JOIN users u ON u.id = c.author_id
                WHERE c.process_id = p.id), '[]'::json) AS comments,
              COALESCE((SELECT json_agg(json_build_object(
                'id', pay.id, 'description', pay.description, 'amount', pay.amount::text,
                'dueDate', pay.due_date, 'isPaid', pay.is_paid,
                'attachments', COALESCE((
                  SELECT json_agg(json_build_object('id', a.id, 'fileName', a.file_name,
                    'fileSize', a.file_size, 'contentType', a.content_type)
                    ORDER BY a.created_at, a.id)
                  FROM legal_process_payment_attachments a WHERE a.payment_id = pay.id
                ), '[]'::json)
              ) ORDER BY pay.due_date NULLS LAST, pay.id)
                FROM legal_process_payments pay WHERE pay.process_id = p.id), '[]'::json) AS payments,
              COALESCE((SELECT sum(amount) FROM legal_process_payments
                        WHERE process_id = p.id AND is_paid), 0)::text AS "paidTotal",
              COALESCE((SELECT sum(amount) FROM legal_process_payments WHERE process_id = p.id AND NOT is_paid), 0)::text AS "pendingPaymentTotal"
       FROM legal_processes p
       LEFT JOIN users archiver ON archiver.id = p.archived_by
       LEFT JOIN LATERAL (
         SELECT min(source.enterprise_name) AS enterprise_name
         FROM (
           SELECT btrim(t.enterprise) AS enterprise_name
           FROM tickets t
           WHERE lower(btrim(t.enterprise)) = p.enterprise_key
           UNION ALL
           SELECT i.enterprise_name
           FROM enterprise_information i
           WHERE i.enterprise_key = p.enterprise_key
         ) source
       ) enterprise ON TRUE
       WHERE p.id = $1`,
      [processId.data],
    )
    if (!process.rowCount) {
      res.status(404).json({ error: 'Processo não encontrado.' })
      return
    }
    res.json({ process: process.rows[0] })
  } catch (error) {
    next(error)
  }
})

router.post('/', async (req, res, next) => {
  const parsed = processSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados do processo inválidos.' })
    return
  }
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    if (!(await validateEnterpriseKey(client, parsed.data.enterpriseKey))) {
      await client.query('ROLLBACK')
      res.status(400).json({ error: 'Selecione um empreendimento válido.' })
      return
    }
    const status = await client.query<{ name: string }>(
      'SELECT name FROM legal_process_statuses WHERE id = $1',
      [parsed.data.statusId],
    )
    if (!status.rowCount) {
      await client.query('ROLLBACK')
      res.status(400).json({ error: 'Selecione um status válido.' })
      return
    }
    if (isConcludedStatus(status.rows[0].name)) {
      await client.query('ROLLBACK')
      res.status(409).json({ error: 'Um processo novo não pode ser criado como concluído.' })
      return
    }
    if (!(await validateChildStatuses(client, parsed.data.children))) {
      await client.query('ROLLBACK')
      res.status(400).json({ error: 'Selecione um status válido para cada processo filho.' })
      return
    }
    const assignees = [...new Set(parsed.data.assigneeIds)]
    if (assignees.length) {
      const activeUsers = await client.query(
        `SELECT id FROM users WHERE id = ANY($1::bigint[]) AND status = 'active'`,
        [assignees],
      )
      if (activeUsers.rowCount !== assignees.length) {
        await client.query('ROLLBACK')
        res.status(400).json({ error: 'Selecione somente responsáveis com acesso ativo.' })
        return
      }
    }
    const values = parsed.data
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO legal_processes
        (title, process_number, status_id, enterprise_key, start_date, end_date, description, case_value, claimant,
         drive_url, notebook_url, distribution_date, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING id::int AS id`,
      [values.title, values.processNumber, values.statusId, values.enterpriseKey, values.startDate, values.endDate, values.description,
        values.caseValue, values.claimant, values.driveUrl, values.notebookUrl,
        values.distributionDate, req.session.user!.id],
    )
    const processId = inserted.rows[0].id
    for (const userId of assignees) {
      await client.query('INSERT INTO legal_process_assignees (process_id, user_id) VALUES ($1, $2)', [processId, userId])
    }
    for (const [position, child] of values.children.entries()) {
      await client.query(
        `INSERT INTO legal_process_children
          (process_id, process_number, description, status_id, movement_date, is_done, position)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [processId, child.processNumber, child.description, child.statusId, child.movementDate, child.isDone, position],
      )
    }
    for (const [position, item] of values.items.entries()) {
      await createUnifiedLegalTask(client, {
        processId,
        title: item.title,
        isDone: item.isDone,
        position,
        createdBy: req.session.user!.id,
      })
    }
    await client.query('COMMIT')
    void broadcastSyncEvent({ scope: 'personal-activities', action: 'create' })
    res.status(201).json({ id: processId })
  } catch (error) {
    await client.query('ROLLBACK')
    next(error)
  } finally {
    client.release()
  }
})

router.put('/:id', async (req, res, next) => {
  const processId = idSchema.safeParse(req.params.id)
  const parsed = processSchema.safeParse(req.body)
  if (!processId.success || !parsed.success) {
    res.status(400).json({ error: parsed.success ? 'Identificador inválido.' : parsed.error.issues[0]?.message })
    return
  }
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    if (!(await validateEnterpriseKey(client, parsed.data.enterpriseKey))) {
      await client.query('ROLLBACK')
      res.status(400).json({ error: 'Selecione um empreendimento válido.' })
      return
    }
    const status = await client.query<{ name: string }>(
      'SELECT name FROM legal_process_statuses WHERE id = $1',
      [parsed.data.statusId],
    )
    if (!status.rowCount) {
      await client.query('ROLLBACK')
      res.status(400).json({ error: 'Selecione um status válido.' })
      return
    }
    const current = await client.query<{ status_id: number; status_name: string }>(
      `SELECT process.status_id::int AS status_id, status.name AS status_name
       FROM legal_processes process
       JOIN legal_process_statuses status ON status.id = process.status_id
       WHERE process.id = $1`,
      [processId.data],
    )
    if (current.rowCount && isConcludedStatus(current.rows[0].status_name) &&
      parsed.data.statusId !== current.rows[0].status_id) {
      await client.query('ROLLBACK')
      res.status(409).json({ error: 'Use a ação de reabertura para escolher a nova fase do processo.' })
      return
    }
    if (current.rowCount && isConcludedStatus(status.rows[0].name) &&
      !isConcludedStatus(current.rows[0].status_name)) {
      await client.query('ROLLBACK')
      res.status(409).json({ error: 'Registre o resultado e o resumo do encerramento antes de concluir o processo.' })
      return
    }
    if (!(await validateChildStatuses(client, parsed.data.children))) {
      await client.query('ROLLBACK')
      res.status(400).json({ error: 'Selecione um status válido para cada processo filho.' })
      return
    }
    const assignees = [...new Set(parsed.data.assigneeIds)]
    const activeUsers = assignees.length
      ? await client.query(`SELECT id FROM users WHERE id = ANY($1::bigint[]) AND status = 'active'`, [assignees])
      : { rowCount: 0 }
    if (activeUsers.rowCount !== assignees.length) {
      await client.query('ROLLBACK')
      res.status(400).json({ error: 'Selecione somente responsáveis com acesso ativo.' })
      return
    }
    const values = parsed.data
    const updated = await client.query(
      `UPDATE legal_processes SET title = $1, process_number = $2, status_id = $3, enterprise_key = $4,
         start_date = $5, end_date = $6, description = $7, case_value = $8, claimant = $9,
         drive_url = $10, notebook_url = $11, distribution_date = $12, updated_at = now()
       WHERE id = $13 RETURNING id`,
      [values.title, values.processNumber, values.statusId, values.enterpriseKey, values.startDate, values.endDate, values.description,
        values.caseValue, values.claimant, values.driveUrl, values.notebookUrl, values.distributionDate, processId.data],
    )
    if (!updated.rowCount) {
      await client.query('ROLLBACK')
      res.status(404).json({ error: 'Processo não encontrado.' })
      return
    }
    await client.query('DELETE FROM legal_process_assignees WHERE process_id = $1', [processId.data])
    for (const userId of assignees) {
      await client.query('INSERT INTO legal_process_assignees (process_id, user_id) VALUES ($1, $2)', [processId.data, userId])
    }
    await client.query('DELETE FROM legal_process_children WHERE process_id = $1', [processId.data])
    for (const [position, child] of values.children.entries()) {
      await client.query(
        `INSERT INTO legal_process_children
          (process_id, process_number, description, status_id, movement_date, is_done, position)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [processId.data, child.processNumber, child.description, child.statusId, child.movementDate, child.isDone, position],
      )
    }
    const existingItemsRes = await client.query<{
      id: number
      title: string
      is_done: boolean
      personal_activity_id: number | null
    }>(
      `SELECT id::int AS id, title, is_done, personal_activity_id::int AS personal_activity_id
       FROM legal_process_items
       WHERE process_id = $1
       ORDER BY position, id`,
      [processId.data],
    )
    const processInfo = await client.query<{ is_demo: boolean }>(
      'SELECT is_demo FROM legal_processes WHERE id = $1',
      [processId.data],
    )
    const isDemo = Boolean(processInfo.rows[0]?.is_demo)

    const existingById = new Map(existingItemsRes.rows.map((r) => [r.id, r]))
    const keptItemIds = new Set<number>()

    for (const [position, item] of values.items.entries()) {
      const matched = item.id ? existingById.get(item.id) : undefined
      if (matched) {
        keptItemIds.add(matched.id)
        await client.query(
          `UPDATE legal_process_items
           SET title = $1, is_done = $2, position = $3
           WHERE id = $4 AND process_id = $5`,
          [item.title, item.isDone, position, matched.id, processId.data],
        )
        if (matched.personal_activity_id) {
          await syncPersonalActivityFromSource(client, {
            personalActivityId: matched.personal_activity_id,
            title: item.title,
            isDone: item.isDone,
          })
        }
      } else {
        const created = await createUnifiedLegalTask(client, {
          processId: processId.data,
          title: item.title,
          isDone: item.isDone,
          position,
          createdBy: req.session.user!.id,
          isDemo,
        })
        keptItemIds.add(created.itemId)
      }
    }

    for (const oldItem of existingItemsRes.rows) {
      if (!keptItemIds.has(oldItem.id)) {
        await client.query('DELETE FROM legal_process_items WHERE id = $1', [oldItem.id])
        if (oldItem.personal_activity_id) {
          await client.query('DELETE FROM personal_activities WHERE id = $1', [oldItem.personal_activity_id])
        }
      }
    }

    await client.query('COMMIT')
    void broadcastSyncEvent({ scope: 'personal-activities', action: 'update' })
    res.status(204).end()
  } catch (error) {
    await client.query('ROLLBACK')
    next(error)
  } finally {
    client.release()
  }
})

router.patch('/:id/status', async (req, res, next) => {
  const processId = idSchema.safeParse(req.params.id)
  const parsed = z.object({ statusId: z.number().int().positive() }).safeParse(req.body)
  if (!processId.success || !parsed.success) {
    res.status(400).json({ error: 'Processo ou status inválido.' })
    return
  }
  try {
    const status = await pool.query<{
      name: string
      process_id: string | null
      current_status_name: string | null
    }>(
      `SELECT s.name, p.id AS process_id, current_status.name AS current_status_name
       FROM legal_process_statuses s
       LEFT JOIN legal_processes p ON p.id = $2
       LEFT JOIN legal_process_statuses current_status ON current_status.id = p.status_id
       WHERE s.id = $1`,
      [parsed.data.statusId, processId.data],
    )
    if (!status.rowCount) {
      res.status(404).json({ error: 'Processo ou status não encontrado.' })
      return
    }
    if (!status.rows[0].process_id) {
      res.status(404).json({ error: 'Processo ou status não encontrado.' })
      return
    }
    if (isConcludedStatus(status.rows[0].name) && !isConcludedStatus(status.rows[0].current_status_name ?? '')) {
      res.status(409).json({ error: 'Registre o resultado e o resumo do encerramento antes de concluir o processo.' })
      return
    }
    if (!isConcludedStatus(status.rows[0].name) && isConcludedStatus(status.rows[0].current_status_name ?? '')) {
      res.status(409).json({ error: 'Use a ação de reabertura para escolher a nova fase do processo.' })
      return
    }
    const result = await pool.query(
      `UPDATE legal_processes p SET status_id = $1, updated_at = now()
       WHERE p.id = $2 AND EXISTS (SELECT 1 FROM legal_process_statuses s WHERE s.id = $1)
       RETURNING p.id`,
      [parsed.data.statusId, processId.data],
    )
    if (!result.rowCount) {
      res.status(404).json({ error: 'Processo ou status não encontrado.' })
      return
    }
    res.status(204).end()
  } catch (error) {
    next(error)
  }
})

router.patch('/:id/complete', async (req, res, next) => {
  const processId = idSchema.safeParse(req.params.id)
  const parsed = conclusionSchema.safeParse(req.body)
  if (!processId.success || !parsed.success) {
    res.status(400).json({ error: parsed.success ? 'Identificador de processo inválido.' : parsed.error.issues[0]?.message ?? 'Dados de conclusão inválidos.' })
    return
  }
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const process = await client.query<{
      status_name: string
      conclusion_result: string | null
      conclusion_summary: string
    }>(
      `SELECT status.name AS status_name, process.conclusion_result, process.conclusion_summary
       FROM legal_processes process
       JOIN legal_process_statuses status ON status.id = process.status_id
       WHERE process.id = $1
       FOR UPDATE OF process`,
      [processId.data],
    )
    if (!process.rowCount) {
      await client.query('ROLLBACK')
      res.status(404).json({ error: 'Processo não encontrado.' })
      return
    }
    if (isConcludedStatus(process.rows[0].status_name)) {
      await client.query('ROLLBACK')
      res.status(409).json({ error: 'Este processo já está concluído.' })
      return
    }
    const concludedStatus = await client.query<{ id: number }>(
      `SELECT id::int AS id
       FROM legal_process_statuses
       WHERE lower(translate(name, 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc')) = 'concluido'
       ORDER BY position, id
       LIMIT 1`,
    )
    if (!concludedStatus.rowCount) {
      await client.query('ROLLBACK')
      res.status(409).json({ error: 'Cadastre um status chamado “Concluído” para encerrar processos.' })
      return
    }
    if (process.rows[0].conclusion_result) {
      await client.query(
        `INSERT INTO legal_process_conclusion_history
           (process_id, result, summary, concluded_at, concluded_by)
         SELECT p.id, p.conclusion_result, p.conclusion_summary, p.updated_at, $2
         FROM legal_processes p
         WHERE p.id = $1
           AND NOT EXISTS (
             SELECT 1 FROM legal_process_conclusion_history history
             WHERE history.process_id = p.id
               AND history.result = p.conclusion_result
               AND history.summary = p.conclusion_summary
           )`,
        [processId.data, req.session.user!.id],
      )
    }
    await client.query(
      `INSERT INTO legal_process_conclusion_history
         (process_id, result, summary, concluded_by)
       VALUES ($1, $2, $3, $4)`,
      [processId.data, parsed.data.result, parsed.data.summary, req.session.user!.id],
    )
    await client.query(
      `UPDATE legal_processes
       SET status_id = $1, conclusion_result = $2, conclusion_summary = $3, updated_at = now()
       WHERE id = $4`,
      [concludedStatus.rows[0].id, parsed.data.result, parsed.data.summary, processId.data],
    )
    await client.query('COMMIT')
    res.status(204).end()
  } catch (error) {
    await client.query('ROLLBACK')
    next(error)
  } finally {
    client.release()
  }
})

router.patch('/:id/reopen', async (req, res, next) => {
  const processId = idSchema.safeParse(req.params.id)
  const parsed = z.object({ statusId: z.number().int().positive() }).safeParse(req.body)
  if (!processId.success || !parsed.success) {
    res.status(400).json({ error: 'Processo ou status inválido.' })
    return
  }
  try {
    const reopened = await pool.query(
      `UPDATE legal_processes p
       SET status_id = $1, updated_at = now()
       WHERE p.id = $2
         AND EXISTS (
           SELECT 1 FROM legal_process_statuses target
           WHERE target.id = $1
             AND lower(translate(target.name, 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc')) <> 'concluido'
         )
         AND EXISTS (
           SELECT 1 FROM legal_process_statuses current_status
           WHERE current_status.id = p.status_id
             AND lower(translate(current_status.name, 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc')) = 'concluido'
         )
       RETURNING p.id`,
      [parsed.data.statusId, processId.data],
    )
    if (!reopened.rowCount) {
      const state = await pool.query<{ process_exists: boolean; target_exists: boolean; is_concluded: boolean }>(
        `SELECT EXISTS (SELECT 1 FROM legal_processes WHERE id = $2) AS process_exists,
                EXISTS (SELECT 1 FROM legal_process_statuses WHERE id = $1) AS target_exists,
                EXISTS (
                  SELECT 1 FROM legal_processes p
                  JOIN legal_process_statuses current_status ON current_status.id = p.status_id
                  WHERE p.id = $2
                    AND lower(translate(current_status.name, 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc')) = 'concluido'
                ) AS is_concluded`,
        [parsed.data.statusId, processId.data],
      )
      if (!state.rows[0].process_exists || !state.rows[0].target_exists) {
        res.status(404).json({ error: 'Processo ou fase não encontrada.' })
        return
      }
      res.status(409).json({
        error: state.rows[0].is_concluded
          ? 'Escolha uma fase diferente de Concluído.'
          : 'Somente processos concluídos podem ser reabertos.',
      })
      return
    }
    res.status(204).end()
  } catch (error) {
    next(error)
  }
})

router.patch('/:id/assignees', async (req, res, next) => {
  const processId = idSchema.safeParse(req.params.id)
  const parsed = z.object({ assigneeIds: z.array(idSchema).max(100) }).safeParse(req.body)
  if (!processId.success || !parsed.success) {
    res.status(400).json({ error: 'Identificador ou responsáveis inválidos.' })
    return
  }
  const assignees = [...new Set(parsed.data.assigneeIds)]
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const exists = await client.query('SELECT id FROM legal_processes WHERE id = $1 FOR UPDATE', [processId.data])
    if (!exists.rowCount) {
      await client.query('ROLLBACK')
      res.status(404).json({ error: 'Processo não encontrado.' })
      return
    }
    if (assignees.length) {
      const activeUsers = await client.query(
        `SELECT id FROM users WHERE id = ANY($1::bigint[]) AND status = 'active'`,
        [assignees],
      )
      if (activeUsers.rowCount !== assignees.length) {
        await client.query('ROLLBACK')
        res.status(400).json({ error: 'Selecione somente responsáveis com acesso ativo.' })
        return
      }
    }
    await client.query('DELETE FROM legal_process_assignees WHERE process_id = $1', [processId.data])
    for (const userId of assignees) {
      await client.query('INSERT INTO legal_process_assignees (process_id, user_id) VALUES ($1, $2)', [processId.data, userId])
    }
    await client.query('UPDATE legal_processes SET updated_at = now() WHERE id = $1', [processId.data])
    await client.query('COMMIT')
    res.status(204).end()
  } catch (error) {
    await client.query('ROLLBACK')
    next(error)
  } finally {
    client.release()
  }
})

router.patch('/:id/archive', async (req, res, next) => {
  const processId = idSchema.safeParse(req.params.id)
  const parsed = z.object({ reason: z.string().trim().max(500).optional().default('') }).safeParse(req.body ?? {})
  if (!processId.success || !parsed.success) {
    res.status(400).json({ error: 'Dados de arquivamento inválidos.' })
    return
  }
  try {
    const result = await pool.query<{ id: string; title: string; process_number: string }>(
      `UPDATE legal_processes
       SET archived_at = now(), archived_by = $2, archive_reason = $3, updated_at = now()
       WHERE id = $1 AND archived_at IS NULL
       RETURNING id::text, title, process_number`,
      [processId.data, req.session.user!.id, parsed.data.reason],
    )
    if (!result.rowCount) {
      const exists = await pool.query('SELECT archived_at FROM legal_processes WHERE id = $1', [processId.data])
      if (!exists.rowCount) {
        res.status(404).json({ error: 'Processo não encontrado.' })
        return
      }
      res.status(409).json({ error: 'Este processo já está arquivado.' })
      return
    }
    const archived = result.rows[0]
    await recordAuditLog({
      actorUserId: req.session.user!.id,
      actorName: req.session.user!.displayName,
      action: 'legal_process_archived',
      resourceType: 'legal_process',
      resourceId: archived.id,
      summary: `Processo jurídico arquivado: ${archived.process_number || archived.title}`,
      metadata: { title: archived.title, processNumber: archived.process_number, reason: parsed.data.reason },
    })
    res.status(204).end()
  } catch (error) {
    next(error)
  }
})

router.patch('/:id/unarchive', async (req, res, next) => {
  const processId = idSchema.safeParse(req.params.id)
  if (!processId.success) {
    res.status(400).json({ error: 'Identificador de processo inválido.' })
    return
  }
  try {
    const result = await pool.query<{ id: string; title: string; process_number: string }>(
      `UPDATE legal_processes
       SET archived_at = NULL, archived_by = NULL, archive_reason = '', updated_at = now()
       WHERE id = $1 AND archived_at IS NOT NULL
       RETURNING id::text, title, process_number`,
      [processId.data],
    )
    if (!result.rowCount) {
      const exists = await pool.query('SELECT archived_at FROM legal_processes WHERE id = $1', [processId.data])
      if (!exists.rowCount) {
        res.status(404).json({ error: 'Processo não encontrado.' })
        return
      }
      res.status(409).json({ error: 'Este processo não está arquivado.' })
      return
    }
    const restored = result.rows[0]
    await recordAuditLog({
      actorUserId: req.session.user!.id,
      actorName: req.session.user!.displayName,
      action: 'legal_process_unarchived',
      resourceType: 'legal_process',
      resourceId: restored.id,
      summary: `Processo jurídico desarquivado: ${restored.process_number || restored.title}`,
      metadata: { title: restored.title, processNumber: restored.process_number },
    })
    res.status(204).end()
  } catch (error) {
    next(error)
  }
})

router.delete('/:id', async (req, res, next) => {
  if (req.session.user?.role !== 'admin') {
    res.status(403).json({ error: 'Apenas administradores podem excluir definitivamente um processo jurídico. Utilize a opção Arquivar.' })
    return
  }
  const processId = idSchema.safeParse(req.params.id)
  if (!processId.success) {
    res.status(400).json({ error: 'Identificador de processo inválido.' })
    return
  }
  try {
    const result = await pool.query<{ id: string; title: string; process_number: string }>(
      'DELETE FROM legal_processes WHERE id = $1 RETURNING id::text, title, process_number',
      [processId.data],
    )
    if (!result.rowCount) {
      res.status(404).json({ error: 'Processo não encontrado.' })
      return
    }
    const deleted = result.rows[0]
    await recordAuditLog({
      actorUserId: req.session.user!.id,
      actorName: req.session.user!.displayName,
      action: 'legal_process_deleted',
      resourceType: 'legal_process',
      resourceId: deleted.id,
      summary: `Processo jurídico excluído: ${deleted.process_number || deleted.title}`,
      metadata: { title: deleted.title, processNumber: deleted.process_number },
    })
    res.status(204).end()
  } catch (error) {
    next(error)
  }
})

router.patch('/:id/links', async (req, res, next) => {
  const processId = idSchema.safeParse(req.params.id)
  const parsed = z.object({
    field: z.enum(['driveUrl', 'notebookUrl']),
    url: externalUrlSchema,
  }).safeParse(req.body)
  if (!processId.success || !parsed.success) {
    res.status(400).json({ error: 'Link inválido.' })
    return
  }
  try {
    const column = parsed.data.field === 'driveUrl' ? 'drive_url' : 'notebook_url'
    const result = await pool.query(
      `UPDATE legal_processes SET ${column} = $1, updated_at = now() WHERE id = $2 RETURNING id`,
      [parsed.data.url, processId.data],
    )
    if (!result.rowCount) {
      res.status(404).json({ error: 'Processo não encontrado.' })
      return
    }
    res.status(204).end()
  } catch (error) {
    next(error)
  }
})

router.post('/:id/comments', async (req, res, next) => {
  const processId = idSchema.safeParse(req.params.id)
  const parsed = commentSchema.safeParse(req.body)
  if (!processId.success || !parsed.success) {
    res.status(400).json({ error: parsed.success ? 'Identificador inválido.' : parsed.error.issues[0]?.message })
    return
  }
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const parentId = parsed.data.parentCommentId
    if (parentId) {
      const parent = await client.query(
        `SELECT id FROM legal_process_comments
         WHERE id = $1 AND process_id = $2 AND parent_comment_id IS NULL FOR UPDATE`,
        [parentId, processId.data],
      )
      if (!parent.rowCount) {
        await client.query('ROLLBACK')
        res.status(404).json({ error: 'Comentário para resposta não encontrado neste processo.' })
        return
      }
    }
    const mentionIds = [...new Set(parsed.data.mentionIds)]
    if (mentionIds.length) {
      const mentions = await client.query(
        `SELECT id FROM users WHERE id = ANY($1::bigint[]) AND status = 'active'`,
        [mentionIds],
      )
      if (mentions.rowCount !== mentionIds.length) {
        await client.query('ROLLBACK')
        res.status(400).json({ error: 'Uma ou mais pessoas mencionadas não estão ativas.' })
        return
      }
    }
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO legal_process_comments (process_id, author_id, parent_comment_id, body)
       SELECT $1, $2, $3, $4 WHERE EXISTS (SELECT 1 FROM legal_processes WHERE id = $1)
       RETURNING id`,
      [processId.data, req.session.user!.id, parentId, parsed.data.body],
    )
    if (!inserted.rowCount) {
      await client.query('ROLLBACK')
      res.status(404).json({ error: 'Processo não encontrado.' })
      return
    }
    for (const mentionId of mentionIds) {
      await client.query(
        'INSERT INTO legal_process_comment_mentions (comment_id, user_id) VALUES ($1, $2)',
        [inserted.rows[0].id, mentionId],
      )
    }
    await client.query('COMMIT')

    const notifyMentionIds = mentionIds.filter((id) => id !== req.session.user!.id)
    if (notifyMentionIds.length > 0) {
      const procInfo = await pool.query<{ process_number: string; claimant: string }>(
        'SELECT process_number, claimant FROM legal_processes WHERE id = $1',
        [processId.data],
      )
      const procNum = procInfo.rows[0]?.process_number || `#${processId.data}`
      const claimant = procInfo.rows[0]?.claimant || ''
      const originBase = (typeof req.headers.origin === 'string' ? req.headers.origin : '').replace(/\/+$/, '')
      const procLink = originBase ? `${originBase}/?page=legal-processes&processId=${encodeURIComponent(String(processId.data))}` : undefined
      const preview = parsed.data.body.slice(0, 320).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      void notifyUsersByEmail({
        userIds: notifyMentionIds,
        preferenceKey: 'legalMentions',
        eyebrow: 'PROCESSO JURÍDICO · ATECH',
        subject: `[ATech] Você foi mencionado no Processo ${procNum}`,
        heading: `${req.session.user!.displayName} mencionou você no Processo ${procNum}`,
        bodyHtml: `
          <p style="margin-top:0;"><strong>${req.session.user!.displayName}</strong> mencionou você no processo <strong>${procNum}</strong>${claimant ? ` (${claimant})` : ''}:</p>
          <blockquote style="margin:12px 0;padding:10px 14px;background:#f8fafc;border-left:3px solid #1d4ed8;color:#334155;">${preview}</blockquote>
        `,
        ctaLabel: procLink ? 'Abrir processo' : undefined,
        ctaUrl: procLink,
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
  const processId = idSchema.safeParse(req.params.id)
  const commentId = idSchema.safeParse(req.params.commentId)
  const parsed = z.object({ body: z.string().trim().min(1).max(6000) }).safeParse(req.body)
  if (!processId.success || !commentId.success || !parsed.success) {
    res.status(400).json({ error: 'Comentário inválido.' })
    return
  }
  try {
    const comment = await pool.query<{ author_id: string }>(
      'SELECT author_id FROM legal_process_comments WHERE id = $1 AND process_id = $2',
      [commentId.data, processId.data],
    )
    if (!comment.rowCount) {
      res.status(404).json({ error: 'Comentário não encontrado.' })
      return
    }
    if (comment.rows[0].author_id !== String(req.session.user!.id) && req.session.user!.role !== 'admin') {
      res.status(403).json({ error: 'Somente quem escreveu o comentário ou a administração pode editá-lo.' })
      return
    }
    await pool.query(
      'UPDATE legal_process_comments SET body = $1, updated_at = now() WHERE id = $2',
      [parsed.data.body, commentId.data],
    )
    res.status(204).end()
  } catch (error) {
    next(error)
  }
})

router.delete('/:id/comments/:commentId', async (req, res, next) => {
  const processId = idSchema.safeParse(req.params.id)
  const commentId = idSchema.safeParse(req.params.commentId)
  if (!processId.success || !commentId.success) {
    res.status(400).json({ error: 'Identificador inválido.' })
    return
  }
  try {
    const comment = await pool.query<{ author_id: string }>(
      'SELECT author_id FROM legal_process_comments WHERE id = $1 AND process_id = $2',
      [commentId.data, processId.data],
    )
    if (!comment.rowCount) {
      res.status(404).json({ error: 'Comentário não encontrado.' })
      return
    }
    if (comment.rows[0].author_id !== String(req.session.user!.id) && req.session.user!.role !== 'admin') {
      res.status(403).json({ error: 'Somente quem escreveu o comentário ou a administração pode excluí-lo.' })
      return
    }
    await pool.query('DELETE FROM legal_process_comments WHERE id = $1', [commentId.data])
    res.status(204).end()
  } catch (error) {
    next(error)
  }
})

router.post('/:id/payments', async (req, res, next) => {
  const processId = idSchema.safeParse(req.params.id)
  const parsed = paymentSchema.safeParse(req.body)
  if (!processId.success || !parsed.success) {
    res.status(400).json({ error: parsed.success ? 'Identificador inválido.' : parsed.error.issues[0]?.message })
    return
  }
  try {
    const result = await pool.query<{ id: string }>(
      `INSERT INTO legal_process_payments (process_id, description, amount, due_date, is_paid, created_by)
       SELECT $1, $2, $3, $4, $5, $6 WHERE EXISTS (SELECT 1 FROM legal_processes WHERE id = $1)
       RETURNING id`,
      [processId.data, parsed.data.description, parsed.data.amount, parsed.data.dueDate, parsed.data.isPaid, req.session.user!.id],
    )
    if (!result.rowCount) {
      res.status(404).json({ error: 'Processo não encontrado.' })
      return
    }
    res.status(201).json({ id: result.rows[0].id })
  } catch (error) {
    next(error)
  }
})

router.patch('/:id/payments/:paymentId', async (req, res, next) => {
  const processId = idSchema.safeParse(req.params.id)
  const paymentId = idSchema.safeParse(req.params.paymentId)
  const parsed = paymentSchema.safeParse(req.body)
  if (!processId.success || !paymentId.success || !parsed.success) {
    res.status(400).json({ error: parsed.success ? 'Identificador inválido.' : parsed.error.issues[0]?.message })
    return
  }
  try {
    const result = await pool.query(
      `UPDATE legal_process_payments SET description = $1, amount = $2, due_date = $3,
         is_paid = $4, updated_at = now()
       WHERE id = $5 AND process_id = $6 RETURNING id`,
      [parsed.data.description, parsed.data.amount, parsed.data.dueDate, parsed.data.isPaid, paymentId.data, processId.data],
    )
    if (!result.rowCount) {
      res.status(404).json({ error: 'Pagamento não encontrado.' })
      return
    }
    res.status(204).end()
  } catch (error) {
    next(error)
  }
})

router.delete('/:id/payments/:paymentId', async (req, res, next) => {
  const processId = idSchema.safeParse(req.params.id)
  const paymentId = idSchema.safeParse(req.params.paymentId)
  if (!processId.success || !paymentId.success) {
    res.status(400).json({ error: 'Identificador de pagamento inválido.' })
    return
  }
  try {
    const result = await pool.query(
      'DELETE FROM legal_process_payments WHERE id = $1 AND process_id = $2 RETURNING id',
      [paymentId.data, processId.data],
    )
    if (!result.rowCount) {
      res.status(404).json({ error: 'Pagamento não encontrado.' })
      return
    }
    res.status(204).end()
  } catch (error) {
    next(error)
  }
})

router.post('/:id/payments/:paymentId/attachments', async (req, res, next) => {
  const processId = idSchema.safeParse(req.params.id)
  const paymentId = idSchema.safeParse(req.params.paymentId)
  const parsed = uploadSchema.safeParse(req.body)
  if (!processId.success || !paymentId.success || !parsed.success) {
    res.status(400).json({ error: 'Arquivo inválido ou maior que o limite permitido.' })
    return
  }
  const safeName = parsed.data.fileName.replace(/[^\p{L}\p{N}._ ()-]/gu, '_')
  const contentType = parsed.data.contentType.toLowerCase()
  const content = Buffer.from(parsed.data.contentBase64, 'base64')
  const allowedTypes = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'] as const
  const mimeExtensions: Record<string, string[]> = {
    'application/pdf': ['.pdf'],
    'image/jpeg': ['.jpg', '.jpeg'],
    'image/png': ['.png'],
    'image/webp': ['.webp'],
  }
  const signatureCheck = validateBinaryFileSignature(content, contentType, allowedTypes)
  const lowerName = safeName.toLowerCase()
  const expectedExts = mimeExtensions[contentType] ?? []
  const extMatches = expectedExts.length === 0 || expectedExts.some((ext) => lowerName.endsWith(ext))
  if (!safeName || !signatureCheck.valid || !extMatches || !content.length || content.length > 5 * 1024 * 1024 ||
      content.toString('base64') !== parsed.data.contentBase64) {
    res.status(400).json({ error: 'Anexe PDF ou imagem JPEG, PNG ou WebP válida de até 5 MiB com extensão compatível.' })
    return
  }
  try {
    const result = await pool.query<{ id: string }>(
      `INSERT INTO legal_process_payment_attachments
         (payment_id, uploaded_by, file_name, content_type, file_size, content)
       SELECT $1, $2, $3, $4, $5, $6
       WHERE EXISTS (SELECT 1 FROM legal_process_payments WHERE id = $1 AND process_id = $7)
       RETURNING id`,
      [paymentId.data, req.session.user!.id, safeName, contentType, content.length, content, processId.data],
    )
    if (!result.rowCount) {
      res.status(404).json({ error: 'Pagamento não encontrado neste processo.' })
      return
    }
    res.status(201).json({ id: result.rows[0].id })
  } catch (error) {
    next(error)
  }
})

router.get('/:id/payments/:paymentId/attachments/:attachmentId', async (req, res, next) => {
  const processId = idSchema.safeParse(req.params.id)
  const paymentId = idSchema.safeParse(req.params.paymentId)
  const attachmentId = idSchema.safeParse(req.params.attachmentId)
  if (!processId.success || !paymentId.success || !attachmentId.success) {
    res.status(400).json({ error: 'Identificador de anexo inválido.' })
    return
  }
  try {
    const result = await pool.query<{ file_name: string; content_type: string; content: Buffer }>(
      `SELECT a.file_name, a.content_type, a.content
       FROM legal_process_payment_attachments a
       JOIN legal_process_payments p ON p.id = a.payment_id AND p.process_id = $2
       WHERE a.id = $1 AND a.payment_id = $3`,
      [attachmentId.data, processId.data, paymentId.data],
    )
    const file = result.rows[0]
    if (!file) {
      res.status(404).json({ error: 'Comprovante não encontrado.' })
      return
    }
    const asciiName = file.file_name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_')
    res.setHeader('Content-Type', file.content_type)
    res.setHeader('Content-Disposition', `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(file.file_name)}`)
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.send(file.content)
  } catch (error) {
    next(error)
  }
})

export default router
