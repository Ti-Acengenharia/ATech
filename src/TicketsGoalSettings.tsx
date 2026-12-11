import { useEffect, useMemo, useState } from 'react'
import {
  AlertCircle,
  CalendarCheck2,
  Check,
  CheckCircle2,
  Eye,
  PartyPopper,
  RotateCcw,
  Save,
  Sparkles,
  Target,
} from 'lucide-react'
import { apiRequest } from './api/client'
import TicketsGoalBanner, { type TicketsGoalStatus } from './TicketsGoalBanner'
import './TicketsGoalSettings.css'

type ProfileScope = 'assistencia_tecnica' | 'both' | 'pos_obra'

interface ProfileTicketsGoalConfig {
  enabled: boolean
  targetActiveTickets: number
}

interface HomepageTicketsGoalConfig {
  profiles: Record<ProfileScope, ProfileTicketsGoalConfig>
}

interface MonthStatus {
  monthKey: string
  monthLabel: string
  todayIso: string
  lastBusinessDayIso: string
  isLastBusinessDay: boolean
  remainingBusinessDays: number
}

type PreviewScenario = 'during_month' | 'last_day_achieved' | 'last_day_missed'

const DEFAULT_CONFIG: HomepageTicketsGoalConfig = {
  profiles: {
    assistencia_tecnica: { enabled: true, targetActiveTickets: 225 },
    both: { enabled: true, targetActiveTickets: 225 },
    pos_obra: { enabled: false, targetActiveTickets: 225 },
  },
}

const PROFILE_OPTIONS: Array<{ key: ProfileScope; label: string; shortLabel: string; description: string }> = [
  {
    key: 'assistencia_tecnica',
    label: 'Assistência Técnica',
    shortLabel: 'Assistência Técnica',
    description: 'Colaboradores com perfil somente Assistência Técnica.',
  },
  {
    key: 'both',
    label: 'Ambos (Assistência + Pós-obra)',
    shortLabel: 'Ambos',
    description: 'Colaboradores que possuem os dois perfis marcados.',
  },
  {
    key: 'pos_obra',
    label: 'Pós-obra',
    shortLabel: 'Pós-obra',
    description: 'Colaboradores com perfil somente Pós-obra.',
  },
]

function formatDateBr(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso)
  return match ? `${match[3]}/${match[2]}/${match[1]}` : iso
}

export default function TicketsGoalSettings() {
  const [config, setConfig] = useState<HomepageTicketsGoalConfig>(DEFAULT_CONFIG)
  const [savedConfig, setSavedConfig] = useState<HomepageTicketsGoalConfig>(DEFAULT_CONFIG)
  const [monthStatus, setMonthStatus] = useState<MonthStatus | null>(null)
  const [realActiveByProfile, setRealActiveByProfile] = useState<Record<ProfileScope, number>>({
    assistencia_tecnica: 248,
    both: 248,
    pos_obra: 120,
  })
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [feedback, setFeedback] = useState<{ kind: 'success' | 'error'; text: string } | null>(null)

  // Controles do simulador/prévia
  const [previewProfile, setPreviewProfile] = useState<ProfileScope>('assistencia_tecnica')
  const [previewScenario, setPreviewScenario] = useState<PreviewScenario>('during_month')
  const [simulatedActive, setSimulatedActive] = useState<number>(248)
  const [confettiNonce, setConfettiNonce] = useState<number>(0)

  useEffect(() => {
    let cancelled = false
    apiRequest<{
      config: HomepageTicketsGoalConfig
      monthStatus: MonthStatus
      currentActiveTicketsByProfile: Record<ProfileScope, number>
    }>('/api/home/tickets-goal-config')
      .then((res) => {
        if (cancelled) return
        setConfig(res.config)
        setSavedConfig(res.config)
        setMonthStatus(res.monthStatus)
        setRealActiveByProfile(res.currentActiveTicketsByProfile)
        setSimulatedActive(res.currentActiveTicketsByProfile.assistencia_tecnica)
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setFeedback({
          kind: 'error',
          text: err instanceof Error ? err.message : 'Não foi possível carregar a configuração da meta.',
        })
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [])

  const isDirty = useMemo(
    () => JSON.stringify(config) !== JSON.stringify(savedConfig),
    [config, savedConfig],
  )

  const handleSave = async () => {
    setSaving(true)
    setFeedback(null)
    try {
      const res = await apiRequest<{ success: boolean; config: HomepageTicketsGoalConfig }>(
        '/api/home/tickets-goal-config',
        {
          method: 'PUT',
          body: JSON.stringify(config),
        },
      )
      setConfig(res.config)
      setSavedConfig(res.config)
      setFeedback({
        kind: 'success',
        text: 'Metas mensais por perfil salvas com sucesso! Os colaboradores nos perfis ativos já verão o indicador na tela inicial.',
      })
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Falha ao salvar a meta mensal de chamados.',
      })
    } finally {
      setSaving(false)
    }
  }

  const updateProfileField = (
    scope: ProfileScope,
    patch: Partial<ProfileTicketsGoalConfig>,
  ) => {
    setConfig((prev) => ({
      profiles: {
        ...prev.profiles,
        [scope]: {
          ...prev.profiles[scope],
          ...patch,
        },
      },
    }))
  }

  const activePreviewTarget = Math.max(0, config.profiles[previewProfile].targetActiveTickets)
  const activePreviewRealCount = realActiveByProfile[previewProfile]
  const activePreviewProfileMeta = PROFILE_OPTIONS.find((p) => p.key === previewProfile) ?? PROFILE_OPTIONS[0]

  const handleSelectPreviewProfile = (scope: ProfileScope) => {
    setPreviewProfile(scope)
    setPreviewScenario('during_month')
    setSimulatedActive(realActiveByProfile[scope])
  }

  const handleSelectScenario = (scenario: PreviewScenario) => {
    setPreviewScenario(scenario)
    const target = activePreviewTarget
    if (scenario === 'last_day_achieved') {
      if (simulatedActive > target) {
        setSimulatedActive(Math.max(0, target - 8))
      }
      setConfettiNonce((n) => n + 1)
    } else if (scenario === 'last_day_missed') {
      if (simulatedActive <= target) {
        setSimulatedActive(target + 24)
      }
    }
  }

  const previewGoal = useMemo<TicketsGoalStatus>(() => {
    const target = activePreviewTarget
    const current = Math.max(0, simulatedActive)
    const isLastBusinessDay = previewScenario !== 'during_month'
    const fallbackMonth = monthStatus ?? {
      monthKey: new Date().toISOString().slice(0, 7),
      monthLabel: 'Mês atual',
      todayIso: new Date().toISOString().slice(0, 10),
      lastBusinessDayIso: new Date().toISOString().slice(0, 10),
      isLastBusinessDay: false,
      remainingBusinessDays: 8,
    }
    return {
      enabled: true,
      targetActiveTickets: target,
      currentActiveTickets: current,
      remainingToTarget: Math.max(0, current - target),
      isAchieved: current <= target,
      monthKey: fallbackMonth.monthKey,
      monthLabel: fallbackMonth.monthLabel,
      lastBusinessDayIso: fallbackMonth.lastBusinessDayIso,
      isLastBusinessDay,
      remainingBusinessDays: isLastBusinessDay ? 0 : Math.max(1, fallbackMonth.remainingBusinessDays),
      filterSummary: `Prévia · ${activePreviewProfileMeta.label}`,
    }
  }, [activePreviewTarget, simulatedActive, previewScenario, monthStatus, activePreviewProfileMeta.label])

  const sliderMax = Math.max(300, activePreviewTarget + 180, activePreviewRealCount + 40)
  const target = activePreviewTarget
  const presets = [
    { label: `Dentro (${Math.max(0, target - 12)})`, value: Math.max(0, target - 12), scenario: 'during_month' as const },
    { label: `Quase lá (${target + 12})`, value: target + 12, scenario: 'during_month' as const },
    { label: `Em progresso (${target + 40})`, value: target + 40, scenario: 'during_month' as const },
    { label: `Alerta (${target + 90})`, value: target + 90, scenario: 'during_month' as const },
    { label: `Real ${activePreviewProfileMeta.shortLabel} (${activePreviewRealCount})`, value: activePreviewRealCount, scenario: 'during_month' as const },
  ]

  if (loading) {
    return (
      <section className="tickets-goal-settings-card" aria-label="Meta mensal de chamados ativos">
        <div className="table-message">Carregando configuração da meta mensal...</div>
      </section>
    )
  }

  return (
    <section className="tickets-goal-settings-card" aria-label="Meta mensal de chamados ativos">
      <div className="tickets-goal-settings-header">
        <div className="tickets-goal-settings-title">
          <div className="tickets-goal-settings-icon">
            <Target size={19} />
          </div>
          <div>
            <h3>Meta Mensal de Chamados Ativos por Perfil</h3>
            <p>
              Defina individualmente a meta de chamados ativos e ative ou desative o medidor na tela inicial
              para cada perfil (Assistência Técnica, Ambos e Pós-obra), com fechamento automático no último dia útil do mês.
            </p>
          </div>
        </div>
        {monthStatus && (
          <div className="tickets-goal-calendar-pill" title="Calculado automaticamente com base em Configurações → Expediente">
            <CalendarCheck2 size={14} />
            <span>
              Último dia útil de {monthStatus.monthLabel}: <strong>{formatDateBr(monthStatus.lastBusinessDayIso)}</strong>
            </span>
          </div>
        )}
      </div>

      {feedback && (
        <div className={`tickets-goal-settings-notice is-${feedback.kind}`} role="status">
          {feedback.kind === 'success' ? <CheckCircle2 size={15} /> : <AlertCircle size={15} />}
          <span>{feedback.text}</span>
          <button type="button" onClick={() => setFeedback(null)} aria-label="Fechar aviso">×</button>
        </div>
      )}

      <div className="tickets-goal-profiles-cards-grid">
        {PROFILE_OPTIONS.map((opt) => {
          const profileCfg = config.profiles[opt.key]
          const realCount = realActiveByProfile[opt.key]
          return (
            <article
              key={opt.key}
              className={`tickets-goal-profile-card ${profileCfg.enabled ? 'is-enabled' : 'is-disabled'}`}
            >
              <div className="tickets-goal-profile-card-head">
                <label className="tickets-goal-profile-toggle">
                  <input
                    type="checkbox"
                    checked={profileCfg.enabled}
                    onChange={(e) => updateProfileField(opt.key, { enabled: e.target.checked })}
                  />
                  <span className="tickets-goal-profile-name">{opt.label}</span>
                </label>
                <span className={`tickets-goal-state-tag ${profileCfg.enabled ? 'is-on' : 'is-off'}`}>
                  {profileCfg.enabled ? 'Ativo' : 'Desativado'}
                </span>
              </div>

              <p className="tickets-goal-profile-desc">{opt.description}</p>

              <div className="tickets-goal-profile-target-block">
                <label htmlFor={`tickets-goal-input-${opt.key}`}>Meta de fechamento do mês</label>
                <div className="tickets-goal-target-input-row">
                  <span className="tickets-goal-lte-badge">≤</span>
                  <input
                    id={`tickets-goal-input-${opt.key}`}
                    type="number"
                    min={0}
                    max={100000}
                    value={profileCfg.targetActiveTickets}
                    onChange={(e) => {
                      const n = Number(e.target.value)
                      updateProfileField(opt.key, {
                        targetActiveTickets: Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0,
                      })
                    }}
                  />
                  <span className="tickets-goal-unit-label">ativos</span>
                </div>
              </div>

              <div className="tickets-goal-profile-real-row">
                <span>Saldo real atual:</span>
                <strong>{realCount} chamados ativos</strong>
              </div>
            </article>
          )
        })}
      </div>

      <div className="tickets-goal-settings-actions">
        <button
          type="button"
          className="secondary-button"
          disabled={!isDirty || saving}
          onClick={() => {
            setConfig(savedConfig)
            setFeedback(null)
          }}
        >
          <RotateCcw size={14} /> Descartar alterações
        </button>
        <button
          type="button"
          className="primary-button"
          disabled={!isDirty || saving}
          onClick={() => void handleSave()}
        >
          {saving ? <Check size={14} /> : <Save size={14} />}
          <span>{saving ? 'Salvando...' : 'Salvar metas por perfil'}</span>
        </button>
      </div>

      {/* PRÉVIA INTERATIVA & TESTE DE ANIMAÇÕES */}
      <div className="tickets-goal-preview-panel">
        <div className="tickets-goal-preview-header">
          <div className="tickets-goal-preview-title">
            <Eye size={16} />
            <div>
              <strong>Prévia interativa do medidor e animações</strong>
              <small>Escolha um perfil, simule a quantidade de chamados e teste o cenário de último dia útil com confetes.</small>
            </div>
          </div>

          <button
            type="button"
            className="primary-button tickets-goal-confetti-test-btn"
            onClick={() => setConfettiNonce((n) => n + 1)}
          >
            <PartyPopper size={14} />
            <span>Testar confetes (1s)</span>
          </button>
        </div>

        <div className="tickets-goal-preview-controls">
          <div className="tickets-goal-preview-row-split">
            <div className="tickets-goal-scenario-tabs" role="group" aria-label="Perfil da prévia">
              {PROFILE_OPTIONS.map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  className={previewProfile === opt.key ? 'is-active' : ''}
                  onClick={() => handleSelectPreviewProfile(opt.key)}
                >
                  {opt.shortLabel} (≤ {config.profiles[opt.key].targetActiveTickets})
                </button>
              ))}
            </div>

            <div className="tickets-goal-scenario-tabs" role="group" aria-label="Cenário da prévia">
              <button
                type="button"
                className={previewScenario === 'during_month' ? 'is-active' : ''}
                onClick={() => handleSelectScenario('during_month')}
              >
                Durante o mês
              </button>
              <button
                type="button"
                className={previewScenario === 'last_day_achieved' ? 'is-active' : ''}
                onClick={() => handleSelectScenario('last_day_achieved')}
              >
                <Sparkles size={13} /> Último dia útil · Atingida
              </button>
              <button
                type="button"
                className={previewScenario === 'last_day_missed' ? 'is-active' : ''}
                onClick={() => handleSelectScenario('last_day_missed')}
              >
                Último dia útil · Não atingida
              </button>
            </div>
          </div>

          <div className="tickets-goal-slider-row">
            <label htmlFor="tickets-goal-sim-range">
              Chamados ativos simulados ({activePreviewProfileMeta.label}): <strong>{simulatedActive}</strong> · Meta: <strong>≤ {activePreviewTarget}</strong>
            </label>
            <input
              id="tickets-goal-sim-range"
              type="range"
              min={0}
              max={sliderMax}
              value={Math.min(sliderMax, simulatedActive)}
              onChange={(e) => {
                const nextVal = Number(e.target.value)
                setSimulatedActive(nextVal)
                if (previewScenario === 'last_day_achieved' && nextVal > target) {
                  setPreviewScenario('last_day_missed')
                } else if (previewScenario === 'last_day_missed' && nextVal <= target) {
                  setPreviewScenario('last_day_achieved')
                  setConfettiNonce((n) => n + 1)
                }
              }}
            />
            <div className="tickets-goal-presets">
              {presets.map((p) => (
                <button
                  key={p.label}
                  type="button"
                  className={simulatedActive === p.value && previewScenario === p.scenario ? 'is-active' : ''}
                  onClick={() => {
                    setPreviewScenario(p.scenario)
                    setSimulatedActive(p.value)
                  }}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="tickets-goal-preview-stage">
          <TicketsGoalBanner
            goal={previewGoal}
            previewMode
            confettiNonce={confettiNonce}
          />
        </div>
      </div>
    </section>
  )
}
