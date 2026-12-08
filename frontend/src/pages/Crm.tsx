// CRM: yêu cầu khách (sales_leads) — phễu theo giai đoạn, danh sách, chi tiết + nhật ký trao đổi.
// Ghi dữ liệu chỉ qua RPC: sales_lead_save / sales_lead_action / sales_lead_to_customer.
import { useCallback, useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { fmtDate, fmtDateTime, fmtMoney, fmtNum } from '../lib/format'
import { ACTIVITY_KINDS, LEAD_SOURCES, LEAD_STAGES, SALES_STATUS, SPEC_FIELDS, redactActivity, salesColumns } from '../lib/sales'
import { Empty, ErrorBox, Field, Modal } from '../components/ui'
import {
  Info, InfoGrid, ReasonModal, SalesBadge, SalesNav, Section, errText, read, rpc, useCanPrice, useDocumentCode, type Any,
} from '../components/SalesUi'

export function CrmPage() {
  const { can, profile } = useAuth()
  const canPrice = useCanPrice()
  const nav = useNavigate()
  const [rows, setRows] = useState<Any[]>([])
  const [view, setView] = useState<'board' | 'list'>('board')
  const [stage, setStage] = useState('')
  const [q, setQ] = useState('')
  const [mine, setMine] = useState(false)
  const [creating, setCreating] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    setError(null)
    try {
      const all: Any[] = []
      for (let from = 0; ; from += 1000) {
        const page = await read<Any[]>(supabase.from('sales_leads_v').select(salesColumns(canPrice).lead)
          .order('created_at', { ascending: false }).order('id').range(from, from + 999))
        all.push(...page)
        if (page.length < 1000) break
      }
      setRows(all)
    } catch (e) { setError(errText(e)) } finally { setLoading(false) }
  }, [canPrice])
  useEffect(() => { load() }, [load])

  const needle = q.trim().toLowerCase()
  const shown = rows.filter((r) => (!mine || r.owner_id === profile?.id)
    && (!needle || `${r.code} ${r.title} ${r.customer_name} ${r.contact_name ?? ''} ${r.phone ?? ''} ${r.project_code ?? ''}`.toLowerCase().includes(needle)))
  const byStage = (s: string) => shown.filter((r) => r.status === s)
  const value = (list: Any[]) => list.reduce((s, r) => s + Number(r.estimated_value ?? 0), 0)
  const max = Math.max(1, ...LEAD_STAGES.map((s) => byStage(s).length))
  const listed = stage ? byStage(stage) : shown
  const overdue = shown.filter((r) => r.overdue).length

  return (
    <div className="page">
      <SalesNav active="CRM" />
      <div className="toolbar">
        <input className="search" placeholder="🔍 Mã yêu cầu, khách, người liên hệ, mã đơn…" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="seg">
          <button className={view === 'board' ? 'on' : ''} onClick={() => setView('board')}>Phễu</button>
          <button className={view === 'list' ? 'on' : ''} onClick={() => setView('list')}>Danh sách</button>
        </div>
        <label className="row gap-s"><input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} /> Của tôi</label>
        {overdue > 0 && <span className="badge badge-red">● {overdue} quá hạn phản hồi</span>}
        <span className="spacer" />
        <button className="btn" onClick={load}>Làm mới</button>
        {can('sales', 'create') && <button className="btn primary" onClick={() => setCreating(true)}>+ Yêu cầu khách</button>}
      </div>
      <ErrorBox error={error} />

      <Section title="Phễu bán hàng">
        <div className="bars">
          {LEAD_STAGES.map((s) => <button key={s} className="bar-row" style={{ border: 0, background: stage === s ? 'var(--blue-50)' : 'none', cursor: 'pointer', gridTemplateColumns: canPrice ? '120px 1fr 40px 160px' : '120px 1fr 40px', textAlign: 'left' }}
            onClick={() => { setStage(stage === s ? '' : s); setView('list') }}>
            <span className="bar-label">{SALES_STATUS[s][0]}</span>
            <span className="bar"><span style={{ width: `${(100 * byStage(s).length) / max}%` }} /></span>
            <span className="bar-val">{byStage(s).length}</span>
            {canPrice && <span className="bar-val">{fmtMoney(value(byStage(s)))}</span>}
          </button>)}
        </div>
      </Section>

      {view === 'board' ? (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, minmax(220px, 1fr))', gap: 12, overflowX: 'auto' }}>
          {LEAD_STAGES.map((s) => <div key={s} className="panel pad" style={{ display: 'grid', gap: 8, alignContent: 'start' }}>
            <div className="row between"><SalesBadge value={s} /><b>{byStage(s).length}</b></div>
            {byStage(s).slice(0, 50).map((r) => <Link key={r.id} to={`/sales/crm/${r.id}`} className="panel" style={{ padding: 10, color: 'var(--text)', display: 'grid', gap: 3 }}>
              <span className="code">{r.code}</span>
              <b>{r.title}</b>
              <span className="muted small">{r.customer_name}</span>
              <span className="small">{r.owner_name ?? 'Chưa gán'}{r.respond_by && ['new', 'quoting'].includes(s) && <span className={r.overdue ? 'danger-text' : 'muted'}> · hạn {fmtDate(r.respond_by)}</span>}</span>
              {r.project_code && <span className="code">{r.project_code}</span>}
              {canPrice && r.estimated_value != null && <span className="small">{fmtMoney(r.estimated_value)}</span>}
            </Link>)}
            {byStage(s).length > 50 && <button className="link-btn" onClick={() => { setStage(s); setView('list') }}>Xem tất cả</button>}
          </div>)}
        </div>
      ) : (
        <div className="panel table-wrap">
          <table>
            <thead><tr><th>Mã</th><th>Nhu cầu</th><th>Khách hàng</th><th>Liên hệ</th><th>Nguồn</th><th>Phụ trách</th><th>Hạn phản hồi</th><th className="right">Báo giá</th>{canPrice && <th className="right">Giá trị dự kiến</th>}<th>Mã đơn</th><th>Giai đoạn</th></tr></thead>
            <tbody>{listed.map((r) => <tr key={r.id} className="clickable" onClick={() => nav(`/sales/crm/${r.id}`)}>
              <td className="code">{r.code}</td><td>{r.title}</td><td>{r.customer_name}</td>
              <td>{r.contact_name ?? '—'}<div className="muted small">{r.phone}</div></td>
              <td>{LEAD_SOURCES[r.source] ?? r.source}</td><td>{r.owner_name ?? '—'}</td>
              <td className={r.overdue ? 'danger-text' : ''}>{fmtDate(r.respond_by)}</td><td className="right">{r.quote_count}</td>
              {canPrice && <td className="right">{fmtMoney(r.estimated_value)}</td>}
              <td className="code">{r.project_code ?? '—'}</td><td><SalesBadge value={r.status} /></td>
            </tr>)}</tbody>
          </table>
          {!loading && !listed.length && <Empty text="Chưa có yêu cầu khách" />}
        </div>
      )}
      {loading && <div className="loading">Đang tải…</div>}
      {creating && <LeadForm onClose={() => setCreating(false)} onSaved={(id) => nav(`/sales/crm/${id}`)} />}
    </div>
  )
}

function LeadForm({ lead, onClose, onSaved }: { lead?: Any; onClose: () => void; onSaved: (id: string) => void }) {
  const canPrice = useCanPrice()
  const [f, setF] = useState<Any>(() => ({
    source: lead?.source ?? 'phone', source_ref: lead?.source_ref ?? '', customer_id: lead?.customer_id ?? '',
    customer_name: lead?.customer_id ? '' : lead?.customer_name ?? '', contact_name: lead?.contact_name ?? '', phone: lead?.phone ?? '',
    email: lead?.email ?? '', address: lead?.address ?? '', title: lead?.title ?? '', product_id: lead?.product_id ?? '', qty: lead?.qty ?? 1,
    requirement: lead?.requirement ?? '', expected_date: lead?.expected_date ?? '', respond_by: lead?.respond_by ?? '',
    estimated_value: lead?.estimated_value ?? '', owner_id: lead?.owner_id ?? '',
  }))
  const [specs, setSpecs] = useState<Any>(() => lead?.specs ?? {})
  const [customers, setCustomers] = useState<Any[]>([])
  const [products, setProducts] = useState<Any[]>([])
  const [people, setPeople] = useState<Any[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    supabase.from('partners_v').select('id,code,name').in('kind', ['customer', 'both']).order('name').then(({ data }) => setCustomers(data ?? []))
    supabase.from('products').select('id,code,name').eq('active', true).order('code').then(({ data }) => setProducts(data ?? []))
    supabase.from('profiles').select('id,full_name').eq('active', true).order('full_name').then(({ data }) => setPeople(data ?? []))
  }, [])

  const set = (k: string) => (e: { target: { value: string } }) => setF((s: Any) => ({ ...s, [k]: e.target.value }))

  async function save() {
    setError(null)
    if (!f.title.trim()) return setError('Vui lòng nhập tóm tắt nhu cầu.')
    if (!f.customer_id && !f.customer_name.trim()) return setError('Chọn khách hàng hoặc nhập tên khách mới.')
    if (!(Number(f.qty) > 0)) return setError('Số lượng phải lớn hơn 0.')
    setBusy(true)
    try {
      const row = { ...f, specs: Object.fromEntries(Object.entries(specs).filter(([, v]) => v !== '')) }
      if (!canPrice) delete row.estimated_value
      onSaved(await rpc<string>('sales_lead_save', { p_id: lead?.id ?? null, p_row: row }))
    } catch (e) { setError(errText(e)); setBusy(false) }
  }

  return <Modal title={lead ? `Sửa ${lead.code}` : 'Yêu cầu khách mới'} wide onClose={onClose} footer={<>
    <button className="btn" onClick={onClose}>Huỷ</button><button className="btn primary" disabled={busy} onClick={save}>Lưu</button></>}>
    <ErrorBox error={error} />
    <div className="form-grid">
      <Field label="Tóm tắt nhu cầu" required><input value={f.title} onChange={set('title')} placeholder="Bình khí nén 5 m³ × 2" /></Field>
      <Field label="Nguồn"><select value={f.source} onChange={set('source')}>{Object.entries(LEAD_SOURCES).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
      <Field label="Khách trong danh mục"><select value={f.customer_id} onChange={set('customer_id')}><option value="">— Khách mới —</option>{customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
      {!f.customer_id && <Field label="Tên khách mới" required><input value={f.customer_name} onChange={set('customer_name')} /></Field>}
      <Field label="Người liên hệ"><input value={f.contact_name} onChange={set('contact_name')} /></Field>
      <Field label="Điện thoại"><input value={f.phone} onChange={set('phone')} /></Field>
      <Field label="Email"><input type="email" value={f.email} onChange={set('email')} /></Field>
      <Field label="Địa chỉ"><input value={f.address} onChange={set('address')} /></Field>
      <Field label="Sản phẩm"><select value={f.product_id} onChange={set('product_id')}><option value="">— Chưa xác định —</option>{products.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}</select></Field>
      <Field label="Số lượng"><input type="number" min="0" value={f.qty} onChange={set('qty')} /></Field>
      {SPEC_FIELDS.map(([k, label]) => <Field key={k} label={label}><input value={specs[k] ?? ''} onChange={(e) => setSpecs({ ...specs, [k]: e.target.value })} /></Field>)}
      <Field label="Khách cần hàng ngày"><input type="date" value={f.expected_date} onChange={set('expected_date')} /></Field>
      <Field label="Hạn phản hồi khách"><input type="date" value={f.respond_by} onChange={set('respond_by')} /></Field>
      {canPrice && <Field label="Giá trị dự kiến (₫)"><input type="number" min="0" value={f.estimated_value} onChange={set('estimated_value')} /></Field>}
      <Field label="Người phụ trách"><select value={f.owner_id} onChange={set('owner_id')}><option value="">{lead ? '— Giữ nguyên —' : '— Tôi —'}</option>{people.map((p) => <option key={p.id} value={p.id}>{p.full_name}</option>)}</select></Field>
      <Field label="Yêu cầu kỹ thuật"><textarea rows={3} value={f.requirement} onChange={set('requirement')} /></Field>
    </div>
  </Modal>
}

export function LeadDetailPage() {
  const { id = '' } = useParams()
  const { can } = useAuth()
  const canPrice = useCanPrice()
  const nav = useNavigate()
  const [lead, setLead] = useState<Any>(null)
  const [activities, setActivities] = useState<Any[]>([])
  const [quotes, setQuotes] = useState<Any[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [editing, setEditing] = useState(false)
  const [asking, setAsking] = useState<'lost' | 'cancel' | null>(null)
  const [note, setNote] = useState({ kind: 'call', body: '' })
  useDocumentCode(lead?.code)

  const load = useCallback(async () => {
    setError(null)
    try {
      const cols = salesColumns(canPrice)
      const [l, a, qs] = await Promise.all([
        read(supabase.from('sales_leads_v').select(cols.lead).eq('id', id).maybeSingle()),
        read<Any[]>(supabase.from('sales_lead_activities').select('id,kind,body,at,author:profiles(full_name)').eq('lead_id', id).order('at', { ascending: false }).order('id', { ascending: false })),
        read<Any[]>(supabase.from('sales_quotes_v').select(cols.quote).eq('lead_id', id).order('created_at', { ascending: false })),
      ])
      setLead(l); setActivities(a); setQuotes(qs)
    } catch (e) { setError(errText(e)) } finally { setLoading(false) }
  }, [id, canPrice])
  useEffect(() => { load() }, [load])

  async function run(fn: () => Promise<unknown>) {
    setBusy(true); setError(null)
    try { await fn(); await load() } catch (e) { setError(errText(e)) } finally { setBusy(false) }
  }
  const action = (name: string, data: object = {}) => rpc('sales_lead_action', { p_id: id, p_action: name, p_data: data })

  if (loading) return <div className="loading">Đang tải…</div>
  if (!lead) return <div className="page"><ErrorBox error={error} /><Empty text="Không tìm thấy yêu cầu khách" /></div>

  const open = lead.status === 'new' || lead.status === 'quoting'
  const canUpdate = can('sales', 'edit')
  const specs = SPEC_FIELDS.filter(([k]) => lead.specs?.[k])

  return (
    <div className="page">
      <SalesNav active="CRM" />
      <div className="page-head">
        <div className="row gap wrap"><h1>{lead.code} · {lead.title}</h1><SalesBadge value={lead.status} />{lead.overdue && <span className="badge badge-red">● Quá hạn phản hồi</span>}</div>
        <div className="row gap-s wrap">
          {canUpdate && !['won', 'cancelled'].includes(lead.status) && <button className="btn" onClick={() => setEditing(true)}>Sửa</button>}
          {canUpdate && lead.status === 'new' && <button className="btn" disabled={busy} onClick={() => run(() => action('quoting'))}>Chuyển "Đang báo giá"</button>}
          {open && can('sales', 'create') && canPrice && <button className="btn primary" onClick={() => nav(`/sales/quotes/new?lead=${id}`)}>Lập báo giá</button>}
          {canUpdate && open && <button className="btn danger" onClick={() => setAsking('lost')}>Thua</button>}
          {canUpdate && open && <button className="btn danger" onClick={() => setAsking('cancel')}>Huỷ yêu cầu</button>}
          {canUpdate && (lead.status === 'lost' || lead.status === 'cancelled') && <button className="btn" disabled={busy} onClick={() => run(() => action('reopen'))}>Mở lại</button>}
        </div>
      </div>
      <ErrorBox error={error} />
      {lead.lost_reason && <div className="error-box">Lý do: {lead.lost_reason}</div>}

      <Section title="Thông tin yêu cầu" actions={!lead.customer_known && can('sales', 'create') &&
        <button className="btn sm" disabled={busy} onClick={() => run(() => rpc('sales_lead_to_customer', { p_lead: id }))}>Thêm vào danh mục khách</button>}>
        <InfoGrid>
          <Info label="Khách hàng">{lead.customer_id ? <Link to={`/sales/customers/${lead.customer_id}`}>{lead.customer_name}</Link> : <>{lead.customer_name} <span className="muted small">(khách mới)</span></>}</Info>
          <Info label="Người liên hệ">{lead.contact_name}</Info>
          <Info label="Điện thoại">{lead.phone}</Info>
          <Info label="Email">{lead.email}</Info>
          <Info label="Địa chỉ">{lead.address}</Info>
          <Info label="Nguồn">{LEAD_SOURCES[lead.source] ?? lead.source}{lead.source_ref && ` · ${lead.source_ref}`}</Info>
          <Info label="Sản phẩm">{lead.product_code && `${lead.product_code} · ${lead.product_name}`}</Info>
          <Info label="Số lượng">{fmtNum(lead.qty)}</Info>
          {specs.map(([k, label]) => <Info key={k} label={label}>{String(lead.specs[k])}</Info>)}
          <Info label="Khách cần hàng">{fmtDate(lead.expected_date)}</Info>
          <Info label="Hạn phản hồi">{fmtDate(lead.respond_by)}</Info>
          <Info label="Người phụ trách">{lead.owner_name}</Info>
          {canPrice && <Info label="Giá trị dự kiến">{fmtMoney(lead.estimated_value)}</Info>}
          <Info label="Mã đơn">{lead.project_code && <span className="code">{lead.project_code}</span>}</Info>
          <Info label="Tiếp nhận">{fmtDateTime(lead.created_at)}</Info>
        </InfoGrid>
        {lead.requirement && <p style={{ whiteSpace: 'pre-wrap' }}>{lead.requirement}</p>}
      </Section>

      <Section title={`Báo giá (${quotes.length})`}>
        {quotes.length === 0 ? <div className="muted">Chưa có báo giá.</div> : <div className="table-wrap"><table>
          <thead><tr><th>Số báo giá</th><th>Tiêu đề</th><th>Ngày</th><th>Hiệu lực</th>{canPrice && <th className="right">Tổng (gồm VAT)</th>}<th>Trạng thái</th></tr></thead>
          <tbody>{quotes.map((r) => <tr key={r.id} className="clickable" onClick={() => nav(`/sales/quotes/${r.id}`)}>
            <td className="code">{r.code}</td><td>{r.title}</td><td>{fmtDate(r.quote_date)}</td><td>{fmtDate(r.valid_until)}</td>
            {canPrice && <td className="right">{fmtMoney(r.total)}</td>}<td><SalesBadge value={r.status} /></td>
          </tr>)}</tbody>
        </table></div>}
      </Section>

      <Section title="Nhật ký trao đổi">
        {canUpdate && <div className="row gap mb wrap">
          <select aria-label="Hình thức" value={note.kind} onChange={(e) => setNote({ ...note, kind: e.target.value })}>
            {['call', 'zalo', 'email', 'meeting', 'note'].map((k) => <option key={k} value={k}>{ACTIVITY_KINDS[k]}</option>)}
          </select>
          <input style={{ flex: 1, minWidth: 220 }} placeholder="Nội dung trao đổi…" value={note.body} onChange={(e) => setNote({ ...note, body: e.target.value })} />
          <button className="btn primary" disabled={busy || !note.body.trim()} onClick={() => run(async () => { await action('note', note); setNote({ ...note, body: '' }) })}>Ghi lại</button>
        </div>}
        {activities.map((a) => <div key={a.id} className="activity">
          <b>{ACTIVITY_KINDS[a.kind] ?? a.kind}</b> · <span className="muted">{fmtDateTime(a.at)}{a.author?.full_name && ` · ${a.author.full_name}`}</span>
          <div style={{ whiteSpace: 'pre-wrap' }}>{redactActivity(a.body, canPrice)}</div>
        </div>)}
        {activities.length === 0 && <div className="muted">Chưa có trao đổi.</div>}
      </Section>

      {editing && <LeadForm lead={lead} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); load() }} />}
      {asking && <ReasonModal title={asking === 'lost' ? 'Đánh dấu thua' : 'Huỷ yêu cầu'} required={asking === 'lost'} onClose={() => setAsking(null)}
        onSubmit={async (reason) => { await action(asking, { reason }); setAsking(null); await load() }} />}
    </div>
  )
}
