import { useCallback, useEffect, useRef, useState, type PointerEvent, type FormEvent } from 'react'
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  CloudCheck,
  Download,
  ExternalLink,
  FileCheck,
  FileSignature,
  Loader2,
  PenLine,
  RotateCcw,
  X,
} from 'lucide-react'
import { apiRequest } from '../api/client'
import type { TicketSummary } from './types'
import { createCompletionTermPdf } from './completion-term-pdf'

export interface CompletionTermSaveResult {
  cvcrmStatus?: 'sent' | 'disabled' | 'error'
  cvcrmError?: string | null
  photosCvcrmStatus?: 'sent' | 'skipped' | 'disabled' | 'error'
  photosSentCount?: number
  photosCvcrmError?: string | null
}

function localDate() {
  const date = new Date()
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function formatDateBr(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim())
  if (!match) return value || '—'
  return `${match[3]}/${match[2]}/${match[1]}`
}

function getTodayBr(): string {
  return new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(new Date())
}

function SignaturePad({ label, onChange }: { label: string; onChange: (signature: string) => void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const drawing = useRef(false)
  const ink = useRef(false)
  const [hasInk, setHasInk] = useState(false)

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
    context.beginPath()
    context.moveTo(position.x, position.y)
    drawing.current = true
  }

  function continueDrawing(event: PointerEvent<HTMLCanvasElement>) {
    if (!drawing.current) return
    const context = canvasRef.current?.getContext('2d')
    const position = point(event)
    if (!context || !position) return
    context.lineWidth = 2.5
    context.lineCap = 'round'
    context.lineJoin = 'round'
    context.strokeStyle = '#183f70'
    context.lineTo(position.x, position.y)
    context.stroke()
    ink.current = true
  }

  function stopDrawing() {
    drawing.current = false
    if (!ink.current) return
    const canvas = canvasRef.current
    if (!canvas) return
    setHasInk(true)
    onChange(canvas.toDataURL('image/png'))
  }

  function clear() {
    const canvas = canvasRef.current
    canvas?.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height)
    ink.current = false
    setHasInk(false)
    onChange('')
  }

  return (
    <div className="completion-signature-pad">
      <div className="completion-signature-heading">
        <strong>{label}</strong>
        <button type="button" className="text-action-btn" onClick={clear}>
          <RotateCcw size={13} /> Limpar
        </button>
      </div>
      <canvas
        ref={canvasRef}
        width={720}
        height={180}
        aria-label={`Assinatura de ${label}`}
        onPointerDown={startDrawing}
        onPointerMove={continueDrawing}
        onPointerUp={stopDrawing}
        onPointerCancel={stopDrawing}
      />
      <small>{hasInk ? 'Assinatura desenhada' : 'Assine com o dedo ou mouse nesta área'}</small>
    </div>
  )
}

export default function CompletionTermModal({
  ticket,
  currentUserName,
  onClose,
  onSaveSignedPdf,
}: {
  ticket: TicketSummary
  currentUserName: string
  onClose: () => void
  onSaveSignedPdf: (bytes: Uint8Array, fileName: string, signedDateBr: string) => Promise<CompletionTermSaveResult | void>
}) {
  const [stage, setStage] = useState<'details' | 'sign' | 'completed'>('details')
  const [serviceStartDate, setServiceStartDate] = useState(localDate)
  const [activities, setActivities] = useState('')
  const [clientName, setClientName] = useState('')
  const [clientDocument, setClientDocument] = useState('')
  const [draftState, setDraftState] = useState<'loading' | 'idle' | 'saving' | 'saved' | 'error'>('loading')
  const [lastSavedTime, setLastSavedTime] = useState<string | null>(null)
  const [profileSignature, setProfileSignature] = useState<string | null>(null)
  const [missingProfileSig, setMissingProfileSig] = useState(false)
  const [clientSignature, setClientSignature] = useState('')
  const [signedPdfUrl, setSignedPdfUrl] = useState<string | null>(null)
  const [cvcrmResult, setCvcrmResult] = useState<CompletionTermSaveResult | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const isInitialLoadRef = useRef(true)
  const autoSaveTimerRef = useRef<number | null>(null)

  // Confirmação obrigatória ao tentar voltar/sair na tela de assinatura do cliente
  const [pendingLeaveAction, setPendingLeaveAction] = useState<'back' | 'close' | null>(null)

  // Carrega rascunho salvo automaticamente (se existir)
  useEffect(() => {
    let active = true
    isInitialLoadRef.current = true
    setDraftState('loading')
    apiRequest<{
      draft: {
        serviceStartDate: string
        activities: string
        clientName: string
        clientDocument: string
        updatedAt: string
      } | null
    }>(`/api/tickets/${encodeURIComponent(ticket.id)}/completion-terms/draft`)
      .then((res) => {
        if (!active) return
        if (res.draft) {
          setServiceStartDate(res.draft.serviceStartDate || localDate())
          setActivities(res.draft.activities || '')
          setClientName(res.draft.clientName || '')
          setClientDocument(res.draft.clientDocument || '')
          setLastSavedTime(
            new Date(res.draft.updatedAt).toLocaleTimeString('pt-BR', {
              hour: '2-digit',
              minute: '2-digit',
              second: '2-digit',
            }),
          )
          setDraftState('saved')
        } else {
          setDraftState('idle')
        }
      })
      .catch(() => {
        if (active) setDraftState('idle')
      })
      .finally(() => {
        if (active) {
          window.setTimeout(() => {
            isInitialLoadRef.current = false
          }, 80)
        }
      })
    return () => {
      active = false
      if (autoSaveTimerRef.current) window.clearTimeout(autoSaveTimerRef.current)
    }
  }, [ticket.id])

  const persistDraft = useCallback(
    async (payload: {
      serviceStartDate: string
      activities: string
      clientName: string
      clientDocument: string
    }) => {
      try {
        setDraftState('saving')
        const res = await apiRequest<{ updatedAt: string }>(
          `/api/tickets/${encodeURIComponent(ticket.id)}/completion-terms/draft`,
          {
            method: 'PUT',
            body: JSON.stringify(payload),
          },
        )
        setLastSavedTime(
          new Date(res.updatedAt).toLocaleTimeString('pt-BR', {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
          }),
        )
        setDraftState('saved')
      } catch {
        setDraftState('error')
      }
    },
    [ticket.id],
  )

  // Salvamento automático com debounce sempre que o usuário alterar qualquer campo
  useEffect(() => {
    if (isInitialLoadRef.current || stage === 'completed') return
    if (autoSaveTimerRef.current) window.clearTimeout(autoSaveTimerRef.current)
    setDraftState('saving')
    autoSaveTimerRef.current = window.setTimeout(() => {
      void persistDraft({ serviceStartDate, activities, clientName, clientDocument })
    }, 600)
    return () => {
      if (autoSaveTimerRef.current) window.clearTimeout(autoSaveTimerRef.current)
    }
  }, [serviceStartDate, activities, clientName, clientDocument, stage, persistDraft])

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape' && !busy) {
        if (stage === 'sign') {
          setPendingLeaveAction('back')
        } else {
          onClose()
        }
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [busy, onClose, stage])

  async function proceedToSignature(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!serviceStartDate || !activities.trim() || !clientName.trim() || !clientDocument.trim()) {
      setError('Preencha a data de início, as atividades realizadas, o nome e o documento de quem está assinando.')
      return
    }
    setBusy(true)
    setError('')
    try {
      const sigRes = await apiRequest<{ hasSignature: boolean; signatureBase64: string | null }>('/api/tickets/visits/my-signature')
      if (!sigRes.hasSignature || !sigRes.signatureBase64) {
        setMissingProfileSig(true)
        setError('Cadastre sua assinatura digital no seu perfil (clicando no seu nome no menu lateral) antes de coletar a assinatura do cliente.')
        return
      }
      setMissingProfileSig(false)
      setProfileSignature(sigRes.signatureBase64)
      setClientSignature('')
      setStage('sign')
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Não foi possível verificar sua assinatura digital.')
    } finally {
      setBusy(false)
    }
  }

  async function createPdf(signed: boolean) {
    setBusy(true)
    setError('')
    try {
      const signedDateBr = getTodayBr()
      const bytes = await createCompletionTermPdf(ticket, {
        serviceStartDate: signed ? serviceStartDate : (serviceStartDate || ''),
        activities: signed ? activities.trim() : activities.trim(),
        isBlankTemplate: !signed,
        signedDateBr,
        clientName: signed ? clientName.trim() : clientName.trim(),
        clientDocument: signed ? clientDocument.trim() : clientDocument.trim(),
        ...(signed ? {
          engineeringSignature: profileSignature ? `data:image/png;base64,${profileSignature}` : undefined,
          clientSignature,
        } : {}),
      })
      const output = new Uint8Array(bytes.length)
      output.set(bytes)
      const blob = new Blob([output.buffer], { type: 'application/pdf' })
      const fileName = `termo-finalizacao-${ticket.protocol}${signed ? '-assinado' : '-em-branco'}.pdf`
      if (signed) {
        const result = await onSaveSignedPdf(output, fileName, signedDateBr)
        setCvcrmResult(result ?? { cvcrmStatus: 'sent' })
      }
      const url = URL.createObjectURL(blob)
      if (signed) {
        setSignedPdfUrl(url)
        setStage('completed')
      } else {
        const anchor = document.createElement('a')
        anchor.href = url
        anchor.download = fileName
        document.body.append(anchor)
        anchor.click()
        anchor.remove()
        window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
        onClose()
      }
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Não foi possível gerar o termo de finalização.')
    } finally {
      setBusy(false)
    }
  }

  function requestClose() {
    if (busy) return
    if (stage === 'sign') {
      setPendingLeaveAction('close')
    } else {
      onClose()
    }
  }

  function confirmLeaveSignature() {
    const action = pendingLeaveAction
    setPendingLeaveAction(null)
    if (action === 'back') {
      setStage('details')
    } else if (action === 'close') {
      onClose()
    }
  }

  const blockUnit = [ticket.block, ticket.unit].filter(Boolean).join(' / ') || 'Não informado'
  const signaturesReady = Boolean(profileSignature && clientSignature)

  return (
    <div
      className="completion-term-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) requestClose()
      }}
    >
      <section className="completion-term-modal" role="dialog" aria-modal="true" aria-labelledby="completion-term-heading">
        <header className="completion-term-header">
          <div>
            <span className="eyebrow">PROTOCOLO #{ticket.protocol} · AT003</span>
            <h2 id="completion-term-heading">
              {stage === 'details'
                ? 'Termo de Finalização da Revisão'
                : stage === 'sign'
                  ? 'Conferência e Assinatura do Cliente'
                  : 'Termo Finalizado com Sucesso'}
            </h2>
            <p>
              {ticket.enterprise || 'Sem empreendimento'}
              {ticket.block ? ` · Bloco ${ticket.block}` : ''}
              {ticket.unit ? ` · Unidade ${ticket.unit}` : ''}
            </p>
          </div>
          <button type="button" className="close-modal-btn" onClick={requestClose} aria-label="Fechar">
            <X size={19} />
          </button>
        </header>

        {stage === 'details' ? (
          <form className="completion-term-form" onSubmit={(e) => void proceedToSignature(e)} noValidate>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
              <span style={{ fontSize: '0.78rem', color: '#64748b' }}>
                Preencha antecipadamente se desejar — o rascunho é salvo automaticamente.
              </span>
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '5px',
                  fontSize: '0.75rem',
                  fontWeight: 600,
                  color: draftState === 'error' ? '#b91c1c' : draftState === 'saved' ? '#15803d' : '#475569',
                }}
              >
                {draftState === 'loading' || draftState === 'saving' ? (
                  <>
                    <Loader2 size={13} className="spin" />
                    {draftState === 'loading' ? 'Carregando rascunho...' : 'Salvando rascunho...'}
                  </>
                ) : draftState === 'saved' ? (
                  <>
                    <CloudCheck size={14} />
                    Rascunho salvo{lastSavedTime ? ` às ${lastSavedTime}` : ''}
                  </>
                ) : draftState === 'error' ? (
                  'Erro ao salvar rascunho'
                ) : null}
              </span>
            </div>

            <div className="completion-term-auto-fields">
              <span><small>Empreendimento</small><strong>{ticket.enterprise || 'Não informado'}</strong></span>
              <span><small>Bloco</small><strong>{ticket.block || 'Não informado'}</strong></span>
              <span><small>Unidade</small><strong>{ticket.unit || 'Não informada'}</strong></span>
              <span><small>Protocolo</small><strong>{ticket.protocol}</strong></span>
            </div>

            <div className="completion-term-client-fields">
              <label className="ticket-form-field">
                <span>Nome de quem está assinando <small style={{ fontWeight: 400, color: '#64748b' }}>(opcional para impressão)</small></span>
                <input
                  value={clientName}
                  onChange={(event) => setClientName(event.target.value)}
                  maxLength={160}
                  placeholder="Nome completo do cliente / responsável"
                />
              </label>
              <label className="ticket-form-field">
                <span>CPF / Documento <small style={{ fontWeight: 400, color: '#64748b' }}>(opcional para impressão)</small></span>
                <input
                  value={clientDocument}
                  onChange={(event) => setClientDocument(event.target.value)}
                  maxLength={32}
                  placeholder="Ex.: 000.000.000-00"
                />
              </label>
            </div>

            <label className="ticket-form-field">
              <span>Data de início da revisão</span>
              <input
                type="date"
                value={serviceStartDate}
                onChange={(event) => setServiceStartDate(event.target.value)}
              />
            </label>

            <label className="ticket-form-field">
              <span>Atividades realizadas</span>
              <textarea
                value={activities}
                onChange={(event) => setActivities(event.target.value)}
                maxLength={5000}
                rows={6}
                placeholder="Descreva detalhadamente as atividades finalizadas (o cliente lerá este texto na tela antes de assinar)..."
              />
            </label>

            {missingProfileSig && (
              <p className="completion-profile-hint">
                Para assinar digitalmente, cadastre sua assinatura no seu perfil clicando no seu nome no menu lateral. Ela aparecerá automaticamente no campo AC Engenharia.
              </p>
            )}
            {error && <p className="form-error" role="alert">{error}</p>}

            <footer className="completion-term-actions">
              <button type="button" className="secondary-button" onClick={onClose} disabled={busy}>
                Fechar (manter rascunho)
              </button>
              <button
                type="button"
                className="secondary-button"
                disabled={busy}
                onClick={() => void createPdf(false)}
              >
                <Download size={15} /> {busy ? 'Gerando...' : 'Baixar sem assinaturas'}
              </button>
              <button
                type="submit"
                className="primary-button"
                disabled={busy || !serviceStartDate || !activities.trim() || !clientName.trim() || !clientDocument.trim()}
                title={
                  !clientName.trim() || !clientDocument.trim() || !activities.trim()
                    ? 'Preencha nome, documento e atividades realizadas para coletar a assinatura digital'
                    : undefined
                }
              >
                <FileSignature size={15} /> {busy ? 'Preparando...' : 'Prosseguir para Assinatura'}
              </button>
            </footer>
          </form>
        ) : stage === 'sign' ? (
          <form
            className="completion-term-form"
            onSubmit={(event) => {
              event.preventDefault()
              void createPdf(true)
            }}
          >
            <button
              type="button"
              className="completion-back-button"
              disabled={busy}
              onClick={() => setPendingLeaveAction('back')}
            >
              <ArrowLeft size={14} /> Voltar aos dados do termo
            </button>

            <div className="completion-preview-banner">
              <FileCheck size={16} />
              <span>Solicite ao cliente que leia atentamente o termo e as atividades finalizadas abaixo antes de assinar.</span>
            </div>

            <div className="completion-term-preview-sheet">
              <div className="completion-preview-doc-header">
                <div>
                  <span className="eyebrow">ASSISTÊNCIA TÉCNICA · AT003 (REV. 03)</span>
                  <h3>RELATÓRIO DE FINALIZAÇÃO DA REVISÃO</h3>
                </div>
                <span className="preview-protocol-badge">Protocolo #{ticket.protocol}</span>
              </div>

              <p className="completion-preview-legal-note" style={{ marginTop: 0, textAlign: 'justify' }}>
                Eu <strong>{clientName}</strong>, CPF n.º <strong>{clientDocument}</strong>, empreendimento{' '}
                <strong>{ticket.enterprise || 'Não informado'}</strong>, bloco/unidade <strong>{blockUnit}</strong>,
                venho por meio deste atestar a execução da revisão iniciada no dia{' '}
                <strong>{formatDateBr(serviceStartDate)}</strong>, referente ao protocolo n.º{' '}
                <strong>{ticket.protocol}</strong>, e declaro para os devidos fins que a revisão foi finalizada de
                acordo com as atividades descritas abaixo e que são verdadeiras as informações prestadas no presente
                documento, sob as penas do art. 299 do Código Penal.
              </p>

              <p className="completion-preview-legal-note" style={{ marginTop: '6px', textAlign: 'justify' }}>
                A revisão foi executada de acordo com o regulamento interno do empreendimento, observando horários para
                circulação de funcionários e barulho.
              </p>

              <div className="completion-preview-activities-box">
                <small>ATIVIDADES REALIZADAS</small>
                <p style={{ whiteSpace: 'pre-wrap', textAlign: 'justify' }}>{activities}</p>
              </div>

              <div className="completion-preview-signers">
                <div className="completion-preview-signer-card is-verified">
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color: '#15803d', fontWeight: 600, marginBottom: '2px' }}>
                    <CheckCircle2 size={14} /> AC Engenharia
                  </div>
                  <div>{currentUserName}</div>
                  <small style={{ color: '#16a34a' }}>Assinatura digital pronta</small>
                </div>

                <div className="completion-preview-signer-card">
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color: '#0369a1', fontWeight: 600, marginBottom: '2px' }}>
                    <PenLine size={14} /> Cliente
                  </div>
                  <div>{clientName}</div>
                  <small style={{ color: '#64748b' }}>Doc: {clientDocument}</small>
                </div>
              </div>
            </div>

            <div className="completion-sign-grid completion-sign-grid-client">
              <section className="completion-signer">
                <h3>Assinatura do Cliente · {clientName}</h3>
                <SignaturePad label="Desenhe sua assinatura abaixo" onChange={setClientSignature} />
              </section>
            </div>

            {error && <p className="form-error" role="alert">{error}</p>}

            <footer className="completion-term-actions">
              <button
                type="button"
                className="secondary-button"
                disabled={busy}
                onClick={() => setPendingLeaveAction('back')}
              >
                Voltar
              </button>
              <button
                type="submit"
                className="primary-button"
                disabled={busy || !signaturesReady || !clientName.trim() || !clientDocument.trim()}
              >
                <CheckCircle2 size={15} /> {busy ? 'Gerando e enviando...' : 'Confirmar e Finalizar Termo'}
              </button>
            </footer>
          </form>
        ) : (
          <div className="completion-term-form completion-completed-wrap">
            <CheckCircle2 size={48} color="#16a34a" />
            <h3>Termo de finalização assinado com sucesso!</h3>
            <p>
              O documento assinado foi gerado e arquivado no histórico do chamado #{ticket.protocol}.
            </p>
            {cvcrmResult?.cvcrmStatus === 'sent' ? (
              <p style={{ color: '#15803d', fontWeight: 600, marginTop: '4px' }}>
                Também enviado automaticamente ao Construtor de Vendas (CVCRM).
              </p>
            ) : cvcrmResult?.cvcrmStatus === 'disabled' ? (
              <p style={{ color: '#64748b', fontSize: '0.84rem', marginTop: '4px' }}>
                Salvo apenas no ATech (envio automático do AT003 ao CVCRM está desativado nas configurações).
              </p>
            ) : cvcrmResult?.cvcrmStatus === 'error' ? (
              <p className="form-error" role="alert" style={{ marginTop: '6px' }}>
                O termo foi salvo no ATech, mas houve falha ao enviar ao CVCRM: {cvcrmResult.cvcrmError}
              </p>
            ) : null}
            {cvcrmResult?.photosCvcrmStatus === 'sent' && (cvcrmResult.photosSentCount ?? 0) > 0 ? (
              <p style={{ color: '#15803d', fontWeight: 600, marginTop: '4px' }}>
                + {cvcrmResult.photosSentCount} {cvcrmResult.photosSentCount === 1 ? 'foto de execução/finalização enviada' : 'fotos de execução/finalização enviadas'} em comentário separado ao CVCRM!
              </p>
            ) : cvcrmResult?.photosCvcrmStatus === 'error' ? (
              <p className="form-error" role="alert" style={{ marginTop: '6px' }}>
                Houve falha ao enviar as fotos de execução ao CVCRM: {cvcrmResult.photosCvcrmError}
              </p>
            ) : null}
            <div style={{ display: 'flex', gap: '10px', marginTop: '14px', flexWrap: 'wrap', justifyContent: 'center' }}>
              {signedPdfUrl && (
                <a href={signedPdfUrl} target="_blank" rel="noopener noreferrer" className="primary-button">
                  <ExternalLink size={15} /> Visualizar PDF Assinado
                </a>
              )}
              <button type="button" className="secondary-button" onClick={onClose}>
                Concluir e Fechar
              </button>
            </div>
          </div>
        )}

        {/* Confirmação obrigatória ao tentar voltar/sair na tela de assinatura */}
        {pendingLeaveAction && (
          <div className="completion-confirm-overlay" role="alertdialog" aria-modal="true" aria-labelledby="completion-leave-title">
            <div className="completion-confirm-dialog">
              <div className="completion-confirm-icon">
                <AlertTriangle size={22} />
              </div>
              <h3 id="completion-leave-title">Deseja realmente voltar para a tela anterior?</h3>
              <p>
                A assinatura do cliente ainda não foi concluída. Confirme apenas se você precisa editar os dados do termo ou sair desta tela.
              </p>
              <div className="completion-confirm-actions">
                <button
                  type="button"
                  className="primary-button"
                  onClick={() => setPendingLeaveAction(null)}
                >
                  Continuar na assinatura
                </button>
                <button
                  type="button"
                  className="secondary-button"
                  onClick={confirmLeaveSignature}
                >
                  Sim, voltar
                </button>
              </div>
            </div>
          </div>
        )}
      </section>
    </div>
  )
}
