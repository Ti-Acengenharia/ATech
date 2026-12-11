import { useEffect, useRef, useState } from 'react'
import { Download, ExternalLink, Eye, FileText, Loader2, RefreshCw } from 'lucide-react'
import { createCompletionTermPdf } from './tickets/completion-term-pdf'
import type { TicketSummary } from './tickets/types'
import { generateVisitDeclarationPdf, generateVisitReportPdf, type VisitFormData } from './tickets/visit-pdf'
import './DocumentTemplatesPage.css'

type TemplateCode = 'AT001' | 'AT002' | 'AT003'

interface TemplateDescriptor {
  code: TemplateCode
  title: string
  subtitle: string
  revision: string
  filename: string
  generate: () => Promise<Uint8Array>
}

const EMPTY_TICKET: TicketSummary = {
  id: '0',
  protocol: '',
  statusId: null,
  status: '',
  sourceActive: true,
  openedAt: null,
  openSeconds: null,
  customerName: '',
  customerPhone: null,
  subject: '',
  subsubject: '',
  description: '',
  enterprise: '',
  block: '',
  unit: '',
  priority: '',
  localDueAt: null,
  estimatedCost: null,
  actualCost: null,
  backgroundColor: null,
  textColor: null,
  commentCount: 0,
  subtaskCount: 0,
  completedSubtaskCount: 0,
  programmingCount: 0,
}

const EMPTY_VISIT_DATA: VisitFormData = {
  inspectedEnvironments: '',
  hasFurniture: '',
  needsClearance: '',
  damagedFurniture: '',
  needsMaterialPurchase: '',
  materialPurchaseDetails: '',
  estimatedExecutionDays: null,
  standardDeliveryColor: '',
  observations: '',
  photos: {},
}

const TEMPLATES: TemplateDescriptor[] = [
  {
    code: 'AT001',
    title: 'Declaração de Visita Técnica',
    subtitle: 'Comprovante de realização de visita técnica assinado pelo cliente.',
    revision: 'Modelo Oficial',
    filename: 'modelo-AT001-declaracao-visita-tecnica.pdf',
    generate: () => generateVisitDeclarationPdf({ isTemplate: true }),
  },
  {
    code: 'AT002',
    title: 'Relatório de Vistoria',
    subtitle: 'Questionário técnico interno da vistoria com campos de avaliação e assinatura do responsável.',
    revision: 'Modelo Oficial',
    filename: 'modelo-AT002-relatorio-vistoria.pdf',
    generate: () =>
      generateVisitReportPdf({
        isTemplate: true,
        ticket: EMPTY_TICKET,
        visitData: EMPTY_VISIT_DATA,
        visitDateBr: '',
        openedDateBr: '',
        clientName: '',
        clientDocument: '',
        internalUserName: '',
        internalSignatureBase64: '',
      }),
  },
  {
    code: 'AT003',
    title: 'Termo de Finalização de Chamado',
    subtitle: 'Termo de encerramento e aceite dos serviços executados com pauta de atividades e assinaturas.',
    revision: 'Rev. 03',
    filename: 'modelo-AT003-termo-finalizacao.pdf',
    generate: () =>
      createCompletionTermPdf(EMPTY_TICKET, {
        serviceStartDate: '',
        activities: '',
        isBlankTemplate: true,
      }),
  },
]

export default function DocumentTemplatesPage() {
  const [selectedCode, setSelectedCode] = useState<TemplateCode>('AT001')
  const [blobUrls, setBlobUrls] = useState<Partial<Record<TemplateCode, string>>>({})
  const [loadingCode, setLoadingCode] = useState<TemplateCode | null>(null)
  const [error, setError] = useState<string | null>(null)
  const urlsRef = useRef<Partial<Record<TemplateCode, string>>>({})

  const ensureTemplateUrl = async (code: TemplateCode, forceRegenerate = false): Promise<string | null> => {
    const existing = urlsRef.current[code]
    if (existing && !forceRegenerate) return existing

    const descriptor = TEMPLATES.find((t) => t.code === code)
    if (!descriptor) return null

    setLoadingCode(code)
    setError(null)
    try {
      const pdfBytes = await descriptor.generate()
      const blob = new Blob([new Uint8Array(pdfBytes)], { type: 'application/pdf' })
      const nextUrl = URL.createObjectURL(blob)

      if (existing) {
        URL.revokeObjectURL(existing)
      }

      urlsRef.current = { ...urlsRef.current, [code]: nextUrl }
      setBlobUrls((prev) => ({ ...prev, [code]: nextUrl }))
      return nextUrl
    } catch (err) {
      setError(err instanceof Error ? err.message : `Não foi possível gerar o modelo ${code}.`)
      return null
    } finally {
      setLoadingCode((current) => (current === code ? null : current))
    }
  }

  useEffect(() => {
    void ensureTemplateUrl(selectedCode)
  }, [selectedCode])

  useEffect(() => {
    return () => {
      Object.values(urlsRef.current).forEach((url) => {
        if (url) URL.revokeObjectURL(url)
      })
    }
  }, [])

  const handleOpenInNewTab = async (code: TemplateCode) => {
    const url = await ensureTemplateUrl(code)
    if (url) {
      window.open(url, '_blank', 'noopener,noreferrer')
    }
  }

  const handleDownload = async (descriptor: TemplateDescriptor) => {
    const url = await ensureTemplateUrl(descriptor.code)
    if (!url) return
    const link = document.createElement('a')
    link.href = url
    link.download = descriptor.filename
    document.body.appendChild(link)
    link.click()
    link.remove()
  }

  const activeTemplate = TEMPLATES.find((t) => t.code === selectedCode) ?? TEMPLATES[0]
  const activeUrl = blobUrls[selectedCode]

  return (
    <div className="doc-templates-page">
      <div className="page-heading-row">
        <div>
          <div className="eyebrow page-eyebrow">CONFIGURAÇÕES · CONTROLE DE DOCUMENTOS</div>
          <h1>Modelos de Documentos PDF</h1>
          <p>
            Visualize os modelos oficiais em branco (AT001, AT002 e AT003) gerados diretamente pelos motores
            de emissão do ATech para conferência de layout, cabeçalho e revisão.
          </p>
        </div>
      </div>

      <div className="doc-templates-grid" role="tablist" aria-label="Modelos de documentos PDF">
        {TEMPLATES.map((tpl) => {
          const isSelected = tpl.code === selectedCode
          const isGenerating = loadingCode === tpl.code
          return (
            <article
              key={tpl.code}
              className={`doc-template-card ${isSelected ? 'is-selected' : ''}`}
              onClick={() => setSelectedCode(tpl.code)}
            >
              <div className="doc-template-card-top">
                <div className="doc-template-code-wrap">
                  <span className="doc-template-code-badge">{tpl.code}</span>
                  <span className="doc-template-rev-badge">{tpl.revision}</span>
                </div>
                <FileText size={18} className="doc-template-icon" />
              </div>

              <h3>{tpl.title}</h3>
              <p>{tpl.subtitle}</p>

              <div className="doc-template-card-actions" onClick={(e) => e.stopPropagation()}>
                <button
                  type="button"
                  className={isSelected ? 'primary-button' : 'secondary-button'}
                  onClick={() => setSelectedCode(tpl.code)}
                  disabled={isGenerating}
                >
                  {isGenerating ? <Loader2 size={14} className="animate-spin" /> : <Eye size={14} />}
                  <span>{isSelected ? 'Visualizando' : 'Visualizar'}</span>
                </button>
                <button
                  type="button"
                  className="secondary-button"
                  onClick={() => void handleOpenInNewTab(tpl.code)}
                  disabled={isGenerating}
                  title={`Abrir ${tpl.code} em nova aba`}
                >
                  <ExternalLink size={14} />
                  <span>Nova aba</span>
                </button>
                <button
                  type="button"
                  className="secondary-button"
                  onClick={() => void handleDownload(tpl)}
                  disabled={isGenerating}
                  title={`Baixar PDF em branco (${tpl.code})`}
                >
                  <Download size={14} />
                </button>
              </div>
            </article>
          )
        })}
      </div>

      {error && (
        <div className="notice notice-error" role="alert">
          <span>{error}</span>
        </div>
      )}

      <section className="doc-template-viewer-card" aria-label={`Pré-visualização do modelo ${activeTemplate.code}`}>
        <div className="doc-template-viewer-header">
          <div>
            <strong>
              {activeTemplate.code} — {activeTemplate.title}
            </strong>
            <small>Modelo vazio sem preenchimento · gerado em tempo real a partir do layout oficial</small>
          </div>
          <div className="doc-template-viewer-actions">
            <button
              type="button"
              className="secondary-button"
              onClick={() => void ensureTemplateUrl(activeTemplate.code, true)}
              disabled={loadingCode === activeTemplate.code}
              title="Regerar pré-visualização do PDF"
            >
              <RefreshCw size={14} className={loadingCode === activeTemplate.code ? 'animate-spin' : ''} />
              <span>Atualizar</span>
            </button>
            <button
              type="button"
              className="secondary-button"
              onClick={() => void handleOpenInNewTab(activeTemplate.code)}
              disabled={loadingCode === activeTemplate.code}
            >
              <ExternalLink size={14} />
              <span>Abrir em nova aba</span>
            </button>
            <button
              type="button"
              className="primary-button"
              onClick={() => void handleDownload(activeTemplate)}
              disabled={loadingCode === activeTemplate.code}
            >
              <Download size={14} />
              <span>Baixar modelo</span>
            </button>
          </div>
        </div>

        <div className="doc-template-viewer-body">
          {loadingCode === activeTemplate.code || !activeUrl ? (
            <div className="doc-template-viewer-loading">
              <Loader2 size={24} className="animate-spin" />
              <span>Gerando PDF modelo {activeTemplate.code}...</span>
            </div>
          ) : (
            <iframe
              key={activeUrl}
              src={`${activeUrl}#view=FitH`}
              title={`Pré-visualização ${activeTemplate.code} - ${activeTemplate.title}`}
              className="doc-template-iframe"
            />
          )}
        </div>
      </section>
    </div>
  )
}
