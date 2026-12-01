import type { Color, PDFFont, PDFImage, PDFPage } from 'pdf-lib'
import type { TicketSummary } from './types'

export interface CompletionTermData {
  serviceStartDate: string
  activities: string
  isBlankTemplate?: boolean
  signedDateBr?: string
  engineeringSignature?: string
  clientName?: string
  clientDocument?: string
  clientSignature?: string
}

interface WrappedLine {
  text: string
  isParagraphEnd: boolean
}

const PAGE_W = 595.28
const PAGE_H = 841.89
const MARGIN = 44
const CONTENT_W = PAGE_W - MARGIN * 2

function formatDateBr(value: string | undefined): string {
  if (!value) return '____/____/________'
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim())
  if (!match) return value
  return `${match[3]}/${match[2]}/${match[1]}`
}

function getTodayBr(): string {
  return new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(new Date())
}

function wrapTextWithMeta(text: string, maxWidth: number, font: PDFFont, size: number): WrappedLine[] {
  const safe = (text || '').trim()
  if (!safe) return []
  return safe.split(/\r?\n/).flatMap((paragraph) => {
    const words = paragraph.trim().split(/\s+/).filter(Boolean)
    if (!words.length) return [{ text: '', isParagraphEnd: true }]
    const lines: string[] = []
    let current = ''
    for (const word of words) {
      const next = current ? `${current} ${word}` : word
      if (font.widthOfTextAtSize(next, size) <= maxWidth) {
        current = next
      } else {
        if (current) lines.push(current)
        current = ''
        if (font.widthOfTextAtSize(word, size) <= maxWidth) {
          current = word
        } else {
          for (const ch of Array.from(word)) {
            const seg = current + ch
            if (font.widthOfTextAtSize(seg, size) > maxWidth && current) {
              lines.push(current)
              current = ch
            } else {
              current = seg
            }
          }
        }
      }
    }
    if (current) lines.push(current)
    return lines.map((line, index) => ({
      text: line,
      isParagraphEnd: index === lines.length - 1,
    }))
  })
}

function drawJustifiedLine(
  page: PDFPage,
  line: WrappedLine,
  x: number,
  y: number,
  maxWidth: number,
  font: PDFFont,
  size: number,
  color: Color,
) {
  const trimmed = line.text.trim()
  if (!trimmed) return

  const words = trimmed.split(/\s+/)
  if (line.isParagraphEnd || words.length <= 1) {
    page.drawText(trimmed, { x, y, size, font, color })
    return
  }

  const wordsWidth = words.reduce((sum, w) => sum + font.widthOfTextAtSize(w, size), 0)
  const extraSpace = maxWidth - wordsWidth
  // Evita espaçamento exagerado caso uma palavra muito longa tenha forçado quebra precoce
  const spaceGap = extraSpace / (words.length - 1)
  const normalSpace = font.widthOfTextAtSize(' ', size)
  if (spaceGap <= 0 || spaceGap > normalSpace * 4.5) {
    page.drawText(trimmed, { x, y, size, font, color })
    return
  }

  let cursorX = x
  for (let i = 0; i < words.length; i++) {
    const word = words[i]
    page.drawText(word, { x: cursorX, y, size, font, color })
    cursorX += font.widthOfTextAtSize(word, size) + spaceGap
  }
}

async function loadLogoPng(pdfDoc: import('pdf-lib').PDFDocument): Promise<PDFImage | null> {
  try {
    const res = await fetch('/logo-ac.png')
    if (!res.ok) return null
    const bytes = new Uint8Array(await res.arrayBuffer())
    return await pdfDoc.embedPng(bytes)
  } catch {
    return null
  }
}

async function embedDataImage(
  pdfDoc: import('pdf-lib').PDFDocument,
  dataUrlOrBase64: string,
): Promise<PDFImage | null> {
  try {
    const clean = dataUrlOrBase64.trim()
    if (!clean) return null
    const isJpeg = clean.startsWith('data:image/jpeg') || clean.startsWith('data:image/jpg')
    const base64 = clean.includes(',') ? clean.split(',')[1] : clean
    const binary = atob(base64)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i)
    }
    return isJpeg ? await pdfDoc.embedJpg(bytes) : await pdfDoc.embedPng(bytes)
  } catch {
    return null
  }
}

function drawHeader(
  page: PDFPage,
  font: PDFFont,
  bold: PDFFont,
  logo: PDFImage | null,
  pageNumber: number,
  totalPages: number,
  rgb: typeof import('pdf-lib').rgb,
) {
  const topY = PAGE_H - 36

  // Logo AC à esquerda
  if (logo) {
    const dims = logo.scaleToFit(76, 36)
    page.drawImage(logo, {
      x: MARGIN,
      y: topY - dims.height + 6,
      width: dims.width,
      height: dims.height,
    })
  } else {
    page.drawText('AC', {
      x: MARGIN,
      y: topY - 14,
      size: 22,
      font: bold,
      color: rgb(0.08, 0.24, 0.56),
    })
  }

  // Centro: ASSISTÊNCIA TÉCNICA / RELATÓRIO DE FINALIZAÇÃO DA REVISÃO
  const title1 = 'ASSISTÊNCIA TÉCNICA'
  const w1 = font.widthOfTextAtSize(title1, 13)
  page.drawText(title1, {
    x: (PAGE_W - w1) / 2,
    y: topY - 8,
    size: 13,
    font,
    color: rgb(0.08, 0.1, 0.14),
  })

  const title2 = 'RELATÓRIO DE FINALIZAÇÃO DA REVISÃO'
  const w2 = font.widthOfTextAtSize(title2, 9.5)
  page.drawText(title2, {
    x: (PAGE_W - w2) / 2,
    y: topY - 22,
    size: 9.5,
    font,
    color: rgb(0.15, 0.18, 0.22),
  })

  // Direita: controle do documento (mantendo Revisão 03 e Data 01/12/2026 conforme modelo AT003)
  const metaLines = [
    `Página ${pageNumber} de ${totalPages}`,
    'Revisão: 03',
    'Código: AT003',
    'Data: 01/12/2026',
  ]
  metaLines.forEach((line, idx) => {
    const lw = font.widthOfTextAtSize(line, 8.5)
    page.drawText(line, {
      x: PAGE_W - MARGIN - lw,
      y: topY - idx * 10.5,
      size: 8.5,
      font,
      color: rgb(0.18, 0.22, 0.28),
    })
  })

  return topY - 62
}

function drawInstitutionalFooter(
  page: PDFPage,
  font: PDFFont,
  rgb: typeof import('pdf-lib').rgb,
) {
  const footerColor = rgb(0.12, 0.3, 0.48)
  const y1 = 44
  const y2 = 34
  const fontSize = 7.5

  // Esquerda
  const left1 = 'Rua IV, 18 – Jabotiana'
  const left2 = 'Aracaju-SE – 49.095-000'
  page.drawText(left1, { x: MARGIN + 22, y: y1, size: fontSize, font, color: footerColor })
  page.drawText(left2, { x: MARGIN + 18, y: y2, size: fontSize, font, color: footerColor })

  // Centro
  const mid1 = 'CNPJ: 13.358.072/0001-57'
  const mid2 = 'IE.: 27.077.884-5'
  const mid1W = font.widthOfTextAtSize(mid1, fontSize)
  const mid2W = font.widthOfTextAtSize(mid2, fontSize)
  page.drawText(mid1, { x: (PAGE_W - mid1W) / 2, y: y1, size: fontSize, font, color: footerColor })
  page.drawText(mid2, { x: (PAGE_W - mid2W) / 2, y: y2, size: fontSize, font, color: footerColor })

  // Direita
  const right1 = 'TEL: (79) 3251-9100'
  const right2 = 'contato@acengenhariase.com.br'
  const right1W = font.widthOfTextAtSize(right1, fontSize)
  const right2W = font.widthOfTextAtSize(right2, fontSize)
  page.drawText(right1, { x: PAGE_W - MARGIN - right1W - 14, y: y1, size: fontSize, font, color: footerColor })
  page.drawText(right2, { x: PAGE_W - MARGIN - right2W, y: y2, size: fontSize, font, color: footerColor })
}

export async function createCompletionTermPdf(ticket: TicketSummary, data: CompletionTermData): Promise<Uint8Array> {
  const { PDFDocument, StandardFonts, rgb } = await import('pdf-lib')
  const pdfDoc = await PDFDocument.create()
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica)
  const bold = await pdfDoc.embedFont(StandardFonts.HelveticaBold)
  const italic = await pdfDoc.embedFont(StandardFonts.HelveticaOblique)
  const logo = await loadLogoPng(pdfDoc)

  const isBlank = Boolean(data.isBlankTemplate)
  const ink = rgb(0.08, 0.1, 0.14)
  const borderColor = rgb(0.2, 0.23, 0.28)
  const mutedInk = rgb(0.32, 0.36, 0.42)

  const blockUnit = [ticket.block, ticket.unit].filter(Boolean).join(' / ')
  const clientNameText = data.clientName?.trim() || '________________________________________'
  const clientDocText = data.clientDocument?.trim() || '_____________________'
  const enterpriseText = ticket.enterprise?.trim() || '___________________________'
  const blockUnitText = blockUnit || '_____________________'
  const startDateText = !data.serviceStartDate ? '____/____/________' : formatDateBr(data.serviceStartDate)
  const protocolText = ticket.protocol?.trim() || '_____________________'

  const paragraph1 =
    `Eu ${clientNameText}, CPF n.º ${clientDocText}, empreendimento ${enterpriseText}, bloco/unidade ` +
    `${blockUnitText}, venho por meio deste atestar a execução da revisão iniciada no dia ${startDateText}, ` +
    `referente ao protocolo n.º ${protocolText}, e declaro para os devidos fins que a revisão foi finalizada ` +
    `de acordo com as atividades descritas abaixo e que são verdadeiras as informações prestadas no presente ` +
    `documento, sob as penas do art. 299 do Código Penal.`

  const paragraph2 =
    'A revisão foi executada de acordo com o regulamento interno do empreendimento, observando horários para ' +
    'circulação de funcionários e barulho.'

  const bodyFontSize = 10.2
  const bodyLineHeight = 19.5
  const p1Lines = wrapTextWithMeta(paragraph1, CONTENT_W, font, bodyFontSize)
  const p2Lines = wrapTextWithMeta(paragraph2, CONTENT_W, font, bodyFontSize)

  const activityFontSize = 9.5
  const activityInnerWidth = CONTENT_W - 18
  const hasActivitiesText = Boolean(data.activities.trim())
  const activityRowsRaw = hasActivitiesText
    ? wrapTextWithMeta(data.activities, activityInnerWidth, font, activityFontSize)
    : []

  // Quantidade de linhas depende diretamente da quantidade de texto nas atividades.
  // Apenas quando não houver texto algum (termo em branco manual), gera 8 linhas pautadas.
  const activityRows: WrappedLine[] = hasActivitiesText
    ? activityRowsRaw
    : Array.from({ length: 8 }, () => ({ text: '', isParagraphEnd: true }))

  const rowHeight = 20
  const tableHeaderHeight = 20
  const signatureBlockReserve = 120
  const footerReserve = 66

  const page1HeaderBottom = PAGE_H - 36 - 62
  const afterTitleY = page1HeaderBottom - 36
  const afterP1Y = afterTitleY - p1Lines.length * bodyLineHeight - 12
  const afterP2Y = afterP1Y - p2Lines.length * 16 - 18
  const page1TableTop = afterP2Y - 16
  const page1AvailWithSig = page1TableTop - tableHeaderHeight - (footerReserve + signatureBlockReserve)
  const page1AvailWithoutSig = page1TableTop - tableHeaderHeight - footerReserve

  const capPage1WithSig = Math.max(1, Math.floor(page1AvailWithSig / rowHeight))
  const capPage1WithoutSig = Math.max(1, Math.floor(page1AvailWithoutSig / rowHeight))

  const contTableTop = PAGE_H - 36 - 62 - 26
  const capContWithSig = Math.max(1, Math.floor((contTableTop - tableHeaderHeight - (footerReserve + signatureBlockReserve)) / rowHeight))
  const capContWithoutSig = Math.max(1, Math.floor((contTableTop - tableHeaderHeight - footerReserve) / rowHeight))

  const pageSlices: WrappedLine[][] = []
  if (activityRows.length <= capPage1WithSig) {
    pageSlices.push(activityRows)
  } else {
    pageSlices.push(activityRows.slice(0, capPage1WithoutSig))
    let cursor = capPage1WithoutSig
    while (cursor < activityRows.length) {
      const remaining = activityRows.length - cursor
      if (remaining <= capContWithSig) {
        pageSlices.push(activityRows.slice(cursor))
        cursor = activityRows.length
      } else {
        pageSlices.push(activityRows.slice(cursor, cursor + capContWithoutSig))
        cursor += capContWithoutSig
      }
    }
  }

  const totalPages = pageSlices.length
  const pages = Array.from({ length: totalPages }, () => pdfDoc.addPage([PAGE_W, PAGE_H]))

  for (let pIdx = 0; pIdx < totalPages; pIdx++) {
    const page = pages[pIdx]
    let y = drawHeader(page, font, bold, logo, pIdx + 1, totalPages, rgb)

    if (pIdx === 0) {
      const mainTitle = 'RELATÓRIO DE FINALIZAÇÃO DA REVISÃO'
      const mtW = bold.widthOfTextAtSize(mainTitle, 11.5)
      page.drawText(mainTitle, {
        x: (PAGE_W - mtW) / 2,
        y: y - 4,
        size: 11.5,
        font: bold,
        color: ink,
      })
      y -= 36

      for (const line of p1Lines) {
        drawJustifiedLine(page, line, MARGIN, y, CONTENT_W, font, bodyFontSize, ink)
        y -= bodyLineHeight
      }

      y -= 10
      for (const line of p2Lines) {
        drawJustifiedLine(page, line, MARGIN, y, CONTENT_W, font, bodyFontSize, ink)
        y -= 16
      }

      y -= 14
    } else {
      y -= 6
    }

    // Título da tabela
    const tableTitle = pIdx === 0 ? 'ATIVIDADES REALIZADAS' : 'ATIVIDADES REALIZADAS (CONTINUAÇÃO)'
    const ttW = bold.widthOfTextAtSize(tableTitle, 10)
    page.drawText(tableTitle, {
      x: (PAGE_W - ttW) / 2,
      y,
      size: 10,
      font: bold,
      color: ink,
    })
    y -= 8

    // Tabela de atividades (altura 100% proporcional ao número de linhas)
    const rows = pageSlices[pIdx]
    const totalTableH = tableHeaderHeight + rows.length * rowHeight
    const tableBottom = y - totalTableH

    page.drawRectangle({
      x: MARGIN,
      y: tableBottom,
      width: CONTENT_W,
      height: totalTableH,
      borderColor,
      borderWidth: 1,
    })

    const hintText = 'Deve-se informar quais atividades foram realizadas.'
    const hintW = italic.widthOfTextAtSize(hintText, 9)
    page.drawText(hintText, {
      x: (PAGE_W - hintW) / 2,
      y: y - 13.5,
      size: 9,
      font: italic,
      color: ink,
    })

    let rowY = y - tableHeaderHeight
    page.drawLine({
      start: { x: MARGIN, y: rowY },
      end: { x: MARGIN + CONTENT_W, y: rowY },
      thickness: 0.8,
      color: borderColor,
    })

    for (let r = 0; r < rows.length; r++) {
      const rowLine = rows[r]
      if (rowLine.text) {
        drawJustifiedLine(page, rowLine, MARGIN + 9, rowY - 14, activityInnerWidth, font, activityFontSize, ink)
      }
      rowY -= rowHeight
      if (r < rows.length - 1) {
        page.drawLine({
          start: { x: MARGIN, y: rowY },
          end: { x: MARGIN + CONTENT_W, y: rowY },
          thickness: 0.7,
          color: borderColor,
        })
      }
    }

    // Assinaturas na última página
    if (pIdx === totalPages - 1) {
      const sigLineY = Math.max(96, Math.min(tableBottom - 68, 155))
      const colGap = 24
      const colW = (CONTENT_W - colGap * 2) / 3

      // Coluna 1: Local e Data
      const col1X = MARGIN
      if (isBlank) {
        const blankDateLine = '_______________, ___/___/_____'
        page.drawText(blankDateLine, {
          x: col1X,
          y: sigLineY + 2,
          size: 9.5,
          font,
          color: ink,
        })
      } else {
        const dateLabel = `Aracaju/SE, ${data.signedDateBr || getTodayBr()}`
        const dw = font.widthOfTextAtSize(dateLabel, 9.5)
        page.drawText(dateLabel, {
          x: col1X + Math.max(0, (colW - dw) / 2),
          y: sigLineY + 4,
          size: 9.5,
          font,
          color: ink,
        })
        page.drawLine({
          start: { x: col1X, y: sigLineY },
          end: { x: col1X + colW, y: sigLineY },
          thickness: 0.8,
          color: ink,
        })
      }

      // Coluna 2: AC ENGENHARIA
      const col2X = MARGIN + colW + colGap
      if (!isBlank && data.engineeringSignature) {
        const engImg = await embedDataImage(pdfDoc, data.engineeringSignature)
        if (engImg) {
          const dims = engImg.scaleToFit(colW - 14, 42)
          page.drawImage(engImg, {
            x: col2X + (colW - dims.width) / 2,
            y: sigLineY + 4,
            width: dims.width,
            height: dims.height,
          })
        }
      }
      page.drawLine({
        start: { x: col2X, y: sigLineY },
        end: { x: col2X + colW, y: sigLineY },
        thickness: 0.8,
        color: ink,
      })
      const engLabel = 'AC ENGENHARIA'
      const engW = font.widthOfTextAtSize(engLabel, 9.5)
      page.drawText(engLabel, {
        x: col2X + (colW - engW) / 2,
        y: sigLineY - 13,
        size: 9.5,
        font,
        color: ink,
      })

      // Coluna 3: CLIENTE
      const col3X = MARGIN + (colW + colGap) * 2
      if (!isBlank && data.clientSignature) {
        const cliImg = await embedDataImage(pdfDoc, data.clientSignature)
        if (cliImg) {
          const dims = cliImg.scaleToFit(colW - 14, 42)
          page.drawImage(cliImg, {
            x: col3X + (colW - dims.width) / 2,
            y: sigLineY + 4,
            width: dims.width,
            height: dims.height,
          })
        }
      }
      page.drawLine({
        start: { x: col3X, y: sigLineY },
        end: { x: col3X + colW, y: sigLineY },
        thickness: 0.8,
        color: ink,
      })
      const cliLabel = 'CLIENTE'
      const cliW = font.widthOfTextAtSize(cliLabel, 9.5)
      page.drawText(cliLabel, {
        x: col3X + (colW - cliW) / 2,
        y: sigLineY - 13,
        size: 9.5,
        font,
        color: ink,
      })
      if (!isBlank && data.clientName?.trim()) {
        const nameLine = data.clientName.trim().slice(0, 34)
        const nw = font.widthOfTextAtSize(nameLine, 7.2)
        page.drawText(nameLine, {
          x: col3X + (colW - nw) / 2,
          y: sigLineY - 23,
          size: 7.2,
          font,
          color: mutedInk,
        })
        if (data.clientDocument?.trim()) {
          const docLine = `Doc: ${data.clientDocument.trim()}`
          const docW = font.widthOfTextAtSize(docLine, 7.2)
          page.drawText(docLine, {
            x: col3X + (colW - docW) / 2,
            y: sigLineY - 32,
            size: 7.2,
            font,
            color: mutedInk,
          })
        }
      }
    }

    drawInstitutionalFooter(page, font, rgb)
  }

  return pdfDoc.save()
}
