// Nhãn, màu và hàm gọi RPC dùng chung cho các màn hình QC.
// Không dùng STATUS chung: ở phiếu kiểm "pending" nghĩa là "chưa đủ số liệu", không phải "chờ duyệt".
import { supabase, translateError } from './supabase'
import { useAuth } from './auth'
import { ErpLink } from '../components/ErpStatus'

type Tone = 'gray' | 'amber' | 'green' | 'blue' | 'red' | 'violet'
type Labels = Record<string, [string, Tone]>

export const QC_KIND: Record<string, string> = { incoming: 'Đầu vào', in_process: 'Trong quá trình', final: 'Cuối cùng' }
export const QC_TARGET: Record<string, string> = { doc_line: 'Dòng phiếu nhập', job_card: 'Công đoạn', work_order: 'Lệnh sản xuất', weld: 'Mối hàn' }
export const QC_METHOD: Record<string, string> = {
  hydro: 'Thử áp thuỷ lực', pneumatic: 'Thử kín khí', VT: 'Mắt thường (VT)', PT: 'Thẩm thấu (PT)', UT: 'Siêu âm (UT)', RT: 'Chụp phim (RT)',
  dimension: 'Kích thước', material: 'Vật tư',
}
export const QC_STATUS: Labels = { draft: ['Nháp', 'gray'], final: ['Đã chốt', 'blue'] }
export const QC_RESULT: Labels = { pending: ['Chưa đủ số liệu', 'amber'], pass: ['Đạt', 'green'], fail: ['Không đạt', 'red'] }
export const NCR_STATUS: Labels = {
  open: ['Đang mở', 'amber'], in_progress: ['Đang xử lý', 'violet'], pending_approval: ['Chờ duyệt nhân nhượng', 'amber'],
  closed: ['Đã đóng', 'blue'], cancelled: ['Đã huỷ', 'gray'],
}
export const NCR_DISPOSITION: Record<string, string> = { rework: 'Sửa lại', scrap: 'Loại bỏ', concession: 'Chấp nhận nhân nhượng' }

export const labelOptions = (m: Labels | Record<string, string>) =>
  Object.entries(m).map(([value, v]) => ({ value, label: Array.isArray(v) ? v[0] : v }))

export function QcBadge({ map, value }: { map: Labels; value?: string | null }) {
  if (!value) return <span className="muted">—</span>
  const [label, tone] = map[value] ?? [value, 'gray']
  return <span className={`badge badge-${tone}`}>● {label}</span>
}

/** Liên kết ERPNext; vai trò không có quyền erp (vd QC) chỉ thấy số chứng từ, tránh bấm vào trang 403 */
export function QcErpLink({ doctype, name }: { doctype: string; name: string }) {
  const { can } = useAuth()
  return can('erp') ? <ErpLink doctype={doctype} name={name} /> : <>{name}</>
}

export const qcError = (e: unknown) => translateError((e as { message?: string })?.message ?? String(e))

export async function qcRpc<T>(fn: string, args: object = {}): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args)
  if (error) throw error
  return data as T
}

/** Tabs dùng chung cho cả ListPage và các tab tự dựng */
export const QC_TABS = [
  { label: 'Phiếu kiểm', to: '/qc' },
  { label: 'Chờ kiểm', to: '/qc?tab=pending' },
  { label: 'Không phù hợp (NCR)', to: '/qc?tab=ncr' },
  { label: 'Mẫu kiểm', to: '/qc?tab=templates' },
]
