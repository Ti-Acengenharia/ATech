import { useEffect, useState } from 'react'
import {
  CalendarClock,
  Check,
  CheckCircle2,
  CircleAlert,
  Clock3,
  Eraser,
  Info,
  Loader2,
  MessageSquareShare,
  Power,
  Save,
  Send,
  X,
  XCircle,
} from 'lucide-react'
import { apiRequest } from './api/client'
import { useLiveSync } from './api/liveSync'
import './CvcrmProgrammingSyncSettings.css'

interface CvcrmProgrammingSyncSettingsData {
  enabled: boolean
  dispatchTime: string
  syncFromDate: string | null
  lastRunAt: string | null
  lastRunDate: string | null
  lastRunTrigger: 'auto' | 'manual' | null
  lastRunSuccess: boolean | null
  lastRunTicketsCount: number
  lastRunItemsCount: number
  lastRunMessage: string | null
  cvcrmConfigured: boolean
  pendingTicketsCount: number
  pendingItemsCount: number
  ignoredBeforeCutoffCount: number
}

function getTodayIsoLocal(): string {
  const now = new Date()
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function formatDateBrFromIso(iso: string | null): string {
  if (!iso) return ''
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso)
  return match ? `${match[3]}/${match[2]}/${match[1]}` : iso
}

export default function CvcrmProgrammingSyncSettings() {
  const [data, setData] = useState<CvcrmProgrammingSyncSettingsData | null>(null)
  const [dispatchTimeInput, setDispatchTimeInput] = useState('17:40')
  const [syncFromDateInput, setSyncFromDateInput] = useState('')
  const [loading, setLoading] = useState(true)
  const [updatingEnabled, setUpdatingEnabled] = useState(false)
  const [savingTime, setSavingTime] = useState(false)
  const [savingDate, setSavingDate] = useState(false)
  const [clearingQueue, setClearingQueue] = useState(false)
  const [confirmingClearQueue, setConfirmingClearQueue] = useState(false)
  const [confirmingEnableWithPending, setConfirmingEnableWithPending] = useState(false)
  const [runningManual, setRunningManual] = useState(false)
  const [notice, setNotice] = useState<{ kind: 'success' | 'error' | 'info'; text: string } | null>(null)

  const loadSettings = async () => {
    try {
      const res = await apiRequest<CvcrmProgrammingSyncSettingsData>('/api/settings/cvcrm-programming-sync')
      setData(res)
      setDispatchTimeInput(res.dispatchTime || '17:40')
      setSyncFromDateInput(res.syncFromDate || '')
    } catch {
      // ignore initial error
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void loadSettings()
  }, [])

  useLiveSync(['settings', 'programming'], () => {
    void loadSettings()
  })

  const handleToggleEnabled = async (nextEnabled: boolean, options?: { clearBeforeEnabling?: boolean; setCutoffToday?: boolean }) => {
    if (nextEnabled && data && data.pendingTicketsCount > 0 && !options) {
      setConfirmingEnableWithPending(true)
      return
    }

    setUpdatingEnabled(true)
    setConfirmingEnableWithPending(false)
    setNotice(null)
    try {
      if (options?.clearBeforeEnabling) {
        await apiRequest('/api/settings/cvcrm-programming-sync/clear-pending', {
          method: 'POST',
          body: JSON.stringify({}),
        })
      }

      const payload: { enabled: boolean; syncFromDate?: string } = { enabled: nextEnabled }
      if (options?.setCutoffToday) {
        payload.syncFromDate = getTodayIsoLocal()
      }

      const updated = await apiRequest<CvcrmProgrammingSyncSettingsData & { success: boolean }>(
        '/api/settings/cvcrm-programming-sync',
        {
          method: 'PUT',
          body: JSON.stringify(payload),
        },
      )
      setData(updated)
      setSyncFromDateInput(updated.syncFromDate || '')
      setNotice({
        kind: 'success',
        text: nextEnabled
          ? options?.clearBeforeEnabling
            ? `Fila anterior ignorada e sincronização automática ATIVADA a partir de hoje (${formatDateBrFromIso(updated.syncFromDate)}), com disparo diário às ${updated.dispatchTime}!`
            : `Sincronização automática de comentários com o CVCRM ATIVADA (programada para ${updated.dispatchTime})!`
          : 'Sincronização automática de comentários com o CVCRM PAUSADA / DESATIVADA.',
      })
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Falha ao alterar o status da sincronização CVCRM.',
      })
    } finally {
      setUpdatingEnabled(false)
    }
  }

  const handleSaveSyncFromDate = async (nextDate: string | null) => {
    if (nextDate && !/^\d{4}-\d{2}-\d{2}$/.test(nextDate)) {
      setNotice({ kind: 'error', text: 'Informe uma data válida.' })
      return
    }
    setSavingDate(true)
    setNotice(null)
    try {
      const updated = await apiRequest<CvcrmProgrammingSyncSettingsData & { success: boolean }>(
        '/api/settings/cvcrm-programming-sync',
        {
          method: 'PUT',
          body: JSON.stringify({ syncFromDate: nextDate }),
        },
      )
      setData(updated)
      setSyncFromDateInput(updated.syncFromDate || '')
      setNotice({
        kind: 'success',
        text: updated.syncFromDate
          ? `Data de corte salva: apenas programações a partir de ${formatDateBrFromIso(updated.syncFromDate)} entrarão na fila do CVCRM.`
          : 'Data de corte removida: todas as programações pendentes voltaram a ser consideradas.',
      })
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Falha ao salvar a data de corte.',
      })
    } finally {
      setSavingDate(false)
    }
  }

  const handleClearPendingQueue = async () => {
    setClearingQueue(true)
    setConfirmingClearQueue(false)
    setNotice(null)
    try {
      const res = await apiRequest<{
        success: boolean
        clearedTicketsCount: number
        clearedItemsCount: number
        settings: CvcrmProgrammingSyncSettingsData
      }>('/api/settings/cvcrm-programming-sync/clear-pending', {
        method: 'POST',
        body: JSON.stringify({}),
      })
      setData(res.settings)
      setNotice({
        kind: 'success',
        text:
          res.clearedItemsCount > 0
            ? `Fila zerada com sucesso: ${res.clearedItemsCount} ${res.clearedItemsCount === 1 ? 'programação' : 'programações'} de ${res.clearedTicketsCount} ${res.clearedTicketsCount === 1 ? 'chamado' : 'chamados'} ${res.clearedItemsCount === 1 ? 'foi marcada como ignorada' : 'foram marcadas como ignoradas'} (nenhum comentário foi enviado ao CVCRM).`
            : 'A fila já estava vazia.',
      })
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Falha ao zerar a fila de pendências.',
      })
    } finally {
      setClearingQueue(false)
    }
  }

  const handleSaveDispatchTime = async () => {
    if (!/^([01]\d|2[0-3]):([0-5]\d)$/.test(dispatchTimeInput)) {
      setNotice({
        kind: 'error',
        text: 'Informe um horário válido no formato HH:MM (ex: 17:40).',
      })
      return
    }
    setSavingTime(true)
    setNotice(null)
    try {
      const updated = await apiRequest<CvcrmProgrammingSyncSettingsData & { success: boolean }>(
        '/api/settings/cvcrm-programming-sync',
        {
          method: 'PUT',
          body: JSON.stringify({ dispatchTime: dispatchTimeInput }),
        },
      )
      setData(updated)
      setDispatchTimeInput(updated.dispatchTime)
      setNotice({
        kind: 'success',
        text: `Horário da integração diária com o CVCRM atualizado para ${updated.dispatchTime}!`,
      })
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Falha ao salvar o novo horário de integração.',
      })
    } finally {
      setSavingTime(false)
    }
  }

  const handleRunManualSync = async () => {
    setRunningManual(true)
    setNotice(null)
    try {
      const res = await apiRequest<{
        ran: boolean
        ticketsSynced: number
        itemsSynced: number
        ticketsFailed: number
        message: string
      }>('/api/settings/cvcrm-programming-sync/run-now', {
        method: 'POST',
      })
      await loadSettings()
      setNotice({
        kind: res.ticketsFailed > 0 ? 'error' : 'success',
        text: res.message,
      })
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Falha ao executar a sincronização de comentários com o CVCRM.',
      })
    } finally {
      setRunningManual(false)
    }
  }

  if (loading || !data) return null

  const timeChanged = dispatchTimeInput !== data.dispatchTime
  const dateChanged = (syncFromDateInput || '') !== (data.syncFromDate || '')

  return (
    <section className="cvcrm-prog-sync-settings-card" aria-label="Integração de Comentários da Programação com CVCRM">
      <div className="cvcrm-prog-sync-header">
        <div className="cvcrm-prog-sync-title-row">
          <div className="cvcrm-prog-sync-icon">
            <MessageSquareShare size={19} />
          </div>
          <div>
            <div className="cvcrm-prog-sync-title-badges">
              <h3>Comentários Internos da Programação no CVCRM</h3>
              <span className={`cvcrm-prog-sync-badge ${data.cvcrmConfigured ? 'is-ready' : 'is-pending'}`}>
                {data.cvcrmConfigured ? (
                  <>
                    <CheckCircle2 size={12} /> API CVCRM Conectada
                  </>
                ) : (
                  <>
                    <XCircle size={12} /> Credenciais CVCRM Pendentes (.env)
                  </>
                )}
              </span>
              <span className={`cvcrm-prog-sync-badge ${data.enabled ? 'is-auto-on' : 'is-auto-off'}`}>
                {data.enabled ? `Disparo Diário Ativo (${data.dispatchTime})` : 'Disparo Automático Pausado'}
              </span>
            </div>
            <p>
              Consolida todas as novas programações, ajustes de horário/equipe e cancelamentos do dia e
              insere um comentário interno (invisível ao cliente) em cada chamado correspondente no CVCRM.
            </p>
          </div>
        </div>

        <div className="cvcrm-prog-sync-actions">
          <button
            type="button"
            className="secondary-button"
            disabled={!data.cvcrmConfigured || runningManual}
            onClick={() => void handleRunManualSync()}
            title="Enviar imediatamente todos os comentários pendentes de programação para o CVCRM"
          >
            {runningManual ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
            {runningManual
              ? 'Sincronizando...'
              : data.pendingTicketsCount > 0
                ? `Sincronizar agora (${data.pendingTicketsCount} chamado${data.pendingTicketsCount === 1 ? '' : 's'})`
                : 'Sincronizar agora'}
          </button>
        </div>
      </div>

      {notice && (
        <div className={`cvcrm-prog-sync-notice is-${notice.kind}`} role="status">
          {notice.kind === 'success' ? <Check size={15} /> : <CircleAlert size={15} />}
          <span>{notice.text}</span>
          <button type="button" onClick={() => setNotice(null)} aria-label="Fechar">
            ×
          </button>
        </div>
      )}

      {/* Controle de Ativação e Horário da Integração */}
      <div className="cvcrm-prog-sync-controls-grid">
        <div className={`cvcrm-prog-sync-toggle-box ${data.enabled ? 'is-enabled' : 'is-disabled'}`}>
          <div className="cvcrm-prog-sync-toggle-info">
            <div className="cvcrm-prog-sync-toggle-icon">
              <Power size={18} />
            </div>
            <div>
              <strong>Sincronização Diária Automática</strong>
              <p>
                {data.enabled
                  ? `O servidor verificará diariamente às ${data.dispatchTime} (fuso de Maceió) todas as programações novas, alteradas ou canceladas e publicará o resumo interno em cada chamado no CVCRM.`
                  : 'A sincronização automática diária está desativada. Os comentários só serão enviados ao clicar no botão de sincronização manual.'}
              </p>
            </div>
          </div>

          <button
            type="button"
            className={`cvcrm-prog-sync-switch-btn ${data.enabled ? 'is-on' : 'is-off'}`}
            disabled={updatingEnabled}
            onClick={() => void handleToggleEnabled(!data.enabled)}
          >
            {updatingEnabled ? (
              <Loader2 size={15} className="animate-spin" />
            ) : (
              <Power size={15} />
            )}
            <span>{data.enabled ? 'Desativar Sincronização' : 'Ativar Sincronização'}</span>
          </button>
        </div>

        <div className="cvcrm-prog-sync-time-box">
          <div className="cvcrm-prog-sync-time-label">
            <Clock3 size={16} />
            <div>
              <strong>Horário da Integração Diária</strong>
              <small>Horário padrão sugerido: 17:40 (final do expediente)</small>
            </div>
          </div>

          <div className="cvcrm-prog-sync-time-input-row">
            <input
              type="time"
              value={dispatchTimeInput}
              onChange={(e) => setDispatchTimeInput(e.target.value)}
              className="cvcrm-prog-sync-time-input"
              aria-label="Horário da integração com o CVCRM"
            />
            <button
              type="button"
              className="primary-button"
              disabled={savingTime || !timeChanged}
              onClick={() => void handleSaveDispatchTime()}
            >
              {savingTime ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
              <span>Salvar horário</span>
            </button>
          </div>
        </div>
      </div>

      {/* Confirmação ao ativar sincronização com pendências acumuladas */}
      {confirmingEnableWithPending && (
        <div className="cvcrm-prog-sync-confirm-box" role="alert">
          <div className="cvcrm-prog-sync-confirm-copy">
            <CircleAlert size={18} />
            <div>
              <strong>{data.pendingTicketsCount === 1 ? 'Existe 1 chamado' : `Existem ${data.pendingTicketsCount} chamados`} ({data.pendingItemsCount} {data.pendingItemsCount === 1 ? 'programação' : 'programações'}) {data.pendingTicketsCount === 1 ? 'acumulado' : 'acumulados'} na fila</strong>
              <p>
                Como deseja ativar a sincronização automática? Você pode ignorar o passado e começar limpo a partir de hoje,
                ou manter a fila atual para enviar tudo no próximo disparo.
              </p>
            </div>
          </div>
          <div className="cvcrm-prog-sync-confirm-actions">
            <button
              type="button"
              className="primary-button"
              disabled={updatingEnabled}
              onClick={() => void handleToggleEnabled(true, { clearBeforeEnabling: true, setCutoffToday: true })}
            >
              <Check size={14} />
              Ativar ignorando o passado (a partir de hoje)
            </button>
            <button
              type="button"
              className="secondary-button"
              disabled={updatingEnabled}
              onClick={() => void handleToggleEnabled(true, { clearBeforeEnabling: false })}
            >
              Ativar mantendo a fila atual
            </button>
            <button
              type="button"
              className="secondary-button"
              onClick={() => setConfirmingEnableWithPending(false)}
            >
              Cancelar
            </button>
          </div>
        </div>
      )}

      {/* Controle de Data de Corte e Limpeza de Fila */}
      <div className="cvcrm-prog-sync-cutoff-box">
        <div className="cvcrm-prog-sync-cutoff-head">
          <div className="cvcrm-prog-sync-time-label">
            <CalendarClock size={16} />
            <div>
              <strong>Sincronizar programações a partir da data</strong>
              <small>
                Programações agendadas antes desta data serão ignoradas automaticamente na fila e nos disparos ao CVCRM.
              </small>
            </div>
          </div>

          <div className="cvcrm-prog-sync-cutoff-inputs">
            <input
              type="date"
              value={syncFromDateInput}
              onChange={(e) => setSyncFromDateInput(e.target.value)}
              className="cvcrm-prog-sync-time-input"
              aria-label="Data de corte para sincronização com o CVCRM"
            />
            <button
              type="button"
              className="primary-button"
              disabled={savingDate || !dateChanged}
              onClick={() => void handleSaveSyncFromDate(syncFromDateInput || null)}
            >
              {savingDate ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
              <span>Salvar data</span>
            </button>
            <button
              type="button"
              className="secondary-button"
              disabled={savingDate || data.syncFromDate === getTodayIsoLocal()}
              onClick={() => void handleSaveSyncFromDate(getTodayIsoLocal())}
              title="Definir a data de corte para hoje"
            >
              A partir de hoje
            </button>
            {data.syncFromDate && (
              <button
                type="button"
                className="secondary-button"
                disabled={savingDate}
                onClick={() => void handleSaveSyncFromDate(null)}
                title="Remover filtro de data de corte"
              >
                <X size={13} />
                Limpar data
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Resumo de Pendências e Última Execução */}
      <div className="cvcrm-prog-sync-status-bar">
        <div className="cvcrm-prog-sync-stat">
          <span className="stat-label">Pendências na Fila Atual</span>
          <strong className={data.pendingTicketsCount > 0 ? 'has-pending' : ''}>
            {data.pendingTicketsCount === 0
              ? 'Nenhuma pendência (tudo sincronizado)'
              : `${data.pendingTicketsCount} ${data.pendingTicketsCount === 1 ? 'chamado' : 'chamados'} (${data.pendingItemsCount} ${data.pendingItemsCount === 1 ? 'programação' : 'programações'} aguardando envio)`}
          </strong>
          {data.syncFromDate && (
            <small>
              Filtro ativo: considerando apenas programações a partir de <strong>{formatDateBrFromIso(data.syncFromDate)}</strong>
              {data.ignoredBeforeCutoffCount > 0
                ? ` (${data.ignoredBeforeCutoffCount} anterior(es) ignorada(s))`
                : ''}
              .
            </small>
          )}
          {data.pendingItemsCount > 0 && !confirmingClearQueue && (
            <div className="cvcrm-prog-sync-clear-row">
              <button
                type="button"
                className="cvcrm-prog-sync-clear-btn"
                disabled={clearingQueue}
                onClick={() => setConfirmingClearQueue(true)}
              >
                <Eraser size={13} />
                Ignorar pendências atuais (zerar fila sem enviar)
              </button>
            </div>
          )}
          {confirmingClearQueue && (
            <div className="cvcrm-prog-sync-clear-confirm">
              <span>Marcar todas as pendências atuais como já consolidadas sem enviar nada ao CVCRM?</span>
              <div className="cvcrm-prog-sync-clear-confirm-btns">
                <button
                  type="button"
                  className="cvcrm-prog-sync-clear-btn is-danger"
                  disabled={clearingQueue}
                  onClick={() => void handleClearPendingQueue()}
                >
                  {clearingQueue ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} />}
                  Confirmar e zerar fila
                </button>
                <button
                  type="button"
                  className="cvcrm-prog-sync-clear-btn"
                  disabled={clearingQueue}
                  onClick={() => setConfirmingClearQueue(false)}
                >
                  Cancelar
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="cvcrm-prog-sync-stat">
          <span className="stat-label">Última Execução</span>
          <strong>
            {data.lastRunAt
              ? `${new Date(data.lastRunAt).toLocaleString('pt-BR')} (${data.lastRunTrigger === 'auto' ? 'Automática' : 'Manual'})`
              : 'Ainda não executada'}
          </strong>
          {data.lastRunMessage && <small>{data.lastRunMessage}</small>}
        </div>
      </div>

      <div className="cvcrm-prog-sync-hint">
        <Info size={14} />
        <span>
          <strong>Como funciona o agrupamento:</strong> O sistema consolida todas as programações novas
          do chamado em um único comentário (mesmo em dias não seguidos), agrupa colaboradores escalados
          no mesmo dia e horário e detalha exatamente o que foi ajustado ou cancelado sem repetir
          mensagens já enviadas.
        </span>
      </div>
    </section>
  )
}
