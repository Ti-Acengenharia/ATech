import { Router } from 'express'
import { z } from 'zod'
import { requireAdmin, requireAuth, requirePageAccess } from '../auth.js'
import { APP_TIMEZONE } from '../config.js'
import { pool } from '../db.js'
import { recordAuditLog } from '../services/audit-log.js'
import { validateBinaryFileSignature } from '../services/file-validation.js'
import {
  calculateNextDueDate,
  getMaintenanceAlertSettingsPublic,
  runMaintenanceAlerts,
  saveMaintenanceAlertSettings,
  sendMaintenanceTestEmail,
  type PeriodicityUnit,
} from '../services/maintenance-alerts.js'
import { broadcastSyncEvent } from '../services/sync-events.js'

const router = Router()
const idSchema = z.coerce.number().int().positive()
const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const periodicityUnitSchema = z.enum(['days', 'months', 'years'])
const maintenanceKindSchema = z.enum(['periodic', 'corrective'])

const evidenceUploadSchema = z.object({
  fileName: z.string().trim().min(1).max(255),
  contentType: z.string().trim().min(1).max(150),
  contentBase64: z.string().min(4).max(12_000_000),
})

const initialCorrectiveRecordSchema = z.object({
  performedAt: dateSchema,
  provider: z.string().trim().max(180).default(''),
  cost: z.number().finite().nonnegative().max(99_999_999.99).nullable().optional(),
  notes: z.string().trim().max(5000).default(''),
  evidences: z.array(evidenceUploadSchema).max(10).default([]),
})

const planSchema = z.object({
  maintenanceKind: maintenanceKindSchema.default('periodic'),
  title: z.string().trim().min(2).max(200),
  locationEquipment: z.string().trim().min(2).max(200),
  category: z.string().trim().min(1).max(80).default('geral'),
  periodicityValue: z.coerce.number().int().min(1).max(3650).nullable().optional(),
  periodicityUnit: periodicityUnitSchema.nullable().optional(),
  description: z.string().trim().max(4000).default(''),
  defaultProvider: z.string().trim().max(180).default(''),
  nextDueDate: dateSchema.nullable().optional(),
  isActive: z.boolean().default(true),
  initialRecord: initialCorrectiveRecordSchema.optional(),
}).superRefine((val, ctx) => {
  if (val.maintenanceKind === 'periodic') {
    if (!val.periodicityValue || val.periodicityValue < 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Informe a periodicidade para manutenções periódicas.',
        path: ['periodicityValue'],
      })
    }
    if (!val.periodicityUnit) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Informe a unidade da periodicidade.',
        path: ['periodicityUnit'],
      })
    }
  }
})

const recordSchema = z.object({
  performedAt: dateSchema,
  provider: z.string().trim().max(180).default(''),
  cost: z.number().finite().nonnegative().max(99_999_999.99).nullable().optional(),
  notes: z.string().trim().max(5000).default(''),
  nextDueDateOverride: dateSchema.nullable().optional(),
  evidences: z.array(evidenceUploadSchema).max(10).default([]),
})

const alertSettingsSchema = z.object({
  enabled: z.boolean(),
  alertDaysBefore: z.coerce.number().int().min(1).max(365),
  recipientEmails: z.array(z.string().trim().email()).max(30),
  smtpHost: z.string().trim().max(255).default(''),
  smtpPort: z.coerce.number().int().min(1).max(65535).default(587),
  smtpSecure: z.boolean().default(false),
  smtpUser: z.string().trim().max(255).default(''),
  smtpPassword: z.string().max(255).optional(),
  clearSmtpPassword: z.boolean().optional(),
  smtpFrom: z.string().trim().max(255).default(''),
})

function getTodayIso(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: APP_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date())
}

const allowedEvidenceTypes = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'] as const
const mimeExtensions: Record<string, string[]> = {
  'application/pdf': ['.pdf'],
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/png': ['.png'],
  'image/webp': ['.webp'],
}

function validateEvidenceFile(file: z.infer<typeof evidenceUploadSchema>): { safeName: string; contentType: string; content: Buffer } {
  const safeName = file.fileName.replace(/[^\p{L}\p{N}._ ()-]/gu, '_')
  const contentType = file.contentType.toLowerCase()
  const content = Buffer.from(file.contentBase64, 'base64')
  const signature = validateBinaryFileSignature(content, contentType, allowedEvidenceTypes)
  const expectedExts = mimeExtensions[contentType] ?? []
  const lowerName = safeName.toLowerCase()
  const extOk = expectedExts.length === 0 || expectedExts.some((ext) => lowerName.endsWith(ext))
  if (!safeName || !signature.valid || !extOk || !content.length || content.length > 8 * 1024 * 1024) {
    throw new Error(`Arquivo inválido (${file.fileName}). Envie PDF ou imagem JPEG, PNG ou WebP de até 8 MiB.`)
  }
  return { safeName, contentType, content }
}

router.use(requireAuth)

// === CONFIGURAÇÕES DE ALERTAS POR E-MAIL (ADMIN) ===
router.get('/alert-settings', requireAdmin, async (_req, res, next) => {
  try {
    const settings = await getMaintenanceAlertSettingsPublic()
    res.json({ settings })
  } catch (error) {
    next(error)
  }
})

router.put('/alert-settings', requireAdmin, async (req, res, next) => {
  const parsed = alertSettingsSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Configurações inválidas.' })
    return
  }
  try {
    const settings = await saveMaintenanceAlertSettings(parsed.data, {
      id: req.session.user!.id,
      displayName: req.session.user!.displayName,
    })
    res.json({ settings, message: 'Configurações de alertas de manutenção salvas com sucesso.' })
  } catch (error) {
    next(error)
  }
})

router.post('/alert-settings/test', requireAdmin, async (req, res, next) => {
  const parsed = z.object({ email: z.string().trim().email() }).safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: 'Informe um endereço de e-mail válido para teste.' })
    return
  }
  try {
    await sendMaintenanceTestEmail(parsed.data.email)
    res.json({ success: true, message: `E-mail de teste enviado para ${parsed.data.email}.` })
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : 'Falha ao enviar e-mail de teste.' })
  }
})

router.post('/alert-settings/run', requireAdmin, async (req, res, next) => {
  try {
    const result = await runMaintenanceAlerts('manual', {
      id: req.session.user!.id,
      displayName: req.session.user!.displayName,
    })
    res.json(result)
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : 'Falha ao disparar alertas.' })
  }
})

// === ACESSO À PÁGINA DE MANUTENÇÕES ===
router.use(requirePageAccess('maintenances'))

router.get('/', async (_req, res, next) => {
  try {
    const todayIso = getTodayIso()
    const [plansRes, alertSettings] = await Promise.all([
      pool.query<{
        id: string
        maintenance_kind: 'periodic' | 'corrective'
        title: string
        location_equipment: string
        category: string
        periodicity_value: number | null
        periodicity_unit: PeriodicityUnit | null
        description: string
        default_provider: string
        last_performed_at: string | null
        next_due_date: string | null
        last_alert_sent_at: string | null
        is_active: boolean
        records_count: number
        evidences_count: number
        days_until_due: number | null
        created_at: string
        updated_at: string
      }>(
        `SELECT p.id::text, p.maintenance_kind, p.title, p.location_equipment, p.category,
                p.periodicity_value, p.periodicity_unit, p.description, p.default_provider,
                p.last_performed_at::text, p.next_due_date::text, p.last_alert_sent_at::text,
                p.is_active, p.created_at::text, p.updated_at::text,
                CASE WHEN p.maintenance_kind = 'periodic' AND p.next_due_date IS NOT NULL
                  THEN (p.next_due_date - $1::date)::int
                  ELSE NULL END AS days_until_due,
                (SELECT count(*)::int FROM maintenance_records r WHERE r.plan_id = p.id) AS records_count,
                (SELECT count(*)::int
                 FROM maintenance_record_evidences e
                 JOIN maintenance_records r ON r.id = e.record_id
                 WHERE r.plan_id = p.id) AS evidences_count
         FROM maintenance_plans p
         ORDER BY p.is_active DESC,
                  CASE WHEN p.maintenance_kind = 'periodic' THEN 0 ELSE 1 END ASC,
                  p.next_due_date ASC NULLS LAST,
                  p.last_performed_at DESC NULLS LAST,
                  lower(p.title) ASC`,
        [todayIso],
      ),
      getMaintenanceAlertSettingsPublic(),
    ])

    res.json({
      alertDaysBefore: alertSettings.alertDaysBefore,
      alertsEnabled: alertSettings.enabled,
      plans: plansRes.rows.map((row) => ({
        id: Number(row.id),
        maintenanceKind: row.maintenance_kind,
        title: row.title,
        locationEquipment: row.location_equipment,
        category: row.category,
        periodicityValue: row.periodicity_value,
        periodicityUnit: row.periodicity_unit,
        description: row.description,
        defaultProvider: row.default_provider,
        lastPerformedAt: row.last_performed_at,
        nextDueDate: row.next_due_date,
        lastAlertSentAt: row.last_alert_sent_at,
        isActive: row.is_active,
        recordsCount: row.records_count,
        evidencesCount: row.evidences_count,
        daysUntilDue: row.days_until_due,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      })),
    })
  } catch (error) {
    next(error)
  }
})

router.post('/', async (req, res, next) => {
  const parsed = planSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados da manutenção inválidos.' })
    return
  }
  const data = parsed.data
  const isCorrective = data.maintenanceKind === 'corrective'

  let validatedFiles: Array<{ safeName: string; contentType: string; content: Buffer }> = []
  if (isCorrective && data.initialRecord?.evidences?.length) {
    try {
      validatedFiles = data.initialRecord.evidences.map(validateEvidenceFile)
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Evidência inválida.' })
      return
    }
  }

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const initialPerformedAt = isCorrective ? (data.initialRecord?.performedAt ?? null) : null
    const result = await client.query<{ id: string }>(
      `INSERT INTO maintenance_plans
         (maintenance_kind, title, location_equipment, category, periodicity_value, periodicity_unit,
          description, default_provider, last_performed_at, next_due_date, is_active, created_by, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $12)
       RETURNING id::text`,
      [
        data.maintenanceKind,
        data.title,
        data.locationEquipment,
        data.category,
        isCorrective ? null : data.periodicityValue,
        isCorrective ? null : data.periodicityUnit,
        data.description,
        data.defaultProvider,
        initialPerformedAt,
        isCorrective ? null : (data.nextDueDate ?? null),
        data.isActive,
        req.session.user!.id,
      ],
    )
    const id = Number(result.rows[0].id)

    if (isCorrective && data.initialRecord) {
      const recRes = await client.query<{ id: string }>(
        `INSERT INTO maintenance_records (plan_id, performed_at, provider, cost, notes, created_by)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id::text`,
        [
          id,
          data.initialRecord.performedAt,
          data.initialRecord.provider || data.defaultProvider,
          data.initialRecord.cost ?? null,
          data.initialRecord.notes || data.description,
          req.session.user!.id,
        ],
      )
      const recordId = Number(recRes.rows[0].id)
      for (const file of validatedFiles) {
        await client.query(
          `INSERT INTO maintenance_record_evidences (record_id, file_name, content_type, file_size, content, uploaded_by)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [recordId, file.safeName, file.contentType, file.content.length, file.content, req.session.user!.id],
        )
      }
    }

    await recordAuditLog(
      {
        actorUserId: req.session.user!.id,
        actorName: req.session.user!.displayName,
        action: 'maintenance_plan_created',
        resourceType: 'maintenance_plan',
        resourceId: String(id),
        summary: isCorrective
          ? `Manutenção corretiva registrada: ${data.title} (${data.locationEquipment})`
          : `Plano de manutenção periódica criado: ${data.title} (${data.locationEquipment})`,
        metadata: {
          maintenanceKind: data.maintenanceKind,
          title: data.title,
          locationEquipment: data.locationEquipment,
          periodicityValue: isCorrective ? null : data.periodicityValue,
          periodicityUnit: isCorrective ? null : data.periodicityUnit,
        },
      },
      client,
    )
    await client.query('COMMIT')
    void broadcastSyncEvent({ scope: 'maintenances', action: 'create', entityId: id })
    res.status(201).json({ id })
  } catch (error) {
    await client.query('ROLLBACK')
    next(error)
  } finally {
    client.release()
  }
})

router.put('/:id', async (req, res, next) => {
  const planId = idSchema.safeParse(req.params.id)
  const parsed = planSchema.safeParse(req.body)
  if (!planId.success || !parsed.success) {
    res.status(400).json({ error: parsed.success ? 'Identificador inválido.' : parsed.error.issues[0]?.message ?? 'Dados inválidos.' })
    return
  }
  const data = parsed.data
  const isCorrective = data.maintenanceKind === 'corrective'
  try {
    const existingRes = await pool.query<{
      maintenance_kind: 'periodic' | 'corrective'
      last_performed_at: string | null
      next_due_date: string | null
      periodicity_value: number | null
      periodicity_unit: PeriodicityUnit | null
    }>(
      `SELECT maintenance_kind, last_performed_at::text, next_due_date::text, periodicity_value, periodicity_unit
       FROM maintenance_plans WHERE id = $1`,
      [planId.data],
    )
    if (!existingRes.rowCount) {
      res.status(404).json({ error: 'Manutenção não encontrada.' })
      return
    }
    const existing = existingRes.rows[0]
    let nextDueDate: string | null = null
    if (!isCorrective) {
      const existingNextDue = existing.next_due_date ? existing.next_due_date.slice(0, 10) : null
      const periodicityChanged =
        existing.maintenance_kind !== 'periodic' ||
        data.periodicityValue !== existing.periodicity_value ||
        data.periodicityUnit !== existing.periodicity_unit
      nextDueDate = data.nextDueDate ? data.nextDueDate.slice(0, 10) : null
      if (!nextDueDate && existing.last_performed_at && data.periodicityValue && data.periodicityUnit) {
        nextDueDate = calculateNextDueDate(existing.last_performed_at, data.periodicityValue, data.periodicityUnit)
      } else if (periodicityChanged && nextDueDate && nextDueDate === existingNextDue && data.periodicityValue && data.periodicityUnit) {
        if (existing.last_performed_at) {
          nextDueDate = calculateNextDueDate(existing.last_performed_at, data.periodicityValue, data.periodicityUnit)
        } else if (existing.periodicity_value && existing.periodicity_unit) {
          const baseDate = calculateNextDueDate(existingNextDue, -existing.periodicity_value, existing.periodicity_unit)
          nextDueDate = calculateNextDueDate(baseDate, data.periodicityValue, data.periodicityUnit)
        }
      }
    }
    await pool.query(
      `UPDATE maintenance_plans
       SET maintenance_kind = $1,
           title = $2, location_equipment = $3, category = $4,
           periodicity_value = $5, periodicity_unit = $6,
           description = $7, default_provider = $8,
           next_due_date = $9, is_active = $10,
           last_alert_sent_for_due_date = CASE WHEN next_due_date IS DISTINCT FROM $9::date THEN NULL ELSE last_alert_sent_for_due_date END,
           updated_by = $11, updated_at = now()
       WHERE id = $12`,
      [
        data.maintenanceKind,
        data.title,
        data.locationEquipment,
        data.category,
        isCorrective ? null : data.periodicityValue,
        isCorrective ? null : data.periodicityUnit,
        data.description,
        data.defaultProvider,
        nextDueDate,
        data.isActive,
        req.session.user!.id,
        planId.data,
      ],
    )
    void broadcastSyncEvent({ scope: 'maintenances', action: 'update', entityId: planId.data })
    res.status(204).end()
  } catch (error) {
    next(error)
  }
})

router.delete('/:id', async (req, res, next) => {
  const planId = idSchema.safeParse(req.params.id)
  if (!planId.success) {
    res.status(400).json({ error: 'Identificador inválido.' })
    return
  }
  try {
    const result = await pool.query<{ id: string; title: string; location_equipment: string }>(
      `DELETE FROM maintenance_plans WHERE id = $1 RETURNING id::text, title, location_equipment`,
      [planId.data],
    )
    if (!result.rowCount) {
      res.status(404).json({ error: 'Plano de manutenção não encontrado.' })
      return
    }
    await recordAuditLog({
      actorUserId: req.session.user!.id,
      actorName: req.session.user!.displayName,
      action: 'maintenance_plan_deleted',
      resourceType: 'maintenance_plan',
      resourceId: result.rows[0].id,
      summary: `Plano de manutenção excluído: ${result.rows[0].title} (${result.rows[0].location_equipment})`,
    })
    void broadcastSyncEvent({ scope: 'maintenances', action: 'delete', entityId: planId.data })
    res.status(204).end()
  } catch (error) {
    next(error)
  }
})

// === HISTÓRICO DE MANUTENÇÕES REALIZADAS E EVIDÊNCIAS ===
router.get('/:id/records', async (req, res, next) => {
  const planId = idSchema.safeParse(req.params.id)
  if (!planId.success) {
    res.status(400).json({ error: 'Identificador inválido.' })
    return
  }
  try {
    const recordsRes = await pool.query<{
      id: string
      performed_at: string
      provider: string
      cost: string | null
      notes: string
      created_by_name: string
      created_at: string
      evidences: Array<{ id: number; fileName: string; contentType: string; fileSize: number }>
    }>(
      `SELECT r.id::text, r.performed_at::text, r.provider, r.cost::text, r.notes,
              COALESCE(u.display_name, '') AS created_by_name,
              r.created_at::text,
              COALESCE((
                SELECT json_agg(json_build_object(
                  'id', e.id::int,
                  'fileName', e.file_name,
                  'contentType', e.content_type,
                  'fileSize', e.file_size
                ) ORDER BY e.created_at, e.id)
                FROM maintenance_record_evidences e
                WHERE e.record_id = r.id
              ), '[]'::json) AS evidences
       FROM maintenance_records r
       LEFT JOIN users u ON u.id = r.created_by
       WHERE r.plan_id = $1
       ORDER BY r.performed_at DESC, r.id DESC`,
      [planId.data],
    )
    res.json({
      records: recordsRes.rows.map((r) => ({
        id: Number(r.id),
        performedAt: r.performed_at,
        provider: r.provider,
        cost: r.cost !== null ? Number(r.cost) : null,
        notes: r.notes,
        createdByName: r.created_by_name,
        createdAt: r.created_at,
        evidences: r.evidences,
      })),
    })
  } catch (error) {
    next(error)
  }
})

router.post('/:id/records', async (req, res, next) => {
  const planId = idSchema.safeParse(req.params.id)
  const parsed = recordSchema.safeParse(req.body)
  if (!planId.success || !parsed.success) {
    res.status(400).json({ error: parsed.success ? 'Identificador inválido.' : parsed.error.issues[0]?.message ?? 'Dados inválidos.' })
    return
  }

  let validatedFiles: Array<{ safeName: string; contentType: string; content: Buffer }> = []
  try {
    validatedFiles = parsed.data.evidences.map(validateEvidenceFile)
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Evidência inválida.' })
    return
  }

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const planRes = await client.query<{
      id: string
      maintenance_kind: 'periodic' | 'corrective'
      title: string
      location_equipment: string
      periodicity_value: number | null
      periodicity_unit: PeriodicityUnit | null
      last_performed_at: string | null
    }>(
      `SELECT id::text, maintenance_kind, title, location_equipment, periodicity_value, periodicity_unit, last_performed_at::text
       FROM maintenance_plans WHERE id = $1 FOR UPDATE`,
      [planId.data],
    )
    if (!planRes.rowCount) {
      await client.query('ROLLBACK')
      res.status(404).json({ error: 'Plano de manutenção não encontrado.' })
      return
    }
    const plan = planRes.rows[0]

    const inserted = await client.query<{ id: string }>(
      `INSERT INTO maintenance_records (plan_id, performed_at, provider, cost, notes, created_by)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id::text`,
      [
        planId.data,
        parsed.data.performedAt,
        parsed.data.provider,
        parsed.data.cost ?? null,
        parsed.data.notes,
        req.session.user!.id,
      ],
    )
    const recordId = Number(inserted.rows[0].id)

    for (const file of validatedFiles) {
      await client.query(
        `INSERT INTO maintenance_record_evidences (record_id, file_name, content_type, file_size, content, uploaded_by)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [recordId, file.safeName, file.contentType, file.content.length, file.content, req.session.user!.id],
      )
    }

    // Recalcular última execução e próxima data prevista
    const latestRes = await client.query<{ latest_date: string }>(
      `SELECT max(performed_at)::text AS latest_date FROM maintenance_records WHERE plan_id = $1`,
      [planId.data],
    )
    const latestDate = latestRes.rows[0]?.latest_date ?? parsed.data.performedAt
    const nextDueDate = plan.maintenance_kind === 'periodic' && plan.periodicity_value && plan.periodicity_unit
      ? (parsed.data.nextDueDateOverride ?? calculateNextDueDate(latestDate, plan.periodicity_value, plan.periodicity_unit))
      : null

    await client.query(
      `UPDATE maintenance_plans
       SET last_performed_at = $1,
           next_due_date = $2,
           last_alert_sent_for_due_date = NULL,
           updated_by = $3,
           updated_at = now()
       WHERE id = $4`,
      [latestDate, nextDueDate, req.session.user!.id, planId.data],
    )

    await recordAuditLog(
      {
        actorUserId: req.session.user!.id,
        actorName: req.session.user!.displayName,
        action: 'maintenance_record_created',
        resourceType: 'maintenance_plan',
        resourceId: String(planId.data),
        summary: nextDueDate
          ? `Manutenção registrada em ${plan.title} (${plan.location_equipment}) — data ${parsed.data.performedAt}, próxima prevista: ${nextDueDate}`
          : `Manutenção corretiva registrada em ${plan.title} (${plan.location_equipment}) — data ${parsed.data.performedAt}`,
        metadata: { recordId, performedAt: parsed.data.performedAt, nextDueDate, evidencesCount: validatedFiles.length },
      },
      client,
    )

    await client.query('COMMIT')
    void broadcastSyncEvent({ scope: 'maintenances', action: 'record_created', entityId: planId.data })
    res.status(201).json({ id: recordId, nextDueDate })
  } catch (error) {
    await client.query('ROLLBACK')
    next(error)
  } finally {
    client.release()
  }
})

router.delete('/:id/records/:recordId', async (req, res, next) => {
  const planId = idSchema.safeParse(req.params.id)
  const recordId = idSchema.safeParse(req.params.recordId)
  if (!planId.success || !recordId.success) {
    res.status(400).json({ error: 'Identificador inválido.' })
    return
  }
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const deleted = await client.query(
      `DELETE FROM maintenance_records WHERE id = $1 AND plan_id = $2 RETURNING id`,
      [recordId.data, planId.data],
    )
    if (!deleted.rowCount) {
      await client.query('ROLLBACK')
      res.status(404).json({ error: 'Registro de manutenção não encontrado.' })
      return
    }
    const planRes = await client.query<{
      maintenance_kind: 'periodic' | 'corrective'
      periodicity_value: number | null
      periodicity_unit: PeriodicityUnit | null
    }>(
      `SELECT maintenance_kind, periodicity_value, periodicity_unit FROM maintenance_plans WHERE id = $1 FOR UPDATE`,
      [planId.data],
    )
    const latestRes = await client.query<{ latest_date: string | null }>(
      `SELECT max(performed_at)::text AS latest_date FROM maintenance_records WHERE plan_id = $1`,
      [planId.data],
    )
    const latestDate = latestRes.rows[0]?.latest_date ?? null
    const planRow = planRes.rows[0]
    const nextDue =
      latestDate && planRow?.maintenance_kind === 'periodic' && planRow.periodicity_value && planRow.periodicity_unit
        ? calculateNextDueDate(latestDate, planRow.periodicity_value, planRow.periodicity_unit)
        : null
    await client.query(
      `UPDATE maintenance_plans
       SET last_performed_at = $1,
           next_due_date = CASE WHEN maintenance_kind = 'periodic' THEN COALESCE($2, next_due_date) ELSE NULL END,
           updated_by = $3,
           updated_at = now()
       WHERE id = $4`,
      [latestDate, nextDue, req.session.user!.id, planId.data],
    )
    await client.query('COMMIT')
    void broadcastSyncEvent({ scope: 'maintenances', action: 'record_deleted', entityId: planId.data })
    res.status(204).end()
  } catch (error) {
    await client.query('ROLLBACK')
    next(error)
  } finally {
    client.release()
  }
})

router.get('/evidences/:evidenceId', async (req, res, next) => {
  const evidenceId = idSchema.safeParse(req.params.evidenceId)
  if (!evidenceId.success) {
    res.status(400).json({ error: 'Identificador de evidência inválido.' })
    return
  }
  try {
    const result = await pool.query<{ file_name: string; content_type: string; content: Buffer }>(
      `SELECT file_name, content_type, content FROM maintenance_record_evidences WHERE id = $1`,
      [evidenceId.data],
    )
    const file = result.rows[0]
    if (!file) {
      res.status(404).json({ error: 'Evidência não encontrada.' })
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

export default router
