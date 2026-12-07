import type { PurchaseLine } from './purchase'
import { purchaseTotals } from './purchase'
import { fmtDate, fmtMoney, fmtNum } from './format'

export async function exportPurchasePdf(head: Record<string, unknown>, lines: PurchaseLine[]) {
  const { jsPDF } = await import('jspdf')
  const response = await fetch('/fonts/BeVietnamPro-Regular.ttf')
  if (!response.ok) throw new Error('Không tải được phông chữ PDF.')
  const bytes = new Uint8Array(await response.arrayBuffer())
  let binary = ''
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
  const pdf = new jsPDF()
  pdf.addFileToVFS('BeVietnam.ttf', btoa(binary)); pdf.addFont('BeVietnam.ttf', 'BeVietnam', 'normal'); pdf.setFont('BeVietnam')
  pdf.setFontSize(18); pdf.text('ĐƠN MUA HÀNG', 105, 20, { align: 'center' })
  pdf.setFontSize(11); pdf.text(String(head.code), 105, 29, { align: 'center' })
  let y = 42
  const field = (label: string, value: unknown) => { const text = pdf.splitTextToSize(`${label}: ${value || '—'}`, 180); pdf.text(text, 15, y); y += text.length * 6 + 2 }
  field('Nhà cung cấp', head.supplier_name); field('Kho nhận', head.warehouse_name)
  field('Ngày đặt', fmtDate(head.order_date as string)); field('Giao dự kiến', fmtDate(head.expected_date as string))
  field('Thanh toán', head.payment_terms); field('Địa chỉ giao', head.delivery_address)
  const columns = () => { pdf.setFillColor(238, 242, 247); pdf.rect(15, y - 5, 180, 9, 'F'); pdf.text('Vật tư / hàng hóa', 17, y); pdf.text('SL', 116, y, { align: 'right' }); pdf.text('Đơn giá', 145, y, { align: 'right' }); pdf.text('Thuế', 163, y, { align: 'right' }); pdf.text('Thành tiền', 193, y, { align: 'right' }); y += 12 }
  y += 5; pdf.setFontSize(9); columns()
  for (const [i, line] of lines.entries()) {
    const name = pdf.splitTextToSize(`${i + 1}. ${line.material_name || line.description}`, 83)
    const height = Math.max(10, name.length * 5 + 4)
    if (y + height > 265) { pdf.addPage(); y = 20; columns() }
    pdf.text(name, 17, y); pdf.text(`${fmtNum(line.qty)} ${line.unit ?? ''}`, 116, y, { align: 'right' })
    pdf.text(fmtNum(line.unit_price), 145, y, { align: 'right' }); pdf.text(`${fmtNum(line.tax_rate)}%`, 163, y, { align: 'right' })
    pdf.text(fmtNum(line.qty * (line.unit_price ?? 0) * (1 + (line.tax_rate ?? 0) / 100)), 193, y, { align: 'right' })
    y += height; pdf.setDrawColor(225, 230, 236); pdf.line(15, y - 4, 195, y - 4)
  }
  if (y > 235) { pdf.addPage(); y = 20 }
  const totals = purchaseTotals(lines); pdf.setFontSize(11)
  for (const [label, value] of [['Trước thuế', totals.subtotal], ['Thuế', totals.tax], ['Tổng cộng', totals.total]] as const) { pdf.text(`${label}: ${fmtMoney(value)}`, 195, y + 5, { align: 'right' }); y += 8 }
  pdf.save(`${String(head.code).replace(/[^\w-]/g, '_')}.pdf`)
}
