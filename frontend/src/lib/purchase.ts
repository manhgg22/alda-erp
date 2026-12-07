export type PurchaseLine = {
  id: string; material_id: string | null; pr_line_id?: string | null; description: string;
  unit: string; qty: number; unit_price: number | null; tax_rate: number | null; note: string;
  material_name?: string; material_code?: string; material_unit?: string; received_qty?: number;
}

export function blankPurchaseLine(): PurchaseLine {
  return { id: crypto.randomUUID(), material_id: null, description: '', unit: '', qty: 0, unit_price: 0, tax_rate: 0, note: '' }
}

function numberCell(text: string): number | null {
  let s = text.trim().replace(/[%₫\s]/g, '')
  if (!s || !/^[+-]?[\d.,]+$/.test(s)) return null
  if (/^[+-]?\d{1,3}(\.\d{3})+(,\d+)?$/.test(s)) s = s.replace(/\./g, '').replace(',', '.')
  else if (/^[+-]?\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) s = s.replace(/,/g, '')
  else s = s.replace(',', '.')
  const value = Number(s)
  return Number.isFinite(value) ? value : null
}

export function parseQuotePaste(text: string, materials: { id: string; code: string; name: string; unit?: { code: string } | null }[]): PurchaseLine[] {
  return text.split(/\r?\n/).filter(row => row.trim()).map((row, i) => {
    const cells = row.split('\t').map(c => c.trim())
    const numericStart = cells.findIndex((c, n) => n > 0 && numberCell(c) !== null)
    if (numericStart < 1 || cells.length < numericStart + 2) throw new Error(`Dòng ${i + 1}: cần tên hàng, số lượng và đơn giá.`)
    const material = materials.find(m => [m.code, m.name].some(v => v.toLocaleLowerCase('vi') === cells[0].toLocaleLowerCase('vi')))
    const qty = numberCell(cells[numericStart])!, price = numberCell(cells[numericStart + 1]), tax = numberCell(cells[numericStart + 2] ?? '') ?? 0
    if (qty <= 0 || price === null || price < 0 || tax < 0 || tax > 100) throw new Error(`Dòng ${i + 1}: số lượng, đơn giá hoặc thuế không hợp lệ.`)
    return { ...blankPurchaseLine(), material_id: material?.id ?? null, material_code: material?.code, material_name: material?.name,
      description: cells[0], unit: material?.unit?.code ?? cells.slice(1, numericStart).join(' '), qty, unit_price: price, tax_rate: tax }
  })
}

export function purchaseTotals(lines: PurchaseLine[]) {
  const subtotal = lines.reduce((sum, l) => sum + l.qty * (l.unit_price ?? 0), 0)
  const tax = lines.reduce((sum, l) => sum + l.qty * (l.unit_price ?? 0) * (l.tax_rate ?? 0) / 100, 0)
  return { subtotal, tax, total: subtotal + tax }
}
