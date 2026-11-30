import { jsPDF } from 'jspdf'
import { currency, showDate } from './helpers'

export interface LegalDashboardPdfData {
  generatedAt: string
  filterSummary: string
  totalProcesses: number
  activeCount: number
  concludedCount: number
  totalCaseValue: number
  totalPaid: number
  winRate: number
  averageDurationDays: number | null
  statuses: { name: string; count: number; pct: number }[]
  enterprises: { name: string; count: number; caseValue: number; paidTotal: number }[]
  monthly: { label: string; opened: number; concluded: number; paid: number }[]
  stalled: { id: number; title: string; statusName: string; agingDays: number }[]
  deadlines: { id: number; title: string; label: string; date: string; isOverdue: boolean }[]
}

export function exportLegalDashboardPdf(data: LegalDashboardPdfData) {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' })
  const pageWidth = doc.internal.pageSize.getWidth()
  const pageHeight = doc.internal.pageSize.getHeight()
  const margin = 14
  const contentWidth = pageWidth - margin * 2
  let y = 16

  const ensureSpace = (needed: number) => {
    if (y + needed > pageHeight - 14) {
      doc.addPage()
      y = 16
    }
  }

  // Cabeçalho executivo
  doc.setFillColor(18, 62, 102)
  doc.rect(0, 0, pageWidth, 28, 'F')
  doc.setTextColor(255, 255, 255)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(15)
  doc.text('ATech — Relatório Executivo Jurídico', margin, 12)
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(9)
  doc.text(`Gerado em ${data.generatedAt}`, margin, 18.5)
  doc.text(data.filterSummary, margin, 23.5, { maxWidth: contentWidth })
  y = 35

  // Bloco de KPIs
  const kpis = [
    { label: 'Processos no recorte', value: String(data.totalProcesses), sub: `${data.activeCount} ativos · ${data.concludedCount} concluídos` },
    { label: 'Causas ativas', value: currency.format(data.totalCaseValue), sub: 'Exclui concluídos' },
    { label: 'Total pago', value: currency.format(data.totalPaid), sub: 'Acordos e custas' },
    { label: 'Taxa de êxito / Prazo', value: `${data.winRate}%`, sub: data.averageDurationDays !== null ? `Média: ${data.averageDurationDays} dias` : 'Sem média' },
  ]
  const cardW = (contentWidth - 9) / 4
  kpis.forEach((kpi, idx) => {
    const x = margin + idx * (cardW + 3)
    doc.setFillColor(248, 250, 252)
    doc.setDrawColor(219, 229, 240)
    doc.roundedRect(x, y, cardW, 22, 2, 2, 'FD')
    doc.setTextColor(92, 107, 122)
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(7.5)
    doc.text(kpi.label, x + 2.5, y + 5.5, { maxWidth: cardW - 5 })
    doc.setTextColor(15, 23, 42)
    doc.setFontSize(10.5)
    doc.text(kpi.value, x + 2.5, y + 13, { maxWidth: cardW - 5 })
    doc.setFont('helvetica', 'normal')
    doc.setTextColor(100, 116, 139)
    doc.setFontSize(7)
    doc.text(kpi.sub, x + 2.5, y + 18.5, { maxWidth: cardW - 5 })
  })
  y += 29

  const sectionTitle = (title: string) => {
    ensureSpace(14)
    doc.setTextColor(18, 62, 102)
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(11)
    doc.text(title, margin, y)
    doc.setDrawColor(219, 229, 240)
    doc.line(margin, y + 1.8, pageWidth - margin, y + 1.8)
    y += 7
  }

  // 1. Distribuição por Fase
  sectionTitle('1. Distribuição por Fase / Situação')
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(9)
  data.statuses.forEach((st) => {
    ensureSpace(6)
    doc.setTextColor(30, 41, 59)
    doc.text(st.name, margin, y)
    doc.setFont('helvetica', 'bold')
    doc.text(`${st.count} (${st.pct}%)`, pageWidth - margin, y, { align: 'right' })
    doc.setFont('helvetica', 'normal')
    y += 5.5
  })
  y += 3

  // 2. Exposição Financeira por Empreendimento
  if (data.enterprises.length) {
    sectionTitle('2. Exposição Financeira por Empreendimento (Top 10)')
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(8.5)
    doc.setTextColor(71, 85, 105)
    doc.text('Empreendimento', margin, y)
    doc.text('Qtd.', margin + 98, y, { align: 'right' })
    doc.text('Valor em andamento', margin + 138, y, { align: 'right' })
    doc.text('Total pago', pageWidth - margin, y, { align: 'right' })
    y += 5
    doc.setFont('helvetica', 'normal')
    data.enterprises.slice(0, 10).forEach((ent) => {
      ensureSpace(6)
      doc.setTextColor(15, 23, 42)
      doc.text(ent.name.slice(0, 46), margin, y)
      doc.text(String(ent.count), margin + 98, y, { align: 'right' })
      doc.text(currency.format(ent.caseValue), margin + 138, y, { align: 'right' })
      doc.text(currency.format(ent.paidTotal), pageWidth - margin, y, { align: 'right' })
      y += 5.5
    })
    y += 3
  }

  // 3. Evolução Mensal
  if (data.monthly.length) {
    sectionTitle('3. Evolução Mensal (Últimos 6 meses)')
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(8.5)
    doc.setTextColor(71, 85, 105)
    doc.text('Mês', margin, y)
    doc.text('Abertos', margin + 75, y, { align: 'right' })
    doc.text('Concluídos', margin + 115, y, { align: 'right' })
    doc.text('Valor Pago', pageWidth - margin, y, { align: 'right' })
    y += 5
    doc.setFont('helvetica', 'normal')
    data.monthly.forEach((m) => {
      ensureSpace(6)
      doc.setTextColor(15, 23, 42)
      doc.text(m.label, margin, y)
      doc.text(String(m.opened), margin + 75, y, { align: 'right' })
      doc.text(String(m.concluded), margin + 115, y, { align: 'right' })
      doc.text(currency.format(m.paid), pageWidth - margin, y, { align: 'right' })
      y += 5.5
    })
    y += 3
  }

  // 4. Gargalos (Top 5 parados há mais tempo)
  if (data.stalled.length) {
    sectionTitle('4. Processos Parados há Mais Tempo (Gargalos)')
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(8.5)
    data.stalled.forEach((item) => {
      ensureSpace(6)
      doc.setTextColor(15, 23, 42)
      doc.text(`#${item.id} ${item.title.slice(0, 56)} (${item.statusName})`, margin, y)
      doc.setFont('helvetica', 'bold')
      doc.setTextColor(180, 83, 9)
      doc.text(`${item.agingDays} dias`, pageWidth - margin, y, { align: 'right' })
      doc.setFont('helvetica', 'normal')
      y += 5.5
    })
    y += 3
  }

  // 5. Prazos Críticos
  if (data.deadlines.length) {
    sectionTitle('5. Prazos Críticos e Próximas Movimentações')
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(8.5)
    data.deadlines.forEach((item) => {
      ensureSpace(6)
      doc.setTextColor(15, 23, 42)
      doc.text(`#${item.id} ${item.title.slice(0, 52)}`, margin, y)
      doc.setTextColor(item.isOverdue ? 185 : 29, item.isOverdue ? 28 : 78, item.isOverdue ? 28 : 216)
      doc.text(`${item.label} · ${showDate(item.date)}`, pageWidth - margin, y, { align: 'right' })
      y += 5.5
    })
  }

  doc.save(`dashboard-juridico-${new Date().toISOString().slice(0, 10)}.pdf`)
}
