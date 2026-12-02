import { Router } from 'express'
import { z } from 'zod'
import { env } from '../config.js'
import { accessProfileKeys, pageAccessKeys, requireAdmin } from '../auth.js'
import { pool } from '../db.js'
import type { AccessProfileKey, ManagedUser, UserStatus } from '../domain/user.js'
import { recordAuditLog } from '../services/audit-log.js'
import { sendUserInvitationEmail } from '../services/email-notifications.js'
import { broadcastSyncEvent } from '../services/sync-events.js'
import { invalidateHomeSummaryCache } from './home.js'
import { getCvcrmVisitSyncSettings } from '../services/cvcrm-visit-sync.js'

const router = Router()

const invitationSchema = z.object({
  email: z.string().email().transform((email) => email.trim().toLowerCase()),
  accessProfiles: z.array(z.enum(accessProfileKeys)).min(1).max(accessProfileKeys.length).optional(),
})

const statusSchema = z.object({
  status: z.enum(['active', 'suspended']),
})

const roleSchema = z.object({
  role: z.enum(['admin', 'member']),
})

const pageAccessSchema = z.object({
  pages: z.array(z.enum(pageAccessKeys)).max(pageAccessKeys.length),
})

const accessProfilesSchema = z.object({
  profiles: z.array(z.enum(accessProfileKeys)).min(1, 'Selecione pelo menos um perfil de área.').max(accessProfileKeys.length),
})

router.use(requireAdmin)

router.get('/', async (_req, res, next) => {
  try {
    const result = await pool.query<{
      id: number
      email: string
      display_name: string
      role: ManagedUser['role']
      status: UserStatus
      created_at: Date
      last_login_at: Date | null
      can_access_legal_processes: boolean
      can_view_other_personal_activities: boolean
      can_create_visit_terms: boolean
      can_create_completion_terms: boolean
      page_access: string[]
      access_profiles: string[]
      has_pin: boolean
      has_signature: boolean
      is_pin_locked: boolean
    }>(
      `SELECT u.id, u.email, u.display_name, u.role, u.status, u.created_at, u.last_login_at,
              (u.signature_pin_hash IS NOT NULL) AS has_pin,
              (u.signature_data_ciphertext IS NOT NULL) AS has_signature,
              (u.signature_pin_locked_until IS NOT NULL AND u.signature_pin_locked_until > NOW()) AS is_pin_locked,
              (u.role = 'admin' OR a.user_id IS NOT NULL OR EXISTS (
                SELECT 1 FROM user_page_access p WHERE p.user_id = u.id AND p.page_key = 'legal-processes'
              )) AS can_access_legal_processes,
              COALESCE((
                SELECT array_agg(p.page_key ORDER BY p.page_key)
                FROM user_page_access p WHERE p.user_id = u.id
              ), ARRAY[]::varchar[]) AS page_access,
              COALESCE((
                SELECT array_agg(ap.profile_key ORDER BY ap.profile_key)
                FROM user_access_profiles ap WHERE ap.user_id = u.id
              ), ARRAY[]::varchar[]) AS access_profiles
              , COALESCE((
                SELECT can_view_others FROM user_personal_activity_permissions p WHERE p.user_id = u.id
              ), FALSE) AS can_view_other_personal_activities,
              (COALESCE(u.can_create_visit_terms, FALSE) OR u.role = 'admin') AS can_create_visit_terms,
              (COALESCE(u.can_create_completion_terms, FALSE) OR u.role = 'admin') AS can_create_completion_terms
       FROM users u LEFT JOIN legal_process_access a ON a.user_id = u.id
       ORDER BY CASE u.role WHEN 'admin' THEN 0 ELSE 1 END, u.created_at DESC`,
    )

    const users: ManagedUser[] = result.rows.map((user) => {
      const validProfiles = user.access_profiles.filter(
        (k): k is AccessProfileKey => k === 'assistencia_tecnica' || k === 'pos_obra',
      )
      return {
        id: user.id,
        email: user.email,
        displayName: user.display_name,
        role: user.role,
        status: user.status,
        createdAt: user.created_at.toISOString(),
        lastLoginAt: user.last_login_at?.toISOString() ?? null,
        canAccessLegalProcesses: user.can_access_legal_processes,
        pageAccess: user.role === 'admin' ? [...pageAccessKeys] : user.page_access,
        accessProfiles: validProfiles.length > 0 ? validProfiles : [...accessProfileKeys],
        canViewOtherPersonalActivities: user.can_view_other_personal_activities,
        canCreateVisitTerms: user.can_create_visit_terms,
        canCreateCompletionTerms: user.can_create_completion_terms,
        hasPin: user.has_pin,
        hasSignature: user.has_signature,
        isPinLocked: user.is_pin_locked,
      }
    })
    res.json({ users })
  } catch (error) {
    next(error)
  }
})

router.get('/audit-logs', async (_req, res, next) => {
  try {
    const result = await pool.query<{
      id: string
      actor_user_id: number | null
      actor_name: string
      action: string
      resource_type: string
      resource_id: string
      summary: string
      metadata: Record<string, unknown> | null
      created_at: Date
    }>(
      `SELECT id::text, actor_user_id, actor_name, action, resource_type, resource_id, summary, metadata, created_at
       FROM system_audit_logs
       ORDER BY created_at DESC, id DESC
       LIMIT 150`,
    )
    const rows = result.rows
    const legacyVisitIds = rows
      .filter((row) => {
        if (row.action !== 'ticket_visit_finalized') return false
        const m = typeof row.metadata === 'string'
          ? (() => { try { return JSON.parse(row.metadata) } catch { return {} } })()
          : row.metadata
        return !m || typeof m !== 'object' || Object.keys(m).length === 0
      })
      .map((row) => Number(row.resource_id))
      .filter((id) => Number.isInteger(id) && id > 0)

    const reconstructedVisitMeta = new Map<string, Record<string, unknown>>()
    if (legacyVisitIds.length > 0) {
      const [visitsRes, syncSettings] = await Promise.all([
        pool.query<{
          id: string
          ticket_id: string
          protocol: string
          visit_date: string | null
          finalized_at: string | null
          cvcrm_declaration_status: string
          cvcrm_declaration_error: string | null
          cvcrm_declaration_sent_at: string | null
          cvcrm_report_status: string
          cvcrm_report_error: string | null
          cvcrm_report_sent_at: string | null
          decl_name: string | null
          decl_size: number | null
          rep_name: string | null
          rep_size: number | null
        }>(
          `SELECT v.id::text, v.ticket_id::text, v.protocol, v.visit_date::text, v.finalized_at::text,
                  v.cvcrm_declaration_status, v.cvcrm_declaration_error, v.cvcrm_declaration_sent_at::text,
                  v.cvcrm_report_status, v.cvcrm_report_error, v.cvcrm_report_sent_at::text,
                  da.file_name AS decl_name, da.file_size AS decl_size,
                  ra.file_name AS rep_name, ra.file_size AS rep_size
           FROM ticket_visits v
           LEFT JOIN ticket_attachments da ON da.id = v.declaration_attachment_id
           LEFT JOIN ticket_attachments ra ON ra.id = v.report_attachment_id
           WHERE v.id = ANY($1::bigint[])`,
          [legacyVisitIds],
        ),
        getCvcrmVisitSyncSettings(),
      ])

      const endpoint = env.CVCRM_SUBDOMAIN
        ? `https://${env.CVCRM_SUBDOMAIN}.cvcrm.com.br/api/v1/relacionamento/atendimentos/mensagem-atendimento`
        : '/api/v1/relacionamento/atendimentos/mensagem-atendimento'

      for (const v of visitsRes.rows) {
        const refDate = v.visit_date || v.finalized_at
        const visitDateBr = refDate
          ? new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date(refDate))
          : '—'
        reconstructedVisitMeta.set(v.id, {
          reconstructedFromLegacyVisit: true,
          ticketId: Number(v.ticket_id),
          protocol: v.protocol,
          declarationAT001: {
            status: v.cvcrm_declaration_status,
            sentAt: v.cvcrm_declaration_sent_at,
            error: v.cvcrm_declaration_error,
            endpoint,
            payload: {
              idatendimento: Number(v.ticket_id),
              mensagem: `Prezado(a) cliente,\nSegue Declaração de Visita Técnica realizada em ${visitDateBr}`,
              cliente_visualiza: syncSettings.declarationVisibility === 'public' ? 'S' : 'N',
              arquivos: v.decl_name
                ? [{ nome: v.decl_name, tamanho_bytes: String(v.decl_size ?? 0), tipo: 'application/pdf', base64: `<base64 omitido (${v.decl_size ?? 0} bytes)>` }]
                : [],
            },
          },
          reportAT002: {
            status: v.cvcrm_report_status,
            sentAt: v.cvcrm_report_sent_at,
            error: v.cvcrm_report_error,
            endpoint,
            payload: {
              idatendimento: Number(v.ticket_id),
              mensagem: `Segue relatório de vistoria e fotos da visita realizada em ${visitDateBr}`,
              cliente_visualiza: syncSettings.reportVisibility === 'public' ? 'S' : 'N',
              arquivos: v.rep_name
                ? [{ nome: v.rep_name, tamanho_bytes: String(v.rep_size ?? 0), tipo: 'application/pdf', base64: `<base64 omitido (${v.rep_size ?? 0} bytes)>` }]
                : [],
            },
          },
        })
      }
    }

    const loggedTermIds = new Set(
      rows.filter((r) => r.action === 'completion_term_sent_cvcrm').map((r) => String(r.resource_id)),
    )

    // Incluir termos de finalização antigos (salvos antes do log de auditoria dedicado) com JSON de envio reconstruído
    const [legacyTermsRes, syncSettingsForTerms] = await Promise.all([
      pool.query<{
        id: string
        ticket_id: string
        protocol: string
        file_name: string
        file_size: number
        uploaded_by: number | null
        uploaded_by_name: string
        created_at: Date
      }>(
        `SELECT a.id::text, a.ticket_id::text, t.protocol, a.file_name, a.file_size,
                a.uploaded_by, COALESCE(u.display_name, 'Sistema') AS uploaded_by_name, a.created_at
         FROM ticket_attachments a
         JOIN tickets t ON t.source_id = a.ticket_id
         LEFT JOIN users u ON u.id = a.uploaded_by
         WHERE a.file_name LIKE 'termo-finalizacao-%' AND a.content_type = 'application/pdf'
         ORDER BY a.created_at DESC, a.id DESC
         LIMIT 50`,
      ),
      getCvcrmVisitSyncSettings(),
    ])

    const termEndpoint = env.CVCRM_SUBDOMAIN
      ? `https://${env.CVCRM_SUBDOMAIN}.cvcrm.com.br/api/v1/relacionamento/atendimentos/mensagem-atendimento`
      : '/api/v1/relacionamento/atendimentos/mensagem-atendimento'

    const baseLogs = rows.map((row) => {
      let meta = row.metadata
      if (typeof meta === 'string') {
        try {
          meta = JSON.parse(meta)
        } catch {
          meta = { raw: meta }
        }
      }
      const isEmptyMeta = !meta || (typeof meta === 'object' && Object.keys(meta).length === 0)
      const finalMeta = isEmptyMeta && row.action === 'ticket_visit_finalized'
        ? (reconstructedVisitMeta.get(row.resource_id) ?? {})
        : (meta ?? {})
      return {
        id: row.id,
        actorUserId: row.actor_user_id,
        actorName: row.actor_name,
        action: row.action,
        resourceType: row.resource_type,
        resourceId: row.resource_id,
        summary: row.summary,
        metadata: finalMeta,
        createdAt: row.created_at.toISOString(),
      }
    })

    const legacyTermLogs = legacyTermsRes.rows
      .filter((t) => !loggedTermIds.has(t.id))
      .map((t) => {
        const signedDateBr = new Intl.DateTimeFormat('pt-BR', {
          day: '2-digit',
          month: '2-digit',
          year: 'numeric',
        }).format(t.created_at)
        return {
          id: `legacy-term-${t.id}`,
          actorUserId: t.uploaded_by,
          actorName: t.uploaded_by_name,
          action: 'completion_term_sent_cvcrm',
          resourceType: 'completion_term',
          resourceId: t.id,
          summary: `Termo de finalização do chamado #${t.protocol} (AT003 · histórico anterior).`,
          metadata: {
            reconstructedFromLegacyTerm: true,
            ticketId: Number(t.ticket_id),
            protocol: t.protocol,
            fileName: t.file_name,
            signedDateBr,
            completionTermAT003: {
              endpoint: termEndpoint,
              payload: {
                idatendimento: Number(t.ticket_id),
                mensagem: `Segue o termo de finalização assinado em ${signedDateBr}.`,
                cliente_visualiza: syncSettingsForTerms.completionTermVisibility === 'public' ? 'S' : 'N',
                arquivos: [
                  {
                    nome: t.file_name,
                    tamanho_bytes: String(t.file_size),
                    tipo: 'application/pdf',
                    base64: `<base64 omitido (${t.file_size} bytes)>`,
                  },
                ],
              },
            },
          },
          createdAt: t.created_at.toISOString(),
        }
      })

    const combinedLogs = [...baseLogs, ...legacyTermLogs]
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .slice(0, 180)

    res.json({ logs: combinedLogs })
  } catch (error) {
    next(error)
  }
})

router.post('/invitations', async (req, res, next) => {
  const parsed = invitationSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: 'Informe um endereço de e-mail válido.' })
    return
  }

  const { email } = parsed.data
  if (!email.endsWith(`@${env.CORPORATE_DOMAIN}`)) {
    res.status(400).json({ error: `Convide somente endereços @${env.CORPORATE_DOMAIN}.` })
    return
  }

  try {
    const displayName = email.slice(0, email.lastIndexOf('@'))
    const result = await pool.query<{
      id: number
      email: string
      display_name: string
      role: ManagedUser['role']
      status: UserStatus
      created_at: Date
      last_login_at: Date | null
    }>(
      `INSERT INTO users (email, display_name, role, status, invited_by)
       VALUES ($1, $2, 'member', 'invited', $3)
       ON CONFLICT (lower(email)) DO UPDATE
         SET status = 'invited', invited_by = EXCLUDED.invited_by, updated_at = now()
         WHERE users.role = 'member' AND users.status = 'suspended'
       RETURNING id, email, display_name, role, status, created_at, last_login_at`,
      [email, displayName, req.session.user!.id],
    )
    const user = result.rows[0]

    if (!user) {
      res.status(409).json({ error: 'Este endereço já possui um convite ou acesso ativo.' })
      return
    }

    await pool.query(
      `INSERT INTO user_page_access (user_id, page_key, granted_by)
       SELECT $1, page_key, $2
       FROM (VALUES ('home'), ('tickets'), ('letter-filling'), ('schedule'), ('collaborators'), ('inventory'), ('information'), ('personal-activities')) AS defaults(page_key)
       ON CONFLICT (user_id, page_key) DO NOTHING`,
      [user.id, req.session.user!.id],
    )

    const initialProfiles = [...new Set(parsed.data.accessProfiles ?? ['assistencia_tecnica'])]
    for (const profileKey of initialProfiles) {
      await pool.query(
        `INSERT INTO user_access_profiles (user_id, profile_key, granted_by)
         VALUES ($1, $2, $3)
         ON CONFLICT (user_id, profile_key) DO NOTHING`,
        [user.id, profileKey, req.session.user!.id],
      )
    }

    await recordAuditLog({
      actorUserId: req.session.user!.id,
      actorName: req.session.user!.displayName,
      action: 'user_invited',
      resourceType: 'user',
      resourceId: user.id,
      summary: `Convite enviado para ${user.email}`,
      metadata: { email: user.email },
    })

    const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin : undefined
    const inviteMail = await sendUserInvitationEmail({
      toEmail: user.email,
      invitedByName: req.session.user!.displayName,
      appUrl: originHeader,
    })

    void broadcastSyncEvent({ scope: 'users', action: 'invite' })
    res.status(201).json({
      emailInviteSent: inviteMail.sent,
      emailInviteError: inviteMail.error ?? null,
      user: {
        id: user.id,
        email: user.email,
        displayName: user.display_name,
        role: user.role,
        status: user.status,
        createdAt: user.created_at.toISOString(),
        lastLoginAt: user.last_login_at?.toISOString() ?? null,
      },
    })
  } catch (error) {
    next(error)
  }
})

router.patch('/:id/status', async (req, res, next) => {
  const userId = z.coerce.number().int().positive().safeParse(req.params.id)
  const parsed = statusSchema.safeParse(req.body)
  if (!userId.success || !parsed.success) {
    res.status(400).json({ error: 'Solicitação de atualização inválida.' })
    return
  }

  if (parsed.data.status === 'suspended' && userId.data === req.session.user!.id) {
    res.status(400).json({ error: 'Você não pode suspender seu próprio acesso.' })
    return
  }

  const client = await pool.connect()
  try {
    await client.query('BEGIN')

    const existing = await client.query<{ id: number; email: string; display_name: string; role: string; status: string }>(
      'SELECT id, email, display_name, role, status FROM users WHERE id = $1',
      [userId.data],
    )

    if (existing.rowCount === 0) {
      await client.query('ROLLBACK')
      res.status(404).json({ error: 'Usuário não encontrado.' })
      return
    }

    if (parsed.data.status === 'suspended' && existing.rows[0].role === 'admin') {
      const otherAdmins = await client.query<{ count: string }>(
        "SELECT count(*)::int AS count FROM users WHERE role = 'admin' AND status = 'active' AND id <> $1",
        [userId.data],
      )
      if (Number(otherAdmins.rows[0]?.count ?? 0) < 1) {
        await client.query('ROLLBACK')
        res.status(400).json({ error: 'Não é possível suspender o único administrador ativo do sistema.' })
        return
      }
    }

    await client.query(
      `UPDATE users SET status = $1, updated_at = now()
       WHERE id = $2`,
      [parsed.data.status, userId.data],
    )

    if (parsed.data.status === 'suspended') {
      await client.query(
        `DELETE FROM user_sessions
         WHERE sess->'user'->>'id' = $1`,
        [String(userId.data)],
      )
    }

    await recordAuditLog({
      actorUserId: req.session.user!.id,
      actorName: req.session.user!.displayName,
      action: 'user_status_changed',
      resourceType: 'user',
      resourceId: userId.data,
      summary: `Status de ${existing.rows[0].display_name} (${existing.rows[0].email}) alterado para ${parsed.data.status === 'suspended' ? 'suspenso' : 'ativo'}`,
      metadata: { previousStatus: existing.rows[0].status, newStatus: parsed.data.status },
    }, client)

    await client.query('COMMIT')
    void broadcastSyncEvent({ scope: 'users', action: 'update' })
    res.status(204).end()
  } catch (error) {
    await client.query('ROLLBACK')
    next(error)
  } finally {
    client.release()
  }
})

router.patch('/:id/role', async (req, res, next) => {
  const userId = z.coerce.number().int().positive().safeParse(req.params.id)
  const parsed = roleSchema.safeParse(req.body)
  if (!userId.success || !parsed.success) {
    res.status(400).json({ error: 'Permissão ou identificador de usuário inválido.' })
    return
  }

  const client = await pool.connect()
  try {
    await client.query('BEGIN')

    const targetUser = await client.query<{ id: number; email: string; display_name: string; role: string; status: string }>(
      'SELECT id, email, display_name, role, status FROM users WHERE id = $1',
      [userId.data],
    )

    if (targetUser.rowCount === 0) {
      await client.query('ROLLBACK')
      res.status(404).json({ error: 'Usuário não encontrado.' })
      return
    }

    const currentRole = targetUser.rows[0].role
    const newRole = parsed.data.role

    if (currentRole === newRole) {
      await client.query('ROLLBACK')
      res.json({ ok: true, role: newRole })
      return
    }

    if (currentRole === 'admin' && newRole === 'member') {
      if (userId.data === req.session.user!.id) {
        const otherAdmins = await client.query<{ count: string }>(
          "SELECT count(*)::int AS count FROM users WHERE role = 'admin' AND status = 'active' AND id <> $1",
          [userId.data],
        )
        if (Number(otherAdmins.rows[0]?.count ?? 0) < 1) {
          await client.query('ROLLBACK')
          res.status(400).json({ error: 'Você não pode remover seu próprio perfil de administrador sem outro administrador ativo.' })
          return
        }
      } else {
        const otherAdmins = await client.query<{ count: string }>(
          "SELECT count(*)::int AS count FROM users WHERE role = 'admin' AND status = 'active' AND id <> $1",
          [userId.data],
        )
        if (Number(otherAdmins.rows[0]?.count ?? 0) < 1) {
          await client.query('ROLLBACK')
          res.status(400).json({ error: 'Não é possível remover a permissão do único administrador ativo do sistema.' })
          return
        }
      }
    }

    if (newRole === 'admin') {
      if (targetUser.rows[0].status === 'suspended') {
        await client.query('ROLLBACK')
        res.status(400).json({ error: 'Reative o usuário antes de promovê-lo a administrador.' })
        return
      }

      await client.query(
        `INSERT INTO user_page_access (user_id, page_key, granted_by)
         SELECT $1, page_key, $2
         FROM (VALUES ('home'), ('tickets'), ('letter-filling'), ('schedule'), ('collaborators'), ('inventory'), ('information'), ('personal-activities'), ('legal-processes')) AS defaults(page_key)
         ON CONFLICT (user_id, page_key) DO NOTHING`,
        [userId.data, req.session.user!.id],
      )
    }

    await client.query(
      'UPDATE users SET role = $1, updated_at = now() WHERE id = $2',
      [newRole, userId.data],
    )

    // Atualiza a sessão ativa do usuário se ele estiver conectado
    await client.query(
      `UPDATE user_sessions
       SET sess = jsonb_set(sess::jsonb, '{user,role}', to_jsonb($1::text))
       WHERE sess->'user'->>'id' = $2`,
      [newRole, String(userId.data)],
    )

    await recordAuditLog({
      actorUserId: req.session.user!.id,
      actorName: req.session.user!.displayName,
      action: 'user_role_changed',
      resourceType: 'user',
      resourceId: userId.data,
      summary: `Perfil de ${targetUser.rows[0].display_name} (${targetUser.rows[0].email}) alterado para ${newRole === 'admin' ? 'Administrador' : 'Equipe técnica'}`,
      metadata: { previousRole: currentRole, newRole },
    }, client)

    await client.query('COMMIT')
    res.json({ ok: true, role: newRole })
  } catch (error) {
    await client.query('ROLLBACK')
    next(error)
  } finally {
    client.release()
  }
})

router.patch('/:id/legal-processes-access', async (req, res, next) => {
  const userId = z.coerce.number().int().positive().safeParse(req.params.id)
  const parsed = z.object({ enabled: z.boolean() }).safeParse(req.body)
  if (!userId.success || !parsed.success) {
    res.status(400).json({ error: 'Permissão de acesso inválida.' })
    return
  }
  try {
    const member = await pool.query<{ id: number; display_name: string }>(
      `SELECT id, display_name FROM users WHERE id = $1 AND status = 'active'`,
      [userId.data],
    )
    if (!member.rowCount) {
      res.status(404).json({ error: 'Usuário ativo não encontrado.' })
      return
    }
    if (parsed.data.enabled) {
      await pool.query(
        `INSERT INTO legal_process_access (user_id, granted_by)
         VALUES ($1, $2) ON CONFLICT (user_id) DO NOTHING`,
        [userId.data, req.session.user!.id],
      )
      await pool.query(
        `INSERT INTO user_page_access (user_id, page_key, granted_by)
         VALUES ($1, 'legal-processes', $2) ON CONFLICT (user_id, page_key) DO NOTHING`,
        [userId.data, req.session.user!.id],
      )
    } else {
      await pool.query('DELETE FROM legal_process_access WHERE user_id = $1', [userId.data])
      await pool.query(
        `DELETE FROM user_page_access WHERE user_id = $1 AND page_key = 'legal-processes'`,
        [userId.data],
      )
    }
    await recordAuditLog({
      actorUserId: req.session.user!.id,
      actorName: req.session.user!.displayName,
      action: 'user_legal_access_changed',
      resourceType: 'user',
      resourceId: userId.data,
      summary: `Acesso ao Jurídico ${parsed.data.enabled ? 'liberado' : 'removido'} para ${member.rows[0].display_name}`,
      metadata: { enabled: parsed.data.enabled },
    })
    void broadcastSyncEvent({ scope: 'users', action: 'update' })
    res.status(204).end()
  } catch (error) {
    next(error)
  }
})

router.patch('/:id/page-access', async (req, res, next) => {
  const userId = z.coerce.number().int().positive().safeParse(req.params.id)
  const parsed = pageAccessSchema.safeParse(req.body)
  if (!userId.success || !parsed.success) {
    res.status(400).json({ error: 'Selecione páginas válidas para o acesso.' })
    return
  }
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const member = await client.query<{ id: number; display_name: string }>(
      `SELECT id, display_name FROM users WHERE id = $1`,
      [userId.data],
    )
    if (!member.rowCount) {
      await client.query('ROLLBACK')
      res.status(404).json({ error: 'Usuário não encontrado.' })
      return
    }
    const uniquePages = [...new Set(parsed.data.pages)]
    await client.query('DELETE FROM user_page_access WHERE user_id = $1', [userId.data])
    for (const page of uniquePages) {
      await client.query(
        `INSERT INTO user_page_access (user_id, page_key, granted_by)
         VALUES ($1, $2, $3)`,
        [userId.data, page, req.session.user!.id],
      )
    }
    if (uniquePages.includes('legal-processes')) {
      await client.query(
        `INSERT INTO legal_process_access (user_id, granted_by)
         VALUES ($1, $2) ON CONFLICT (user_id) DO NOTHING`,
        [userId.data, req.session.user!.id],
      )
    } else {
      await client.query('DELETE FROM legal_process_access WHERE user_id = $1', [userId.data])
    }

    await recordAuditLog({
      actorUserId: req.session.user!.id,
      actorName: req.session.user!.displayName,
      action: 'user_page_access_changed',
      resourceType: 'user',
      resourceId: userId.data,
      summary: `Permissões de página atualizadas para ${member.rows[0].display_name} (${uniquePages.length} páginas)`,
      metadata: { pages: uniquePages },
    }, client)

    await client.query('COMMIT')
    void broadcastSyncEvent({ scope: 'users', action: 'update' })
    res.status(204).end()
  } catch (error) {
    await client.query('ROLLBACK')
    next(error)
  } finally {
    client.release()
  }
})

router.patch('/:id/personal-activities-view-access', async (req, res, next) => {
  const userId = z.coerce.number().int().positive().safeParse(req.params.id)
  const parsed = z.object({ enabled: z.boolean() }).safeParse(req.body)
  if (!userId.success || !parsed.success) {
    res.status(400).json({ error: 'Permissão de visualização inválida.' })
    return
  }
  try {
    const member = await pool.query<{ id: number; display_name: string }>(
      `SELECT id, display_name FROM users WHERE id = $1`,
      [userId.data],
    )
    if (!member.rowCount) {
      res.status(404).json({ error: 'Usuário não encontrado.' })
      return
    }
    await pool.query(
      `INSERT INTO user_personal_activity_permissions (user_id, can_view_others, granted_by, updated_at)
       VALUES ($1, $2, $3, now())
       ON CONFLICT (user_id) DO UPDATE
       SET can_view_others = EXCLUDED.can_view_others,
           granted_by = EXCLUDED.granted_by,
           updated_at = now()`,
      [userId.data, parsed.data.enabled, req.session.user!.id],
    )
    await recordAuditLog({
      actorUserId: req.session.user!.id,
      actorName: req.session.user!.displayName,
      action: 'user_personal_activities_access_changed',
      resourceType: 'user',
      resourceId: userId.data,
      summary: `Visualização de quadros de outros usuários ${parsed.data.enabled ? 'liberada' : 'removida'} para ${member.rows[0].display_name}`,
      metadata: { enabled: parsed.data.enabled },
    })
    void broadcastSyncEvent({ scope: 'users', action: 'update' })
    res.status(204).end()
  } catch (error) {
    next(error)
  }
})

router.patch('/:id/term-permissions', async (req, res, next) => {
  const userId = z.coerce.number().int().positive().safeParse(req.params.id)
  const parsed = z.object({
    canCreateVisitTerms: z.boolean().optional(),
    canCreateCompletionTerms: z.boolean().optional(),
  }).refine((val) => val.canCreateVisitTerms !== undefined || val.canCreateCompletionTerms !== undefined, {
    message: 'Informe ao menos uma permissão de termo.',
  }).safeParse(req.body)
  if (!userId.success || !parsed.success) {
    res.status(400).json({ error: 'Permissão de termos inválida.' })
    return
  }
  try {
    const member = await pool.query<{ id: number; display_name: string; can_create_visit_terms: boolean; can_create_completion_terms: boolean }>(
      `SELECT id, display_name, can_create_visit_terms, can_create_completion_terms FROM users WHERE id = $1`,
      [userId.data],
    )
    if (!member.rowCount) {
      res.status(404).json({ error: 'Usuário não encontrado.' })
      return
    }
    const nextVisit = parsed.data.canCreateVisitTerms ?? member.rows[0].can_create_visit_terms
    const nextCompletion = parsed.data.canCreateCompletionTerms ?? member.rows[0].can_create_completion_terms
    await pool.query(
      `UPDATE users
       SET can_create_visit_terms = $1,
           can_create_completion_terms = $2,
           updated_at = now()
       WHERE id = $3`,
      [nextVisit, nextCompletion, userId.data],
    )
    await recordAuditLog({
      actorUserId: req.session.user!.id,
      actorName: req.session.user!.displayName,
      action: 'user_term_permissions_changed',
      resourceType: 'user',
      resourceId: userId.data,
      summary: `Permissões de termos atualizadas para ${member.rows[0].display_name} (Visita: ${nextVisit ? 'Sim' : 'Não'} | Finalização: ${nextCompletion ? 'Sim' : 'Não'})`,
      metadata: { canCreateVisitTerms: nextVisit, canCreateCompletionTerms: nextCompletion },
    })
    void broadcastSyncEvent({ scope: 'users', action: 'update' })
    res.status(204).end()
  } catch (error) {
    next(error)
  }
})

router.post('/:id/reset-signature-pin', async (req, res, next) => {
  const userId = z.coerce.number().int().positive().safeParse(req.params.id)
  if (!userId.success) {
    res.status(400).json({ error: 'ID de usuário inválido.' })
    return
  }

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const existing = await client.query<{
      id: number
      email: string
      display_name: string
      signature_pin_hash: string | null
      signature_data_ciphertext: string | null
    }>(
      `SELECT id, email, display_name, signature_pin_hash, signature_data_ciphertext
       FROM users
       WHERE id = $1
       FOR UPDATE`,
      [userId.data],
    )

    if (existing.rows.length === 0) {
      await client.query('ROLLBACK')
      res.status(404).json({ error: 'Usuário não encontrado.' })
      return
    }

    const target = existing.rows[0]

    await client.query(
      `UPDATE users
       SET signature_data_ciphertext = NULL,
           signature_pin_hash = NULL,
           signature_pin_failed_attempts = 0,
           signature_pin_locked_until = NULL,
           updated_at = NOW()
       WHERE id = $1`,
      [userId.data],
    )

    await recordAuditLog(
      {
        actorUserId: req.session.user!.id,
        actorName: req.session.user!.displayName,
        action: 'user_signature_pin_reset',
        resourceType: 'user',
        resourceId: String(userId.data),
        summary: `PIN de assinatura e assinatura descartados/resetados para ${target.display_name} (${target.email})`,
        metadata: {
          targetUserId: target.id,
          targetUserEmail: target.email,
          hadPin: !!target.signature_pin_hash,
          hadSignature: !!target.signature_data_ciphertext,
        },
      },
      client,
    )

    await client.query('COMMIT')
    void broadcastSyncEvent({ scope: 'users', action: 'update' })
    res.json({ success: true, message: 'PIN e assinatura resetados com sucesso.' })
  } catch (error) {
    await client.query('ROLLBACK')
    next(error)
  } finally {
    client.release()
  }
})

router.patch('/:id/access-profiles', async (req, res, next) => {
  const userId = z.coerce.number().int().positive().safeParse(req.params.id)
  const parsed = accessProfilesSchema.safeParse(req.body)
  if (!userId.success || !parsed.success) {
    res.status(400).json({ error: parsed.success ? 'Usuário inválido.' : parsed.error.issues[0]?.message ?? 'Perfis inválidos.' })
    return
  }

  const uniqueProfiles = [...new Set(parsed.data.profiles)].sort() as AccessProfileKey[]
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const existing = await client.query<{ id: number; email: string; display_name: string }>(
      'SELECT id, email, display_name FROM users WHERE id = $1 FOR UPDATE',
      [userId.data],
    )
    if (!existing.rowCount) {
      await client.query('ROLLBACK')
      res.status(404).json({ error: 'Usuário não encontrado.' })
      return
    }

    await client.query('DELETE FROM user_access_profiles WHERE user_id = $1', [userId.data])
    for (const profileKey of uniqueProfiles) {
      await client.query(
        `INSERT INTO user_access_profiles (user_id, profile_key, granted_by)
         VALUES ($1, $2, $3)`,
        [userId.data, profileKey, req.session.user!.id],
      )
    }

    const labels = uniqueProfiles.map((k) => (k === 'pos_obra' ? 'Pós-obra' : 'Assistência Técnica'))
    await recordAuditLog(
      {
        actorUserId: req.session.user!.id,
        actorName: req.session.user!.displayName,
        action: 'user_access_profiles_updated',
        resourceType: 'user',
        resourceId: String(userId.data),
        summary: `Perfis de acesso de ${existing.rows[0].display_name} atualizados para: ${labels.join(' + ')}`,
        metadata: { targetUserId: userId.data, profiles: uniqueProfiles },
      },
      client,
    )

    await client.query('COMMIT')
    invalidateHomeSummaryCache()
    void broadcastSyncEvent({ scope: 'users', action: 'update' })
    res.json({ accessProfiles: uniqueProfiles })
  } catch (error) {
    await client.query('ROLLBACK')
    next(error)
  } finally {
    client.release()
  }
})

export default router
