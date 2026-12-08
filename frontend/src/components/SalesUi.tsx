// Thành phần dùng chung của Bán hàng / CRM.
import { useEffect, useState, type ReactNode } from 'react'
import { useOutletContext } from 'react-router-dom'
import { supabase, translateError } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { fmtMoney } from '../lib/format'
import { SALES_STATUS } from '../lib/sales'
import { ErrorBox, Field, Modal, Tabs } from './ui'

export type Any = any // eslint-disable-line @typescript-eslint/no-explicit-any

export const errText = (e: unknown) => {
  const msg = (e as { message?: string })?.message ?? String(e)
  const missing = /Could not find the function public\.(\w+)/.exec(msg)
  if (missing) return `Máy chủ chưa có hàm ${missing[1]} — cần áp migration 20261209000610_sales_crm_rpc.sql vào cơ sở dữ liệu.`
  return translateError(msg)
}

export async function rpc<T = Any>(fn: string, args: object): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args)
  if (error) throw error
  return data as T
}

/** Chờ một truy vấn Supabase, ném lỗi nếu có */
export async function read<T = Any>(q: PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T> {
  const { data, error } = await q
  if (error) throw error
  return data as T
}

/**
 * Quyền thấy giá bán — khớp sales_can_price() trong DB: sales:view VÀ sales.prices:view.
 * (Module 'prices' là giá MUA; DB tách riêng giá bán ở 'sales.prices'.)
 */
export function useCanPrice() {
  const { can } = useAuth()
  return can('sales') && can('sales.prices')
}

export function SalesBadge({ value, map = SALES_STATUS }: { value?: string | null; map?: typeof SALES_STATUS }) {
  if (!value) return <span className="muted">—</span>
  const [label, color] = map[value] ?? [value, 'gray']
  return <span className={`badge badge-${color}`} data-status={value}>● {label}</span>
}

export const SALES_TABS = [
  { label: 'CRM', to: '/sales/crm' },
  { label: 'Báo giá', to: '/sales/quotes' },
  { label: 'Hợp đồng', to: '/sales/contracts' },
  { label: 'Đơn bán', to: '/sales/orders' },
  { label: 'Khách hàng', to: '/sales/customers' },
]

export const SalesNav = ({ active }: { active: string }) => <Tabs items={SALES_TABS.map((t) => ({ ...t, active: t.label === active }))} />

/** Đưa số chứng từ lên breadcrumb thanh trên */
export function useDocumentCode(code?: string | null) {
  const ctx = useOutletContext<{ setDocumentCode: (c: string) => void } | null>()
  const set = ctx?.setDocumentCode
  useEffect(() => { set?.(code ?? ''); return () => set?.('') }, [code, set])
}

export function Info({ label, children }: { label: string; children: ReactNode }) {
  return <div><div className="muted small">{label}</div><div>{children == null || children === '' ? '—' : children}</div></div>
}

export function InfoGrid({ children }: { children: ReactNode }) {
  return <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))', gap: 12 }}>{children}</div>
}

export function Section({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) {
  return <section className="panel pad mb">
    <div className="row between gap mb wrap"><h2>{title}</h2><div className="row gap-s wrap">{actions}</div></div>
    {children}
  </section>
}

export const NoPrice = ({ what = 'Dòng hàng và giá' }: { what?: string }) =>
  <div className="muted">🔒 {what} chỉ hiển thị cho người có quyền xem giá bán.</div>

/** Bảng dòng hàng có giá — CHỈ dựng khi người dùng được xem giá (RLS cũng chặn đọc dòng). */
export function MoneyLines({ lines, subtotal, vatTotal, total }: { lines: Any[]; subtotal?: number; vatTotal?: number; total?: number }) {
  return <div className="table-wrap">
    <table>
      <thead><tr><th>#</th><th>Hàng hoá</th><th>ĐVT</th><th className="right">SL</th><th className="right">Đơn giá</th><th className="right">CK %</th><th className="right">VAT %</th><th className="right">Thành tiền (chưa VAT)</th></tr></thead>
      <tbody>{lines.map((l, i) => <tr key={l.id}>
        <td>{i + 1}</td><td>{l.description}{l.specs && <div className="muted small">{l.specs}</div>}</td><td>{l.unit}</td>
        <td className="right">{Number(l.qty).toLocaleString('vi-VN')}</td><td className="right">{fmtMoney(l.unit_price)}</td>
        <td className="right">{Number(l.discount_pct)}</td><td className="right">{Number(l.vat_rate)}</td><td className="right">{fmtMoney(l.amount)}</td>
      </tr>)}</tbody>
      <tfoot>
        <tr><td colSpan={7} className="right">Tiền hàng</td><td className="right">{fmtMoney(subtotal)}</td></tr>
        <tr><td colSpan={7} className="right">Thuế VAT</td><td className="right">{fmtMoney(vatTotal)}</td></tr>
        <tr><td colSpan={7} className="right"><b>Tổng thanh toán</b></td><td className="right"><b>{fmtMoney(total)}</b></td></tr>
      </tfoot>
    </table>
  </div>
}

export function ReasonModal({ title, required = true, onClose, onSubmit }: {
  title: string; required?: boolean; onClose: () => void; onSubmit: (reason: string) => Promise<void>
}) {
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  async function submit() {
    setBusy(true); setError(null)
    try { await onSubmit(reason.trim()) } catch (e) { setError(errText(e)); setBusy(false) }
  }
  return <Modal title={title} onClose={onClose} footer={<>
    <button className="btn" onClick={onClose}>Đóng</button>
    <button className="btn primary" disabled={busy || (required && !reason.trim())} onClick={submit}>Xác nhận</button>
  </>}>
    <ErrorBox error={error} />
    <Field label="Lý do" required={required}><textarea rows={3} autoFocus value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
  </Modal>
}
