import { useEffect, useState } from 'react'
import { Check, CircleAlert, FileCheck2, Power, Save, Shield } from 'lucide-react'
import { apiRequest } from './api/client'
import './CvcrmProgrammingSyncSettings.css'

type VisitDocumentVisibility = 'private' | 'public'

interface CvcrmVisitSyncSettingsData {
  enabled: boolean
  declarationEnabled: boolean
  reportEnabled: boolean
  completionTermEnabled: boolean
  executionPhotosEnabled: boolean
  declarationVisibility: VisitDocumentVisibility
  reportVisibility: VisitDocumentVisibility
  completionTermVisibility: VisitDocumentVisibility
  executionPhotosVisibility: VisitDocumentVisibility
}

export default function CvcrmVisitSyncSettings() {
  const [data, setData] = useState<CvcrmVisitSyncSettingsData | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [feedback, setFeedback] = useState<{ kind: 'success' | 'error'; text: string } | null>(null)

  useEffect(() => {
    let active = true
    async function load() {
      try {
        setLoading(true)
        const res = await apiRequest<CvcrmVisitSyncSettingsData>('/api/settings/cvcrm-visit-sync')
        if (active) {
          setData({
            enabled: Boolean(res.enabled),
            declarationEnabled: res.declarationEnabled ?? Boolean(res.enabled),
            reportEnabled: res.reportEnabled ?? Boolean(res.enabled),
            completionTermEnabled: res.completionTermEnabled ?? true,
            executionPhotosEnabled: res.executionPhotosEnabled ?? true,
            declarationVisibility: res.declarationVisibility ?? 'private',
            reportVisibility: res.reportVisibility ?? 'private',
            completionTermVisibility: res.completionTermVisibility ?? 'private',
            executionPhotosVisibility: res.executionPhotosVisibility ?? 'private',
          })
        }
      } catch (err) {
        if (active) {
          setFeedback({
            kind: 'error',
            text: err instanceof Error ? err.message : 'Erro ao carregar configuração de documentos CVCRM.',
          })
        }
      } finally {
        if (active) setLoading(false)
      }
    }
    void load()
    return () => {
      active = false
    }
  }, [])

  const saveSettings = async (next: CvcrmVisitSyncSettingsData, successMessage: string) => {
    setSaving(true)
    setFeedback(null)
    try {
      const updated = await apiRequest<CvcrmVisitSyncSettingsData & { success: boolean }>(
        '/api/settings/cvcrm-visit-sync',
        {
          method: 'PUT',
          body: JSON.stringify(next),
        },
      )
      setData({
        enabled: updated.enabled,
        declarationEnabled: updated.declarationEnabled,
        reportEnabled: updated.reportEnabled,
        completionTermEnabled: updated.completionTermEnabled,
        executionPhotosEnabled: updated.executionPhotosEnabled,
        declarationVisibility: updated.declarationVisibility,
        reportVisibility: updated.reportVisibility,
        completionTermVisibility: updated.completionTermVisibility,
        executionPhotosVisibility: updated.executionPhotosVisibility,
      })
      setFeedback({ kind: 'success', text: successMessage })
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Erro ao salvar configuração.',
      })
    } finally {
      setSaving(false)
    }
  }

  if (loading || !data) return null

  const items: Array<{
    key: 'declaration' | 'report' | 'completionTerm' | 'executionPhotos'
    title: string
    subtitle: string
    enabledKey: 'declarationEnabled' | 'reportEnabled' | 'completionTermEnabled' | 'executionPhotosEnabled'
    visibilityKey: 'declarationVisibility' | 'reportVisibility' | 'completionTermVisibility' | 'executionPhotosVisibility'
  }> = [
    {
      key: 'declaration',
      title: 'Declaração de Visita Técnica (AT001)',
      subtitle: 'Enviada ao finalizar o Cadastro de Visita.',
      enabledKey: 'declarationEnabled',
      visibilityKey: 'declarationVisibility',
    },
    {
      key: 'report',
      title: 'Relatório de Vistoria (AT002)',
      subtitle: 'PDF com fotos e checklist da visita técnica.',
      enabledKey: 'reportEnabled',
      visibilityKey: 'reportVisibility',
    },
    {
      key: 'completionTerm',
      title: 'Termo de Finalização (AT003)',
      subtitle: 'Enviado automaticamente quando o cliente assina o termo.',
      enabledKey: 'completionTermEnabled',
      visibilityKey: 'completionTermVisibility',
    },
    {
      key: 'executionPhotos',
      title: 'Fotos de Execução / Finalização',
      subtitle: 'Comentário separado com fotos em ordem cronológica ao assinar o AT003.',
      enabledKey: 'executionPhotosEnabled',
      visibilityKey: 'executionPhotosVisibility',
    },
  ]

  const activeCount = items.filter((item) => data[item.enabledKey]).length

  return (
    <section className="cvcrm-prog-sync-settings-card" aria-labelledby="cvcrm-visit-sync-heading">
      <div className="cvcrm-prog-sync-header">
        <div className="cvcrm-prog-sync-title-row">
          <div className="cvcrm-prog-sync-icon">
            <FileCheck2 size={19} />
          </div>
          <div>
            <div className="cvcrm-prog-sync-title-badges">
              <h3 id="cvcrm-visit-sync-heading">Envio de Termos e Documentos no CVCRM</h3>
              <span className={`cvcrm-prog-sync-badge ${activeCount > 0 ? 'is-auto-on' : 'is-auto-off'}`}>
                {activeCount > 0 ? `${activeCount} de ${items.length} ativa(s)` : 'Todas desativadas'}
              </span>
            </div>
            <p>
              Ative ou desative individualmente o envio automático ao Construtor de Vendas e defina a visibilidade (Privado ou Público) para cada documento.
            </p>
          </div>
        </div>
      </div>

      {feedback && (
        <div className={`cvcrm-prog-sync-notice is-${feedback.kind}`} role="status">
          {feedback.kind === 'success' ? <Check size={15} /> : <CircleAlert size={15} />}
          <span>{feedback.text}</span>
          <button type="button" onClick={() => setFeedback(null)} aria-label="Fechar">
            ×
          </button>
        </div>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', marginTop: '12px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: '#1e293b', fontSize: '12.5px', fontWeight: 700 }}>
          <Shield size={15} />
          <span>Controle Individual por Integração Direta</span>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '10px' }}>
          {items.map((item) => {
            const isEnabled = data[item.enabledKey]
            const visibility = data[item.visibilityKey]
            return (
              <div
                key={item.key}
                style={{
                  border: `1px solid ${isEnabled ? '#bfdbfe' : '#e2e8f0'}`,
                  background: isEnabled ? '#f8fbff' : '#f8fafc',
                  borderRadius: '10px',
                  padding: '12px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '10px',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px' }}>
                  <div>
                    <strong style={{ fontSize: '0.84rem', color: '#0f2742', display: 'block' }}>{item.title}</strong>
                    <small style={{ fontSize: '0.73rem', color: '#64748b', lineHeight: 1.35, display: 'block', marginTop: '2px' }}>
                      {item.subtitle}
                    </small>
                  </div>
                  <button
                    type="button"
                    className={`cvcrm-prog-sync-toggle-btn ${isEnabled ? 'is-on' : 'is-off'}`}
                    style={{ minHeight: '28px', padding: '4px 10px', fontSize: '11.5px', flexShrink: 0 }}
                    disabled={saving}
                    onClick={() =>
                      setData((prev) => (prev ? { ...prev, [item.enabledKey]: !prev[item.enabledKey] } : prev))
                    }
                  >
                    <Power size={12} />
                    {isEnabled ? 'Ativo' : 'Desativado'}
                  </button>
                </div>

                <label className="ticket-form-field" style={{ margin: 0, opacity: isEnabled ? 1 : 0.6 }}>
                  <span style={{ fontSize: '11.5px' }}>Visibilidade no CVCRM</span>
                  <select
                    value={visibility}
                    disabled={saving || !isEnabled}
                    onChange={(e) =>
                      setData((prev) =>
                        prev
                          ? { ...prev, [item.visibilityKey]: e.target.value === 'public' ? 'public' : 'private' }
                          : prev,
                      )
                    }
                  >
                    <option value="private">Privado (Interno)</option>
                    <option value="public">Público (Cliente vê)</option>
                  </select>
                </label>
              </div>
            )
          })}
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '4px' }}>
          <button
            type="button"
            className="primary-button"
            style={{ minHeight: '36px', fontSize: '12.5px' }}
            disabled={saving}
            onClick={() => void saveSettings(data, 'Configurações de envio de documentos ao CVCRM salvas com sucesso.')}
          >
            <Save size={14} /> {saving ? 'Salvando...' : 'Salvar configurações'}
          </button>
        </div>
      </div>
    </section>
  )
}
