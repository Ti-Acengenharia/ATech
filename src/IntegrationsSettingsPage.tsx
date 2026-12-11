import { lazy, Suspense, useEffect, useState } from 'react'
import { Building2, MessageCircle, MessageSquareShare, Zap } from 'lucide-react'
import './SettingsModuleTabs.css'

const CvcrmProgrammingSyncSettings = lazy(() => import('./CvcrmProgrammingSyncSettings'))
const CvcrmVisitSyncSettings = lazy(() => import('./CvcrmVisitSyncSettings'))
const SiengeSettings = lazy(() => import('./SiengeSettings'))
const WhatsAppSettings = lazy(() => import('./WhatsAppSettings'))
const ApiValidationPage = lazy(() => import('./tickets/ApiValidationPage'))

export type IntegrationTabKey = 'cvcrm' | 'sienge' | 'whatsapp' | 'api-validation'

interface IntegrationsSettingsPageProps {
  initialTab?: IntegrationTabKey
  onGoToTickets?: () => void
}

const TABS: Array<{ key: IntegrationTabKey; label: string; icon: typeof Zap }> = [
  { key: 'cvcrm', label: 'CVCRM', icon: MessageSquareShare },
  { key: 'sienge', label: 'Sienge', icon: Building2 },
  { key: 'whatsapp', label: 'WhatsApp', icon: MessageCircle },
  { key: 'api-validation', label: 'Validação API', icon: Zap },
]

export default function IntegrationsSettingsPage({ initialTab = 'cvcrm', onGoToTickets }: IntegrationsSettingsPageProps) {
  const [activeTab, setActiveTab] = useState<IntegrationTabKey>(initialTab)

  useEffect(() => {
    setActiveTab(initialTab)
  }, [initialTab])

  return (
    <div className="settings-module-page">
      <div className="page-heading-row">
        <div>
          <div className="eyebrow page-eyebrow">CONFIGURAÇÕES · INTEGRAÇÕES EXTERNAS</div>
          <h1>Integrações &amp; APIs</h1>
          <p>
            Centralize todas as integrações do ATech com CVCRM, Sienge, WhatsApp e o painel de validação de APIs.
          </p>
        </div>
      </div>

      <div className="settings-module-tabs" role="tablist" aria-label="Abas de integrações e APIs">
        {TABS.map((tab) => {
          const Icon = tab.icon
          const isActive = activeTab === tab.key
          return (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={isActive}
              className={`settings-module-tab ${isActive ? 'is-active' : ''}`}
              onClick={() => setActiveTab(tab.key)}
            >
              <Icon size={15} />
              <span>{tab.label}</span>
            </button>
          )
        })}
      </div>

      <div className="settings-module-stack">
        <Suspense fallback={<div className="table-message">Carregando integração...</div>}>
          {activeTab === 'cvcrm' && (
            <>
              <CvcrmProgrammingSyncSettings />
              <CvcrmVisitSyncSettings />
            </>
          )}
          {activeTab === 'sienge' && <SiengeSettings />}
          {activeTab === 'whatsapp' && <WhatsAppSettings />}
          {activeTab === 'api-validation' && <ApiValidationPage onGoToTickets={onGoToTickets} />}
        </Suspense>
      </div>
    </div>
  )
}
