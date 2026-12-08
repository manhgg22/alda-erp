// Tài chính – dùng chung: gọi RPC fin_*, nhãn trạng thái, liên kết chứng từ.
import { supabase, translateError } from './supabase'
import { ErpLink } from '../components/ErpStatus'
import type { Row } from '../components/ListPage'

export type Kind = 'sales' | 'purchase'

export async function finRpc<T>(fn: string, args: object = {}): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args)
  if (error) throw new Error(translateError(error.message))
  return data as T
}

export const KIND_LABEL: Record<Kind, string> = { sales: 'Bán ra (AR)', purchase: 'Mua vào (AP)' }
export const INVOICE_DOCTYPE: Record<Kind, string> = { sales: 'Sales Invoice', purchase: 'Purchase Invoice' }
export const SOURCE_LABEL: Record<string, string> = {
  term: 'Theo đợt thu', manual: 'Nhập tay', sales_order: 'Đơn bán', delivery_note: 'Phiếu giao',
  purchase_receipt: 'Phiếu nhận hàng', erpnext: 'Lập trong ERPNext',
}
export const SOURCE_DOCTYPE: Record<string, string> = {
  sales_order: 'Sales Order', delivery_note: 'Delivery Note', purchase_receipt: 'Purchase Receipt',
}
export const METHOD_LABEL: Record<string, string> = { bank: 'Chuyển khoản', cash: 'Tiền mặt' }
export const DIRECTION_LABEL: Record<string, string> = { receive: 'Phiếu thu', pay: 'Phiếu chi' }

type Tone = 'gray' | 'amber' | 'green' | 'blue' | 'red' | 'violet'
type StatusMap = Record<string, [string, Tone]>
const SYNC: StatusMap = {
  posting: ['Đang ghi sổ ERPNext', 'violet'], failed: ['ERPNext từ chối', 'red'],
  cancelling: ['Đang huỷ', 'violet'], cancelled: ['Đã huỷ', 'gray'],
}
// Khác nhãn dùng chung ở lib/format (ở đó "partial" = nhận hàng một phần)
export const INVOICE_STATUS: StatusMap = {
  unpaid: ['Chưa thanh toán', 'amber'], partial: ['Thanh toán một phần', 'blue'], overdue: ['Quá hạn', 'red'],
  paid: ['Đã thanh toán', 'green'], submitted: ['Đã ghi sổ', 'green'], ...SYNC,
}
export const PAYMENT_STATUS: StatusMap = { posted: ['Đã ghi sổ', 'green'], ...SYNC }
export const TERM_STATE: StatusMap = {
  waiting: ['Chưa đến hạn', 'gray'], due: ['Đến hạn', 'amber'], overdue: ['Quá hạn', 'red'], paid: ['Đã thu đủ', 'green'],
}

export const statusLabel = (map: StatusMap, v: string) => map[v]?.[0] ?? v
export const statusOptions = (map: StatusMap, keys = Object.keys(map)) => keys.map((value) => ({ value, label: map[value][0] }))

export function FinBadge({ map, value }: { map: StatusMap; value?: string | null }) {
  if (!value) return <span className="muted">—</span>
  const [label, tone] = map[value] ?? [value, 'gray']
  return <span className={`badge badge-${tone}`} data-status={value}>● {label}</span>
}

/** Liên kết ERPNext đặt trong dòng bảng bấm được: không kích hoạt click của dòng */
export function Erp({ doctype, name }: { doctype?: string; name?: string | null }) {
  if (!name) return <span className="muted">—</span>
  return <span onClick={(e) => e.stopPropagation()}><ErpLink doctype={doctype} name={name}>{name} ↗</ErpLink></span>
}

/** Yêu cầu đang gửi / bị từ chối chưa có bản sao ERPNext → định danh bằng id web; còn lại bằng số chứng từ ERPNext */
export async function loadInvoices(kind: Kind): Promise<Row[]> {
  const rows = await finRpc<Row[]>('fin_invoice_list', { p_kind: kind })
  return rows.map((r) => {
    const pending = r.status === 'posting' || r.status === 'failed'
    return {
      ...r, kind, request_id: r.id, id: String(pending ? r.id : r.erp_name),
      debt: Math.abs(Number(r.outstanding ?? 0)) > 0.5 ? 'open' : 'none',
    }
  })
}

export async function loadPayments(): Promise<Row[]> {
  const rows = await finRpc<Row[]>('fin_payment_list')
  return rows.map((r) => ({ ...r, request_id: r.id, id: String(r.id ?? r.erp_name) }))
}

export const sum = (rows: Row[], key: string) => rows.reduce((s, r) => s + Number(r[key] ?? 0), 0)
