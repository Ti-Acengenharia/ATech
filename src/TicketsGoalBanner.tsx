import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  AlertTriangle,
  CalendarCheck2,
  CheckCircle2,
  Flame,
  Sparkles,
  Target,
  TrendingDown,
  Trophy,
  XCircle,
} from 'lucide-react'
import './TicketsGoalBanner.css'

export interface TicketsGoalStatus {
  enabled: boolean
  targetActiveTickets: number
  currentActiveTickets: number
  remainingToTarget: number
  isAchieved: boolean
  monthKey: string
  monthLabel: string
  lastBusinessDayIso: string
  isLastBusinessDay: boolean
  remainingBusinessDays: number
  filterSummary?: string | null
}

interface TicketsGoalBannerProps {
  goal: TicketsGoalStatus
  /** Modo prévia na tela de configurações (não grava sessionStorage e aceita confettiNonce manual) */
  previewMode?: boolean
  /** Incrementar para disparar manualmente a animação de confetes por 1s */
  confettiNonce?: number
  onOpenTickets?: () => void
}

const CONFETTI_DURATION_MS = 1000
const CONFETTI_COLORS = [
  '#10b981',
  '#3b82f6',
  '#f59e0b',
  '#ef4444',
  '#8b5cf6',
  '#06b6d4',
  '#ec4899',
  '#22c55e',
]

function ConfettiBurstOverlay({ burstId }: { burstId: number }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    if (burstId <= 0) return
    setVisible(true)

    let rafId = 0
    const startTime = performance.now()
    const timeoutId = window.setTimeout(() => {
      setVisible(false)
    }, CONFETTI_DURATION_MS + 40)

    const initAnimation = () => {
      const canvas = canvasRef.current
      if (!canvas) return
      const ctx = canvas.getContext('2d')
      if (!ctx) return

      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      const width = window.innerWidth
      const height = window.innerHeight
      canvas.width = Math.floor(width * dpr)
      canvas.height = Math.floor(height * dpr)
      canvas.style.width = `${width}px`
      canvas.style.height = `${height}px`
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)

      const particles = Array.from({ length: 110 }, (_, idx) => {
        const fromLeft = idx % 3 === 0
        const fromRight = idx % 3 === 1
        const startX = fromLeft
          ? width * (0.05 + Math.random() * 0.25)
          : fromRight
            ? width * (0.7 + Math.random() * 0.25)
            : width * (0.2 + Math.random() * 0.6)
        const startY = fromLeft || fromRight
          ? height * (0.12 + Math.random() * 0.28)
          : -10 + Math.random() * (height * 0.18)
        return {
          x: startX,
          y: startY,
          vx: (Math.random() - 0.5) * 16 + (fromLeft ? 5 : fromRight ? -5 : 0),
          vy: 6 + Math.random() * 14,
          size: 6 + Math.random() * 6,
          rotation: Math.random() * Math.PI * 2,
          vRot: (Math.random() - 0.5) * 0.35,
          color: CONFETTI_COLORS[idx % CONFETTI_COLORS.length],
          isCircle: idx % 5 === 0,
        }
      })

      const render = (now: number) => {
        const elapsed = now - startTime
        if (elapsed >= CONFETTI_DURATION_MS) {
          ctx.clearRect(0, 0, width, height)
          setVisible(false)
          return
        }

        const fadeRatio = elapsed > CONFETTI_DURATION_MS - 200
          ? Math.max(0, (CONFETTI_DURATION_MS - elapsed) / 200)
          : 1

        ctx.clearRect(0, 0, width, height)
        ctx.globalAlpha = fadeRatio

        for (const p of particles) {
          p.x += p.vx
          p.y += p.vy
          p.vy += 0.45
          p.vx *= 0.985
          p.rotation += p.vRot

          ctx.save()
          ctx.translate(p.x, p.y)
          ctx.rotate(p.rotation)
          ctx.fillStyle = p.color
          if (p.isCircle) {
            ctx.beginPath()
            ctx.arc(0, 0, p.size * 0.42, 0, Math.PI * 2)
            ctx.fill()
          } else {
            ctx.fillRect(-p.size / 2, -p.size * 0.3, p.size, p.size * 0.6)
          }
          ctx.restore()
        }

        rafId = window.requestAnimationFrame(render)
      }

      rafId = window.requestAnimationFrame(render)
    }

    const frameStart = window.requestAnimationFrame(initAnimation)

    return () => {
      window.cancelAnimationFrame(frameStart)
      window.cancelAnimationFrame(rafId)
      window.clearTimeout(timeoutId)
    }
  }, [burstId])

  if (!visible || typeof document === 'undefined') return null

  return createPortal(
    <canvas
      ref={canvasRef}
      className="tickets-goal-confetti-canvas"
      aria-hidden="true"
    />,
    document.body,
  )
}

function formatDateBr(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso)
  return match ? `${match[3]}/${match[2]}/${match[1]}` : iso
}

type GoalVisualState = 'celebration' | 'missed' | 'great' | 'close' | 'warn' | 'alert'

function evaluateGoalVisual(goal: TicketsGoalStatus): {
  state: GoalVisualState
  badgeText: string
  headline: string
  subtext: string
  progressPct: number
} {
  const target = Math.max(0, goal.targetActiveTickets)
  const current = Math.max(0, goal.currentActiveTickets)
  const diff = current - target
  const isAchieved = current <= target

  if (goal.isLastBusinessDay) {
    if (isAchieved) {
      const marginBelow = Math.abs(diff)
      return {
        state: 'celebration',
        badgeText: 'Meta do mês atingida!',
        headline: `Parabéns! Encerramos ${goal.monthLabel} dentro da meta`,
        subtext:
          marginBelow > 0
            ? `Fechamos o último dia útil com ${current} ${current === 1 ? 'chamado ativo' : 'chamados ativos'} (${marginBelow} abaixo da meta de ${target}).`
            : `Fechamos o último dia útil exatamente na meta de ${target} chamados ativos!`,
        progressPct: 100,
      }
    }
    return {
      state: 'missed',
      badgeText: 'Meta não atingida',
      headline: `Não conseguimos atingir a meta de ${goal.monthLabel}`,
      subtext: `Encerramos o último dia útil com ${current} ${current === 1 ? 'chamado ativo' : 'chamados ativos'} — ${diff === 1 ? 'faltou 1' : `faltaram ${diff}`} para a meta de ${target}.`,
      progressPct: Math.max(8, Math.min(92, Math.round((target / Math.max(current, 1)) * 100))),
    }
  }

  if (isAchieved) {
    const marginBelow = Math.abs(diff)
    return {
      state: 'great',
      badgeText: 'Dentro da meta',
      headline: marginBelow > 0
        ? `Excelente ritmo! Estamos ${marginBelow} ${marginBelow === 1 ? 'chamado' : 'chamados'} abaixo da meta`
        : `Na marca! Estamos exatamente na meta de ${target} chamados`,
      subtext: `Mantenha o saldo em até ${target} chamados ativos até o último dia útil (${formatDateBr(goal.lastBusinessDayIso)}).`,
      progressPct: 100,
    }
  }

  // Cálculo da barra de progresso quanto mais próximo do target (100% = atingiu a meta)
  const referenceCeiling = Math.max(target + 120, Math.round(target * 1.55))
  const span = Math.max(1, referenceCeiling - target)
  const rawPct = Math.round(((referenceCeiling - current) / span) * 100)
  const progressPct = Math.max(6, Math.min(96, rawPct))

  const closeThreshold = Math.max(20, Math.round(target * 0.12))
  const warnThreshold = Math.max(55, Math.round(target * 0.28))

  if (diff <= closeThreshold) {
    return {
      state: 'close',
      badgeText: 'Quase lá!',
      headline: `Falta pouco! Apenas ${diff} chamado${diff === 1 ? '' : 's'} para atingir a meta`,
      subtext: `Estamos com ${current} chamados ativos. Meta: finalizar ${goal.monthLabel} com até ${target}.`,
      progressPct,
    }
  }

  if (diff <= warnThreshold) {
    return {
      state: 'warn',
      badgeText: 'Em progresso',
      headline: `Faltam ${diff} chamados para atingir a meta de ${target}`,
      subtext: `Saldo atual de ${current} chamados ativos. ${
        goal.remainingBusinessDays === 1
          ? 'Falta 1 dia útil'
          : `Faltam ${goal.remainingBusinessDays} dias úteis`
      } até o fechamento.`,
      progressPct,
    }
  }

  return {
    state: 'alert',
    badgeText: 'Atenção redobrada',
    headline: `Faltam ${diff} chamados para atingir a meta de ${target}`,
    subtext: `Saldo atual em ${current} chamados ativos — precisamos acelerar as finalizações antes de ${formatDateBr(goal.lastBusinessDayIso)}.`,
    progressPct,
  }
}

export default function TicketsGoalBanner({
  goal,
  previewMode = false,
  confettiNonce = 0,
  onOpenTickets,
}: TicketsGoalBannerProps) {
  const [burstId, setBurstId] = useState(0)
  const autoTriggeredRef = useRef<string | null>(null)
  const visual = evaluateGoalVisual(goal)

  // Disparo automático na Home real no último dia útil quando a meta foi atingida
  useEffect(() => {
    if (previewMode) return
    if (!goal.isLastBusinessDay || !goal.isAchieved) return

    const storageKey = `atech.goal-confetti-seen-${goal.monthKey}`
    if (autoTriggeredRef.current === storageKey) return

    try {
      if (sessionStorage.getItem(storageKey) === '1') {
        autoTriggeredRef.current = storageKey
        return
      }
      sessionStorage.setItem(storageKey, '1')
    } catch {
      // ignore storage restrictions
    }

    autoTriggeredRef.current = storageKey
    setBurstId((n) => n + 1)
  }, [previewMode, goal.isLastBusinessDay, goal.isAchieved, goal.monthKey])

  // Disparo manual no modo prévia
  useEffect(() => {
    if (!previewMode || confettiNonce <= 0) return
    setBurstId((n) => n + 1)
  }, [previewMode, confettiNonce])

  const StateIcon =
    visual.state === 'celebration'
      ? Trophy
      : visual.state === 'missed'
        ? XCircle
        : visual.state === 'great'
          ? CheckCircle2
          : visual.state === 'close'
            ? Sparkles
            : visual.state === 'warn'
              ? Flame
              : AlertTriangle

  const diff = goal.currentActiveTickets - goal.targetActiveTickets

  return (
    <>
      <ConfettiBurstOverlay burstId={burstId} />
      <section
        className={`tickets-goal-banner is-${visual.state} ${onOpenTickets ? 'is-clickable' : ''}`}
        aria-label="Medidor de meta mensal de chamados ativos"
        onClick={onOpenTickets}
      >
        <div className="tickets-goal-top">
          <div className="tickets-goal-lead">
            <div className="tickets-goal-icon-box">
              <StateIcon size={21} />
            </div>
            <div className="tickets-goal-copy">
              <div className="tickets-goal-eyebrow-row">
                <span className="tickets-goal-eyebrow">
                  <Target size={12} /> META DE CHAMADOS · {goal.monthLabel.toUpperCase()}
                </span>
                <span className="tickets-goal-status-pill">
                  <i className="tickets-goal-pulse-dot" />
                  {visual.badgeText}
                </span>
                {goal.isLastBusinessDay && (
                  <span className="tickets-goal-closing-pill">
                    <CalendarCheck2 size={11} /> Último dia útil do mês
                  </span>
                )}
              </div>
              <h3>{visual.headline}</h3>
              <p>{visual.subtext}</p>
            </div>
          </div>

          <div className="tickets-goal-numbers">
            <div className="tickets-goal-metric">
              <span>ATIVOS AGORA</span>
              <strong>{goal.currentActiveTickets}</strong>
            </div>
            <div className="tickets-goal-metric is-target">
              <span>META DO MÊS</span>
              <strong>≤ {goal.targetActiveTickets}</strong>
            </div>
            <div className={`tickets-goal-metric ${diff <= 0 ? 'is-positive' : 'is-remaining'}`}>
              <span>{diff <= 0 ? 'FOLGA' : 'FALTAM'}</span>
              <strong>
                {diff <= 0 ? (
                  <>{Math.abs(diff)}</>
                ) : (
                  <><TrendingDown size={15} /> {diff}</>
                )}
              </strong>
            </div>
          </div>
        </div>

        <div className="tickets-goal-meter-wrap">
          <div
            className="tickets-goal-meter-track"
            role="progressbar"
            aria-valuenow={visual.progressPct}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label={`Progresso em direção à meta de ${goal.targetActiveTickets} chamados ativos`}
          >
            <div
              className="tickets-goal-meter-fill"
              style={{ width: `${visual.progressPct}%` }}
            />
          </div>
          <div className="tickets-goal-meter-meta">
            <span>
              Fechamento no último dia útil: <strong>{formatDateBr(goal.lastBusinessDayIso)}</strong>
              {!goal.isLastBusinessDay && goal.remainingBusinessDays > 0
                ? ` (${goal.remainingBusinessDays} ${goal.remainingBusinessDays === 1 ? 'dia útil restante' : 'dias úteis restantes'})`
                : ''}
            </span>
            <span>
              {goal.filterSummary ? `Escopo: ${goal.filterSummary}` : `Progresso visual: ${visual.progressPct}%`}
            </span>
          </div>
        </div>
      </section>
    </>
  )
}
