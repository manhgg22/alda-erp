export type LabelOptions = { format: 'a4' | 'a5' | 'a6' | 'letter'; orientation: 'portrait' | 'landscape'; margin: number; gap: number; copies: number; skip: number; manual: boolean; columns: number; rows: number }
export const defaultLabelOptions: LabelOptions = { format: 'a4', orientation: 'portrait', margin: 8, gap: 2, copies: 6, skip: 0, manual: false, columns: 3, rows: 8 }
export function labelGrid(o: LabelOptions) {
  const size = { a4: [210, 297], a5: [148, 210], a6: [105, 148], letter: [215.9, 279.4] }[o.format]
  const [width, height] = o.orientation === 'portrait' ? size : [...size].reverse()
  const columns = o.manual ? o.columns : Math.floor((width - 2 * o.margin + o.gap) / (60 + o.gap))
  const rows = o.manual ? o.rows : Math.floor((height - 2 * o.margin + o.gap) / (30 + o.gap))
  if (![o.margin, o.gap, o.copies, o.skip, columns, rows].every(Number.isFinite) || o.margin < 0 || o.gap < 0 || columns < 1 || rows < 1 || o.copies < 1 || o.copies > 1000 || o.skip < 0 || o.skip >= columns * rows || 2 * o.margin + columns * 60 + (columns - 1) * o.gap > width + 0.01 || 2 * o.margin + rows * 30 + (rows - 1) * o.gap > height + 0.01) throw new Error('Kích thước hoặc số lượng tem không phù hợp với khổ giấy.')
  return { columns, rows, pages: Math.ceil((o.skip + o.copies) / (columns * rows)) }
}
export async function makeMaterialLabels(material: { code: string; name: string; unit?: string }, options: LabelOptions) {
  const [{ jsPDF }, { default: QRCode }] = await Promise.all([import('jspdf'), import('qrcode')])
  const grid = labelGrid(options), pdf = new jsPDF({ format: options.format, orientation: options.orientation })
  for (const [file, style] of [['Regular', 'normal'], ['Bold', 'bold']]) {
    const r = await fetch(`/fonts/NotoSans-${file}.ttf`)
    if (!r.ok) throw new Error('Không tải được phông chữ PDF.')
    const bytes = new Uint8Array(await r.arrayBuffer()); let binary = ''
    for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
    pdf.addFileToVFS(`NotoSans-${file}.ttf`, btoa(binary)); pdf.addFont(`NotoSans-${file}.ttf`, 'NotoSans', style)
  }
  const qr = await QRCode.toDataURL(material.code, { margin: 0, errorCorrectionLevel: 'M' })
  let page = 0
  for (let i = 0; i < options.copies; i++) {
    const index = options.skip + i, sheet = Math.floor(index / (grid.columns * grid.rows)), cell = index % (grid.columns * grid.rows)
    if (sheet > page) { pdf.addPage(); page = sheet }
    const x = options.margin + (cell % grid.columns) * (60 + options.gap), y = options.margin + Math.floor(cell / grid.columns) * (30 + options.gap)
    pdf.setDrawColor(190); pdf.setLineWidth(0.2); pdf.rect(x, y, 60, 30)
    pdf.addImage(qr, 'PNG', x + 1.5, y + 3, 24, 24)
    pdf.setFont('NotoSans', 'bold'); pdf.setFontSize(10)
    const codes = pdf.splitTextToSize(material.code, 31) as string[]
    pdf.setFont('NotoSans', 'normal'); pdf.setFontSize(8)
    const names = pdf.splitTextToSize(material.name, 31) as string[]
    const lines = names.slice(0, 3)
    if (names.length > 3) lines[2] = lines[2].slice(0, -3) + '...'
    const top = y + Math.max(4, (30 - (codes.length * 4.8 + lines.length * 3.85 + 3.36)) / 2) + 3.5
    pdf.setFont('NotoSans', 'bold'); pdf.setFontSize(10); pdf.text(codes.slice(0, 2), x + 27.25, top, { lineHeightFactor: 1.36 })
    pdf.setFont('NotoSans', 'normal'); pdf.setFontSize(8); pdf.text(lines, x + 27.25, top + Math.min(codes.length, 2) * 4.8, { lineHeightFactor: 1.36 })
    pdf.setTextColor(100); pdf.setFontSize(7); pdf.text(material.unit || '', x + 27.25, top + Math.min(codes.length, 2) * 4.8 + lines.length * 3.85); pdf.setTextColor(0)
  }
  return pdf.output('blob')
}
