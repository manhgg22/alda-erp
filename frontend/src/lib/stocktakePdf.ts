import { jsPDF } from 'jspdf'
import QRCode from 'qrcode'
import type { Row } from '../components/ListPage'
import type { QuotePrintOptions } from './quotePdf'
import { fmtDate, fmtNum, STATUS } from './format'


export async function makeStocktakePdf(head: Record<string, unknown>, lines: Row[], options: QuotePrintOptions) {
  const pdf = new jsPDF({ orientation: options.orientation, format: options.format })
  for (const [file, style] of [['Regular', 'normal'], ['Bold', 'bold']]) {
    const response = await fetch(`/fonts/NotoSans-${file}.ttf`)
    if (!response.ok) throw new Error('Không tải được phông chữ PDF.')
    const bytes = new Uint8Array(await response.arrayBuffer()); let binary = ''
    for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
    pdf.addFileToVFS(`NotoSans-${file}.ttf`, btoa(binary)); pdf.addFont(`NotoSans-${file}.ttf`, 'NotoSans', style)
  }
  pdf.setFont('NotoSans')
  const qr = await QRCode.toDataURL(`${location.origin}/warehouse/docs/${head.id}`, { margin: 0, errorCorrectionLevel: 'M' })
  const pageWidth = pdf.internal.pageSize.getWidth(), pageHeight = pdf.internal.pageSize.getHeight()
  const columns = options.perSheet === 4 || (options.perSheet === 2 && pageWidth > pageHeight) ? 2 : 1
  const rows = options.perSheet / columns, cellWidth = pageWidth / columns, cellHeight = pageHeight / rows
  const scale = Math.min(cellWidth / 210, cellHeight / 297), usableWidth = cellWidth / scale, usableHeight = cellHeight / scale
  let slot = -1, ox = 0, oy = 0, y = 0
  const text = (value: string, x: number, lineY: number, size = 10, align: 'left' | 'center' | 'right' = 'left', bold = false) => { pdf.setFont('NotoSans', bold ? 'bold' : 'normal'); pdf.setFontSize(size * scale); pdf.text(value, ox + x * scale, oy + lineY * scale, { align }) }
  const rect = (x: number, top: number, width: number, height: number, fill = false) => { pdf.setDrawColor(150, 150, 150); pdf.setLineWidth(0.2 * scale); pdf.setFillColor(236, 236, 236); pdf.rect(ox + x * scale, oy + top * scale, width * scale, height * scale, fill ? 'FD' : 'S') }
  const newSlot = () => {
    slot++
    if (slot && slot % options.perSheet === 0) pdf.addPage()
    const index = slot % options.perSheet
    ox = (index % columns) * cellWidth; oy = Math.floor(index / columns) * cellHeight
    text('CÔNG TY', 10, 14, 12, 'left', true)
    text('BIÊN BẢN KIỂM KÊ', usableWidth - 35.5, 15.2, 15, 'right', true)
    text(`Số: ${head.code}`, usableWidth - 35.5, 21, 11, 'right')
    text(`Ngày: ${fmtDate(head.doc_date as string)}`, usableWidth - 35.5, 26, 9, 'right')
    text(`Trạng thái: ${STATUS[String(head.status)]?.[0] || head.status}`, usableWidth - 35.5, 30, 9, 'right')
    pdf.addImage(qr, 'PNG', ox + (usableWidth - 32) * scale, oy + 10 * scale, 22 * scale, 22 * scale)
    text('Quét để mở', usableWidth - 21, 35, 6.5, 'center'); y = 44
  }
  const widths = [9, 22, usableWidth - 171, 12, 36, 36, 36]
  const tableRow = (cells: string[], header: boolean) => {
    pdf.setFont('NotoSans', header ? 'bold' : 'normal'); pdf.setFontSize(9.5 * scale)
    const wrapped = cells.map((value, i) => pdf.splitTextToSize(value, (widths[i] - 3) * scale) as string[])
    const height = Math.max(...wrapped.map(a => a.length)) * 4.3 + 2.4
    if (y + height > usableHeight - 20) { newSlot(); tableHeader() }
    let x = 10
    for (const [i, rows] of wrapped.entries()) {
      rect(x, y, widths[i], height, header)
      rows.forEach((value, j) => text(value, i >= 4 && i <= 6 ? x + widths[i] - 1.4 : x + 1.4, y + 4.3 + j * 4.3, 9.5, i >= 4 && i <= 6 ? 'right' : 'left', header))
      x += widths[i]
    }
    y += height
  }
  const tableHeader = () => tableRow(['STT', 'Mã', 'Tên vật tư', 'ĐVT', 'Sổ sách', 'Thực đếm', 'Chênh lệch'], true)
  for (let copy = 0; copy < options.copies; copy++) {
    newSlot()
    const fields = [['Kho', head.warehouse]]
    const top = y - 3
    fields.forEach(([label, value]) => {
      pdf.setFont('NotoSans', 'normal'); pdf.setFontSize(10 * scale)
      const wrapped = pdf.splitTextToSize(String(value || '—'), (usableWidth - 65) * scale) as string[]
      if (y + wrapped.length * 5.5 > usableHeight - 20) newSlot()
      text(label as string, 12.8, y + 3.2)
      wrapped.forEach((row, i) => text(row, 48, y + 3.2 + i * 5.5))
      y += wrapped.length * 5.5
    })
    rect(10, top, usableWidth - 20, y - top + 3); y += 6.5
    tableHeader()
    for (const [i, item] of lines.entries()) {
      tableRow([String(i + 1), item.code || '', item.name || '', item.unit || '', fmtNum(item.system_qty), item.counted_qty == null ? '' : fmtNum(item.counted_qty), item.counted_qty == null ? '' : fmtNum(item.counted_qty - item.system_qty)], false)
    }
    if (y + 30 > usableHeight - 15) newSlot()
    if (y + 40 > usableHeight - 20) newSlot()
    y += 10
    for (const [i, label] of ['Người kiểm', 'Thủ kho', 'Người duyệt'].entries()) {
      const x = 10 + (usableWidth - 20) * (i + 0.5) / 3
      text(label, x, y, 10, 'center', true)
      text('(Ký, ghi rõ họ tên)', x, y + 5, 8, 'center')
      if (i === 0) text(String(head.counter_name || ''), x, y + 24, 10, 'center')
    }
  }
  const totalPages = pdf.getNumberOfPages()
  for (let page = 1; page <= totalPages; page++) {
    pdf.setPage(page); pdf.setFont('NotoSans', 'normal'); pdf.setFontSize(8)
    pdf.text(`${head.code} · ${location.origin}/warehouse/docs/${head.id}`, 10, pageHeight - 10)
    pdf.text(`Trang ${page}/${totalPages}`, pageWidth - 10, pageHeight - 10, { align: 'right' })
  }
  return pdf.output('blob')
}
