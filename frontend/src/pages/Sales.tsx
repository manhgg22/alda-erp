// Bán hàng: danh sách (ListPage) + chi tiết hợp đồng, đơn bán, khách hàng.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { fmtDate, fmtDateTime, fmtMoney, fmtNum } from '../lib/format'
import { TERM_STATUS, TERM_TRIGGERS, canApproveHits, salesColumns, type ApprovalHit } from '../lib/sales'
import { salesContracts, salesCustomers, salesOrders, salesQuotes } from '../config/lists'
import { ListPage, type ListConfig } from '../components/ListPage'
import { Empty, ErrorBox, Field, Modal } from '../components/ui'
import { ErpLink } from '../components/ErpStatus'
import {
  Info, InfoGrid, MoneyLines, NoPrice, ReasonModal, SalesBadge, SalesNav, Section, errText, read, rpc, useCanPrice, useDocumentCode, type Any,
} from '../components/SalesUi'

/** /sales — giữ liên kết cũ (hợp đồng) và liên kết thông báo ?lead=<id> */
export function SalesHome() {
  const [params] = useSearchParams()
  const lead = params.get('lead')
  return <Navigate to={lead ? `/sales/crm/${lead}` : '/sales/contracts'} replace />
}

const LISTS = { quotes: [salesQuotes, 'Báo giá'], contracts: [salesContracts, 'Hợp đồng'], orders: [salesOrders, 'Đơn bán'] } as const

export function SalesList({ kind }: { kind: keyof typeof LISTS }) {
  const canPrice = useCanPrice()
  const [build, active] = LISTS[kind]
  const cfg: ListConfig = useMemo(() => build(canPrice), [build, canPrice])
  return <ListPage key={kind} cfg={cfg} active={active} />
}

export const CustomerList = () => <ListPage cfg={salesCustomers} active="Khách hàng" />

/** Tải một chứng từ + dữ liệu kèm theo, có trạng thái tải / lỗi / thao tác */
function useLoad<T>(fetcher: () => Promise<T>) {
  const [data, setData] = useState<T | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const load = useCallback(async () => {
    setError(null)
    try { setData(await fetcher()) } catch (e) { setError(errText(e)) } finally { setLoading(false) }
  }, [fetcher])
  useEffect(() => { setLoading(true); load() }, [load])
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true); setError(null)
    try { await fn(); await load() } catch (e) { setError(errText(e)) } finally { setBusy(false) }
  }
  return { data, loading, busy, error, load, run }
}

/* ===================== HỢP ĐỒNG ===================== */
export function ContractDetailPage() {
  const { id = '' } = useParams()
  const { can, profile } = useAuth()
  const canPrice = useCanPrice()
  const [editing, setEditing] = useState(false)
  const [asking, setAsking] = useState<'reject' | 'cancel' | null>(null)

  const fetcher = useCallback(async () => {
    const doc = await read(supabase.from('sales_contracts_v').select(salesColumns(canPrice).contract).eq('id', id).maybeSingle())
    // Dòng hàng, đợt thanh toán, phụ lục: bảng có giá — chỉ đọc khi được xem giá
    if (!doc || !canPrice) return { doc, lines: [] as Any[], terms: [] as Any[], amendments: [] as Any[] }
    const [lines, terms, amendments] = await Promise.all([
      read<Any[]>(supabase.from('sales_contract_lines').select('*').eq('contract_id', id).order('seq')),
      read<Any[]>(supabase.from('contract_payment_terms').select('*').eq('contract_id', id).order('seq')),
      read<Any[]>(supabase.from('sales_contract_amendments').select('id,code,no,title,status,new_value,approved_at').eq('contract_id', id).order('no')),
    ])
    return { doc, lines, terms, amendments }
  }, [id, canPrice])
  const { data, loading, busy, error, load, run } = useLoad(fetcher)
  useDocumentCode(data?.doc?.code)

  if (loading) return <div className="loading">Đang tải…</div>
  const c = data?.doc
  if (!c) return <div className="page"><ErrorBox error={error} /><Empty text="Không tìm thấy hợp đồng" /></div>

  const s: string = c.status
  const upd = can('sales', 'edit')
  const action = (name: string, reason?: string) => rpc('sales_contract_action', { p_id: id, p_action: name, p_reason: reason || null })
  const approve = s === 'pending' && canPrice && canApproveHits(profile?.role_id, can('sales', 'approve'), c.approval_hits)
  const btn = (label: string, onClick: () => void, cls = '') => <button className={`btn ${cls}`} disabled={busy} onClick={onClick}>{label}</button>

  return (
    <div className="page">
      <SalesNav active="Hợp đồng" />
      <div className="page-head">
        <div className="row gap wrap"><h1>{c.code} · {c.title}</h1><SalesBadge value={s} />{c.expiring_soon && <span className="badge badge-amber">● Sắp hết hạn</span>}</div>
        <div className="row gap-s wrap">
          {upd && canPrice && (s === 'draft' || s === 'rejected') && <>{btn('Sửa', () => setEditing(true))}{btn('Gửi duyệt', () => run(() => action('submit')), 'primary')}</>}
          {approve && <>{btn('Duyệt', () => { if (window.confirm('Duyệt hợp đồng? Hệ thống sẽ tạo mã đơn và đơn bán.')) run(() => action('approve')) }, 'primary')}{btn('Từ chối', () => setAsking('reject'), 'danger')}</>}
          {upd && s === 'pending' && btn('Rút lại', () => run(() => action('recall')))}
          {upd && ['draft', 'rejected', 'pending'].includes(s) && btn('Huỷ hợp đồng', () => setAsking('cancel'), 'danger')}
          {can('sales', 'approve') && s === 'active' && btn('Đóng hợp đồng', () => { if (window.confirm('Đóng hợp đồng này?')) run(() => action('close')) })}
        </div>
      </div>
      <ErrorBox error={error} />
      {c.reject_reason && <div className="error-box">{c.reject_reason}</div>}
      {canPrice && s === 'pending' && c.approval_hits?.length > 0 && <div className="info-box"><b>Cần duyệt:</b>
        <ul>{(c.approval_hits as ApprovalHit[]).map((h, i) => <li key={i}>{h.name} — {h.detail}</li>)}</ul></div>}

      <Section title="Thông tin hợp đồng">
        <InfoGrid>
          <Info label="Khách hàng"><Link to={`/sales/customers/${c.customer_id}`}>{c.customer_name}</Link></Info>
          <Info label="Loại">{c.kind}</Info>
          <Info label="Báo giá">{c.quote_id && <Link to={`/sales/quotes/${c.quote_id}`}>{c.quote_code}</Link>}</Info>
          <Info label="Mã đơn">{c.project_code && <span className="code">{c.project_code}</span>}</Info>
          <Info label="Đơn bán">{c.sales_order_id && <Link to={`/sales/orders/${c.sales_order_id}`}>{c.sales_order_code}</Link>}</Info>
          <Info label="Ngày ký">{fmtDate(c.signed_date)}</Info>
          <Info label="Hạn giao">{fmtDate(c.delivery_date)}</Info>
          <Info label="Hiệu lực">{c.valid_from || c.valid_to ? `${fmtDate(c.valid_from)} – ${fmtDate(c.valid_to)}` : null}</Info>
          <Info label="Điều kiện giao">{c.delivery_terms}</Info>
          {canPrice && <Info label="Điều kiện thanh toán">{c.payment_terms_text}</Info>}
          <Info label="Bảo hành">{c.warranty}</Info>
          <Info label="Phụ trách">{c.owner_name}</Info>
          <Info label="Duyệt">{c.approved_at && `${c.approved_by_name ?? ''} · ${fmtDateTime(c.approved_at)}`}</Info>
          {canPrice && <Info label="Giá trị hợp đồng"><b>{fmtMoney(c.value)}</b></Info>}
          <Info label="Ghi chú">{c.note}</Info>
        </InfoGrid>
      </Section>

      <Section title="Dòng hàng">
        {!canPrice ? <NoPrice /> : <MoneyLines lines={data.lines} subtotal={c.subtotal} vatTotal={c.vat_total} total={c.value} />}
      </Section>

      {canPrice && <Section title="Đợt thanh toán">
        <div className="table-wrap"><table>
          <thead><tr><th>#</th><th>Đợt</th><th>Mốc</th><th className="right">%</th><th className="right">Số tiền</th><th>Đến hạn</th><th>Trạng thái</th><th /></tr></thead>
          <tbody>{data.terms.map((t) => <tr key={t.id}>
            <td>{t.seq}</td><td>{t.name}</td><td>{TERM_TRIGGERS[t.trigger_event] ?? t.trigger_event}</td><td className="right">{t.percent ?? '—'}</td>
            <td className="right">{fmtMoney(t.amount)}</td><td>{fmtDate(t.due_date)}</td><td><SalesBadge value={t.status} map={TERM_STATUS} /></td>
            <td>{upd && s === 'active' && t.status === 'pending' && <button className="btn sm" disabled={busy}
              onClick={() => { if (window.confirm(`Ghi nhận mốc "${t.name}" đã xảy ra hôm nay?`)) run(() => rpc('sales_payment_term_trigger', { p_term: t.id })) }}>Mốc đã xảy ra</button>}</td>
          </tr>)}</tbody>
        </table></div>
        {data.terms.length === 0 && <div className="muted">Chưa có đợt thanh toán.</div>}
      </Section>}

      {canPrice && data.amendments.length > 0 && <Section title="Phụ lục hợp đồng">
        <table><thead><tr><th>Mã</th><th>Số</th><th>Nội dung</th><th className="right">Giá trị mới</th><th>Trạng thái</th></tr></thead>
          <tbody>{data.amendments.map((a) => <tr key={a.id}><td className="code">{a.code}</td><td>{a.no}</td><td>{a.title}</td>
            <td className="right">{fmtMoney(a.new_value)}</td><td><SalesBadge value={a.status} /></td></tr>)}</tbody></table>
      </Section>}

      {editing && <ContractForm contract={c} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); load() }} />}
      {asking && <ReasonModal title={asking === 'reject' ? 'Từ chối hợp đồng' : 'Huỷ hợp đồng'} required={asking === 'reject'} onClose={() => setAsking(null)}
        onSubmit={async (reason) => { await action(asking, reason); setAsking(null); await load() }} />}
    </div>
  )
}

/** Sửa phần đầu hợp đồng nháp; dòng hàng & đợt thanh toán giữ nguyên theo báo giá (p_lines, p_terms = null). */
function ContractForm({ contract, onClose, onSaved }: { contract: Any; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<Any>(() => Object.fromEntries(['title', 'kind', 'signed_date', 'delivery_date', 'valid_from', 'valid_to', 'delivery_terms', 'payment_terms_text', 'warranty', 'note']
    .map((k) => [k, contract[k] ?? ''])))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const input = (key: string, label: string, type = 'text') => <Field label={label}><input type={type} value={f[key]} onChange={(e) => setF({ ...f, [key]: e.target.value })} /></Field>
  async function save() {
    setBusy(true); setError(null)
    try { await rpc('sales_contract_save', { p_id: contract.id, p_head: f, p_lines: null, p_terms: null }); onSaved() }
    catch (e) { setError(errText(e)); setBusy(false) }
  }
  return <Modal title={`Sửa ${contract.code}`} wide onClose={onClose} footer={<>
    <button className="btn" onClick={onClose}>Huỷ</button><button className="btn primary" disabled={busy} onClick={save}>Lưu</button></>}>
    <ErrorBox error={error} />
    <div className="form-grid">
      {input('title', 'Tên hợp đồng')}{input('kind', 'Loại hợp đồng')}{input('signed_date', 'Ngày ký', 'date')}{input('delivery_date', 'Hạn giao', 'date')}
      {input('valid_from', 'Hiệu lực từ', 'date')}{input('valid_to', 'Hiệu lực đến', 'date')}{input('delivery_terms', 'Điều kiện giao')}
      {input('payment_terms_text', 'Điều kiện thanh toán')}{input('warranty', 'Bảo hành')}{input('note', 'Ghi chú')}
    </div>
  </Modal>
}

/* ===================== ĐƠN BÁN ===================== */
export function OrderDetailPage() {
  const { id = '' } = useParams()
  const canPrice = useCanPrice()
  const fetcher = useCallback(async () => {
    const doc = await read(supabase.from('sales_orders_v').select(salesColumns(canPrice).order).eq('id', id).maybeSingle())
    const lines = doc && canPrice ? await read<Any[]>(supabase.from('sales_order_lines').select('*').eq('order_id', id).order('seq')) : []
    const deliveries = doc ? await read<Any[]>(supabase.from('sales_deliveries_v')
      .select('id,code,status,planned_date,qty_total,driver_name,vehicle_no,received_by,received_at,erp_name').eq('sales_order_id', id).order('created_at')) : []
    return { doc, lines, deliveries }
  }, [id, canPrice])
  const { data, loading, error } = useLoad(fetcher)
  useDocumentCode(data?.doc?.code)

  if (loading) return <div className="loading">Đang tải…</div>
  const o = data?.doc
  if (!o) return <div className="page"><ErrorBox error={error} /><Empty text="Không tìm thấy đơn bán" /></div>

  return (
    <div className="page">
      <SalesNav active="Đơn bán" />
      <div className="page-head"><div className="row gap wrap"><h1>{o.code} · {o.customer_name}</h1><SalesBadge value={o.status} /></div></div>
      <ErrorBox error={error} />
      {canPrice && o.erp_error && <div className="error-box">ERPNext: {o.erp_error}</div>}
      <Section title="Thông tin đơn">
        <InfoGrid>
          <Info label="Mã đơn">{o.project_code && <span className="code">{o.project_code}</span>}</Info>
          <Info label="Khách hàng"><Link to={`/sales/customers/${o.customer_id}`}>{o.customer_name}</Link></Info>
          <Info label="Hợp đồng">{o.contract_id && <Link to={`/sales/contracts/${o.contract_id}`}>{o.contract_code}</Link>}</Info>
          <Info label="Ngày đặt">{fmtDate(o.order_date)}</Info>
          <Info label="Hạn giao">{fmtDate(o.due_date)}</Info>
          <Info label="Đã giao">{fmtNum(o.delivered_total)} / {fmtNum(o.qty_total)}</Info>
          <Info label="Điều kiện giao">{o.delivery_terms}</Info>
          <Info label="Giao tới">{o.ship_to}</Info>
          {canPrice && <Info label="Giá trị (gồm VAT)"><b>{fmtMoney(o.total)}</b></Info>}
          {canPrice && <Info label="ERPNext">{o.erp_name ? <ErpLink doctype="Sales Order" name={o.erp_name}>{o.erp_name} ↗</ErpLink> : o.erp_status === 'posting' ? 'Đang gửi…' : null}</Info>}
          <Info label="Ghi chú">{o.note}</Info>
        </InfoGrid>
      </Section>
      <Section title="Dòng hàng">
        {!canPrice ? <NoPrice /> : <>
          <MoneyLines lines={data.lines} subtotal={o.subtotal} vatTotal={o.vat_total} total={o.total} />
          <div className="muted small mt">Đã giao theo dòng: {data.lines.map((l) => `${l.description}: ${fmtNum(l.delivered_qty)}/${fmtNum(l.qty)}`).join(' · ')}</div>
        </>}
      </Section>
      <Section title="Phiếu giao hàng">
        {data.deliveries.length === 0 ? <div className="muted">Chưa có phiếu giao (hoặc bạn không có quyền xem giao hàng).</div> : <div className="table-wrap"><table>
          <thead><tr><th>Số phiếu</th><th>Ngày dự kiến</th><th className="right">SL</th><th>Lái xe / xe</th><th>Người nhận</th><th>Trạng thái</th></tr></thead>
          <tbody>{data.deliveries.map((d) => <tr key={d.id}><td className="code">{d.code}</td><td>{fmtDate(d.planned_date)}</td><td className="right">{fmtNum(d.qty_total)}</td>
            <td>{[d.driver_name, d.vehicle_no].filter(Boolean).join(' · ') || '—'}</td><td>{d.received_by ?? '—'}</td><td><SalesBadge value={d.status} /></td></tr>)}</tbody>
        </table></div>}
      </Section>
    </div>
  )
}

/* ===================== KHÁCH HÀNG ===================== */
export function CustomerDetailPage() {
  const { id = '' } = useParams()
  const canPrice = useCanPrice()
  const nav = useNavigate()
  const fetcher = useCallback(async () => {
    const cols = salesColumns(canPrice)
    const of = (view: string, select: string) => read<Any[]>(supabase.from(view).select(select).eq('customer_id', id).order('created_at', { ascending: false }).limit(200))
    const [partner, leads, quotes, contracts, orders] = await Promise.all([
      read(supabase.from('partners_v').select('*').eq('id', id).maybeSingle()),
      of('sales_leads_v', cols.lead), of('sales_quotes_v', cols.quote), of('sales_contracts_v', cols.contract), of('sales_orders_v', cols.order),
    ])
    return { partner, leads, quotes, contracts, orders }
  }, [id, canPrice])
  const { data, loading, error } = useLoad(fetcher)
  useDocumentCode(data?.partner?.code)

  if (loading) return <div className="loading">Đang tải…</div>
  const p = data?.partner
  if (!p) return <div className="page"><ErrorBox error={error} /><Empty text="Không tìm thấy khách hàng" /></div>

  const hidden = <span className="muted" title="Không có quyền xem">🔒</span>
  const sens = (v: string | null) => (p.sensitive_visible ? v : hidden)
  // Chưa có bảng liên hệ riêng: gộp người liên hệ chính của đối tác với người liên hệ trên các yêu cầu khách
  const contacts = new Map<string, Any>()
  for (const x of [p.contact_name || p.phone || p.email ? { ...p, source: 'Liên hệ chính' } : null, ...data.leads.map((l) => (l.contact_name || l.phone ? { ...l, source: l.code } : null))]) {
    if (!x) continue
    const key = `${x.contact_name ?? ''}|${x.phone ?? ''}`.toLowerCase()
    if (!contacts.has(key)) contacts.set(key, x)
  }

  const docs: { title: string; rows: Any[]; to: string; date: string; money: string }[] = [
    { title: 'Yêu cầu khách', rows: data.leads, to: '/sales/crm', date: 'created_at', money: 'estimated_value' },
    { title: 'Báo giá', rows: data.quotes, to: '/sales/quotes', date: 'quote_date', money: 'total' },
    { title: 'Hợp đồng', rows: data.contracts, to: '/sales/contracts', date: 'signed_date', money: 'value' },
    { title: 'Đơn bán', rows: data.orders, to: '/sales/orders', date: 'order_date', money: 'total' },
  ]

  return (
    <div className="page">
      <SalesNav active="Khách hàng" />
      <div className="page-head"><h1>{p.code ? `${p.code} · ` : ''}{p.name}</h1></div>
      <ErrorBox error={error} />
      <Section title="Thông tin khách hàng">
        <InfoGrid>
          <Info label="Mã số thuế">{sens(p.tax_code)}</Info>
          <Info label="Địa chỉ">{p.address}</Info>
          <Info label="Thành phố">{sens(p.city)}</Info>
          <Info label="Tỉnh/thành">{sens(p.province)}</Info>
          <Info label="Trạng thái">{p.active ? 'Hoạt động' : 'Ngừng'}</Info>
        </InfoGrid>
      </Section>
      <Section title="Liên hệ">
        {contacts.size === 0 ? <div className="muted">{p.sensitive_visible ? 'Chưa có người liên hệ.' : '🔒 Không có quyền xem liên hệ của đối tác.'}</div> : <table>
          <thead><tr><th>Người liên hệ</th><th>Điện thoại</th><th>Email</th><th>Nguồn</th></tr></thead>
          <tbody>{[...contacts.values()].map((x, i) => <tr key={i}><td>{x.contact_name ?? '—'}</td><td>{x.phone ?? '—'}</td><td>{x.email ?? '—'}</td><td>{x.source}</td></tr>)}</tbody>
        </table>}
      </Section>
      {docs.map((d) => <Section key={d.title} title={`${d.title} (${d.rows.length})`}>
        {d.rows.length === 0 ? <div className="muted">Chưa có.</div> : <div className="table-wrap"><table>
          <thead><tr><th>Số</th><th>Nội dung</th><th>Mã đơn</th><th>Ngày</th>{canPrice && <th className="right">Giá trị</th>}<th>Trạng thái</th></tr></thead>
          <tbody>{d.rows.map((r) => <tr key={r.id} className="clickable" onClick={() => nav(`${d.to}/${r.id}`)}>
            <td className="code">{r.code}</td><td>{r.title ?? r.note ?? '—'}</td><td className="code">{r.project_code ?? '—'}</td><td>{fmtDate(r[d.date])}</td>
            {canPrice && <td className="right">{fmtMoney(r[d.money])}</td>}<td><SalesBadge value={r.status} /></td>
          </tr>)}</tbody>
        </table></div>}
      </Section>)}
    </div>
  )
}
