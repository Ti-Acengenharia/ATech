import nodemailer from 'nodemailer'
import { APP_TIMEZONE, env } from '../config.js'
import { pool } from '../db.js'
import { decryptPersonalData } from './personal-data.js'

export interface EmailNotificationPreferences {
  ticketMentions: boolean
  legalMentions: boolean
  taskDeadlines: boolean
  legalDeadlines: boolean
  maintenanceAlerts: boolean
  stockUnitUpdates: boolean
  signedTerms: boolean
  deadlineLeadDays: number
}

export type BooleanEmailPreferenceKey = Exclude<keyof EmailNotificationPreferences, 'deadlineLeadDays'>

export const DEFAULT_EMAIL_PREFERENCES: EmailNotificationPreferences = {
  ticketMentions: false,
  legalMentions: false,
  taskDeadlines: false,
  legalDeadlines: false,
  maintenanceAlerts: false,
  stockUnitUpdates: false,
  signedTerms: false,
  deadlineLeadDays: 2,
}

export function normalizeEmailPreferences(raw: unknown): EmailNotificationPreferences {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_EMAIL_PREFERENCES }
  const obj = raw as Record<string, unknown>
  const lead = Number(obj.deadlineLeadDays)
  return {
    ticketMentions: Boolean(obj.ticketMentions),
    legalMentions: Boolean(obj.legalMentions),
    taskDeadlines: Boolean(obj.taskDeadlines),
    legalDeadlines: Boolean(obj.legalDeadlines),
    maintenanceAlerts: Boolean(obj.maintenanceAlerts),
    stockUnitUpdates: Boolean(obj.stockUnitUpdates),
    signedTerms: Boolean(obj.signedTerms),
    deadlineLeadDays: Number.isInteger(lead) && lead >= 1 && lead <= 30 ? lead : DEFAULT_EMAIL_PREFERENCES.deadlineLeadDays,
  }
}

interface ResolvedSmtpConfig {
  host: string
  port: number
  secure: boolean
  user: string
  pass: string
  from: string
  source: 'admin' | 'env'
}

export async function resolveSmtpConfig(): Promise<ResolvedSmtpConfig | null> {
  // 1. Tenta ler do painel Admin (application_settings -> maintenance_alert_settings)
  try {
    const res = await pool.query<{ setting_value: Record<string, unknown> }>(
      `SELECT setting_value FROM application_settings WHERE setting_key = 'maintenance_alert_settings'`,
    )
    const raw = res.rows[0]?.setting_value
    if (raw && typeof raw === 'object' && typeof raw.smtpHost === 'string' && raw.smtpHost.trim()) {
      let pass = ''
      if (typeof raw.smtpPasswordCipher === 'string' && raw.smtpPasswordCipher) {
        try {
          pass = decryptPersonalData(raw.smtpPasswordCipher, 'maintenance-smtp') ?? ''
        } catch {
          pass = ''
        }
      }
      const user = typeof raw.smtpUser === 'string' ? raw.smtpUser.trim() : ''
      const from = (typeof raw.smtpFrom === 'string' && raw.smtpFrom.trim()) || user || 'noreply@atech.local'
      return {
        host: raw.smtpHost.trim(),
        port: Number(raw.smtpPort) || 587,
        secure: Boolean(raw.smtpSecure),
        user,
        pass,
        from,
        source: 'admin',
      }
    }
  } catch {
    // Fallback para .env
  }

  // 2. Fallback para variáveis de ambiente (.env)
  if (env.SMTP_HOST) {
    const user = env.SMTP_USER ?? ''
    return {
      host: env.SMTP_HOST,
      port: env.SMTP_PORT ?? 587,
      secure: env.SMTP_SECURE ?? false,
      user,
      pass: env.SMTP_PASS ?? '',
      from: env.SMTP_FROM ?? (user || 'noreply@atech.local'),
      source: 'env',
    }
  }

  return null
}

export async function isEmailDeliveryConfigured(): Promise<{ configured: boolean; source: 'admin' | 'env' | 'none' }> {
  const cfg = await resolveSmtpConfig()
  return cfg ? { configured: true, source: cfg.source } : { configured: false, source: 'none' }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function formatDateBr(iso: string | null | undefined): string {
  if (!iso) return '—'
  const [y, m, d] = iso.slice(0, 10).split('-')
  return `${d}/${m}/${y}`
}

function getTodayIso(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: APP_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date())
}

function wrapEmailLayout(params: {
  eyebrow?: string
  heading: string
  bodyHtml: string
  ctaLabel?: string
  ctaUrl?: string
}): string {
  const ctaBlock = params.ctaLabel && params.ctaUrl
    ? `<p style="margin: 22px 0 8px;">
         <a href="${escapeHtml(params.ctaUrl)}" style="display:inline-block;background:#0f3d66;color:#ffffff;text-decoration:none;font-weight:700;font-size:13px;padding:10px 18px;border-radius:8px;">
           ${escapeHtml(params.ctaLabel)}
         </a>
       </p>`
    : ''

  return `
    <div style="font-family: Arial, Helvetica, sans-serif; color: #0f172a; max-width: 640px; margin: 0 auto; border: 1px solid #dbe5f0; border-radius: 12px; overflow: hidden; background: #ffffff;">
      <div style="background: #0f3d66; color: #ffffff; padding: 18px 22px;">
        <div style="font-size: 11px; letter-spacing: 0.08em; text-transform: uppercase; opacity: 0.85; margin-bottom: 4px;">
          ${escapeHtml(params.eyebrow || 'ATech · AC Engenharia')}
        </div>
        <h2 style="margin: 0; font-size: 17px; font-weight: 700;">${escapeHtml(params.heading)}</h2>
      </div>
      <div style="padding: 20px 22px; font-size: 14px; line-height: 1.6; color: #1e293b;">
        ${params.bodyHtml}
        ${ctaBlock}
        <hr style="border: none; border-top: 1px solid #e2e8f0; margin: 22px 0 12px;" />
        <p style="margin: 0; font-size: 11.5px; color: #64748b;">
          Você recebeu este e-mail do ATech. Você pode ajustar suas preferências de notificação a qualquer momento clicando no seu nome no menu lateral da plataforma.
        </p>
      </div>
    </div>
  `
}

export async function sendPlatformEmail(params: {
  to: string | string[]
  subject: string
  html: string
}): Promise<boolean> {
  const cfg = await resolveSmtpConfig()
  if (!cfg) return false

  const transporter = nodemailer.createTransport({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    auth: cfg.user ? { user: cfg.user, pass: cfg.pass } : undefined,
    connectionTimeout: 12_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000,
  })

  await transporter.sendMail({
    from: cfg.from,
    to: Array.isArray(params.to) ? params.to.join(', ') : params.to,
    subject: params.subject,
    html: params.html,
  })
  return true
}

export async function sendUserInvitationEmail(params: {
  toEmail: string
  invitedByName: string
  appUrl?: string
}): Promise<{ sent: boolean; error?: string }> {
  const targetUrl = params.appUrl || env.APP_URL || ''
  try {
    const html = wrapEmailLayout({
      eyebrow: 'CONVITE DE ACESSO · ATECH',
      heading: 'Seu acesso ao ATech foi liberado!',
      bodyHtml: `
        <p style="margin-top: 0;">Olá,</p>
        <p>
          <strong>${escapeHtml(params.invitedByName)}</strong> liberou seu acesso à plataforma <strong>ATech — AC Engenharia</strong>
          para o endereço <strong>${escapeHtml(params.toEmail)}</strong>.
        </p>
        <p>
          Para entrar, basta acessar a plataforma e clicar em <strong>Entrar com Google</strong> utilizando sua conta corporativa.
        </p>
      `,
      ctaLabel: targetUrl ? 'Acessar o ATech' : undefined,
      ctaUrl: targetUrl || undefined,
    })

    const sent = await sendPlatformEmail({
      to: params.toEmail,
      subject: '[ATech] Seu acesso à plataforma foi liberado',
      html,
    })
    return { sent }
  } catch (err) {
    return { sent: false, error: err instanceof Error ? err.message : 'Falha ao enviar e-mail de convite.' }
  }
}

export async function notifyUsersByEmail(params: {
  userIds: Array<number | string>
  preferenceKey: BooleanEmailPreferenceKey
  subject: string
  heading: string
  eyebrow?: string
  bodyHtml: string
  ctaLabel?: string
  ctaUrl?: string
}): Promise<void> {
  const uniqueIds = [...new Set(params.userIds.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0))]
  if (!uniqueIds.length) return

  try {
    const cfg = await resolveSmtpConfig()
    if (!cfg) return

    const res = await pool.query<{ id: number; email: string; email_notification_preferences: unknown }>(
      `SELECT id, email, email_notification_preferences
       FROM users
       WHERE id = ANY($1::bigint[]) AND status = 'active'`,
      [uniqueIds],
    )

    const recipients = res.rows
      .filter((row) => normalizeEmailPreferences(row.email_notification_preferences)[params.preferenceKey])
      .map((row) => row.email)

    if (!recipients.length) return

    const html = wrapEmailLayout({
      eyebrow: params.eyebrow,
      heading: params.heading,
      bodyHtml: params.bodyHtml,
      ctaLabel: params.ctaLabel,
      ctaUrl: params.ctaUrl,
    })

    await sendPlatformEmail({
      to: recipients,
      subject: params.subject,
      html,
    })
  } catch (err) {
    console.error(`[Email] Falha ao enviar notificação (${params.preferenceKey}):`, err instanceof Error ? err.message : err)
  }
}

export async function notifySignedTermByEmail(params: {
  ticketId: string | number
  protocol: string
  termType: 'visit' | 'completion'
  signedDateBr: string
  actorName: string
  clientName?: string
  appUrl?: string
}): Promise<void> {
  try {
    const cfg = await resolveSmtpConfig()
    if (!cfg) return

    const res = await pool.query<{ email: string; email_notification_preferences: unknown }>(
      `SELECT u.email, u.email_notification_preferences
       FROM users u
       WHERE u.status = 'active'
         AND (u.role = 'admin' OR EXISTS (SELECT 1 FROM user_page_access p WHERE p.user_id = u.id AND p.page_key = 'tickets'))`,
    )

    const recipients = res.rows
      .filter((row) => normalizeEmailPreferences(row.email_notification_preferences).signedTerms)
      .map((row) => row.email)

    if (!recipients.length) return

    const termLabel = params.termType === 'completion' ? 'Termo de Finalização (AT003)' : 'Termo de Visita Técnica (AT001/AT002)'
    const baseUrl = params.appUrl || env.APP_URL || ''
    const ticketUrl = baseUrl ? `${baseUrl.replace(/\/+$/, '')}/?page=tickets&ticketId=${encodeURIComponent(String(params.ticketId))}` : undefined

    const html = wrapEmailLayout({
      eyebrow: 'DOCUMENTO ASSINADO · ATECH',
      heading: `${termLabel} assinado — Protocolo #${params.protocol}`,
      bodyHtml: `
        <p style="margin-top: 0;">Um novo documento foi assinado e arquivado no ATech:</p>
        <ul style="padding-left: 18px; margin: 10px 0;">
          <li><strong>Documento:</strong> ${escapeHtml(termLabel)}</li>
          <li><strong>Protocolo:</strong> #${escapeHtml(params.protocol)}</li>
          <li><strong>Data da assinatura:</strong> ${escapeHtml(params.signedDateBr)}</li>
          ${params.clientName ? `<li><strong>Assinado pelo cliente:</strong> ${escapeHtml(params.clientName)}</li>` : ''}
          <li><strong>Registrado por:</strong> ${escapeHtml(params.actorName)}</li>
        </ul>
      `,
      ctaLabel: ticketUrl ? 'Abrir chamado no ATech' : undefined,
      ctaUrl: ticketUrl,
    })

    await sendPlatformEmail({
      to: recipients,
      subject: `[ATech] ${termLabel} assinado — Protocolo #${params.protocol}`,
      html,
    })
  } catch (err) {
    console.error('[Email] Falha ao notificar termo assinado:', err instanceof Error ? err.message : err)
  }
}

export async function runDailyDeadlineDigests(): Promise<{ sentUsers: number }> {
  const cfg = await resolveSmtpConfig()
  if (!cfg) return { sentUsers: 0 }

  const todayIso = getTodayIso()
  const usersRes = await pool.query<{
    id: number
    email: string
    display_name: string
    role: 'admin' | 'member'
    email_notification_preferences: unknown
    has_legal_access: boolean
    has_activities_access: boolean
  }>(
    `SELECT u.id, u.email, u.display_name, u.role, u.email_notification_preferences,
            (u.role = 'admin' OR EXISTS (SELECT 1 FROM user_page_access p WHERE p.user_id = u.id AND p.page_key = 'legal-processes')) AS has_legal_access,
            (u.role = 'admin' OR EXISTS (SELECT 1 FROM user_page_access p WHERE p.user_id = u.id AND p.page_key = 'personal-activities')) AS has_activities_access
     FROM users u
     WHERE u.status = 'active'
       AND (u.last_deadline_digest_date IS NULL OR u.last_deadline_digest_date <> $1::date)`,
    [todayIso],
  )

  let sentUsers = 0
  const baseUrl = env.APP_URL ? env.APP_URL.replace(/\/+$/, '') : ''

  for (const user of usersRes.rows) {
    const prefs = normalizeEmailPreferences(user.email_notification_preferences)
    const wantTasks = prefs.taskDeadlines && user.has_activities_access
    const wantLegal = prefs.legalDeadlines && user.has_legal_access
    if (!wantTasks && !wantLegal) continue

    const sections: string[] = []
    let totalItems = 0

    if (wantTasks) {
      const tasksRes = await pool.query<{
        title: string
        due_date: string
        days_left: number
        column_name: string
        ticket_protocol: string | null
        process_number: string | null
      }>(
        `SELECT a.title,
                a.due_date::text AS due_date,
                (a.due_date - $2::date)::int AS days_left,
                c.name AS column_name,
                t.protocol AS ticket_protocol,
                lp.process_number
         FROM personal_activities a
         JOIN personal_activity_columns c ON c.id = a.column_id AND c.user_id = a.user_id
         LEFT JOIN tickets t ON t.source_id = a.ticket_id
         LEFT JOIN legal_processes lp ON lp.id = a.legal_process_id
         WHERE a.user_id = $1
           AND a.due_date IS NOT NULL
           AND lower(c.name) NOT LIKE '%conclu%'
           AND a.due_date <= ($2::date + ($3::int * interval '1 day'))
         ORDER BY a.due_date ASC, a.id ASC
         LIMIT 30`,
        [user.id, todayIso, prefs.deadlineLeadDays],
      )

      if (tasksRes.rows.length > 0) {
        totalItems += tasksRes.rows.length
        const rowsHtml = tasksRes.rows
          .map((item) => {
            const origin = item.ticket_protocol
              ? `Chamado #${item.ticket_protocol}`
              : item.process_number
                ? `Processo ${item.process_number}`
                : 'Minhas Atividades'
            const badge =
              item.days_left < 0
                ? `<span style="background:#fee2e2;color:#991b1b;padding:2px 7px;border-radius:999px;font-size:11px;font-weight:700;">Atrasada (${Math.abs(item.days_left)}d)</span>`
                : item.days_left === 0
                  ? `<span style="background:#fef3c7;color:#92400e;padding:2px 7px;border-radius:999px;font-size:11px;font-weight:700;">Vence hoje</span>`
                  : `<span style="background:#dbeafe;color:#1e40af;padding:2px 7px;border-radius:999px;font-size:11px;font-weight:700;">Em ${item.days_left}d</span>`
            return `
              <tr>
                <td style="padding:8px;border-bottom:1px solid #e2e8f0;">
                  <strong>${escapeHtml(item.title)}</strong><br/>
                  <span style="font-size:11.5px;color:#64748b;">${escapeHtml(origin)} · ${escapeHtml(item.column_name)}</span>
                </td>
                <td style="padding:8px;border-bottom:1px solid #e2e8f0;white-space:nowrap;">${formatDateBr(item.due_date)}</td>
                <td style="padding:8px;border-bottom:1px solid #e2e8f0;white-space:nowrap;">${badge}</td>
              </tr>
            `
          })
          .join('')

        sections.push(`
          <h3 style="font-size:14px;color:#0f2742;margin:16px 0 8px;">Tarefas e Atividades (${tasksRes.rows.length})</h3>
          <table style="width:100%;border-collapse:collapse;font-size:13px;">
            <thead>
              <tr style="background:#f1f5f9;text-align:left;font-size:11.5px;color:#475569;">
                <th style="padding:7px 8px;">Atividade</th>
                <th style="padding:7px 8px;">Prazo</th>
                <th style="padding:7px 8px;">Situação</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        `)
      }
    }

    if (wantLegal) {
      const legalRes = await pool.query<{
        process_number: string
        claimant: string
        description: string
        due_date: string
        days_left: number
      }>(
        `SELECT p.process_number,
                p.claimant,
                pay.description,
                pay.due_date::text AS due_date,
                (pay.due_date - $1::date)::int AS days_left
         FROM legal_process_payments pay
         JOIN legal_processes p ON p.id = pay.process_id
         WHERE COALESCE(p.archived, FALSE) = FALSE
           AND pay.is_paid = FALSE
           AND pay.due_date IS NOT NULL
           AND pay.due_date <= ($1::date + ($2::int * interval '1 day'))
         ORDER BY pay.due_date ASC, pay.id ASC
         LIMIT 30`,
        [todayIso, prefs.deadlineLeadDays],
      )

      if (legalRes.rows.length > 0) {
        totalItems += legalRes.rows.length
        const rowsHtml = legalRes.rows
          .map((item) => {
            const badge =
              item.days_left < 0
                ? `<span style="background:#fee2e2;color:#991b1b;padding:2px 7px;border-radius:999px;font-size:11px;font-weight:700;">Vencido (${Math.abs(item.days_left)}d)</span>`
                : item.days_left === 0
                  ? `<span style="background:#fef3c7;color:#92400e;padding:2px 7px;border-radius:999px;font-size:11px;font-weight:700;">Vence hoje</span>`
                  : `<span style="background:#dbeafe;color:#1e40af;padding:2px 7px;border-radius:999px;font-size:11px;font-weight:700;">Em ${item.days_left}d</span>`
            return `
              <tr>
                <td style="padding:8px;border-bottom:1px solid #e2e8f0;">
                  <strong>${escapeHtml(item.process_number)}</strong> — ${escapeHtml(item.claimant)}<br/>
                  <span style="font-size:11.5px;color:#64748b;">${escapeHtml(item.description)}</span>
                </td>
                <td style="padding:8px;border-bottom:1px solid #e2e8f0;white-space:nowrap;">${formatDateBr(item.due_date)}</td>
                <td style="padding:8px;border-bottom:1px solid #e2e8f0;white-space:nowrap;">${badge}</td>
              </tr>
            `
          })
          .join('')

        sections.push(`
          <h3 style="font-size:14px;color:#0f2742;margin:16px 0 8px;">Prazos / Pagamentos Jurídicos (${legalRes.rows.length})</h3>
          <table style="width:100%;border-collapse:collapse;font-size:13px;">
            <thead>
              <tr style="background:#f1f5f9;text-align:left;font-size:11.5px;color:#475569;">
                <th style="padding:7px 8px;">Processo</th>
                <th style="padding:7px 8px;">Vencimento</th>
                <th style="padding:7px 8px;">Situação</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        `)
      }
    }

    if (totalItems === 0) continue

    try {
      const html = wrapEmailLayout({
        eyebrow: 'LEMBRETE DIÁRIO DE PRAZOS · ATECH',
        heading: `Olá, ${user.display_name} — você tem ${totalItems} prazo(s) para acompanhar`,
        bodyHtml: `
          <p style="margin-top: 0;">
            Resumo diário dos prazos vencidos ou próximos (antecedência configurada: <strong>${prefs.deadlineLeadDays} dia(s)</strong>):
          </p>
          ${sections.join('')}
        `,
        ctaLabel: baseUrl ? 'Abrir o ATech' : undefined,
        ctaUrl: baseUrl || undefined,
      })

      await sendPlatformEmail({
        to: user.email,
        subject: `[ATech] Lembrete diário: ${totalItems} prazo(s) pendente(s)`,
        html,
      })

      await pool.query(
        `UPDATE users SET last_deadline_digest_date = $1::date WHERE id = $2`,
        [todayIso, user.id],
      )
      sentUsers += 1
    } catch (err) {
      console.error(`[Email] Falha ao enviar resumo de prazos para ${user.email}:`, err instanceof Error ? err.message : err)
    }
  }

  return { sentUsers }
}
