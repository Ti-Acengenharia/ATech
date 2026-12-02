import { useEffect, useState, type FormEvent } from 'react'
import { AlertCircle, BellRing, CheckCircle2, Mail, Plus, Save, Send, X } from 'lucide-react'
import { apiRequest } from './api/client'
import './HomepageTicketsFilterSettings.css'

interface MaintenanceAlertSettingsData {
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

const DEFAULT_DATA: MaintenanceAlertSettingsData = {
  enabled: false,
  alertDaysBefore: 30,
  recipientEmails: [],
  smtpHost: '',
  smtpPort: 587,
  smtpSecure: false,
  smtpUser: '',
  hasSmtpPassword: false,
  smtpFrom: '',
  lastRunDate: null,
  lastRunSummary: null,
}

export default function MaintenanceAlertSettings() {
  const [data, setData] = useState<MaintenanceAlertSettingsData>(DEFAULT_DATA)
  const [smtpPassword, setSmtpPassword] = useState('')
  const [newEmail, setNewEmail] = useState('')
  const [testEmail, setTestEmail] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [running, setRunning] = useState(false)
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null)

  useEffect(() => {
    let cancelled = false
    apiRequest<{ settings: MaintenanceAlertSettingsData }>('/api/maintenances/alert-settings')
      .then((res) => {
        if (!cancelled) setData(res.settings)
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setFeedback({ type: 'error', message: err instanceof Error ? err.message : 'Erro ao carregar configurações.' })
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => { cancelled = true }
  }, [])

  function addRecipient() {
    const clean = newEmail.trim().toLowerCase()
    if (!clean || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) {
      setFeedback({ type: 'error', message: 'Informe um endereço de e-mail válido.' })
      return
    }
    if (!data.recipientEmails.includes(clean)) {
      setData((prev) => ({ ...prev, recipientEmails: [...prev.recipientEmails, clean] }))
    }
    setNewEmail('')
    setFeedback(null)
  }

  function removeRecipient(email: string) {
    setData((prev) => ({ ...prev, recipientEmails: prev.recipientEmails.filter((e) => e !== email) }))
  }

  async function handleSave(event: FormEvent) {
    event.preventDefault()
    setSaving(true)
    setFeedback(null)
    try {
      const res = await apiRequest<{ settings: MaintenanceAlertSettingsData; message: string }>(
        '/api/maintenances/alert-settings',
        {
          method: 'PUT',
          body: JSON.stringify({
            enabled: data.enabled,
            alertDaysBefore: Number(data.alertDaysBefore) || 30,
            recipientEmails: data.recipientEmails,
            smtpHost: data.smtpHost,
            smtpPort: Number(data.smtpPort) || 587,
            smtpSecure: data.smtpSecure,
            smtpUser: data.smtpUser,
            smtpPassword: smtpPassword.trim() || undefined,
            smtpFrom: data.smtpFrom,
          }),
        },
      )
      setData(res.settings)
      setSmtpPassword('')
      setFeedback({ type: 'success', message: res.message })
    } catch (err: unknown) {
      setFeedback({ type: 'error', message: err instanceof Error ? err.message : 'Erro ao salvar configurações.' })
    } finally {
      setSaving(false)
    }
  }

  async function handleTestEmail() {
    const target = (testEmail || data.recipientEmails[0] || '').trim()
    if (!target) {
      setFeedback({ type: 'error', message: 'Informe um e-mail para receber o teste.' })
      return
    }
    setTesting(true)
    setFeedback(null)
    try {
      const res = await apiRequest<{ message: string }>('/api/maintenances/alert-settings/test', {
        method: 'POST',
        body: JSON.stringify({ email: target }),
      })
      setFeedback({ type: 'success', message: res.message })
    } catch (err: unknown) {
      setFeedback({ type: 'error', message: err instanceof Error ? err.message : 'Falha ao enviar e-mail de teste.' })
    } finally {
      setTesting(false)
    }
  }

  async function handleRunNow() {
    setRunning(true)
    setFeedback(null)
    try {
      const res = await apiRequest<{ sent: boolean; message: string }>('/api/maintenances/alert-settings/run', {
        method: 'POST',
      })
      setFeedback({ type: 'success', message: res.message })
    } catch (err: unknown) {
      setFeedback({ type: 'error', message: err instanceof Error ? err.message : 'Falha ao disparar alertas.' })
    } finally {
      setRunning(false)
    }
  }

  return (
    <section className="homepage-filter-settings-card" aria-labelledby="maintenance-alert-heading">
      <div className="homepage-filter-header">
        <div className="homepage-filter-header-left">
          <div className="homepage-filter-icon">
            <BellRing size={20} />
          </div>
          <div className="homepage-filter-title-wrap">
            <h2 id="maintenance-alert-heading">Servidor de E-mail (SMTP) e Alertas de Manutenções</h2>
            <p>
              Configure o servidor SMTP central do ATech (usado para convites de novos usuários, notificações individuais do perfil e alertas de manutenções) e a antecedência dos avisos preventivos (padrão: 30 dias / 1 mês).
            </p>
          </div>
        </div>
        <div>
          <span className={`homepage-filter-status-badge ${data.enabled ? 'homepage-filter-status-active' : 'homepage-filter-status-default'}`}>
            {data.enabled ? <><CheckCircle2 size={13} /> Envio automático ativo ({data.alertDaysBefore}d)</> : 'Envio automático desativado'}
          </span>
        </div>
      </div>

      {loading ? (
        <div style={{ padding: '16px 0', color: '#64748b', fontSize: '13px' }}>Carregando configurações de alertas...</div>
      ) : (
        <form onSubmit={(e) => void handleSave(e)}>
          <div className="homepage-filter-grid">
            <div className="homepage-filter-field">
              <span className="homepage-filter-field-label">Envio automático diário (08h)</span>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 13, fontWeight: 600, color: '#0f2742', padding: '8px 0' }}>
                <input
                  type="checkbox"
                  checked={data.enabled}
                  onChange={(e) => setData((prev) => ({ ...prev, enabled: e.target.checked }))}
                />
                <span>Enviar avisos automaticamente por e-mail</span>
              </label>
              {data.lastRunSummary && (
                <span className="homepage-filter-field-help">Última verificação ({data.lastRunDate}): {data.lastRunSummary}</span>
              )}
            </div>

            <div className="homepage-filter-field">
              <label htmlFor="maint-alert-days" className="homepage-filter-field-label">Antecedência do aviso (dias)</label>
              <input
                id="maint-alert-days"
                type="number"
                min={1}
                max={365}
                className="homepage-filter-select"
                value={data.alertDaysBefore}
                onChange={(e) => setData((prev) => ({ ...prev, alertDaysBefore: Number(e.target.value) || 30 }))}
                required
              />
              <span className="homepage-filter-field-help">Ex.: 30 dias = 1 mês antes da data prevista.</span>
            </div>

            <div className="homepage-filter-field" style={{ gridColumn: '1 / -1' }}>
              <span className="homepage-filter-field-label">E-mails destinatários</span>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 6 }}>
                <input
                  type="email"
                  className="homepage-filter-select"
                  style={{ flex: '1 1 240px' }}
                  placeholder="exemplo@empresa.com.br"
                  value={newEmail}
                  onChange={(e) => setNewEmail(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      addRecipient()
                    }
                  }}
                />
                <button type="button" className="secondary-button" onClick={addRecipient}>
                  <Plus size={14} /> Adicionar e-mail
                </button>
              </div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {data.recipientEmails.length === 0 ? (
                  <span className="homepage-filter-field-help">Nenhum destinatário cadastrado ainda.</span>
                ) : (
                  data.recipientEmails.map((email) => (
                    <span
                      key={email}
                      style={{
                        display: 'inline-flex', alignItems: 'center', gap: 6,
                        padding: '4px 10px', borderRadius: 999,
                        background: '#eff6ff', border: '1px solid #bfdbfe',
                        color: '#1d4ed8', fontSize: 12, fontWeight: 600,
                      }}
                    >
                      <Mail size={12} /> {email}
                      <button
                        type="button"
                        aria-label={`Remover ${email}`}
                        onClick={() => removeRecipient(email)}
                        style={{ border: 0, background: 'transparent', color: '#1d4ed8', cursor: 'pointer', padding: 0, display: 'inline-flex' }}
                      >
                        <X size={12} />
                      </button>
                    </span>
                  ))
                )}
              </div>
            </div>

            <div className="homepage-filter-field">
              <label htmlFor="maint-smtp-host" className="homepage-filter-field-label">Servidor SMTP (Host)</label>
              <input
                id="maint-smtp-host"
                type="text"
                className="homepage-filter-select"
                placeholder="Ex.: smtp.gmail.com ou smtp.office365.com"
                value={data.smtpHost}
                onChange={(e) => setData((prev) => ({ ...prev, smtpHost: e.target.value }))}
              />
            </div>

            <div className="homepage-filter-field">
              <label htmlFor="maint-smtp-port" className="homepage-filter-field-label">Porta SMTP & Segurança</label>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <input
                  id="maint-smtp-port"
                  type="number"
                  min={1}
                  max={65535}
                  className="homepage-filter-select"
                  style={{ width: 110 }}
                  value={data.smtpPort}
                  onChange={(e) => setData((prev) => ({ ...prev, smtpPort: Number(e.target.value) || 587 }))}
                />
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5, fontWeight: 600, color: '#334155', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={data.smtpSecure}
                    onChange={(e) => setData((prev) => ({ ...prev, smtpSecure: e.target.checked }))}
                  />
                  <span>SSL/TLS (porta 465)</span>
                </label>
              </div>
            </div>

            <div className="homepage-filter-field">
              <label htmlFor="maint-smtp-user" className="homepage-filter-field-label">Usuário SMTP</label>
              <input
                id="maint-smtp-user"
                type="text"
                className="homepage-filter-select"
                placeholder="alertas@empresa.com.br"
                value={data.smtpUser}
                onChange={(e) => setData((prev) => ({ ...prev, smtpUser: e.target.value }))}
              />
            </div>

            <div className="homepage-filter-field">
              <label htmlFor="maint-smtp-pass" className="homepage-filter-field-label">
                Senha SMTP {data.hasSmtpPassword ? '(já configurada)' : ''}
              </label>
              <input
                id="maint-smtp-pass"
                type="password"
                className="homepage-filter-select"
                placeholder={data.hasSmtpPassword ? 'Deixe vazio para manter a senha atual' : 'Senha ou senha de app'}
                value={smtpPassword}
                onChange={(e) => setSmtpPassword(e.target.value)}
              />
            </div>

            <div className="homepage-filter-field">
              <label htmlFor="maint-smtp-from" className="homepage-filter-field-label">Remetente (From)</label>
              <input
                id="maint-smtp-from"
                type="text"
                className="homepage-filter-select"
                placeholder="ATech Manutenções <alertas@empresa.com.br>"
                value={data.smtpFrom}
                onChange={(e) => setData((prev) => ({ ...prev, smtpFrom: e.target.value }))}
              />
            </div>

            <div className="homepage-filter-field">
              <label htmlFor="maint-test-email" className="homepage-filter-field-label">Testar envio de e-mail</label>
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  id="maint-test-email"
                  type="email"
                  className="homepage-filter-select"
                  placeholder={data.recipientEmails[0] || 'seuemail@empresa.com.br'}
                  value={testEmail}
                  onChange={(e) => setTestEmail(e.target.value)}
                />
                <button type="button" className="secondary-button" disabled={testing || !data.smtpHost} onClick={() => void handleTestEmail()}>
                  <Send size={14} /> {testing ? 'Enviando...' : 'Testar'}
                </button>
              </div>
            </div>
          </div>

          <div className="homepage-filter-actions">
            <div>
              {feedback && (
                <div className={`homepage-filter-feedback ${feedback.type}`} role="status">
                  {feedback.type === 'success' ? <CheckCircle2 size={16} /> : <AlertCircle size={16} />}
                  <span>{feedback.message}</span>
                </div>
              )}
            </div>
            <div className="homepage-filter-actions-right">
              <button type="button" className="homepage-filter-reset-btn" disabled={running || !data.smtpHost} onClick={() => void handleRunNow()}>
                <BellRing size={14} /> {running ? 'Enviando...' : 'Verificar e enviar alertas agora'}
              </button>
              <button type="submit" className="homepage-filter-save-btn" disabled={saving}>
                <Save size={15} /> <span>{saving ? 'Salvando...' : 'Salvar configurações'}</span>
              </button>
            </div>
          </div>
        </form>
      )}
    </section>
  )
}
