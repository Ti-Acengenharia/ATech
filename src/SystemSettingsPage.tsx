import { lazy, Suspense } from 'react'
import './SettingsModuleTabs.css'

const HomepageTicketsFilterSettings = lazy(() => import('./HomepageTicketsFilterSettings'))
const TicketsGoalSettings = lazy(() => import('./TicketsGoalSettings'))
const SessionTimeoutSettings = lazy(() => import('./SessionTimeoutSettings'))
const MaintenanceAlertSettings = lazy(() => import('./MaintenanceAlertSettings'))

export default function SystemSettingsPage() {
  return (
    <div className="settings-module-page">
      <div className="page-heading-row">
        <div>
          <div className="eyebrow page-eyebrow">CONFIGURAÇÕES · PLATAFORMA</div>
          <h1>Sistema &amp; E-mail</h1>
          <p>
            Ajuste os filtros e a meta mensal da página inicial, o tempo de sessão dos usuários e o servidor SMTP de notificações por e-mail.
          </p>
        </div>
      </div>

      <div className="settings-module-stack">
        <Suspense fallback={<div className="table-message">Carregando configurações do sistema...</div>}>
          <HomepageTicketsFilterSettings />
          <TicketsGoalSettings />
          <SessionTimeoutSettings />
          <MaintenanceAlertSettings />
        </Suspense>
      </div>
    </div>
  )
}
