import 'dotenv/config'
import { z } from 'zod'

const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(4000),
  API_HOST: z.string().default('127.0.0.1'),
  DATABASE_URL: z.string().min(1),
  SESSION_SECRET: z.string().min(32),
  CORPORATE_DOMAIN: z
    .string()
    .min(3)
    .transform((domain) => domain.trim().toLowerCase().replace(/^@/, '')),
  GOOGLE_CLIENT_ID: z.string().default(''),
  ADMIN_EMAIL: z.string().email().default('admin@atech.local'),
  ADMIN_INITIAL_PASSWORD: z.preprocess(
    (value) => typeof value === 'string' && value.trim() === '' ? undefined : value,
    z.string().min(12).optional(),
  ),
  PII_ENCRYPTION_KEY: z.preprocess(
    (value) => typeof value === 'string' && value.trim() === '' ? undefined : value,
    z.string().regex(/^[\da-f]{64}$/i).optional(),
  ),
  CVCRM_SUBDOMAIN: z.preprocess(
    (value) => {
      if (typeof value !== 'string' || value.trim() === '') return undefined
      const host = value.trim().replace(/^https?:\/\//i, '').split(/[/?#]/, 1)[0]
      return host.replace(/\.cvcrm\.com\.br$/i, '')
    },
    z.string().regex(/^[a-z\d-]+$/i).optional(),
  ),
  CVCRM_API_EMAIL: z.preprocess(
    (value) => typeof value === 'string' && value.trim() === '' ? undefined : value,
    z.string().email().optional(),
  ),
  CVCRM_API_TOKEN: z.preprocess(
    (value) => typeof value === 'string' && value.trim() === '' ? undefined : value,
    z.string().min(10).optional(),
  ),
  SIENGE_SUBDOMAIN: z.preprocess(
    (value) => {
      if (typeof value !== 'string' || value.trim() === '') return undefined
      const host = value.trim().replace(/^https?:\/\//i, '').split(/[/?#]/, 1)[0]
      return host.replace(/\.sienge\.com\.br$/i, '')
    },
    z.string().regex(/^[a-z\d-]+$/i).optional(),
  ),
  SIENGE_API_USERNAME: z.preprocess(
    (value) => typeof value === 'string' && value.trim() === '' ? undefined : value,
    z.string().min(1).optional(),
  ),
  SIENGE_API_PASSWORD: z.preprocess(
    (value) => typeof value === 'string' && value.trim() === '' ? undefined : value,
    z.string().min(1).optional(),
  ),
  EVOLUTION_API_URL: z.preprocess(
    (value) => typeof value === 'string' && value.trim() === '' ? undefined : value,
    z.string().url().optional(),
  ),
  EVOLUTION_API_KEY: z.preprocess(
    (value) => typeof value === 'string' && value.trim() === '' ? undefined : value,
    z.string().min(1).optional(),
  ),
  EVOLUTION_INSTANCE_NAME: z.preprocess(
    (value) => typeof value === 'string' && value.trim() === '' ? undefined : value,
    z.string().min(1).optional(),
  ),
  EVOLUTION_PROGRAMMING_GROUP_JID: z.preprocess(
    (value) => typeof value === 'string' && value.trim() === '' ? undefined : value,
    z.string().min(1).optional(),
  ),
  EVOLUTION_FOREMAN_PHONE_NUMBER: z.preprocess(
    (value) => typeof value === 'string' && value.trim() === '' ? undefined : value,
    z.string().min(1).optional(),
  ),
  EVOLUTION_AUTO_DISPATCH_ENABLED: z.preprocess((value) => {
    if (typeof value === 'string') {
      const trimmed = value.trim().toLowerCase()
      if (trimmed === 'true' || trimmed === '1') return true
      if (trimmed === 'false' || trimmed === '0') return false
    }
    return value
  }, z.boolean().default(true)),
  APP_URL: z.preprocess(
    (value) => typeof value === 'string' && value.trim() === '' ? undefined : value,
    z.string().url().optional(),
  ),
  SMTP_HOST: z.preprocess(
    (value) => typeof value === 'string' && value.trim() === '' ? undefined : value,
    z.string().min(1).optional(),
  ),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).optional(),
  SMTP_SECURE: z.preprocess((value) => {
    if (typeof value === 'string') {
      const trimmed = value.trim().toLowerCase()
      if (trimmed === 'true' || trimmed === '1') return true
      if (trimmed === 'false' || trimmed === '0') return false
    }
    return value
  }, z.boolean().optional()),
  SMTP_USER: z.preprocess(
    (value) => typeof value === 'string' && value.trim() === '' ? undefined : value,
    z.string().min(1).optional(),
  ),
  SMTP_PASS: z.preprocess(
    (value) => typeof value === 'string' && value.trim() === '' ? undefined : value,
    z.string().min(1).optional(),
  ),
  SMTP_FROM: z.preprocess(
    (value) => typeof value === 'string' && value.trim() === '' ? undefined : value,
    z.string().min(1).optional(),
  ),
}).superRefine((config, context) => {
  const siengeSettings = [
    config.SIENGE_SUBDOMAIN,
    config.SIENGE_API_USERNAME,
    config.SIENGE_API_PASSWORD,
  ]
  if (siengeSettings.some(Boolean) && !siengeSettings.every(Boolean)) {
    context.addIssue({
      code: 'custom',
      message: 'Configure SIENGE_SUBDOMAIN, SIENGE_API_USERNAME e SIENGE_API_PASSWORD juntos.',
      path: ['SIENGE_SUBDOMAIN'],
    })
  }
})

const parsedEnv = envSchema.safeParse(process.env)

if (!parsedEnv.success) {
  throw new Error(`Configuração inválida: ${z.prettifyError(parsedEnv.error)}`)
}

export const env = parsedEnv.data
export const APP_TIMEZONE = 'America/Maceio'
