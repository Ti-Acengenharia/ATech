import { useEffect, useRef, useState, type FormEvent, type PointerEvent } from 'react'
import { Bell, Check, KeyRound, LogOut, Mail, RotateCcw, Save, ShieldCheck, X } from 'lucide-react'
import { apiRequest } from './api/client'

interface EmailNotificationPreferences {
  ticketMentions: boolean
  legalMentions: boolean
  taskDeadlines: boolean
  legalDeadlines: boolean
  maintenanceAlerts: boolean
  stockUnitUpdates: boolean
  signedTerms: boolean
  deadlineLeadDays: number
}

interface UserProfile {
  email: string
  displayName: string
  jobTitle: string
  hasSignature: boolean
  hasPin: boolean
  emailPreferences: EmailNotificationPreferences
  emailDeliveryConfigured: boolean
  pageAccess: string[]
}

const DEFAULT_EMAIL_PREFS: EmailNotificationPreferences = {
  ticketMentions: false,
  legalMentions: false,
  taskDeadlines: false,
  legalDeadlines: false,
  maintenanceAlerts: false,
  stockUnitUpdates: false,
  signedTerms: false,
  deadlineLeadDays: 2,
}

export default function UserProfileModal({
  onClose,
  onSaved,
  onSignOut,
}: {
  onClose: () => void
  onSaved: (displayName: string) => void
  onSignOut: () => void
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const drawing = useRef(false)
  const ink = useRef(false)
  const [profile, setProfile] = useState<UserProfile | null>(null)
  const [displayName, setDisplayName] = useState('')
  const [jobTitle, setJobTitle] = useState('')
  const [signatureBase64, setSignatureBase64] = useState<string | null>(null)
  const [signatureAuthorized, setSignatureAuthorized] = useState(false)
  const [pin, setPin] = useState('')
  const [newPin, setNewPin] = useState('')
  const [confirmPin, setConfirmPin] = useState('')
  const [loading, setLoading] = useState(true)
  const [savingProfile, setSavingProfile] = useState(false)
  const [savingSignature, setSavingSignature] = useState(false)
  const [emailPrefs, setEmailPrefs] = useState<EmailNotificationPreferences>(DEFAULT_EMAIL_PREFS)
  const [savingEmailPrefs, setSavingEmailPrefs] = useState(false)
  const [emailPrefsSaved, setEmailPrefsSaved] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let cancelled = false
    apiRequest<UserProfile>('/api/profile')
      .then((result) => {
        if (cancelled) return
        setProfile(result)
        setDisplayName(result.displayName)
        setJobTitle(result.jobTitle)
        if (result.emailPreferences) {
          setEmailPrefs(result.emailPreferences)
        }
      })
      .catch((requestError: unknown) => {
        if (!cancelled) setError(requestError instanceof Error ? requestError.message : 'Não foi possível carregar seu perfil.')
      })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [])

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape' && !savingProfile && !savingSignature) {
        onClose()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [savingProfile, savingSignature, onClose])

  useEffect(() => {
    const canvas = canvasRef.current
    const context = canvas?.getContext('2d')
    if (!canvas || !context) return
    if (!signatureAuthorized || !signatureBase64) return
    context.clearRect(0, 0, canvas.width, canvas.height)
    const image = new Image()
    image.onload = () => context.drawImage(image, 0, 0, canvas.width, canvas.height)
    image.onerror = () => setError('Não foi possível carregar a assinatura salva.')
    image.src = `data:image/png;base64,${signatureBase64}`
  }, [signatureAuthorized, signatureBase64])

  function point(event: PointerEvent<HTMLCanvasElement>) {
    const canvas = canvasRef.current
    if (!canvas) return null
    const bounds = canvas.getBoundingClientRect()
    return {
      x: (event.clientX - bounds.left) * (canvas.width / bounds.width),
      y: (event.clientY - bounds.top) * (canvas.height / bounds.height),
    }
  }

  function startDrawing(event: PointerEvent<HTMLCanvasElement>) {
    const canvas = canvasRef.current
    const context = canvas?.getContext('2d')
    const position = point(event)
    if (!canvas || !context || !position) return
    canvas.setPointerCapture(event.pointerId)
    context.clearRect(0, 0, canvas.width, canvas.height)
    context.beginPath()
    context.moveTo(position.x, position.y)
    setSignatureBase64(null)
    drawing.current = true
  }

  function continueDrawing(event: PointerEvent<HTMLCanvasElement>) {
    if (!drawing.current) return
    const context = canvasRef.current?.getContext('2d')
    const position = point(event)
    if (!context || !position) return
    context.lineWidth = 3
    context.lineCap = 'round'
    context.lineJoin = 'round'
    context.strokeStyle = '#183f70'
    context.lineTo(position.x, position.y)
    context.stroke()
    ink.current = true
  }

  function stopDrawing() {
    if (!drawing.current) return
    drawing.current = false
    if (!ink.current) return
    const canvas = canvasRef.current
    if (!canvas) return
    setSignatureBase64(canvas.toDataURL('image/png').split(',')[1] ?? null)
    ink.current = false
  }

  function clearSignature() {
    canvasRef.current?.getContext('2d')?.clearRect(0, 0, 720, 180)
    ink.current = false
    setSignatureBase64(null)
  }

  async function saveProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!profile) return
    setSavingProfile(true)
    setError('')
    try {
      const result = await apiRequest<{ displayName: string }>('/api/profile', {
        method: 'PATCH',
        body: JSON.stringify({ displayName, jobTitle }),
      })
      onSaved(result.displayName)
      setProfile((current) => current ? { ...current, displayName: result.displayName, jobTitle } : current)
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Não foi possível salvar seu perfil.')
    } finally {
      setSavingProfile(false)
    }
  }

  async function unlockSignature(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!profile) return
    setSavingSignature(true)
    setError('')
    try {
      if (!profile.hasPin) {
        if (!/^\d{6,12}$/.test(newPin) || newPin !== confirmPin) {
          throw new Error('Crie e confirme um PIN numérico de 6 a 12 dígitos.')
        }
        await apiRequest('/api/profile/signature', {
          method: 'PUT',
          body: JSON.stringify({ newPin, signatureBase64: null }),
        })
        setProfile((current) => current ? { ...current, hasPin: true } : current)
        setPin(newPin)
      }

      const result = await apiRequest<{ signatureBase64: string | null }>('/api/profile/signature/unlock', {
        method: 'POST',
        body: JSON.stringify({ pin: profile.hasPin ? pin : newPin }),
      })
      setSignatureBase64(result.signatureBase64)
      setSignatureAuthorized(true)
      setPin(profile.hasPin ? pin : newPin)
      setNewPin('')
      setConfirmPin('')
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Não foi possível desbloquear sua assinatura.')
    } finally {
      setSavingSignature(false)
    }
  }

  async function saveSignature(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!profile || !signatureAuthorized) return
    if (newPin && (!/^\d{6,12}$/.test(newPin) || newPin !== confirmPin)) {
      setError('O novo PIN deve ter de 6 a 12 números e corresponder à confirmação.')
      return
    }
    if (!signatureBase64 && !window.confirm('Remover a assinatura salva?')) return

    setSavingSignature(true)
    setError('')
    try {
      await apiRequest('/api/profile/signature', {
        method: 'PUT',
        body: JSON.stringify({ pin, newPin: newPin || undefined, signatureBase64 }),
      })
      setProfile((current) => current ? { ...current, hasSignature: Boolean(signatureBase64), hasPin: true } : current)
      setPin(newPin || pin)
      setNewPin('')
      setConfirmPin('')
      setError('')
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Não foi possível salvar sua assinatura.')
    } finally {
      setSavingSignature(false)
    }
  }

  async function saveEmailPreferences(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setSavingEmailPrefs(true)
    setEmailPrefsSaved(false)
    setError('')
    try {
      const res = await apiRequest<{ emailPreferences: EmailNotificationPreferences }>('/api/profile/email-preferences', {
        method: 'PATCH',
        body: JSON.stringify(emailPrefs),
      })
      setEmailPrefs(res.emailPreferences)
      setEmailPrefsSaved(true)
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Não foi possível salvar suas preferências de e-mail.')
    } finally {
      setSavingEmailPrefs(false)
    }
  }

  const hasPage = (key: string) => (profile?.pageAccess ?? []).includes(key)
  const togglePref = (key: Exclude<keyof EmailNotificationPreferences, 'deadlineLeadDays'>) => {
    setEmailPrefsSaved(false)
    setEmailPrefs((prev) => ({ ...prev, [key]: !prev[key] }))
  }

  return (
    <div className="profile-modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <section className="profile-modal" role="dialog" aria-modal="true" aria-labelledby="profile-modal-heading">
        <header className="profile-modal-header">
          <div><span className="eyebrow">MINHA CONTA</span><h2 id="profile-modal-heading">Editar perfil</h2><p>Seu nome e cargo aparecem no espaço de trabalho.</p></div>
          <button type="button" className="close-modal-btn" onClick={onClose} aria-label="Fechar"><X size={18} /></button>
        </header>
        <div className="profile-modal-form">
          {loading ? <p className="profile-modal-loading">Carregando perfil...</p> : <>
            <form className="profile-modal-fields" onSubmit={(event) => void saveProfile(event)}>
              <label className="ticket-form-field"><span>Nome</span><input value={displayName} onChange={(event) => setDisplayName(event.target.value)} maxLength={120} autoComplete="name" required /></label>
              <label className="ticket-form-field"><span>Cargo</span><input value={jobTitle} onChange={(event) => setJobTitle(event.target.value)} maxLength={120} placeholder="Ex.: Técnico de assistência" /></label>
              <button type="submit" className="secondary-button profile-save-details" disabled={savingProfile || !displayName.trim()}><Save size={14} /> {savingProfile ? 'Salvando...' : 'Salvar nome e cargo'}</button>
            </form>
            <section className="profile-signature-field">
              <div className="profile-signature-heading"><div><strong>Assinatura protegida</strong><small>O PIN é exigido para visualizar, alterar ou usar a assinatura em um termo.</small></div><ShieldCheck size={17} /></div>
              {!signatureAuthorized ? (
                <form className="profile-pin-form" onSubmit={(event) => void unlockSignature(event)}>
                  {!profile?.hasPin ? <>
                    {profile?.hasSignature && <p className="profile-pin-note">Há uma assinatura salva. Crie um PIN para protegê-la antes de visualizá-la.</p>}
                    <label className="ticket-form-field"><span>Criar PIN numérico (6 a 12 dígitos)</span><input type="password" inputMode="numeric" autoComplete="new-password" pattern="[0-9]{6,12}" maxLength={12} value={newPin} onChange={(event) => setNewPin(event.target.value)} required /></label>
                    <label className="ticket-form-field"><span>Confirmar PIN</span><input type="password" inputMode="numeric" autoComplete="new-password" pattern="[0-9]{6,12}" maxLength={12} value={confirmPin} onChange={(event) => setConfirmPin(event.target.value)} required /></label>
                  </> : <label className="ticket-form-field"><span>PIN da assinatura</span><input type="password" inputMode="numeric" autoComplete="current-password" pattern="[0-9]{6,12}" maxLength={12} value={pin} onChange={(event) => setPin(event.target.value)} required /></label>}
                  <button type="submit" className="secondary-button" disabled={savingSignature || (profile?.hasPin ? !pin : !newPin || !confirmPin)}><KeyRound size={14} /> {savingSignature ? 'Verificando...' : profile?.hasPin ? 'Desbloquear assinatura' : 'Criar PIN e continuar'}</button>
                </form>
              ) : (
                <form className="profile-signature-editor" onSubmit={(event) => void saveSignature(event)}>
                  <canvas ref={canvasRef} width={720} height={180} aria-label="Sua assinatura" onPointerDown={startDrawing} onPointerMove={continueDrawing} onPointerUp={stopDrawing} onPointerCancel={stopDrawing} />
                  <small>{signatureBase64 ? 'Assinatura carregada; desenhe na área para substituí-la.' : 'Assine com o mouse ou toque nesta área.'}</small>
                  <div className="profile-signature-actions"><button type="button" className="text-action-btn danger-action" onClick={clearSignature}><RotateCcw size={13} /> Limpar assinatura</button><button type="button" className="text-action-btn" onClick={() => { setSignatureAuthorized(false); setSignatureBase64(null); setPin('') }}>Bloquear</button></div>
                  <label className="ticket-form-field"><span>Alterar PIN (opcional)</span><input type="password" inputMode="numeric" autoComplete="new-password" pattern="[0-9]{6,12}" maxLength={12} value={newPin} onChange={(event) => setNewPin(event.target.value)} placeholder="De 6 a 12 números" /></label>
                  {newPin && <label className="ticket-form-field"><span>Confirmar novo PIN</span><input type="password" inputMode="numeric" autoComplete="new-password" pattern="[0-9]{6,12}" maxLength={12} value={confirmPin} onChange={(event) => setConfirmPin(event.target.value)} required /></label>}
                  <button type="submit" className="secondary-button" disabled={savingSignature || (Boolean(newPin) && newPin !== confirmPin)}><Save size={14} /> {savingSignature ? 'Salvando...' : 'Salvar assinatura e PIN'}</button>
                </form>
              )}
            </section>

            <section className="profile-signature-field">
              <div className="profile-signature-heading">
                <div>
                  <strong>Notificações por e-mail</strong>
                  <small>
                    Escolha quais avisos deseja receber em <strong>{profile?.email || 'seu e-mail corporativo'}</strong>.
                  </small>
                </div>
                <Mail size={17} />
              </div>

              {profile && !profile.emailDeliveryConfigured && (
                <p className="profile-pin-note" style={{ marginTop: 0 }}>
                  O servidor de e-mail (SMTP) ainda não foi configurado pelo administrador. Suas preferências já podem ser salvas e passarão a funcionar assim que o SMTP for ativado.
                </p>
              )}

              <form onSubmit={(event) => void saveEmailPreferences(event)} style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {hasPage('tickets') && (
                  <label style={{ display: 'flex', alignItems: 'flex-start', gap: '8px', fontSize: '0.82rem', color: '#1e293b', cursor: 'pointer' }}>
                    <input type="checkbox" checked={emailPrefs.ticketMentions} onChange={() => togglePref('ticketMentions')} style={{ marginTop: '2px' }} />
                    <span>
                      <strong>Menções e respostas em Chamados</strong>
                      <small style={{ display: 'block', color: '#64748b' }}>Receber aviso imediato quando alguém mencionar você ou responder seu comentário.</small>
                    </span>
                  </label>
                )}

                {hasPage('personal-activities') && (
                  <label style={{ display: 'flex', alignItems: 'flex-start', gap: '8px', fontSize: '0.82rem', color: '#1e293b', cursor: 'pointer' }}>
                    <input type="checkbox" checked={emailPrefs.taskDeadlines} onChange={() => togglePref('taskDeadlines')} style={{ marginTop: '2px' }} />
                    <span>
                      <strong>Lembrete diário de prazos de Tarefas e Minhas Atividades</strong>
                      <small style={{ display: 'block', color: '#64748b' }}>Resumo diário às 08h com tarefas atrasadas ou próximas do vencimento.</small>
                    </span>
                  </label>
                )}

                {hasPage('legal-processes') && (
                  <>
                    <label style={{ display: 'flex', alignItems: 'flex-start', gap: '8px', fontSize: '0.82rem', color: '#1e293b', cursor: 'pointer' }}>
                      <input type="checkbox" checked={emailPrefs.legalMentions} onChange={() => togglePref('legalMentions')} style={{ marginTop: '2px' }} />
                      <span>
                        <strong>Menções em Processos Jurídicos</strong>
                        <small style={{ display: 'block', color: '#64748b' }}>Receber aviso imediato quando alguém mencionar você em um processo.</small>
                      </span>
                    </label>
                    <label style={{ display: 'flex', alignItems: 'flex-start', gap: '8px', fontSize: '0.82rem', color: '#1e293b', cursor: 'pointer' }}>
                      <input type="checkbox" checked={emailPrefs.legalDeadlines} onChange={() => togglePref('legalDeadlines')} style={{ marginTop: '2px' }} />
                      <span>
                        <strong>Lembrete diário de prazos / pagamentos Jurídicos</strong>
                        <small style={{ display: 'block', color: '#64748b' }}>Resumo diário às 08h com vencimentos pendentes em processos ativos.</small>
                      </span>
                    </label>
                  </>
                )}

                {hasPage('maintenances') && (
                  <label style={{ display: 'flex', alignItems: 'flex-start', gap: '8px', fontSize: '0.82rem', color: '#1e293b', cursor: 'pointer' }}>
                    <input type="checkbox" checked={emailPrefs.maintenanceAlerts} onChange={() => togglePref('maintenanceAlerts')} style={{ marginTop: '2px' }} />
                    <span>
                      <strong>Alertas de Manutenções Preventivas</strong>
                      <small style={{ display: 'block', color: '#64748b' }}>Receber aviso quando manutenções periódicas estiverem próximas da data prevista ou atrasadas.</small>
                    </span>
                  </label>
                )}

                {hasPage('stock-units') && (
                  <label style={{ display: 'flex', alignItems: 'flex-start', gap: '8px', fontSize: '0.82rem', color: '#1e293b', cursor: 'pointer' }}>
                    <input type="checkbox" checked={emailPrefs.stockUnitUpdates} onChange={() => togglePref('stockUnitUpdates')} style={{ marginTop: '2px' }} />
                    <span>
                      <strong>Alterações em Unidades em Estoque</strong>
                      <small style={{ display: 'block', color: '#64748b' }}>Receber aviso quando uma unidade em estoque mudar de situação e precisar de vistoria.</small>
                    </span>
                  </label>
                )}

                {hasPage('tickets') && (
                  <label style={{ display: 'flex', alignItems: 'flex-start', gap: '8px', fontSize: '0.82rem', color: '#1e293b', cursor: 'pointer' }}>
                    <input type="checkbox" checked={emailPrefs.signedTerms} onChange={() => togglePref('signedTerms')} style={{ marginTop: '2px' }} />
                    <span>
                      <strong>Termos de Visita e Finalização assinados</strong>
                      <small style={{ display: 'block', color: '#64748b' }}>Receber aviso sempre que um cliente assinar um termo AT001/AT002 ou AT003.</small>
                    </span>
                  </label>
                )}

                {(emailPrefs.taskDeadlines || emailPrefs.legalDeadlines) && (
                  <label className="ticket-form-field" style={{ marginTop: '4px', maxWidth: '240px' }}>
                    <span>Antecedência dos lembretes de prazo (dias)</span>
                    <input
                      type="number"
                      min={1}
                      max={30}
                      value={emailPrefs.deadlineLeadDays}
                      onChange={(e) => {
                        setEmailPrefsSaved(false)
                        setEmailPrefs((prev) => ({ ...prev, deadlineLeadDays: Math.min(30, Math.max(1, Number(e.target.value) || 2)) }))
                      }}
                    />
                  </label>
                )}

                <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginTop: '6px', flexWrap: 'wrap' }}>
                  <button type="submit" className="secondary-button" disabled={savingEmailPrefs}>
                    <Bell size={14} /> {savingEmailPrefs ? 'Salvando...' : 'Salvar preferências de e-mail'}
                  </button>
                  {emailPrefsSaved && (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '0.78rem', fontWeight: 600, color: '#15803d' }}>
                      <Check size={14} /> Preferências salvas!
                    </span>
                  )}
                </div>
              </form>
            </section>
          </>}
          {error && <p className="form-error" role="alert">{error}</p>}
          <footer className="profile-modal-actions">
            <button type="button" className="secondary-button profile-signout" onClick={onSignOut}><LogOut size={14} /> Sair da conta</button>
            <button type="button" className="secondary-button" onClick={onClose}>Fechar</button>
          </footer>
        </div>
      </section>
    </div>
  )
}
