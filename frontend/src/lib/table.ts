import { isValidElement, type ReactNode } from 'react'

export function textValue(value: unknown): string {
  if (value == null) return ''
  if (isValidElement<{ children?: ReactNode }>(value)) return textValue(value.props.children)
  if (Array.isArray(value)) return value.map(textValue).join(' ')
  if (typeof value === 'object') {
    const row = value as Record<string, unknown>
    return textValue(row.name ?? row.full_name ?? row.code ?? '')
  }
  return String(value)
}

export function sortRows<T>(rows: T[], value: (row: T) => unknown, ascending: boolean) {
  return [...rows].sort((a, b) => {
    const left = value(a), right = value(b)
    if (left == null || left === '') return right == null || right === '' ? 0 : 1
    if (right == null || right === '') return -1
    const order = typeof left === 'number' && typeof right === 'number'
      ? left - right : textValue(left).localeCompare(textValue(right), 'vi', { numeric: true, sensitivity: 'base' })
    return ascending ? order : -order
  })
}

export function reconcileColumns(keys: string[], order?: string[]) {
  return [...new Set([...(order ?? []).filter(key => keys.includes(key)), ...keys])]
}

export async function exportWorkbook(name: string, headers: string[], rows: (string | number | boolean | null)[][]) {
  const { Workbook } = await import('exceljs')
  const workbook = new Workbook()
  const sheet = workbook.addWorksheet(name.slice(0, 31).replace(/[\\/*?:\[\]]/g, ' '))
  sheet.addRow(headers)
  sheet.getRow(1).font = { bold: true }
  rows.forEach(row => sheet.addRow(row))
  sheet.columns.forEach(column => { column.width = 22 })
  sheet.views = [{ state: 'frozen', ySplit: 1 }]
  const data = await workbook.xlsx.writeBuffer()
  const url = URL.createObjectURL(new Blob([data as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }))
  const link = document.createElement('a')
  link.href = url; link.download = `${name}.xlsx`; link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
