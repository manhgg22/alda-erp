// Hằng số & hàm thuần cho Bán hàng / CRM — bám theo migration 20261209000600 / 000610.

type Tone = 'gray' | 'amber' | 'green' | 'blue' | 'red' | 'violet'

/** Nhãn trạng thái riêng của Bán hàng (khác nhãn chung: "sent" = đã gửi KHÁCH, không phải NCC) */
export const SALES_STATUS: Record<string, [string, Tone]> = {
  new: ['Mới tiếp nhận', 'amber'], quoting: ['Đang báo giá', 'violet'], won: ['Thắng', 'green'], lost: ['Thua', 'red'],
  draft: ['Nháp', 'gray'], pending: ['Chờ duyệt', 'amber'], approved: ['Đã duyệt', 'green'], rejected: ['Từ chối', 'red'],
  sent: ['Đã gửi khách', 'blue'], superseded: ['Đã có bản mới', 'gray'], cancelled: ['Đã huỷ', 'gray'],
  active: ['Đang hiệu lực', 'green'], expired: ['Hết hạn', 'gray'], closed: ['Đã đóng', 'blue'],
  confirmed: ['Đã xác nhận', 'green'], producing: ['Đang sản xuất', 'violet'], delivered: ['Đã giao', 'blue'],
  ready: ['Chờ xuất phát', 'amber'], shipping: ['Đang giao', 'violet'],
  due: ['Tới hạn thu', 'amber'], invoiced: ['Đã xuất hoá đơn', 'blue'], paid: ['Đã thu', 'green'],
}

/** Nhãn đợt thanh toán: "pending" ở đây là chưa tới mốc, không phải chờ duyệt */
export const TERM_STATUS: Record<string, [string, Tone]> = { ...SALES_STATUS, pending: ['Chưa tới mốc', 'gray'] }

export const statusOptions = (...values: string[]) => values.map((value) => ({ value, label: SALES_STATUS[value]?.[0] ?? value }))

export const LEAD_STAGES = ['new', 'quoting', 'won', 'lost', 'cancelled'] as const

export const LEAD_SOURCES: Record<string, string> = {
  zalo: 'Zalo', phone: 'Điện thoại', email: 'Email', contractor: 'Nhà thầu', walk_in: 'Gặp trực tiếp', website: 'Website', other: 'Khác',
}

export const ACTIVITY_KINDS: Record<string, string> = {
  note: 'Ghi chú', call: 'Gọi điện', zalo: 'Zalo', email: 'Email', meeting: 'Gặp mặt', status: 'Trạng thái', system: 'Hệ thống',
}

export const SPEC_FIELDS: [string, string][] = [
  ['capacity_l', 'Dung tích (lít)'], ['pressure_bar', 'Áp suất (bar)'], ['material', 'Vật liệu'], ['standard', 'Tiêu chuẩn'], ['temperature', 'Nhiệt độ'],
]

export const TERM_TRIGGERS: Record<string, string> = {
  contract_signed: 'Khi ký hợp đồng', before_delivery: 'Trước khi giao', delivered: 'Sau khi giao', acceptance: 'Nghiệm thu',
  warranty_end: 'Hết bảo hành', date: 'Ngày cố định', other: 'Khác',
}

export const VAT_RATES = [0, 5, 8, 10]

/**
 * Cột đọc từ view. Người không được xem giá thì KHÔNG yêu cầu cột tiền — và cả `approval_hits`
 * (chi tiết quy tắc duyệt có chứa số tiền) cùng điều khoản thanh toán dạng chữ.
 */
export function salesColumns(canPrice: boolean) {
  const pick = (open: string, money: string) => (canPrice ? `${open},${money}` : open)
  return {
    lead: pick('id,code,source,source_ref,customer_id,customer_name,customer_known,contact_name,phone,email,address,title,product_id,product_code,product_name,qty,specs,requirement,expected_date,owner_id,owner_name,respond_by,status,lost_reason,project_id,project_code,won_at,closed_at,created_at,updated_at,overdue,quote_count,last_activity_at',
      'estimated_value'),
    quote: pick('id,code,root_id,prev_id,version,lead_id,lead_code,customer_id,customer_name,project_id,project_code,title,contact_name,quote_date,valid_until,delivery_days,delivery_terms,warranty,note,status,needs_approval,submitted_at,approved_at,approved_by_name,reject_reason,sent_at,won_at,lost_reason,owner_id,owner_name,created_at,updated_at,erp_name,erp_error,expired,line_count',
      'subtotal,vat_total,total,approval_hits,payment_terms'),
    contract: pick('id,code,title,customer_id,customer_name,kind,status,valid_from,valid_to,quote_id,quote_code,lead_id,project_id,project_code,signed_date,delivery_date,delivery_terms,warranty,note,owner_id,owner_name,submitted_at,reject_reason,approved_by_name,approved_at,activated_at,created_at,updated_at,sales_order_id,sales_order_code,amendment_count,amendment_pending,expiring_soon',
      'value,subtotal,vat_total,ordered_value,approval_hits,payment_terms_text'),
    order: pick('id,code,contract_id,contract_code,customer_id,customer_name,project_id,project_code,order_date,due_date,status,note,delivery_terms,ship_to,erp_name,erp_status,erp_error,created_at,qty_total,delivered_total',
      'subtotal,vat_total,total'),
  }
}

export interface LineInput { qty: number | string; unit_price: number | string; discount_pct: number | string; vat_rate: number | string }

/** Cùng công thức với sales_quote_recalc / sales_contract_recalc (làm tròn từng dòng). Chỉ để xem trước. */
export function lineAmounts(l: LineInput) {
  const amount = Math.round((Number(l.qty) * Number(l.unit_price) * (100 - Number(l.discount_pct))) / 100)
  const vat = Math.round((amount * Number(l.vat_rate)) / 100)
  return { amount, vat, total: amount + vat }
}

export function sumLines(lines: LineInput[]) {
  return lines.reduce((s, l) => {
    const x = lineAmounts(l)
    return { amount: s.amount + x.amount, vat: s.vat + x.vat, total: s.total + x.total }
  }, { amount: 0, vat: 0, total: 0 })
}

export interface ApprovalHit { name: string; detail: string; approver_role: string }

/** Khớp sales_can_approve(): admin, hoặc có sales:approve và đúng vai trò của MỌI quy tắc bị chạm. */
export function canApproveHits(role: string | undefined, hasApprove: boolean, hits: ApprovalHit[] | null | undefined) {
  return role === 'admin' || (hasApprove && (hits ?? []).every((h) => h.approver_role === role))
}

/** Nhật ký hệ thống có thể nêu tên quy tắc giá ("trên 2 tỷ", "biên lợi nhuận…") → cắt với người không xem giá. */
export const redactActivity = (body: string, canPrice: boolean) =>
  canPrice ? body : body.replace(/(gửi duyệt):.*$/s, '$1')
