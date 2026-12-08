// Báo giá bán: chi tiết + tạo/sửa + luồng duyệt (sales_quote_save / sales_quote_check / sales_quote_action).
import { useCallback, useEffect, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { fmtDate, fmtDateTime, fmtMoney, todayVN } from '../lib/format'
import { TERM_TRIGGERS, VAT_RATES, canApproveHits, lineAmounts, salesColumns, sumLines, type ApprovalHit } from '../lib/sales'
import { Empty, ErrorBox, Field } from '../components/ui'
import { ErpLink } from '../components/ErpStatus'
import {
  Info, InfoGrid, MoneyLines, NoPrice, ReasonModal, SalesBadge, SalesNav, Section, errText, read, rpc, useCanPrice, useDocumentCode, type Any,
} from '../components/SalesUi'

export function QuoteDetailPage() {
  const { id = '' } = useParams()
  const { can, profile } = useAuth()
  const canPrice = useCanPrice()
  const nav = useNavigate()
  const [quote, setQuote] = useState<Any>(null)
  const [lines, setLines] = useState<Any[]>([])
  const [plan, setPlan] = useState<Any[]>([])
  const [hits, setHits] = useState<ApprovalHit[]>([])
  const [versions, setVersions] = useState<Any[]>([])
  const [contract, setContract] = useState<Any>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [asking, setAsking] = useState<'reject' | 'lost' | null>(null)
  useDocumentCode(quote?.code)

  const load = useCallback(async () => {
    setError(null)
    try {
      const q = await read(supabase.from('sales_quotes_v').select(salesColumns(canPrice).quote).eq('id', id).maybeSingle())
      setQuote(q)
      if (!q) return
      const [vs, ct] = await Promise.all([
        read<Any[]>(supabase.from('sales_quotes_v').select('id,code,version,status').eq('root_id', q.root_id ?? q.id).order('version')),
        read<Any[]>(supabase.from('sales_contracts_v').select('id,code,status').eq('quote_id', id).not('status', 'in', '(rejected,cancelled)').limit(1)),
      ])
      setVersions(vs); setContract(ct[0] ?? null)
      if (!canPrice) return
      const [ls, head] = await Promise.all([
        read<Any[]>(supabase.from('sales_quote_lines').select('*').eq('quote_id', id).order('seq')),
        read(supabase.from('sales_quotes').select('payment_plan').eq('id', id).single()),
      ])
      setLines(ls); setPlan(head.payment_plan ?? [])
      if (['draft', 'rejected'].includes(q.status)) {
        // Xem trước quy tắc sẽ bị chạm khi gửi duyệt; thiếu RPC thì không chặn trang.
        const { data } = await supabase.rpc('sales_quote_check', { p_id: id })
        setHits((data as ApprovalHit[] | null) ?? [])
      } else setHits(q.status === 'pending' ? q.approval_hits ?? [] : [])
    } catch (e) { setError(errText(e)) } finally { setLoading(false) }
  }, [id, canPrice])
  useEffect(() => { setLoading(true); load() }, [load])

  async function run(fn: () => Promise<unknown>) {
    setBusy(true); setError(null)
    try { await fn(); await load() } catch (e) { setError(errText(e)) } finally { setBusy(false) }
  }
  const action = (name: string, reason?: string) => rpc('sales_quote_action', { p_id: id, p_action: name, p_reason: reason ?? null })

  if (loading) return <div className="loading">Đang tải…</div>
  if (!quote) return <div className="page"><ErrorBox error={error} /><Empty text="Không tìm thấy báo giá" /></div>

  const s: string = quote.status
  const upd = can('sales', 'edit')
  const approve = s === 'pending' && canPrice && canApproveHits(profile?.role_id, can('sales', 'approve'), quote.approval_hits)
  const btn = (label: string, onClick: () => void, cls = '') => <button className={`btn ${cls}`} disabled={busy} onClick={onClick}>{label}</button>

  return (
    <div className="page">
      <SalesNav active="Báo giá" />
      <div className="page-head">
        <div className="row gap wrap"><h1>{quote.code} · {quote.title}</h1><SalesBadge value={s} />{quote.expired && <span className="badge badge-red">● Hết hiệu lực</span>}</div>
        <div className="row gap-s wrap">
          {upd && canPrice && (s === 'draft' || s === 'rejected') && <>{btn('Sửa', () => nav(`/sales/quotes/${id}/edit`))}{btn('Gửi duyệt', () => run(() => action('submit')), 'primary')}</>}
          {approve && <>{btn('Duyệt', () => run(() => action('approve')), 'primary')}{btn('Từ chối', () => setAsking('reject'), 'danger')}</>}
          {upd && s === 'pending' && btn('Rút lại', () => run(() => action('recall')))}
          {upd && s === 'approved' && btn('Gửi khách', () => run(() => action('send')), 'primary')}
          {upd && (s === 'approved' || s === 'sent') && btn('Khách đồng ý (chốt)', () => run(() => action('won')))}
          {contract ? btn(`Mở hợp đồng ${contract.code}`, () => nav(`/sales/contracts/${contract.id}`))
            : can('sales', 'create') && canPrice && ['approved', 'sent', 'won'].includes(s)
              && btn('Lập hợp đồng', () => run(async () => nav(`/sales/contracts/${await rpc<string>('sales_contract_from_quote', { p_quote: id })}`)), 'primary')}
          {upd && ['pending', 'approved', 'sent', 'rejected', 'lost'].includes(s)
            && btn('Tạo phiên bản mới', () => run(async () => nav(`/sales/quotes/${(await action('revise')).id}`)))}
          {upd && ['draft', 'pending', 'approved', 'sent', 'rejected'].includes(s) && btn('Thua', () => setAsking('lost'), 'danger')}
          {upd && (s === 'draft' || s === 'rejected') && btn('Huỷ', () => { if (window.confirm('Huỷ báo giá này?')) run(() => action('cancel')) }, 'danger')}
        </div>
      </div>
      <ErrorBox error={error} />
      {quote.reject_reason && <div className="error-box">Bị từ chối: {quote.reject_reason}</div>}
      {quote.lost_reason && <div className="error-box">Lý do thua: {quote.lost_reason}</div>}
      {canPrice && quote.erp_error && <div className="error-box">ERPNext: {quote.erp_error}</div>}
      {!quote.customer_id && quote.lead_id && can('sales', 'create') && <div className="info-box">
        Báo giá chưa gắn khách hàng trong danh mục — chưa gửi khách / lập hợp đồng được.{' '}
        <button className="btn sm" disabled={busy} onClick={() => run(() => rpc('sales_lead_to_customer', { p_lead: quote.lead_id }))}>Thêm vào danh mục khách</button>
      </div>}
      {canPrice && hits.length > 0 && <div className="info-box">
        <b>{s === 'pending' ? 'Đang chờ duyệt vì:' : 'Sẽ cần duyệt khi gửi:'}</b>
        <ul>{hits.map((h, i) => <li key={i}>{h.name} — {h.detail} <span className="muted">(người duyệt: {h.approver_role})</span></li>)}</ul>
      </div>}

      <Section title="Thông tin báo giá">
        <InfoGrid>
          <Info label="Khách hàng">{quote.customer_id && <Link to={`/sales/customers/${quote.customer_id}`}>{quote.customer_name}</Link>}</Info>
          <Info label="Người liên hệ">{quote.contact_name}</Info>
          <Info label="Yêu cầu khách">{quote.lead_id && <Link to={`/sales/crm/${quote.lead_id}`}>{quote.lead_code}</Link>}</Info>
          <Info label="Mã đơn">{quote.project_code && <span className="code">{quote.project_code}</span>}</Info>
          <Info label="Ngày báo giá">{fmtDate(quote.quote_date)}</Info>
          <Info label="Hiệu lực đến">{fmtDate(quote.valid_until)}</Info>
          <Info label="Thời gian giao">{quote.delivery_days != null && `${quote.delivery_days} ngày`}</Info>
          <Info label="Điều kiện giao">{quote.delivery_terms}</Info>
          {canPrice && <Info label="Điều kiện thanh toán">{quote.payment_terms}</Info>}
          <Info label="Bảo hành">{quote.warranty}</Info>
          <Info label="Phụ trách">{quote.owner_name}</Info>
          <Info label="Duyệt">{quote.approved_at && `${quote.approved_by_name ?? 'Trong quy định'} · ${fmtDateTime(quote.approved_at)}`}</Info>
          <Info label="Gửi khách">{quote.sent_at && fmtDateTime(quote.sent_at)}</Info>
          {/* Liên kết ERPNext chỉ cho người xem giá: chứng từ bên đó có giá */}
          {canPrice && <Info label="ERPNext">{quote.erp_name && <ErpLink doctype="Quotation" name={quote.erp_name}>{quote.erp_name} ↗</ErpLink>}</Info>}
          <Info label="Ghi chú">{quote.note}</Info>
        </InfoGrid>
      </Section>

      <Section title={`Dòng hàng (${quote.line_count})`}>
        {!canPrice ? <NoPrice /> : <MoneyLines lines={lines} subtotal={quote.subtotal} vatTotal={quote.vat_total} total={quote.total} />}
      </Section>

      {canPrice && <Section title="Kế hoạch thanh toán">
        <table><thead><tr><th>Đợt</th><th>Mốc</th><th className="right">%</th><th className="right">Số tiền</th></tr></thead>
          <tbody>{plan.map((p, i) => <tr key={i}><td>{p.name}</td><td>{TERM_TRIGGERS[p.trigger] ?? p.trigger}</td><td className="right">{p.percent}</td>
            <td className="right">{fmtMoney(Math.round((Number(quote.total) * Number(p.percent)) / 100))}</td></tr>)}</tbody></table>
      </Section>}

      {versions.length > 1 && <Section title="Các phiên bản">
        <div className="row gap wrap">{versions.map((v) => <Link key={v.id} to={`/sales/quotes/${v.id}`} className="btn sm">{v.id === id ? <b>{v.code}</b> : v.code} <SalesBadge value={v.status} /></Link>)}</div>
      </Section>}

      {asking && <ReasonModal title={asking === 'reject' ? 'Từ chối báo giá' : 'Đánh dấu thua'} onClose={() => setAsking(null)}
        onSubmit={async (reason) => { await action(asking, reason); setAsking(null); await load() }} />}
    </div>
  )
}

const DEFAULT_PLAN = [
  { name: 'Tạm ứng khi ký hợp đồng', percent: 25, trigger: 'contract_signed', due_days: 0 },
  { name: 'Thanh toán trước khi giao hàng', percent: 75, trigger: 'before_delivery', due_days: 0 },
]
const newLine = (): Any => ({ key: crypto.randomUUID(), product_id: '', description: '', specs: '', unit: 'bộ', qty: 1, unit_price: 0, discount_pct: 0, vat_rate: 10, cost_price: '' })

/** Tạo (/sales/quotes/new[?lead=]) và sửa (/sales/quotes/:id/edit). Route đã chặn người không xem giá. */
export function QuoteFormPage() {
  const { id } = useParams()
  const [params] = useSearchParams()
  const leadId = params.get('lead')
  const nav = useNavigate()
  const [head, setHead] = useState<Any>({
    title: '', customer_id: '', contact_name: '', quote_date: todayVN(), valid_until: '', delivery_days: '', delivery_terms: '', payment_terms: '', warranty: '', note: '',
  })
  const [lines, setLines] = useState<Any[]>(() => [newLine()])
  const [plan, setPlan] = useState<Any[]>(DEFAULT_PLAN)
  const [customers, setCustomers] = useState<Any[]>([])
  const [products, setProducts] = useState<Any[]>([])
  const [loading, setLoading] = useState(!!(id || leadId))
  const [loadFailed, setLoadFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    supabase.from('partners_v').select('id,name').in('kind', ['customer', 'both']).order('name').then(({ data }) => setCustomers(data ?? []))
    supabase.from('products').select('id,code,name,ref_price').eq('active', true).order('code').then(({ data }) => setProducts(data ?? []))
  }, [])

  useEffect(() => {
    async function fill() {
      if (id) {
        const [q, ls] = await Promise.all([
          read(supabase.from('sales_quotes').select('*').eq('id', id).single()),
          read<Any[]>(supabase.from('sales_quote_lines').select('*').eq('quote_id', id).order('seq')),
        ])
        if (!['draft', 'rejected'].includes(q.status)) throw new Error('Chỉ sửa được báo giá nháp / bị từ chối — hãy tạo phiên bản mới.')
        setHead((h: Any) => Object.fromEntries(Object.keys(h).map((k) => [k, q[k] ?? ''])))
        setLines(ls.map((l) => ({ ...l, key: l.id, product_id: l.product_id ?? '', specs: l.specs ?? '', cost_price: l.cost_price ?? '' })))
        setPlan(q.payment_plan?.length ? q.payment_plan : DEFAULT_PLAN)
      } else if (leadId) {
        const l = await read(supabase.from('sales_leads_v').select('title,customer_id,contact_name,product_id,product_name,qty,requirement').eq('id', leadId).single())
        setHead((h: Any) => ({ ...h, title: l.title, customer_id: l.customer_id ?? '', contact_name: l.contact_name ?? '' }))
        setLines([{ ...newLine(), product_id: l.product_id ?? '', description: l.product_name ?? l.title, specs: l.requirement ?? '', qty: l.qty }])
      }
    }
    fill().catch((e) => { setError(errText(e)); setLoadFailed(true) }).finally(() => setLoading(false))
  }, [id, leadId])

  const set = (k: string) => (e: { target: { value: string } }) => setHead((s: Any) => ({ ...s, [k]: e.target.value }))
  const setLine = (i: number, patch: object) => setLines((s) => s.map((l, j) => (j === i ? { ...l, ...patch } : l)))
  const setTerm = (i: number, patch: object) => setPlan((s) => s.map((p, j) => (j === i ? { ...p, ...patch } : p)))
  const totals = sumLines(lines)
  const percent = plan.reduce((s, p) => s + Number(p.percent || 0), 0)

  async function save(submit: boolean) {
    setError(null)
    if (!head.title.trim()) return setError('Vui lòng nhập tiêu đề báo giá.')
    if (!lines.length || lines.some((l) => !(Number(l.qty) > 0))) return setError('Cần ít nhất một dòng hàng, số lượng lớn hơn 0.')
    if (lines.some((l) => !l.description.trim() && !l.product_id)) return setError('Mỗi dòng cần chọn sản phẩm hoặc nhập mô tả.')
    if (plan.length && Math.abs(percent - 100) > 0.001) return setError(`Các đợt thanh toán phải cộng đủ 100% (đang ${percent}%).`)
    setBusy(true)
    let saved: string | undefined
    try {
      saved = await rpc<string>('sales_quote_save', {
        p_id: id ?? null,
        p_head: { ...head, lead_id: id ? undefined : leadId, payment_plan: plan.length ? plan : undefined },
        // id dòng cũ được giữ; ref_price do máy chủ lấy từ danh mục
        p_lines: lines.map(({ key: _key, ref_price: _ref, amount: _a, vat_amount: _v, total: _t, quote_id: _q, seq: _s, ...l }) => l),
      })
      if (submit) await rpc('sales_quote_action', { p_id: saved, p_action: 'submit', p_reason: null })
      nav(`/sales/quotes/${saved}`, { replace: true })
    } catch (e) {
      // Đã lưu nhưng gửi duyệt lỗi → sang trang chi tiết để không tạo trùng
      if (saved) { window.alert(`Đã lưu nháp nhưng chưa gửi duyệt được: ${errText(e)}`); nav(`/sales/quotes/${saved}`, { replace: true }); return }
      setError(errText(e)); setBusy(false)
    }
  }

  if (loading) return <div className="loading">Đang tải…</div>
  if (loadFailed) return <div className="page"><SalesNav active="Báo giá" /><ErrorBox error={error} /></div>

  return (
    <div className="page">
      <SalesNav active="Báo giá" />
      <div className="page-head">
        <h1>{id ? 'Sửa báo giá' : 'Báo giá mới'}</h1>
        <div className="row gap-s">
          <button className="btn" onClick={() => nav(-1)}>Huỷ</button>
          <button className="btn" disabled={busy} onClick={() => save(false)}>Lưu nháp</button>
          <button className="btn primary" disabled={busy} onClick={() => save(true)}>Lưu & gửi duyệt</button>
        </div>
      </div>
      <ErrorBox error={error} />

      <Section title="Thông tin chung">
        <div className="form-grid">
          <Field label="Tiêu đề" required><input value={head.title} onChange={set('title')} /></Field>
          <Field label="Khách hàng"><select value={head.customer_id} onChange={set('customer_id')}><option value="">— Chưa có trong danh mục —</option>{customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
          <Field label="Người liên hệ"><input value={head.contact_name} onChange={set('contact_name')} /></Field>
          <Field label="Ngày báo giá"><input type="date" value={head.quote_date} onChange={set('quote_date')} /></Field>
          <Field label="Hiệu lực đến (trống = 15 ngày)"><input type="date" value={head.valid_until} onChange={set('valid_until')} /></Field>
          <Field label="Thời gian giao (ngày)"><input type="number" min="0" value={head.delivery_days} onChange={set('delivery_days')} /></Field>
          <Field label="Điều kiện giao"><input value={head.delivery_terms} onChange={set('delivery_terms')} /></Field>
          <Field label="Điều kiện thanh toán"><input value={head.payment_terms} onChange={set('payment_terms')} /></Field>
          <Field label="Bảo hành"><input value={head.warranty} onChange={set('warranty')} /></Field>
          <Field label="Ghi chú"><textarea rows={2} value={head.note} onChange={set('note')} /></Field>
        </div>
      </Section>

      <Section title="Dòng hàng" actions={<button className="btn sm" onClick={() => setLines((s) => [...s, newLine()])}>+ Thêm dòng</button>}>
        <div className="table-wrap">
          <table style={{ minWidth: 1180 }}>
            <thead><tr><th>Sản phẩm</th><th>Mô tả / thông số</th><th>ĐVT</th><th>SL</th><th>Đơn giá</th><th>CK %</th><th>VAT %</th><th title="Giá vốn dự kiến / đơn vị — dùng để kiểm biên lợi nhuận">Giá vốn</th><th className="right">Thành tiền</th><th /></tr></thead>
            <tbody>{lines.map((l, i) => {
              const ref = products.find((p) => p.id === l.product_id)?.ref_price
              return <tr key={l.key}>
                <td><select style={{ width: 170 }} aria-label="Sản phẩm" value={l.product_id} onChange={(e) => {
                  const p = products.find((x) => x.id === e.target.value)
                  setLine(i, { product_id: e.target.value, description: p?.name ?? l.description, unit_price: Number(l.unit_price) || Number(p?.ref_price ?? 0) })
                }}><option value="">— Khác —</option>{products.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}</select></td>
                <td><input style={{ width: 220 }} aria-label="Mô tả" placeholder="Mô tả" value={l.description} onChange={(e) => setLine(i, { description: e.target.value })} />
                  <input style={{ width: 220, marginTop: 4 }} aria-label="Thông số" placeholder="Thông số" value={l.specs} onChange={(e) => setLine(i, { specs: e.target.value })} /></td>
                <td><input style={{ width: 60 }} aria-label="Đơn vị tính" value={l.unit} onChange={(e) => setLine(i, { unit: e.target.value })} /></td>
                <td><input style={{ width: 70 }} aria-label="Số lượng" type="number" min="0" value={l.qty} onChange={(e) => setLine(i, { qty: e.target.value })} /></td>
                <td><input style={{ width: 130 }} aria-label="Đơn giá" type="number" min="0" value={l.unit_price} onChange={(e) => setLine(i, { unit_price: e.target.value })} />
                  {ref != null && <div className="muted small">Bảng giá: {fmtMoney(ref)}</div>}</td>
                <td><input style={{ width: 60 }} aria-label="Chiết khấu" type="number" min="0" max="100" value={l.discount_pct} onChange={(e) => setLine(i, { discount_pct: e.target.value })} /></td>
                <td><select aria-label="VAT" value={Number(l.vat_rate)} onChange={(e) => setLine(i, { vat_rate: Number(e.target.value) })}>{VAT_RATES.map((v) => <option key={v} value={v}>{v}</option>)}</select></td>
                <td><input style={{ width: 120 }} aria-label="Giá vốn" type="number" min="0" value={l.cost_price} onChange={(e) => setLine(i, { cost_price: e.target.value })} /></td>
                <td className="right">{fmtMoney(lineAmounts(l).amount)}</td>
                <td><button className="btn sm danger" aria-label={`Xoá dòng ${i + 1}`} onClick={() => setLines((s) => s.filter((_, j) => j !== i))}>✕</button></td>
              </tr>
            })}</tbody>
          </table>
        </div>
        <div className="right mt">Tiền hàng {fmtMoney(totals.amount)} · VAT {fmtMoney(totals.vat)} · <b>Tổng {fmtMoney(totals.total)}</b></div>
      </Section>

      <Section title={`Kế hoạch thanh toán (${percent}%)`} actions={<button className="btn sm" onClick={() => setPlan((s) => [...s, { name: '', percent: 0, trigger: 'other', due_days: 0 }])}>+ Thêm đợt</button>}>
        <table><thead><tr><th>Tên đợt</th><th>Mốc</th><th>%</th><th>Hạn (ngày sau mốc)</th><th className="right">Số tiền</th><th /></tr></thead>
          <tbody>{plan.map((p, i) => <tr key={i}>
            <td><input aria-label="Tên đợt" value={p.name} onChange={(e) => setTerm(i, { name: e.target.value })} /></td>
            <td><select aria-label="Mốc" value={p.trigger} onChange={(e) => setTerm(i, { trigger: e.target.value })}>{Object.entries(TERM_TRIGGERS).filter(([k]) => k !== 'date' || p.trigger === 'date').map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></td>
            <td><input aria-label="Phần trăm" style={{ width: 80 }} type="number" min="0" max="100" value={p.percent} onChange={(e) => setTerm(i, { percent: Number(e.target.value) })} /></td>
            <td><input aria-label="Hạn" style={{ width: 80 }} type="number" min="0" value={p.due_days ?? 0} onChange={(e) => setTerm(i, { due_days: Number(e.target.value) })} /></td>
            <td className="right">{fmtMoney(Math.round((totals.total * Number(p.percent)) / 100))}</td>
            <td><button className="btn sm danger" aria-label={`Xoá đợt ${i + 1}`} onClick={() => setPlan((s) => s.filter((_, j) => j !== i))}>✕</button></td>
          </tr>)}</tbody></table>
      </Section>
    </div>
  )
}
