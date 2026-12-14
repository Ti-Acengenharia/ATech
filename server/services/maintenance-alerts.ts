import nodemailer from 'nodemailer'
import { APP_TIMEZONE } from '../config.js'
import { pool } from '../db.js'
import { recordAuditLog } from './audit-log.js'
import {
  decryptPersonalData,
  encryptPersonalData,
  isPersonalDataEncryptionConfigured,
} from './personal-data.js'
import { normalizeEmailPreferences, resolveSmtpConfig } from './email-notifications.js'

export type PeriodicityUnit = 'days' | 'months' | 'years'

export interface MaintenanceAlertSettingsStored {
  enabled: boolean
  alertDaysBefore: number
  recipientEmails: string[]
  smtpHost: string
  smtpPort: number
  smtpSecure: boolean
  smtpUser: string
  smtpPasswordCipher?: string
  smtpFrom: string
  lastRunDate: string | null
  lastRunSummary: string | null
}

export interface MaintenanceAlertSettingsPublic {
  enabled: boolean
  alertDaysBefore: number
  recipientEmails: string[]
  smtpHost: string
  smtpPort: number
  smtpSecure: boolean
  smtpUser: string
  hasSmtpPassword: boolean
  smtpFrom: string
  lastRunDate: string | null
  lastRunSummary: string | null
}

const SETTING_KEY = 'maintenance_alert_settings'

const DEFAULT_SETTINGS: MaintenanceAlertSettingsStored = {
  enabled: false,
  alertDaysBefore: 30,
  recipientEmails: [],
  smtpHost: '',
  smtpPort: 587,
  smtpSecure: false,
  smtpUser: '',
  smtpPasswordCipher: '',
  smtpFrom: '',
  lastRunDate: null,
  lastRunSummary: null,
}

export function calculateNextDueDate(baseDateIso: string, value: number, unit: PeriodicityUnit): string {
  const [y, m, d] = baseDateIso.slice(0, 10).split('-').map(Number)
  const date = new Date(Date.UTC(y, m - 1, d, 12, 0, 0))
  if (unit === 'days') {
    date.setUTCDate(date.getUTCDate() + value)
  } else if (unit === 'months') {
    const targetMonth = date.getUTCMonth() + value
    const originalDay = date.getUTCDate()
    date.setUTCDate(1)
    date.setUTCMonth(targetMonth)
    const lastDayOfTargetMonth = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate()
    date.setUTCDate(Math.min(originalDay, lastDayOfTargetMonth))
  } else if (unit === 'years') {
    const originalDay = date.getUTCDate()
    const originalMonth = date.getUTCMonth()
    date.setUTCDate(1)
    date.setUTCFullYear(date.getUTCFullYear() + value)
    date.setUTCMonth(originalMonth)
    const lastDay = new Date(Date.UTC(date.getUTCFullYear(), originalMonth + 1, 0)).getUTCDate()
    date.setUTCDate(Math.min(originalDay, lastDay))
  }
  return date.toISOString().slice(0, 10)
}

export function formatPeriodicityLabel(value: number, unit: PeriodicityUnit): string {
  if (unit === 'days') return value === 1 ? '1 dia' : `${value} dias`
  if (unit === 'months') return value === 1 ? '1 mês' : `${value} meses`
  return value === 1 ? '1 ano' : `${value} anos`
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

function encryptSecret(plain: string): string {
  if (!plain) return ''
  if (isPersonalDataEncryptionConfigured()) {
    return `enc:${encryptPersonalData(plain, 'maintenance-smtp')}`
  }
  return `b64:${Buffer.from(plain, 'utf8').toString('base64')}`
}

function decryptSecret(stored?: string): string {
  if (!stored) return ''
  if (stored.startsWith('enc:')) {
    try {
      return decryptPersonalData(stored.slice(4), 'maintenance-smtp')
    } catch {
      return ''
    }
  }
  if (stored.startsWith('b64:')) {
    return Buffer.from(stored.slice(4), 'base64').toString('utf8')
  }
  return stored
}

export async function getMaintenanceAlertSettingsStored(): Promise<MaintenanceAlertSettingsStored> {
  try {
    const res = await pool.query<{ setting_value: Partial<MaintenanceAlertSettingsStored> }>(
      `SELECT setting_value FROM application_settings WHERE setting_key = $1`,
      [SETTING_KEY],
    )
    const val = res.rows[0]?.setting_value
    if (!val || typeof val !== 'object') return { ...DEFAULT_SETTINGS }
    return {
      enabled: Boolean(val.enabled),
      alertDaysBefore: typeof val.alertDaysBefore === 'number' && val.alertDaysBefore >= 1 && val.alertDaysBefore <= 365
        ? Math.round(val.alertDaysBefore)
        : 30,
      recipientEmails: Array.isArray(val.recipientEmails)
        ? [...new Set(val.recipientEmails.map(String).map((e) => e.trim().toLowerCase()).filter(Boolean))]
        : [],
      smtpHost: typeof val.smtpHost === 'string' ? val.smtpHost.trim() : '',
      smtpPort: typeof val.smtpPort === 'number' && val.smtpPort > 0 ? val.smtpPort : 587,
      smtpSecure: Boolean(val.smtpSecure),
      smtpUser: typeof val.smtpUser === 'string' ? val.smtpUser.trim() : '',
      smtpPasswordCipher: typeof val.smtpPasswordCipher === 'string' ? val.smtpPasswordCipher : '',
      smtpFrom: typeof val.smtpFrom === 'string' ? val.smtpFrom.trim() : '',
      lastRunDate: typeof val.lastRunDate === 'string' ? val.lastRunDate : null,
      lastRunSummary: typeof val.lastRunSummary === 'string' ? val.lastRunSummary : null,
    }
  } catch {
    return { ...DEFAULT_SETTINGS }
  }
}

export async function getMaintenanceAlertSettingsPublic(): Promise<MaintenanceAlertSettingsPublic> {
  const s = await getMaintenanceAlertSettingsStored()
  return {
    enabled: s.enabled,
    alertDaysBefore: s.alertDaysBefore,
    recipientEmails: s.recipientEmails,
    smtpHost: s.smtpHost,
    smtpPort: s.smtpPort,
    smtpSecure: s.smtpSecure,
    smtpUser: s.smtpUser,
    hasSmtpPassword: Boolean(s.smtpPasswordCipher),
    smtpFrom: s.smtpFrom,
    lastRunDate: s.lastRunDate,
    lastRunSummary: s.lastRunSummary,
  }
}

export async function saveMaintenanceAlertSettings(
  input: {
    enabled: boolean
    alertDaysBefore: number
    recipientEmails: string[]
    smtpHost: string
    smtpPort: number
    smtpSecure: boolean
    smtpUser: string
    smtpPassword?: string
    clearSmtpPassword?: boolean
    smtpFrom: string
  },
  actor: { id: number; displayName: string },
): Promise<MaintenanceAlertSettingsPublic> {
  const current = await getMaintenanceAlertSettingsStored()
  let smtpPasswordCipher = current.smtpPasswordCipher ?? ''
  if (input.clearSmtpPassword) {
    smtpPasswordCipher = ''
  } else if (input.smtpPassword && input.smtpPassword.trim().length > 0) {
    smtpPasswordCipher = encryptSecret(input.smtpPassword.trim())
  }

  const next: MaintenanceAlertSettingsStored = {
    enabled: input.enabled,
    alertDaysBefore: Math.min(365, Math.max(1, Math.round(input.alertDaysBefore))),
    recipientEmails: [...new Set(input.recipientEmails.map((e) => e.trim().toLowerCase()).filter(Boolean))],
    smtpHost: input.smtpHost.trim(),
    smtpPort: input.smtpPort,
    smtpSecure: input.smtpSecure,
    smtpUser: input.smtpUser.trim(),
    smtpPasswordCipher,
    smtpFrom: input.smtpFrom.trim(),
    lastRunDate: current.lastRunDate,
    lastRunSummary: current.lastRunSummary,
  }

  await pool.query(
    `INSERT INTO application_settings (setting_key, setting_value, updated_at, updated_by)
     VALUES ($1, $2::jsonb, now(), $3)
     ON CONFLICT (setting_key) DO UPDATE
     SET setting_value = EXCLUDED.setting_value, updated_at = now(), updated_by = EXCLUDED.updated_by`,
    [SETTING_KEY, JSON.stringify(next), actor.id],
  )

  await recordAuditLog({
    actorUserId: actor.id,
    actorName: actor.displayName,
    action: 'maintenance_alert_settings_updated',
    resourceType: 'application_setting',
    resourceId: SETTING_KEY,
    summary: `Configurações de alertas de manutenção atualizadas (antecedência: ${next.alertDaysBefore} dias, ${next.recipientEmails.length} destinatário(s))`,
    metadata: { enabled: next.enabled, alertDaysBefore: next.alertDaysBefore, recipientsCount: next.recipientEmails.length },
  })

  return getMaintenanceAlertSettingsPublic()
}

function createTransporter(settings: MaintenanceAlertSettingsStored) {
  if (!settings.smtpHost) {
    throw new Error('Configure o servidor SMTP (Host) antes de enviar e-mails.')
  }
  const pass = decryptSecret(settings.smtpPasswordCipher)
  return nodemailer.createTransport({
    host: settings.smtpHost,
    port: settings.smtpPort,
    secure: settings.smtpSecure,
    auth: settings.smtpUser ? { user: settings.smtpUser, pass } : undefined,
    connectionTimeout: 12_000,
    greetingTimeout: 10_000,
  })
}

export async function sendMaintenanceTestEmail(targetEmail: string): Promise<void> {
  const settings = await getMaintenanceAlertSettingsStored()
  const transporter = createTransporter(settings)
  const from = settings.smtpFrom || settings.smtpUser || 'no-reply@atech.local'
  await transporter.sendMail({
    from,
    to: targetEmail,
    subject: '[ATech] Teste de alerta de Manutenções Preventivas',
    html: `
      <div style="font-family: Arial, sans-serif; color: #0f172a; max-width: 560px; margin: 0 auto; border: 1px solid #dbe5f0; border-radius: 12px; overflow: hidden;">
        <div style="background: #0f3d66; color: #ffffff; padding: 18px 22px;">
          <h2 style="margin: 0; font-size: 17px;">ATech — Alertas de Manutenções</h2>
        </div>
        <div style="padding: 20px 22px; font-size: 14px; line-height: 1.6;">
          <p style="margin-top: 0;">Este é um e-mail de teste confirmando que o servidor SMTP está configurado corretamente.</p>
          <p><strong>Antecedência configurada:</strong> ${settings.alertDaysBefore} dia(s) antes da data prevista.</p>
          <p style="color: #64748b; font-size: 12px; margin-bottom: 0;">Enviado automaticamente pelo ATech.</p>
        </div>
      </div>
    `,
  })
}

export async function runMaintenanceAlerts(
  trigger: 'auto' | 'manual',
  actor: { id: number; displayName: string } | null = null,
): Promise<{ sent: boolean; alertedCount: number; message: string }> {
  const settings = await getMaintenanceAlertSettingsStored()
  const todayIso = getTodayIso()

  if (trigger === 'auto' && !settings.enabled) {
    return { sent: false, alertedCount: 0, message: 'Envio automático desativado.' }
  }

  // Unir destinatários fixos do Admin + usuários que ativaram "Manutenções Preventivas" no próprio perfil
  const profileRecipientsRes = await pool.query<{ email: string; email_notification_preferences: unknown }>(
    `SELECT u.email, u.email_notification_preferences
     FROM users u
     WHERE u.status = 'active'
       AND (u.role = 'admin' OR EXISTS (SELECT 1 FROM user_page_access p WHERE p.user_id = u.id AND p.page_key = 'maintenances'))`,
  )
  const profileEmails = profileRecipientsRes.rows
    .filter((row) => normalizeEmailPreferences(row.email_notification_preferences).maintenanceAlerts)
    .map((row) => row.email.trim().toLowerCase())

  const allRecipients = [...new Set([...settings.recipientEmails, ...profileEmails].filter(Boolean))]
  if (!allRecipients.length) {
    return { sent: false, alertedCount: 0, message: 'Nenhum e-mail destinatário configurado (nem no Admin nem nos perfis).' }
  }

  const resolvedSmtp = await resolveSmtpConfig()
  if (!resolvedSmtp) {
    return { sent: false, alertedCount: 0, message: 'Servidor SMTP não configurado.' }
  }

  const duePlansRes = await pool.query<{
    id: string
    title: string
    location_equipment: string
    category: string
    periodicity_value: number
    periodicity_unit: PeriodicityUnit
    default_provider: string
    next_due_date: string
    days_until_due: number
  }>(
    `SELECT id::text, title, location_equipment, category,
            periodicity_value, periodicity_unit, default_provider,
            next_due_date::text AS next_due_date,
            (next_due_date - $1::date)::int AS days_until_due
     FROM maintenance_plans
     WHERE is_active = TRUE
       AND maintenance_kind = 'periodic'
       AND next_due_date IS NOT NULL
       AND next_due_date <= ($1::date + ($2::int * interval '1 day'))
       AND ($3::boolean = TRUE OR last_alert_sent_for_due_date IS NULL OR last_alert_sent_for_due_date <> next_due_date)
     ORDER BY next_due_date ASC, id ASC`,
    [todayIso, settings.alertDaysBefore, trigger === 'manual'],
  )

  const plans = duePlansRes.rows
  if (!plans.length) {
    const msg = `Nenhuma manutenção pendente de aviso nos próximos ${settings.alertDaysBefore} dias.`
    await updateLastRun(settings, todayIso, msg)
    return { sent: false, alertedCount: 0, message: msg }
  }

  const rowsHtml = plans.map((p) => {
    const isOverdue = p.days_until_due < 0
    const statusText = isOverdue
      ? `<span style="color:#b91c1c;font-weight:700;">Atrasada (${Math.abs(p.days_until_due)}d)</span>`
      : p.days_until_due === 0
        ? `<span style="color:#b45309;font-weight:700;">Vence hoje</span>`
        : `<span style="color:#b45309;font-weight:700;">${p.days_until_due === 1 ? 'Falta 1 dia' : `Faltam ${p.days_until_due} dias`}</span>`
    return `
      <tr>
        <td style="padding:10px;border-bottom:1px solid #e2e8f0;">
          <strong>${p.title}</strong><br/>
          <span style="font-size:12px;color:#64748b;">${p.location_equipment}${p.default_provider ? ` · ${p.default_provider}` : ''}</span>
        </td>
        <td style="padding:10px;border-bottom:1px solid #e2e8f0;font-size:13px;">${formatPeriodicityLabel(p.periodicity_value, p.periodicity_unit)}</td>
        <td style="padding:10px;border-bottom:1px solid #e2e8f0;font-size:13px;white-space:nowrap;">${formatDateBr(p.next_due_date)}</td>
        <td style="padding:10px;border-bottom:1px solid #e2e8f0;font-size:12px;white-space:nowrap;">${statusText}</td>
      </tr>
    `
  }).join('')

  const transporter = nodemailer.createTransport({
    host: resolvedSmtp.host,
    port: resolvedSmtp.port,
    secure: resolvedSmtp.secure,
    auth: resolvedSmtp.user ? { user: resolvedSmtp.user, pass: resolvedSmtp.pass } : undefined,
    connectionTimeout: 12_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000,
  })
  const from = resolvedSmtp.from
  await transporter.sendMail({
    from,
    to: allRecipients.join(', '),
    subject: `[ATech] Aviso de Manutenção Preventiva (${plans.length} ${plans.length === 1 ? 'item próximo ou atrasado' : 'itens próximos ou atrasados'})`,
    html: `
      <div style="font-family: Arial, sans-serif; color: #0f172a; max-width: 720px; margin: 0 auto; border: 1px solid #dbe5f0; border-radius: 12px; overflow: hidden;">
        <div style="background: #0f3d66; color: #ffffff; padding: 18px 22px;">
          <h2 style="margin: 0; font-size: 18px;">ATech — Aviso de Manutenções Preventivas</h2>
          <p style="margin: 4px 0 0; font-size: 12px; opacity: 0.9;">Antecedência configurada: ${settings.alertDaysBefore} dia(s)</p>
        </div>
        <div style="padding: 18px 22px;">
          <p style="margin-top: 0; font-size: 14px;">As seguintes manutenções preventivas estão próximas da data prevista ou em atraso:</p>
          <table style="width: 100%; border-collapse: collapse; margin: 12px 0;">
            <thead>
              <tr style="background: #f8fafc; text-align: left; font-size: 11px; text-transform: uppercase; color: #475569;">
                <th style="padding:10px;border-bottom:2px solid #cbd5e1;">Manutenção / Local</th>
                <th style="padding:10px;border-bottom:2px solid #cbd5e1;">Periodicidade</th>
                <th style="padding:10px;border-bottom:2px solid #cbd5e1;">Data Prevista</th>
                <th style="padding:10px;border-bottom:2px solid #cbd5e1;">Situação</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
          <p style="font-size: 12px; color: #64748b; margin-bottom: 0;">Acesse o módulo <strong>Manutenções</strong> no ATech para registrar a execução e anexar as evidências.</p>
        </div>
      </div>
    `,
  })

  await pool.query(
    `UPDATE maintenance_plans
     SET last_alert_sent_for_due_date = next_due_date,
         last_alert_sent_at = now()
     WHERE id = ANY($1::bigint[])`,
    [plans.map((p) => Number(p.id))],
  )

  const msg = `Alerta enviado para ${settings.recipientEmails.length} ${settings.recipientEmails.length === 1 ? 'destinatário' : 'destinatários'} com ${plans.length} ${plans.length === 1 ? 'manutenção' : 'manutenções'}.`
  await updateLastRun(settings, todayIso, msg)

  if (actor) {
    await recordAuditLog({
      actorUserId: actor.id,
      actorName: actor.displayName,
      action: 'maintenance_alerts_dispatched',
      resourceType: 'maintenance',
      resourceId: todayIso,
      summary: msg,
      metadata: { trigger, alertedCount: plans.length, recipients: settings.recipientEmails },
    })
  }

  return { sent: true, alertedCount: plans.length, message: msg }
}

async function updateLastRun(settings: MaintenanceAlertSettingsStored, todayIso: string, summary: string) {
  const updated: MaintenanceAlertSettingsStored = {
    ...settings,
    lastRunDate: todayIso,
    lastRunSummary: summary,
  }
  await pool.query(
    `INSERT INTO application_settings (setting_key, setting_value, updated_at)
     VALUES ($1, $2::jsonb, now())
     ON CONFLICT (setting_key) DO UPDATE
     SET setting_value = EXCLUDED.setting_value, updated_at = now()`,
    [SETTING_KEY, JSON.stringify(updated)],
  )
}
