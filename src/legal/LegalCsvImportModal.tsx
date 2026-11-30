import { useMemo, useState, type ChangeEvent } from 'react'
import { Download, FileSpreadsheet, Search, UploadCloud, X } from 'lucide-react'
import Papa from 'papaparse'
import { apiRequest } from '../api/client'
import { decodeCsvFile } from './helpers'
import type { CsvImportResult, CsvLegalTask } from './types'

interface LegalCsvImportModalProps {
  onClose: () => void
  onImported: (result: CsvImportResult) => void
  onError: (message: string) => void
}

const PAGE_SIZE = 50

export default function LegalCsvImportModal({ onClose, onImported, onError }: LegalCsvImportModalProps) {
  const [csvFileName, setCsvFileName] = useState('')
  const [csvTasks, setCsvTasks] = useState<CsvLegalTask[]>([])
  const [csvQuery, setCsvQuery] = useState('')
  const [csvPage, setCsvPage] = useState(1)
  const [importingCsv, setImportingCsv] = useState(false)

  const filteredCsvTasks = useMemo(() => {
    const q = csvQuery.trim().toLocaleLowerCase('pt-BR')
    if (!q) return csvTasks
    return csvTasks.filter((task) =>
      `${task.id} ${task.name} ${task.status} ${task.assignee} ${task.taskContent}`.toLocaleLowerCase('pt-BR').includes(q),
    )
  }, [csvTasks, csvQuery])

  const csvPageCount = Math.max(1, Math.ceil(filteredCsvTasks.length / PAGE_SIZE))
  const currentCsvPage = Math.min(csvPage, csvPageCount)
  const visibleCsvTasks = useMemo(
    () => filteredCsvTasks.slice((currentCsvPage - 1) * PAGE_SIZE, currentCsvPage * PAGE_SIZE),
    [filteredCsvTasks, currentCsvPage],
  )

  function clearCsvPreview() {
    setCsvTasks([])
    setCsvFileName('')
    setCsvQuery('')
    setCsvPage(1)
  }

  async function handleLegalCsvSelected(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget
    const file = input.files?.[0]
    if (!file) return

    clearCsvPreview()
    try {
      if (!file.name.toLocaleLowerCase().endsWith('.csv')) {
        throw new Error('Selecione um arquivo com extensão .csv.')
      }
      if (file.size > 10 * 1024 * 1024) {
        throw new Error('O arquivo CSV deve ter no máximo 10 MiB.')
      }

      const content = await decodeCsvFile(file)
      const parsed = Papa.parse<string[]>(content.replace(/^\uFEFF/, ''), {
        header: false,
        skipEmptyLines: 'greedy',
        dynamicTyping: false,
      })
      const parseError = parsed.errors.find((error) => error.code !== 'UndetectableDelimiter')
      if (parseError) throw new Error(`Não foi possível ler o CSV: ${parseError.message}`)

      const [headerRow, ...dataRows] = parsed.data
      if (!headerRow?.length) throw new Error('O arquivo CSV está vazio.')

      const headers = headerRow.map((header) => header.trim().toLocaleLowerCase('pt-BR'))
      const column = (name: string) => headers.indexOf(name.toLocaleLowerCase('pt-BR'))
      const nameIndex = column('Task Name')
      const statusIndex = column('Status')
      const idIndex = column('Task ID')
      if (nameIndex < 0 || statusIndex < 0 || idIndex < 0) {
        throw new Error('CSV incompatível. O cabeçalho precisa conter as colunas "Task ID", "Task Name" e "Status".')
      }
      const cell = (row: string[], index: number) => (index < 0 ? '' : (row[index] ?? '').trim())
      const nonEmptyRows = dataRows.filter((row) => cell(row, nameIndex))
      if (!nonEmptyRows.length) throw new Error('O CSV não contém tarefas com nome.')
      if (nonEmptyRows.length > 5000) throw new Error('O CSV pode conter no máximo 5.000 tarefas.')
      if (nonEmptyRows.some((row) => !cell(row, idIndex))) {
        throw new Error('Há tarefas sem Task ID. Exporte novamente do ClickUp para permitir evitar cartões duplicados.')
      }
      if (new Set(nonEmptyRows.map((row) => cell(row, idIndex))).size !== nonEmptyRows.length) {
        throw new Error('O CSV contém Task IDs duplicados. Revise a exportação antes de importar.')
      }

      const assigneeIndex = column('Assignee')
      const priorityIndex = column('Priority')
      const dueDateIndex = column('Due Date')
      const contentIndex = column('Task Content')
      const commentIndex = column('Latest Comment')
      const commentCountIndex = column('Comment Count')
      const tasks = nonEmptyRows.map((row) => ({
        id: cell(row, idIndex),
        name: cell(row, nameIndex),
        status: cell(row, statusIndex) || 'Sem situação',
        assignee: cell(row, assigneeIndex),
        priority: cell(row, priorityIndex),
        dueDate: cell(row, dueDateIndex),
        taskContent: cell(row, contentIndex),
        latestComment: cell(row, commentIndex),
        commentCount: cell(row, commentCountIndex),
      }))
      setCsvTasks(tasks)
      setCsvFileName(file.name)
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Não foi possível ler o arquivo CSV.')
    } finally {
      input.value = ''
    }
  }

  async function importCsvTasks() {
    if (!csvTasks.length || importingCsv) return
    const confirmed = window.confirm(
      `Importar ${csvTasks.length} cartões para Processos Jurídicos? Os dados serão salvos no banco. Task IDs já importados serão ignorados.`,
    )
    if (!confirmed) return

    setImportingCsv(true)
    try {
      const body = JSON.stringify({ tasks: csvTasks })
      if (new TextEncoder().encode(body).byteLength > 7_000_000) {
        throw new Error('O conteúdo do CSV é grande demais para importar em uma única operação.')
      }
      const result = await apiRequest<CsvImportResult>('/api/legal-processes/import-csv', {
        method: 'POST',
        body,
      })
      clearCsvPreview()
      onImported(result)
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Não foi possível importar os cartões do CSV.')
    } finally {
      setImportingCsv(false)
    }
  }

  const first = (currentCsvPage - 1) * PAGE_SIZE + 1
  const last = Math.min(currentCsvPage * PAGE_SIZE, filteredCsvTasks.length)

  return (
    <div className="legal-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="csv-modal-title">
      <div className="legal-modal legal-csv-modal">
        <header className="legal-modal-heading">
          <div className="legal-modal-title-wrap">
            <FileSpreadsheet size={22} className="legal-modal-icon" />
            <div>
              <h2 id="csv-modal-title">Importar cartões do ClickUp</h2>
              <p>Selecione a exportação CSV de tarefas. Task IDs já importados são ignorados.</p>
            </div>
          </div>
          <button type="button" className="icon-button" onClick={onClose} aria-label="Fechar importação">
            <X size={18} />
          </button>
        </header>

        <div className="legal-csv-modal-body">
          {!csvFileName ? (
            <label className="legal-csv-dropzone">
              <UploadCloud size={32} />
              <strong>Selecione o arquivo CSV</strong>
              <span>Tamanho máximo 10 MiB com colunas Task ID, Task Name e Status.</span>
              <input className="sr-only" type="file" accept=".csv,text/csv" onChange={(event) => void handleLegalCsvSelected(event)} />
            </label>
          ) : (
            <div className="legal-csv-preview">
              <div className="legal-csv-preview-heading">
                <span><strong>{csvFileName}</strong> · {csvTasks.length} tarefas prontas para importar</span>
                <button type="button" className="text-action-btn" onClick={clearCsvPreview}><X size={14} /> Trocar arquivo</button>
              </div>
              <label className="search-box legal-csv-search">
                <Search size={15} />
                <input type="search" placeholder="Buscar nas tarefas do CSV" value={csvQuery} onChange={(event) => { setCsvQuery(event.target.value); setCsvPage(1) }} />
              </label>
              <div className="legal-csv-table-wrap">
                <table className="legal-csv-table">
                  <thead>
                    <tr>
                      <th>Tarefa</th>
                      <th>Status</th>
                      <th>Responsável</th>
                      <th>Prioridade</th>
                      <th>Prazo</th>
                      <th>Comentários</th>
                      <th>Descrição e último comentário</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleCsvTasks.map((task, index) => (
                      <tr key={`${task.id}-${(currentCsvPage - 1) * PAGE_SIZE + index}`}>
                        <td><strong>{task.name}</strong><small>{task.id}</small></td>
                        <td>{task.status}</td>
                        <td>{task.assignee || '—'}</td>
                        <td>{task.priority || '—'}</td>
                        <td>{task.dueDate || '—'}</td>
                        <td>{task.commentCount || '—'}</td>
                        <td className="legal-csv-details">
                          {task.taskContent && <details><summary>Ver descrição</summary><p>{task.taskContent}</p></details>}
                          {task.latestComment && <details><summary>Ver último comentário</summary><p>{task.latestComment}</p></details>}
                          {!task.taskContent && !task.latestComment && '—'}
                        </td>
                      </tr>
                    ))}
                    {!visibleCsvTasks.length && <tr><td colSpan={7}>Nenhuma tarefa corresponde à busca.</td></tr>}
                  </tbody>
                </table>
              </div>
              {filteredCsvTasks.length > PAGE_SIZE && (
                <nav className="list-pagination" aria-label="Paginação do CSV">
                  <span>{first}–{last} de {filteredCsvTasks.length}</span>
                  <div>
                    <button type="button" disabled={currentCsvPage <= 1} onClick={() => setCsvPage(currentCsvPage - 1)}>Anterior</button>
                    <span>Página {currentCsvPage} de {csvPageCount}</span>
                    <button type="button" disabled={currentCsvPage >= csvPageCount} onClick={() => setCsvPage(currentCsvPage + 1)}>Próxima</button>
                  </div>
                </nav>
              )}
              <div className="legal-csv-modal-actions">
                <button type="button" className="secondary-button" onClick={onClose}>Cancelar</button>
                <button type="button" className="primary-button" disabled={importingCsv || !csvTasks.length} onClick={() => void importCsvTasks()}>
                  <Download size={15} />{importingCsv ? 'Importando cartões...' : `Confirmar e importar ${csvTasks.length} cartões`}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
