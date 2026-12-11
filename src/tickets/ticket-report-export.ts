import type { TicketSummary } from './types'

export interface TicketReportFilterItem {
  label: string
  value: string
}

export interface TicketReportExportOptions {
  tickets: TicketSummary[]
  stageNameById: Map<number, string>
  keywords: string[]
  keywordMode: 'any' | 'all'
  activeFilters: TicketReportFilterItem[]
  generatedBy: string
}

export interface TicketReportRow {
  id: string
  protocol: string
  status: string
  customer: string
  enterprise: string
  block: string
  unit: string
  subject: string
  subsubject: string
  description: string
  warranty: string
  tags: string
  openedAt: string
  openTime: string
}

function formatDateBr(iso: string | null): string {
  if (!iso) return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '—'
  return date.toLocaleDateString('pt-BR')
}

function formatOpenDuration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return '—'
  const safe = Math.max(0, Math.floor(seconds))
  const days = Math.floor(safe / 86400)
  const hours = Math.floor((safe % 86400) / 3600)
  if (days > 0) return `${days}d ${hours}h`
  const minutes = Math.floor((safe % 3600) / 60)
  if (hours > 0) return `${hours}h ${minutes}min`
  return `${minutes}min`
}

function formatWarrantyLabel(ticket: TicketSummary): string {
  if (!ticket.warranty) return 'Indeterminada'
  if (ticket.warranty.status === 'within') return 'Dentro da garantia'
  if (ticket.warranty.status === 'outside') return 'Fora da garantia'
  return 'Indeterminada'
}

function cleanDescription(text: string | null | undefined): string {
  return (text || '')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function buildReportFilename(ext: 'xlsx' | 'pdf', keywords: string[]): string {
  const now = new Date()
  const stamp = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
  ].join('-') + '-' + [
    String(now.getHours()).padStart(2, '0'),
    String(now.getMinutes()).padStart(2, '0'),
  ].join('')

  if (keywords.length > 0) {
    const slug = keywords
      .slice(0, 3)
      .join('-')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 36)
    if (slug) return `relatorio-chamados-${slug}-${stamp}.${ext}`
  }

  return `relatorio-chamados-${stamp}.${ext}`
}

export function buildTicketReportRows(
  tickets: TicketSummary[],
  stageNameById: Map<number, string>,
): TicketReportRow[] {
  return tickets.map((ticket) => {
    const baseStatus = ticket.statusId
      ? stageNameById.get(ticket.statusId) ?? ticket.status
      : ticket.status
    const status = `${baseStatus || 'Sem situação'}${ticket.sourceActive ? '' : ' (Inativo)'}`
    const tags = (ticket.tags ?? [])
      .map((t) => t.name.trim())
      .filter(Boolean)
      .join(', ')

    return {
      id: ticket.id,
      protocol: ticket.protocol || '—',
      status,
      customer: ticket.customerName?.trim() || '—',
      enterprise: ticket.enterprise?.trim() || '—',
      block: ticket.block?.trim() || '—',
      unit: ticket.unit?.trim() || '—',
      subject: ticket.subject?.trim() || '—',
      subsubject: ticket.subsubject?.trim() || '—',
      description: cleanDescription(ticket.description) || '—',
      warranty: formatWarrantyLabel(ticket),
      tags: tags || '—',
      openedAt: formatDateBr(ticket.openedAt),
      openTime: formatOpenDuration(ticket.openSeconds),
    }
  })
}

export async function buildTicketsReportXlsxBytes(options: TicketReportExportOptions): Promise<{
  bytes: Uint8Array
  filename: string
}> {
  const XLSX = await import('xlsx')
  const rows = buildTicketReportRows(options.tickets, options.stageNameById)

  const headers = [
    'ID',
    'Protocolo',
    'Situação',
    'Cliente',
    'Empreendimento',
    'Bloco',
    'Unidade',
    'Assunto',
    'Subassunto',
    'Descrição',
    'Garantia',
    'Tags',
    'Data de Abertura',
    'Tempo em Aberto',
  ]

  const dataAoA: (string | number)[][] = [
    headers,
    ...rows.map((row) => [
      row.id,
      row.protocol,
      row.status,
      row.customer,
      row.enterprise,
      row.block,
      row.unit,
      row.subject,
      row.subsubject,
      row.description,
      row.warranty,
      row.tags,
      row.openedAt,
      row.openTime,
    ]),
  ]

  const wb = XLSX.utils.book_new()
  const ws = XLSX.utils.aoa_to_sheet(dataAoA)

  ws['!cols'] = [
    { wch: 10 }, // ID
    { wch: 18 }, // Protocolo
    { wch: 24 }, // Situação
    { wch: 28 }, // Cliente
    { wch: 28 }, // Empreendimento
    { wch: 12 }, // Bloco
    { wch: 12 }, // Unidade
    { wch: 24 }, // Assunto
    { wch: 26 }, // Subassunto
    { wch: 56 }, // Descrição
    { wch: 20 }, // Garantia
    { wch: 26 }, // Tags
    { wch: 16 }, // Data de Abertura
    { wch: 16 }, // Tempo em Aberto
  ]

  const lastColLetter = XLSX.utils.encode_col(headers.length - 1)
  ws['!autofilter'] = { ref: `A1:${lastColLetter}${Math.max(1, rows.length + 1)}` }

  XLSX.utils.book_append_sheet(wb, ws, 'Chamados')

  const nowBr = new Date().toLocaleString('pt-BR')
  const modeLabel = options.keywordMode === 'all' ? 'Todas as palavras-chave (E)' : 'Qualquer palavra-chave (OU)'
  const summaryAoA: (string | number)[][] = [
    ['Relatório de Chamados — ATech'],
    [''],
    ['Emitido em', nowBr],
    ['Emitido por', options.generatedBy || '—'],
    ['Total de chamados listados', rows.length],
    ['Palavras-chave pesquisadas', options.keywords.length > 0 ? options.keywords.join(', ') : 'Nenhuma (todos os chamados filtrados)'],
    ['Modo de busca das palavras-chave', options.keywords.length > 0 ? modeLabel : '—'],
    [''],
    ['Filtros adicionais aplicados', 'Valor'],
    ...(options.activeFilters.length > 0
      ? options.activeFilters.map((f) => [f.label, f.value])
      : [['Nenhum filtro adicional', '—']]),
  ]

  const summarySheet = XLSX.utils.aoa_to_sheet(summaryAoA)
  summarySheet['!cols'] = [{ wch: 34 }, { wch: 70 }]
  XLSX.utils.book_append_sheet(wb, summarySheet, 'Resumo da Pesquisa')

  const arrayBuffer = XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer
  return {
    bytes: new Uint8Array(arrayBuffer),
    filename: buildReportFilename('xlsx', options.keywords),
  }
}

export async function exportTicketsReportXlsx(options: TicketReportExportOptions): Promise<string> {
  const { bytes, filename } = await buildTicketsReportXlsxBytes(options)
  const blob = new Blob([bytes.buffer as ArrayBuffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 4000)
  return filename
}

async function loadLogoDataUrl(): Promise<string | null> {
  if (typeof window === 'undefined' || typeof fetch === 'undefined') return null
  try {
    const res = await fetch('/logo-ac.png')
    if (!res.ok) return null
    const blob = await res.blob()
    return await new Promise<string | null>((resolve) => {
      const reader = new FileReader()
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null)
      reader.onerror = () => resolve(null)
      reader.readAsDataURL(blob)
    })
  } catch {
    return null
  }
}

export async function buildTicketsReportPdfBytes(options: TicketReportExportOptions): Promise<{
  bytes: Uint8Array
  filename: string
}> {
  const { jsPDF } = await import('jspdf')
  const rows = buildTicketReportRows(options.tickets, options.stageNameById)
  const logoDataUrl = await loadLogoDataUrl()

  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' })
  const pageW = doc.internal.pageSize.getWidth() // 297
  const pageH = doc.internal.pageSize.getHeight() // 210
  const margin = 10
  const contentW = pageW - margin * 2 // 277
  const nowBr = new Date().toLocaleString('pt-BR')
  const modeLabel = options.keywordMode === 'all' ? 'Todas (E)' : 'Qualquer uma (OU)'

  const columns = [
    { key: 'idProto', label: 'ID / Protocolo', width: 28 },
    { key: 'status', label: 'Situação', width: 30 },
    { key: 'customer', label: 'Cliente', width: 37 },
    { key: 'location', label: 'Empreendimento / Bloco / Unid.', width: 47 },
    { key: 'subject', label: 'Assunto / Subassunto', width: 46 },
    { key: 'warranty', label: 'Garantia', width: 27 },
    { key: 'tags', label: 'Tags', width: 33 },
    { key: 'opened', label: 'Abertura / Tempo', width: 29 },
  ] as const

  const drawPageHeader = (isFirstPage: boolean): number => {
    doc.setFillColor(18, 39, 70)
    doc.rect(margin, margin, contentW, 15, 'F')

    if (logoDataUrl) {
      try {
        doc.setFillColor(255, 255, 255)
        doc.roundedRect(margin + 2.5, margin + 2, 18, 11, 1.5, 1.5, 'F')
        doc.addImage(logoDataUrl, 'PNG', margin + 3.5, margin + 2.8, 16, 9.4)
      } catch {
        // ignore logo errors
      }
    }

    const titleX = logoDataUrl ? margin + 24 : margin + 5
    doc.setTextColor(255, 255, 255)
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(12)
    doc.text('RELATÓRIO DE CHAMADOS — ATECH', titleX, margin + 7)
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(8)
    doc.text(
      `Emitido em ${nowBr} · Por: ${options.generatedBy || 'Sistema'} · Total: ${rows.length} chamado(s)`,
      titleX,
      margin + 12,
    )

    let cursorY = margin + 18

    if (isFirstPage) {
      const filterLines: string[] = []
      if (options.keywords.length > 0) {
        filterLines.push(`Palavras-chave (${modeLabel}): ${options.keywords.join('  |  ')}`)
      } else {
        filterLines.push('Palavras-chave: Nenhuma (exibindo todos os chamados filtrados)')
      }
      if (options.activeFilters.length > 0) {
        filterLines.push(
          `Filtros ativos: ${options.activeFilters.map((f) => `${f.label}: ${f.value}`).join('  ·  ')}`,
        )
      }

      doc.setFont('helvetica', 'normal')
      doc.setFontSize(8)
      const wrappedMeta = filterLines.flatMap((line) => doc.splitTextToSize(line, contentW - 8) as string[])
      const metaBoxH = Math.max(10, wrappedMeta.length * 4 + 4)

      doc.setFillColor(244, 247, 252)
      doc.setDrawColor(214, 224, 238)
      doc.roundedRect(margin, cursorY, contentW, metaBoxH, 1.5, 1.5, 'FD')

      doc.setTextColor(30, 41, 59)
      wrappedMeta.forEach((line, idx) => {
        if (idx === 0 && options.keywords.length > 0) {
          doc.setFont('helvetica', 'bold')
        } else {
          doc.setFont('helvetica', 'normal')
        }
        doc.text(line, margin + 4, cursorY + 5 + idx * 4)
      })
      cursorY += metaBoxH + 3
    }

    // Table header bar
    doc.setFillColor(30, 58, 102)
    doc.rect(margin, cursorY, contentW, 7, 'F')
    doc.setTextColor(255, 255, 255)
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(7.5)
    let colX = margin
    for (const col of columns) {
      doc.text(col.label, colX + 2, cursorY + 4.8)
      colX += col.width
    }

    return cursorY + 7
  }

  let y = drawPageHeader(true)
  const bottomLimit = pageH - 12

  if (rows.length === 0) {
    doc.setFont('helvetica', 'italic')
    doc.setFontSize(9.5)
    doc.setTextColor(100, 116, 139)
    doc.text('Nenhum chamado corresponde aos filtros aplicados.', margin + 4, y + 10)
  } else {
    rows.forEach((row, index) => {
      const locationText = [
        row.enterprise,
        row.block !== '—' ? `Bloco ${row.block}` : '',
        row.unit !== '—' ? `Unid. ${row.unit}` : '',
      ]
        .filter(Boolean)
        .join(' · ')

      const cellTexts = [
        `ID ${row.id}\n#${row.protocol}`,
        row.status,
        row.customer,
        locationText || '—',
        `${row.subject}\n${row.subsubject}`,
        row.warranty,
        row.tags,
        `${row.openedAt}\n${row.openTime}`,
      ]

      doc.setFont('helvetica', 'normal')
      doc.setFontSize(7.3)
      const wrappedCells = cellTexts.map((text, colIdx) =>
        doc.splitTextToSize(text, columns[colIdx].width - 3.5) as string[],
      )
      const maxCellLines = Math.max(1, ...wrappedCells.map((lines) => lines.length))
      const mainRowH = Math.max(7.5, maxCellLines * 3.4 + 2.8)

      const clippedDesc = row.description.length > 520
        ? `${row.description.slice(0, 517)}...`
        : row.description
      const descLines = doc.splitTextToSize(`Descrição: ${clippedDesc}`, contentW - 6) as string[]
      const descRowH = Math.max(5.5, descLines.length * 3.3 + 2.4)
      const totalBlockH = mainRowH + descRowH

      if (y + totalBlockH > bottomLimit) {
        doc.addPage()
        y = drawPageHeader(false)
      }

      // Main row background
      if (index % 2 === 1) {
        doc.setFillColor(249, 251, 254)
        doc.rect(margin, y, contentW, mainRowH, 'F')
      }

      // Borders & cell texts
      doc.setDrawColor(218, 226, 236)
      doc.setLineWidth(0.2)
      let colX = margin
      wrappedCells.forEach((lines, colIdx) => {
        const w = columns[colIdx].width
        doc.rect(colX, y, w, mainRowH, 'S')
        doc.setTextColor(15, 23, 42)
        lines.forEach((line, lineIdx) => {
          if (colIdx === 0 && lineIdx === 0) {
            doc.setFont('helvetica', 'bold')
          } else {
            doc.setFont('helvetica', 'normal')
          }
          doc.text(line, colX + 1.8, y + 3.8 + lineIdx * 3.4)
        })
        colX += w
      })

      y += mainRowH

      // Description sub-row
      doc.setFillColor(244, 246, 250)
      doc.rect(margin, y, contentW, descRowH, 'FD')
      doc.setFont('helvetica', 'normal')
      doc.setFontSize(7.1)
      doc.setTextColor(51, 65, 85)
      descLines.forEach((line, lineIdx) => {
        doc.text(line, margin + 2.5, y + 3.6 + lineIdx * 3.3)
      })

      y += descRowH
    })
  }

  // Stamp footer page numbers
  const totalPages = doc.getNumberOfPages()
  for (let p = 1; p <= totalPages; p += 1) {
    doc.setPage(p)
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(7.5)
    doc.setTextColor(100, 116, 139)
    doc.text(
      `ATech · Relatório de Chamados · ${nowBr}`,
      margin,
      pageH - 5.5,
    )
    doc.text(
      `Página ${p} de ${totalPages}`,
      pageW - margin,
      pageH - 5.5,
      { align: 'right' },
    )
  }

  const arrayBuffer = doc.output('arraybuffer')
  return {
    bytes: new Uint8Array(arrayBuffer),
    filename: buildReportFilename('pdf', options.keywords),
  }
}

export async function exportTicketsReportPdf(options: TicketReportExportOptions): Promise<string> {
  const { bytes, filename } = await buildTicketsReportPdfBytes(options)
  const blob = new Blob([bytes.buffer as ArrayBuffer], { type: 'application/pdf' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 4000)
  return filename
}
