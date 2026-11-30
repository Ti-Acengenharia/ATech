import { useEffect, useMemo, useState } from 'react'
import { AlertCircle, Check, CheckCircle2, Info, RotateCcw, Save, SlidersHorizontal } from 'lucide-react'
import { apiRequest } from './api/client'
import SearchableMultiSelect from './SearchableMultiSelect'
import './HomepageTicketsFilterSettings.css'

export interface HomepageTicketsFilterConfig {
  enterprises: string[]
  ticketTypes: ('client' | 'condominium')[]
  subjects: string[]
  fromYear: number | null
}

export type TicketsFilterProfileScope = 'assistencia_tecnica' | 'pos_obra' | 'both'
export type HomepageTicketsFilterByProfile = Record<TicketsFilterProfileScope, HomepageTicketsFilterConfig>

interface FilterOptions {
  enterprises: string[]
  subjects: string[]
  years: number[]
  ticketTypes: Array<{ value: 'client' | 'condominium'; label: string }>
}

const defaultConfig: HomepageTicketsFilterConfig = {
  enterprises: [],
  ticketTypes: [],
  subjects: [],
  fromYear: null,
}

const defaultByProfile: HomepageTicketsFilterByProfile = {
  assistencia_tecnica: { ...defaultConfig },
  pos_obra: { ...defaultConfig },
  both: { ...defaultConfig },
}

const PROFILE_SCOPE_META: Array<{ key: TicketsFilterProfileScope; label: string; description: string }> = [
  {
    key: 'assistencia_tecnica',
    label: 'Assistência Técnica',
    description: 'Aplicado para usuários com perfil somente de Assistência Técnica.',
  },
  {
    key: 'pos_obra',
    label: 'Pós-obra',
    description: 'Aplicado para usuários com perfil somente de Pós-obra.',
  },
  {
    key: 'both',
    label: 'Assistência + Pós-obra',
    description: 'Aplicado para usuários que possuem os dois perfis marcados.',
  },
]

function hasActiveFilter(cfg: HomepageTicketsFilterConfig) {
  return (
    cfg.enterprises.length > 0 ||
    cfg.ticketTypes.length > 0 ||
    cfg.subjects.length > 0 ||
    cfg.fromYear !== null
  )
}

export default function HomepageTicketsFilterSettings({ onSaved }: { onSaved?: () => void }) {
  const [activeScope, setActiveScope] = useState<TicketsFilterProfileScope>('assistencia_tecnica')
  const [configs, setConfigs] = useState<HomepageTicketsFilterByProfile>(defaultByProfile)
  const [savedConfigs, setSavedConfigs] = useState<HomepageTicketsFilterByProfile>(defaultByProfile)
  const [options, setOptions] = useState<FilterOptions>({
    enterprises: [],
    subjects: [],
    years: [],
    ticketTypes: [
      { value: 'client', label: 'Cliente' },
      { value: 'condominium', label: 'Condomínio' },
    ],
  })
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null)

  useEffect(() => {
    let cancelled = false

    apiRequest<{
      config: HomepageTicketsFilterConfig
      configs?: HomepageTicketsFilterByProfile
      options: FilterOptions
    }>('/api/home/tickets-filter-config')
      .then((data) => {
        if (cancelled) return
        const loaded: HomepageTicketsFilterByProfile = data.configs ?? {
          assistencia_tecnica: data.config,
          pos_obra: { ...defaultConfig },
          both: data.config,
        }
        setConfigs(loaded)
        setSavedConfigs(loaded)
        setOptions(data.options)
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setFeedback({
          type: 'error',
          message: err instanceof Error ? err.message : 'Não foi possível carregar as configurações do filtro.',
        })
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [])

  const config = configs[activeScope]
  const savedConfig = savedConfigs[activeScope]
  const activeMeta = PROFILE_SCOPE_META.find((m) => m.key === activeScope)!

  const isCustomFilterActive = useMemo(() => hasActiveFilter(savedConfig), [savedConfig])
  const hasUnsavedChanges = useMemo(
    () => JSON.stringify(configs) !== JSON.stringify(savedConfigs),
    [configs, savedConfigs],
  )

  function updateCurrent(updater: (prev: HomepageTicketsFilterConfig) => HomepageTicketsFilterConfig) {
    setConfigs((prev) => ({
      ...prev,
      [activeScope]: updater(prev[activeScope]),
    }))
  }

  function toggleTicketType(type: 'client' | 'condominium') {
    updateCurrent((prev) => {
      const exists = prev.ticketTypes.includes(type)
      const nextTypes = exists ? prev.ticketTypes.filter((t) => t !== type) : [...prev.ticketTypes, type]
      return { ...prev, ticketTypes: nextTypes }
    })
  }

  function handleReset() {
    updateCurrent(() => ({ ...defaultConfig }))
  }

  async function handleSave() {
    setSaving(true)
    setFeedback(null)

    try {
      const result = await apiRequest<{
        success: boolean
        configs: HomepageTicketsFilterByProfile
        message: string
      }>('/api/home/tickets-filter-config', {
        method: 'PUT',
        body: JSON.stringify({ configs }),
      })
      setSavedConfigs(result.configs)
      setConfigs(result.configs)
      setFeedback({
        type: 'success',
        message: 'Filtros da homepage por perfil salvos com sucesso. A contagem de Chamados Ativos já reflete cada regra.',
      })
      if (onSaved) onSaved()
    } catch (err: unknown) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Erro ao salvar as configurações.',
      })
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="homepage-filter-settings-card" aria-labelledby="homepage-filter-heading">
      <div className="homepage-filter-header">
        <div className="homepage-filter-header-left">
          <div className="homepage-filter-icon">
            <SlidersHorizontal size={20} />
          </div>
          <div className="homepage-filter-title-wrap">
            <h2 id="homepage-filter-heading">Filtro de contagem de Chamados Ativos por Perfil</h2>
            <p>
              Personalize separadamente quais obras, tipos, assuntos e ano são contabilizados no indicador{' '}
              <strong>Chamados Ativos</strong> da tela inicial para cada perfil de acesso.
            </p>
          </div>
        </div>

        <div>
          {isCustomFilterActive ? (
            <span className="homepage-filter-status-badge homepage-filter-status-active">
              <CheckCircle2 size={13} /> Filtro personalizado ativo
            </span>
          ) : (
            <span className="homepage-filter-status-badge homepage-filter-status-default">
              <Info size={13} /> Padrão: todos os chamados ativos
            </span>
          )}
        </div>
      </div>

      {/* Seletor de perfil: Assistência Técnica | Pós-obra | Assistência + Pós-obra */}
      <div className="homepage-filter-profile-tabs" role="tablist" aria-label="Selecionar perfil de acesso">
        {PROFILE_SCOPE_META.map((item) => {
          const isSelected = activeScope === item.key
          const isCustomized = hasActiveFilter(configs[item.key])
          return (
            <button
              key={item.key}
              type="button"
              role="tab"
              aria-selected={isSelected}
              className={`homepage-filter-profile-tab ${isSelected ? 'is-active' : ''}`}
              onClick={() => {
                setActiveScope(item.key)
                setFeedback(null)
              }}
            >
              <span>{item.label}</span>
              {isCustomized && <i className="homepage-filter-tab-dot" title="Regra personalizada configurada" />}
            </button>
          )
        })}
      </div>

      <p className="homepage-filter-scope-desc">{activeMeta.description}</p>

      {loading ? (
        <div style={{ padding: '20px 0', color: '#64748b', fontSize: '13px' }}>
          Carregando opções de filtros da homepage...
        </div>
      ) : (
        <>
          <div className="homepage-filter-grid">
            {/* 1. Obras / Empreendimentos */}
            <div className="homepage-filter-field">
              <span className="homepage-filter-field-label">Obras (Empreendimentos)</span>
              <SearchableMultiSelect
                label="Obras consideradas"
                options={options.enterprises}
                value={config.enterprises}
                onChange={(values) => updateCurrent((prev) => ({ ...prev, enterprises: values }))}
                emptyLabel="Nenhuma obra encontrada."
              />
              <span className="homepage-filter-field-help">
                {config.enterprises.length === 0
                  ? 'Todas as obras estão incluídas.'
                  : `${config.enterprises.length} obra(s) selecionada(s).`}
              </span>
            </div>

            {/* 2. Tipo de chamado */}
            <div className="homepage-filter-field">
              <span className="homepage-filter-field-label">Tipo de chamado</span>
              <div className="homepage-filter-type-options">
                <button
                  type="button"
                  className={`homepage-filter-type-btn ${config.ticketTypes.includes('client') ? 'is-active' : ''}`}
                  onClick={() => toggleTicketType('client')}
                  aria-pressed={config.ticketTypes.includes('client')}
                >
                  <span className="homepage-filter-type-checkbox">
                    {config.ticketTypes.includes('client') && <Check size={12} />}
                  </span>
                  <span>Cliente</span>
                </button>
                <button
                  type="button"
                  className={`homepage-filter-type-btn ${config.ticketTypes.includes('condominium') ? 'is-active' : ''}`}
                  onClick={() => toggleTicketType('condominium')}
                  aria-pressed={config.ticketTypes.includes('condominium')}
                >
                  <span className="homepage-filter-type-checkbox">
                    {config.ticketTypes.includes('condominium') && <Check size={12} />}
                  </span>
                  <span>Condomínio</span>
                </button>
              </div>
              <span className="homepage-filter-field-help">
                {config.ticketTypes.length === 0 || config.ticketTypes.length === 2
                  ? 'Ambos (Cliente e Condomínio).'
                  : config.ticketTypes[0] === 'client'
                    ? 'Apenas chamados de Cliente.'
                    : 'Apenas chamados de Condomínio.'}
              </span>
            </div>

            {/* 3. Assuntos */}
            <div className="homepage-filter-field">
              <span className="homepage-filter-field-label">Assunto</span>
              <SearchableMultiSelect
                label="Assuntos considerados"
                options={options.subjects}
                value={config.subjects}
                onChange={(values) => updateCurrent((prev) => ({ ...prev, subjects: values }))}
                emptyLabel="Nenhum assunto encontrado."
              />
              <span className="homepage-filter-field-help">
                {config.subjects.length === 0
                  ? 'Todos os assuntos estão incluídos.'
                  : `${config.subjects.length} assunto(s) selecionado(s).`}
              </span>
            </div>

            {/* 4. A partir de qual ano */}
            <div className="homepage-filter-field">
              <label htmlFor={`homepage-filter-from-year-${activeScope}`} className="homepage-filter-field-label">
                A partir de qual ano
              </label>
              <select
                id={`homepage-filter-from-year-${activeScope}`}
                className="homepage-filter-select"
                value={config.fromYear ?? ''}
                onChange={(e) => {
                  const val = e.target.value ? Number(e.target.value) : null
                  updateCurrent((prev) => ({ ...prev, fromYear: val }))
                }}
              >
                <option value="">Todos os anos (sem corte)</option>
                {options.years.map((year) => (
                  <option key={year} value={year}>
                    A partir de {year}
                  </option>
                ))}
              </select>
              <span className="homepage-filter-field-help">
                {config.fromYear ? `Apenas chamados abertos em ${config.fromYear} ou depois.` : 'Sem restrição por ano.'}
              </span>
            </div>
          </div>

          {/* Resumo Dinâmico */}
          <div className="homepage-filter-preview-box">
            <div className="homepage-filter-preview-title">
              <Info size={14} /> Regra para <strong>{activeMeta.label}</strong>:
            </div>
            <div className="homepage-filter-preview-content">
              <span className="homepage-filter-preview-item">
                Obras: <strong>{config.enterprises.length ? config.enterprises.join(', ') : 'Todas'}</strong>
              </span>
              <span>·</span>
              <span className="homepage-filter-preview-item">
                Tipo:{' '}
                <strong>
                  {config.ticketTypes.length === 1
                    ? config.ticketTypes[0] === 'client'
                      ? 'Apenas Clientes'
                      : 'Apenas Condomínios'
                    : 'Clientes e Condomínios'}
                </strong>
              </span>
              <span>·</span>
              <span className="homepage-filter-preview-item">
                Assuntos: <strong>{config.subjects.length ? config.subjects.join(', ') : 'Todos'}</strong>
              </span>
              <span>·</span>
              <span className="homepage-filter-preview-item">
                Abertura:{' '}
                <strong>{config.fromYear ? `A partir de 01/01/${config.fromYear}` : 'Histórico completo'}</strong>
              </span>
            </div>
          </div>

          {/* Barra de Ações */}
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
              <button
                type="button"
                className="homepage-filter-reset-btn"
                onClick={handleReset}
                disabled={saving || !hasActiveFilter(config)}
                title="Redefinir regra deste perfil para considerar todos os chamados"
              >
                <RotateCcw size={14} /> Restaurar padrão deste perfil
              </button>

              <button
                type="button"
                className="homepage-filter-save-btn"
                onClick={handleSave}
                disabled={saving || !hasUnsavedChanges}
              >
                <Save size={15} />
                <span>{saving ? 'Salvando...' : 'Salvar configurações'}</span>
              </button>
            </div>
          </div>
        </>
      )}
    </section>
  )
}
