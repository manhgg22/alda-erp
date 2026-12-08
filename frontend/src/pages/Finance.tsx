// Tài chính – Kế toán: hoá đơn mua/bán, thu chi & phân bổ, lịch thu theo đợt, công nợ & tuổi nợ.
// Sổ gốc là ERPNext: số còn nợ lấy từ bản sao fin_erp_*; mọi thao tác ghi đi qua RPC fin_*.
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { supabase, translateError } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { fmtDate, fmtMoney, fmtNum, todayVN } from '../lib/format'
import { exportWorkbook } from '../lib/table'
import { Empty, ErrorBox, Field, Kpis, PageHeader, Tabs } from '../components/ui'
import { ListPage, type ListConfig, type Row } from '../components/ListPage'
import * as L from '../config/lists'
import {
  DIRECTION_LABEL, Erp, FinBadge, INVOICE_DOCTYPE, INVOICE_STATUS, KIND_LABEL, METHOD_LABEL, PAYMENT_STATUS,
  SOURCE_DOCTYPE, SOURCE_LABEL, TERM_STATE, finRpc, loadInvoices, loadPayments, statusLabel, statusOptions, sum, type Kind,
} from '../lib/finance'

const message = (e: unknown) => translateError((e as { message?: string })?.message ?? String(e))
const asKind = (v: string | null | undefined): Kind => (v === 'purchase' ? 'purchase' : 'sales')
const invoicePath = (kind: Kind, key: string) => `/finance/invoices/${kind}/${encodeURIComponent(key)}`

/** Tải dữ liệu một màn hình; `reload` để làm mới sau thao tác */
function useLoad<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [version, setVersion] = useState(0)
  useEffect(() => {
    let live = true
    setLoading(true); setError(null)
    fn().then((d) => { if (live) setData(d) })
      .catch((e) => { if (live) { setData(null); setError(message(e)) } })
      .finally(() => { if (live) setLoading(false) })
    return () => { live = false }
  }, [...deps, version]) // eslint-disable-line react-hooks/exhaustive-deps
  const reload = useCallback(() => setVersion((v) => v + 1), [])
  return { data, error, loading, reload }
}

async function select<T = Row>(query: PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T[]> {
  const { data, error } = await query
  if (error) throw new Error(translateError(error.message))
  return (data ?? []) as T[]
}

/* ===================== HOÁ ĐƠN ===================== */
export function InvoicesPage() {
  const [params] = useSearchParams()
  const kind = params.get('kind')
  const cfg = kind === 'sales' ? L.finInvoicesSales : kind === 'purchase' ? L.finInvoicesPurchase : L.finInvoicesAll
  return <ListPage cfg={cfg} active={kind === 'sales' ? 'Bán ra (AR)' : kind === 'purchase' ? 'Mua vào (AP)' : 'Tất cả'} />
}

export function InvoiceDetailPage() {
  const { can } = useAuth()
  const nav = useNavigate()
  const params = useParams()
  const kind = asKind(params.kind)
  const key = params.key ?? ''
  const [actionError, setActionError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const { data, error, loading, reload } = useLoad(async () => {
    const rows = await loadInvoices(kind)
    const inv = rows.find((r) => r.id === key) ?? rows.find((r) => r.request_id === key || r.erp_name === key)
    if (!inv) return null
    const erp: string | null = inv.erp_name ?? null
    const requestId: string | null = inv.request_id ?? null
    const [request, lines, erpLines, posted, allocations] = await Promise.all([
      requestId ? select(supabase.from('fin_invoices').select('*').eq('id', requestId)) : [],
      requestId ? select(supabase.from('fin_invoice_lines').select('*').eq('invoice_id', requestId).order('position')) : [],
      erp ? select(supabase.from('fin_erp_invoice_lines').select('*, project:projects(code)').eq('erp_name', erp).order('idx')) : [],
      // Tiền đã cấn vào hoá đơn theo sổ ERPNext (kể cả tạm ứng cấn sau)
      erp ? select(supabase.from('fin_erp_payments').select('erp_name, posting_date, amount, refs, docstatus')
        .contains('refs', JSON.stringify([{ erp_invoice: erp }])).order('posting_date')) : [],
      erp ? select(supabase.from('fin_payment_allocations').select('amount, payment:fin_payments!inner(id, code, paid_date, status, erp_error)')
        .eq('erp_invoice', erp).in('payment.status', ['posting', 'failed'])) : [],
    ])
    return { inv, request: request[0] as Row | undefined, lines, erpLines, posted: posted.filter((p) => p.docstatus === 1), allocations }
  }, [kind, key])

  if (loading && !data) return <div className="page"><Empty text="Đang tải…" /></div>
  if (!data) return <div className="page"><ErrorBox error={error} />
    <Empty text="Không tìm thấy hoá đơn" action={<Link className="btn" to={`/finance/invoices?kind=${kind}`}>Về danh sách</Link>} /></div>

  const { inv, request, lines, erpLines, posted, allocations } = data
  const act = async (action: string, confirm: string) => {
    if (!window.confirm(confirm)) return
    setBusy(true); setActionError(null)
    try { await finRpc('fin_invoice_action', { p_id: request!.id, p_action: action }); reload() }
    catch (e) { setActionError(message(e)) } finally { setBusy(false) }
  }
  const outstanding = Number(inv.outstanding ?? 0)
  const open = outstanding > 0.5 && !inv.is_return && !['cancelled', 'cancelling'].includes(inv.status)
  const net = (l: Row) => Math.round(Number(l.qty) * Number(l.rate))

  return (
    <div className="page">
      <PageHeader title={`${inv.code ?? inv.erp_name} · ${inv.party_name ?? '—'}`} actions={<>
        <Link className="btn" to={`/finance/invoices?kind=${kind}`}>← Danh sách</Link>
        <button className="btn" disabled={loading} onClick={reload}>Làm mới</button>
        {request?.status === 'failed' && can('finance', 'create') && <>
          <button className="btn" disabled={busy} onClick={() => act('discard', 'Bỏ yêu cầu hoá đơn bị từ chối này?')}>Bỏ yêu cầu</button>
          <button className="btn primary" disabled={busy} onClick={() => act('retry', 'Gửi lại sang ERPNext?')}>Gửi lại ERPNext</button></>}
        {request?.status === 'submitted' && can('finance', 'approve') &&
          <button className="btn danger" disabled={busy} onClick={() => act('cancel', 'Huỷ hoá đơn này trên ERPNext?')}>Huỷ hoá đơn</button>}
        {open && can('finance', 'create') &&
          <button className="btn primary" onClick={() => nav(`/finance/payments/new?kind=${kind}&party=${inv.party_id ?? ''}&invoice=${encodeURIComponent(inv.erp_name)}`)}>
            {kind === 'sales' ? 'Thu tiền' : 'Chi tiền'}</button>}
      </>} />
      <ErrorBox error={actionError ?? error} />
      {inv.error && <div className="error-box">ERPNext: {inv.error}</div>}
      {inv.status === 'posting' && <div className="info-box">Đang gửi sang ERPNext để ghi sổ… Bấm "Làm mới" sau vài giây.</div>}

      <Kpis items={[
        { label: 'Tổng tiền (gồm VAT)', value: fmtMoney(inv.grand_total), icon: '∑' },
        { label: 'Đã thanh toán', value: inv.outstanding == null ? '—' : fmtMoney(Number(inv.grand_total) - outstanding), icon: '✓', tone: 'green' },
        { label: 'Còn nợ', value: fmtMoney(inv.outstanding), icon: '⏳', tone: inv.status === 'overdue' ? 'red' : 'amber' },
      ]} />

      <div className="panel pad">
        <div className="row gap wrap">
          <FinBadge map={INVOICE_STATUS} value={inv.status} />
          <span>{KIND_LABEL[kind]}{inv.is_return && ' · Trả hàng'}</span>
          <span>ERPNext: <Erp doctype={INVOICE_DOCTYPE[kind]} name={inv.erp_name} /></span>
        </div>
        <div className="row gap wrap mt">
          <span>Ngày hạch toán <b>{fmtDate(inv.posting_date)}</b></span>
          <span>Hạn thanh toán <b>{fmtDate(inv.due_date)}</b></span>
          <span>Mã đơn <b>{inv.project_code ?? '—'}</b></span>
          <span>Số HĐ GTGT <b>{inv.bill_no ?? '—'}</b>{request?.bill_date && ` (${fmtDate(request.bill_date)})`}</span>
          <span>Nguồn <b>{SOURCE_LABEL[inv.source] ?? inv.source}</b>{inv.term_name && ` · ${inv.term_name}`}
            {inv.source_ref && <> · <Erp doctype={SOURCE_DOCTYPE[inv.source]} name={inv.source_ref} /></>}</span>
          {inv.net_total != null && <span>Trước thuế {fmtMoney(inv.net_total)} · VAT {fmtMoney(inv.tax_total)}</span>}
        </div>
        {request?.note && <p className="muted">{request.note}</p>}
      </div>

      <h3>Dòng hoá đơn</h3>
      {erpLines.length > 0 ? <div className="panel table-wrap"><table>
        <thead><tr><th>#</th><th>Mã hàng</th><th>Diễn giải</th><th>Mã đơn</th><th className="right">SL</th><th className="right">Thành tiền (chưa VAT)</th></tr></thead>
        <tbody>{erpLines.map((l) => <tr key={l.idx}><td>{l.idx}</td><td className="code">{l.item_code ?? '—'}</td><td>{l.item_name ?? '—'}</td>
          <td>{l.project?.code ?? '—'}</td><td className="right">{fmtNum(l.qty)}</td><td className="right">{fmtMoney(l.net_amount)}</td></tr>)}</tbody></table></div>
        : lines.length > 0 ? <div className="panel table-wrap"><table>
          <thead><tr><th>#</th><th>Diễn giải</th><th>ĐVT</th><th className="right">SL</th><th className="right">Đơn giá (chưa VAT)</th><th className="right">VAT</th><th className="right">Thành tiền (chưa VAT)</th></tr></thead>
          <tbody>{lines.map((l) => <tr key={l.id}><td>{l.position}</td><td>{l.description}</td><td>{l.unit ?? '—'}</td><td className="right">{fmtNum(l.qty)}</td>
            <td className="right">{fmtMoney(l.rate)}</td><td className="right">{fmtNum(l.vat_rate)}%</td><td className="right">{fmtMoney(net(l))}</td></tr>)}</tbody></table></div>
        : <Empty text="Chưa có dòng hàng (ERPNext trả về sau khi ghi sổ)" />}

      <h3>Thanh toán đã phân bổ</h3>
      {posted.length + allocations.length === 0 ? <Empty text="Chưa có phiếu thu/chi nào cho hoá đơn này" /> :
        <div className="panel table-wrap"><table>
          <thead><tr><th>Phiếu</th><th>Ngày</th><th className="right">Số tiền phân bổ</th><th>Trạng thái</th></tr></thead>
          <tbody>
            {posted.map((p) => <tr key={p.erp_name}><td><Erp doctype="Payment Entry" name={p.erp_name} /></td><td>{fmtDate(p.posting_date)}</td>
              <td className="right">{fmtMoney(sum((p.refs as Row[]).filter((x) => x.erp_invoice === inv.erp_name), 'amount'))}</td>
              <td><FinBadge map={PAYMENT_STATUS} value="posted" /></td></tr>)}
            {allocations.map((a) => <tr key={a.payment.id}><td><Link to={`/finance/payments/${a.payment.id}`}>{a.payment.code}</Link></td><td>{fmtDate(a.payment.paid_date)}</td>
              <td className="right">{fmtMoney(a.amount)}</td><td><FinBadge map={PAYMENT_STATUS} value={a.payment.status} />
                {a.payment.erp_error && <div className="danger-text small">{a.payment.erp_error}</div>}</td></tr>)}
          </tbody></table></div>}
    </div>
  )
}

/* ===================== THANH TOÁN ===================== */
export function PaymentsPage() {
  return <ListPage cfg={L.finPayments} active="Phiếu thu/chi" />
}

export function PaymentDetailPage() {
  const { can } = useAuth()
  const key = useParams().key ?? ''
  const [actionError, setActionError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const { data, error, loading, reload } = useLoad(async () => {
    const rows = await loadPayments()
    const pay = rows.find((r) => r.id === key) ?? rows.find((r) => r.erp_name === key)
    if (!pay) return null
    const invoices = await loadInvoices(pay.direction === 'receive' ? 'sales' : 'purchase')
    return { pay, invoices }
  }, [key])

  if (loading && !data) return <div className="page"><Empty text="Đang tải…" /></div>
  if (!data) return <div className="page"><ErrorBox error={error} />
    <Empty text="Không tìm thấy phiếu thu/chi" action={<Link className="btn" to="/finance/payments">Về danh sách</Link>} /></div>

  const { pay, invoices } = data
  const kind: Kind = pay.direction === 'receive' ? 'sales' : 'purchase'
  const refs = (pay.refs ?? []) as { erp_invoice: string; amount: number }[]
  const act = async (action: string, confirm: string) => {
    if (!window.confirm(confirm)) return
    setBusy(true); setActionError(null)
    try { await finRpc('fin_payment_action', { p_id: pay.request_id, p_action: action }); reload() }
    catch (e) { setActionError(message(e)) } finally { setBusy(false) }
  }

  return (
    <div className="page">
      <PageHeader title={`${DIRECTION_LABEL[pay.direction]} ${pay.code ?? pay.erp_name} · ${pay.party_name ?? '—'}`} actions={<>
        <Link className="btn" to="/finance/payments">← Danh sách</Link>
        <button className="btn" disabled={loading} onClick={reload}>Làm mới</button>
        {pay.request_id && pay.status === 'failed' && can('finance', 'create') && <>
          <button className="btn" disabled={busy} onClick={() => act('discard', 'Bỏ phiếu bị từ chối này?')}>Bỏ phiếu</button>
          <button className="btn primary" disabled={busy} onClick={() => act('retry', 'Gửi lại sang ERPNext?')}>Gửi lại ERPNext</button></>}
        {pay.request_id && pay.status === 'posted' && can('finance', 'approve') &&
          <button className="btn danger" disabled={busy} onClick={() => act('cancel', 'Huỷ phiếu này trên ERPNext?')}>Huỷ phiếu</button>}
      </>} />
      <ErrorBox error={actionError ?? error} />
      {pay.error && <div className="error-box">ERPNext: {pay.error}</div>}
      {pay.status === 'posting' && <div className="info-box">Đang gửi sang ERPNext để ghi sổ… Bấm "Làm mới" sau vài giây.</div>}
      <div className="panel pad">
        <div className="row gap wrap">
          <FinBadge map={PAYMENT_STATUS} value={pay.status} />
          <span>ERPNext: <Erp doctype="Payment Entry" name={pay.erp_name} /></span>
        </div>
        <div className="row gap wrap mt">
          <span>Số tiền <b>{fmtMoney(pay.amount)}</b></span>
          <span>Ngày <b>{fmtDate(pay.paid_date)}</b></span>
          <span>Hình thức <b>{METHOD_LABEL[pay.method] ?? pay.method}</b></span>
          <span>Số GD / UNC <b>{pay.reference_no ?? '—'}</b></span>
          <span>Mã đơn <b>{pay.project_code ?? '—'}</b></span>
          {pay.term_name && <span>Đợt thu <b>{pay.term_name}</b></span>}
          {pay.unallocated != null && <span>Chưa cấn trừ <b>{fmtMoney(pay.unallocated)}</b></span>}
        </div>
        {pay.note && <p className="muted">{pay.note}</p>}
      </div>
      <h3>Phân bổ vào hoá đơn</h3>
      {refs.length === 0 ? <Empty text={kind === 'sales' ? 'Không phân bổ — tiền tạm ứng của khách' : 'Không phân bổ — tiền trả trước cho nhà cung cấp'} /> :
        <div className="panel table-wrap"><table>
          <thead><tr><th>Hoá đơn ERPNext</th><th>Mã trên web</th><th>Hạn</th><th className="right">Tổng hoá đơn</th><th className="right">Còn nợ</th><th className="right">Phân bổ từ phiếu</th></tr></thead>
          <tbody>{refs.map((a) => {
            const i = invoices.find((x) => x.erp_name === a.erp_invoice)
            return <tr key={a.erp_invoice}>
              <td>{i ? <Erp doctype={INVOICE_DOCTYPE[kind]} name={a.erp_invoice} /> : <span className="code">{a.erp_invoice}</span>}</td>
              <td>{i ? <Link to={invoicePath(kind, i.id)}>{i.code ?? 'Xem'}</Link> : '—'}</td>
              <td>{fmtDate(i?.due_date)}</td><td className="right">{fmtMoney(i?.grand_total)}</td><td className="right">{fmtMoney(i?.outstanding)}</td>
              <td className="right">{fmtMoney(a.amount)}</td></tr>
          })}</tbody></table></div>}
    </div>
  )
}

/** Lập phiếu thu/chi + phân bổ vào hoá đơn còn nợ (không phân bổ = tạm ứng / trả trước) */
export function PaymentFormPage() {
  const nav = useNavigate()
  const [params] = useSearchParams()
  const termParam = params.get('term') ?? ''
  const invoiceParam = params.get('invoice') ?? ''
  const [direction, setDirection] = useState(params.get('kind') === 'purchase' ? 'pay' : 'receive')
  const [party, setParty] = useState(params.get('party') ?? '')
  const [term, setTerm] = useState(termParam)
  const [method, setMethod] = useState('bank')
  const [paidDate, setPaidDate] = useState(todayVN())
  const [reference, setReference] = useState('')
  const [note, setNote] = useState('')
  const [amount, setAmount] = useState('')
  const [alloc, setAlloc] = useState<Record<string, string>>({})
  const [saveError, setSaveError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const kind: Kind = direction === 'receive' ? 'sales' : 'purchase'

  const { data, error } = useLoad(async () => {
    const [lookups, invoices, payments, schedule] = await Promise.all([
      finRpc<{ customers: Row[]; suppliers: Row[] }>('fin_lookups'),
      loadInvoices(kind), loadPayments(), finRpc<Row[]>('fin_schedule', { p_project: null }),
    ])
    // Phần đang chờ ERPNext xác nhận không được phân bổ lần nữa
    const pending: Record<string, number> = {}
    for (const p of payments) if (p.status === 'posting') for (const a of p.refs as Row[]) pending[a.erp_invoice] = (pending[a.erp_invoice] ?? 0) + Number(a.amount)
    const open = invoices.filter((i) => i.erp_name && i.net_total != null && !i.is_return && !['cancelled', 'cancelling'].includes(i.status))
      .map((i): Row => ({ ...i, available: Number(i.outstanding) - (pending[i.erp_name] ?? 0) }))
      .filter((i) => i.available > 0.5)
      .sort((a, b) => String(a.due_date).localeCompare(String(b.due_date)))
    return { kind, lookups, open, schedule }
  }, [kind])

  // Mở từ đợt thu / hoá đơn: điền sẵn đối tác và số phân bổ (một lần, không đè lựa chọn sau đó)
  const prefilled = useRef(false)
  useEffect(() => {
    if (!data || prefilled.current) return
    prefilled.current = true
    const t = data.schedule.find((s) => s.id === termParam)
    if (t) { setParty(t.customer_id); setAmount(String(Math.max(0, Math.round(Number(t.remaining) - Number(t.pending))) || '')) }
    const i = data.open.find((x) => x.erp_name === invoiceParam)
    if (i) { setAlloc({ [i.erp_name]: String(i.available) }); setAmount(String(i.available)); if (i.party_id) setParty(i.party_id) }
  }, [data, termParam, invoiceParam])

  const ready = data?.kind === kind ? data : null
  const parties = (direction === 'receive' ? ready?.lookups.customers : ready?.lookups.suppliers) ?? []
  const invoices = (ready?.open ?? []).filter((i) => party && i.party_id === party && (!term || !i.term_id || i.term_id === term))
  const terms = (ready?.schedule ?? []).filter((s) => s.customer_id === party && Number(s.remaining) > 0.5)
  const allocations = invoices.map((i) => ({ erp_invoice: i.erp_name as string, amount: Number(alloc[i.erp_name] || 0) })).filter((a) => a.amount > 0)
  const allocated = sum(allocations, 'amount')
  const total = amount === '' ? allocated : Number(amount)
  const mismatch = allocations.length > 0 && Math.abs(total - allocated) > 0.5

  const changeParty = (id: string) => { setParty(id); setTerm(''); setAlloc({}) }
  const autoAllocate = () => {
    let left = Number(amount) || sum(invoices, 'available')
    if (amount === '') setAmount(String(left))
    const next: Record<string, string> = {}
    for (const i of invoices) {
      const take = Math.min(left, i.available)
      if (take > 0) { next[i.erp_name] = String(take); left -= take }
    }
    setAlloc(next)
  }

  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!window.confirm(`Ghi ${DIRECTION_LABEL[direction].toLowerCase()} ${fmtMoney(total)} và gửi sang ERPNext?`)) return
    setBusy(true); setSaveError(null)
    try {
      const saved = await finRpc<{ id: string }>('fin_payment_create', {
        p: { direction, party_id: party, term_id: term || null, amount: total, method, paid_date: paidDate, reference_no: reference, note },
        p_allocations: allocations,
      })
      nav(`/finance/payments/${saved.id}`, { replace: true })
    } catch (err) { setSaveError(message(err)); setBusy(false) }
  }

  return (
    <div className="page">
      <PageHeader title="Lập phiếu thu / chi" actions={<Link className="btn" to="/finance/payments">← Danh sách</Link>} />
      <ErrorBox error={saveError ?? error} />
      <form onSubmit={save}>
        <div className="panel pad">
          <div className="form-row">
            <Field label="Đối tác" required><select required value={party} onChange={(e) => changeParty(e.target.value)}>
              <option value="">— Chọn {direction === 'receive' ? 'khách hàng' : 'nhà cung cấp'} —</option>
              {parties.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
            <Field label="Loại phiếu"><select value={direction} onChange={(e) => { setDirection(e.target.value); changeParty('') }}>
              <option value="receive">Phiếu thu (khách hàng)</option><option value="pay">Phiếu chi (nhà cung cấp)</option></select></Field>
            <Field label="Số tiền (₫)" required><input className="num" type="number" min={1} step="any" value={amount}
              placeholder={allocated ? String(allocated) : ''} required={!allocated} onChange={(e) => setAmount(e.target.value)} /></Field>
          </div>
          <div className="form-row">
            <Field label="Số giao dịch / UNC" required={method === 'bank'}><input value={reference} required={method === 'bank'} onChange={(e) => setReference(e.target.value)} /></Field>
            <Field label="Hình thức"><select value={method} onChange={(e) => setMethod(e.target.value)}>
              <option value="bank">Chuyển khoản</option><option value="cash">Tiền mặt</option></select></Field>
            <Field label="Ngày thu / chi" required><input type="date" required max={todayVN()} value={paidDate} onChange={(e) => setPaidDate(e.target.value)} /></Field>
          </div>
          <div className="form-row">
            {direction === 'receive' && <Field label="Đợt thu (tuỳ chọn)"><select value={term} onChange={(e) => { setTerm(e.target.value); setAlloc({}) }}>
              <option value="">— Không gắn đợt —</option>
              {terms.map((s) => <option key={s.id} value={s.id}>{s.project_code} · {s.name} (còn {fmtMoney(s.remaining)})</option>)}</select></Field>}
            <Field label="Ghi chú"><input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
          </div>
        </div>

        <div className="row between"><h3>Phân bổ vào hoá đơn</h3>
          <div className="row gap">
            <button type="button" className="btn sm" disabled={!invoices.length} onClick={autoAllocate}>Phân bổ tự động (hạn cũ trước)</button>
            <button type="button" className="btn sm" disabled={!allocated} onClick={() => setAlloc({})}>Bỏ phân bổ</button>
          </div></div>
        {!party ? <Empty text="Chọn đối tác để xem hoá đơn còn nợ" /> : invoices.length === 0 ?
          <Empty text="Không có hoá đơn còn nợ — phiếu sẽ ghi là tạm ứng / trả trước" /> :
          <div className="panel table-wrap"><table>
            <thead><tr><th>Hoá đơn</th><th>Mã đơn</th><th>Hạn</th><th>Trạng thái</th><th className="right">Tổng</th><th className="right">Còn phân bổ được</th><th className="right">Phân bổ (₫)</th></tr></thead>
            <tbody>{invoices.map((i) => <tr key={i.erp_name}>
              <td><Link to={invoicePath(kind, i.id)}>{i.code ?? i.erp_name}</Link><div className="muted small">{i.erp_name}</div></td>
              <td>{i.project_code ?? '—'}</td><td>{fmtDate(i.due_date)}</td><td><FinBadge map={INVOICE_STATUS} value={i.status} /></td>
              <td className="right">{fmtMoney(i.grand_total)}</td><td className="right">{fmtMoney(i.available)}</td>
              <td className="right"><input className="num" type="number" min={0} max={i.available} step="any" aria-label={`Phân bổ cho ${i.erp_name}`}
                value={alloc[i.erp_name] ?? ''} onChange={(e) => setAlloc((a) => ({ ...a, [i.erp_name]: e.target.value }))} /></td></tr>)}</tbody></table></div>}

        {mismatch && <div className="error-box">Tổng phân bổ {fmtMoney(allocated)} phải bằng số tiền phiếu {fmtMoney(total)}.</div>}
        <div className="row between mt">
          <span>Số tiền phiếu <b>{fmtMoney(total)}</b> · đã phân bổ <b>{fmtMoney(allocated)}</b></span>
          <button className="btn primary" disabled={busy || !party || !(total > 0) || mismatch}>Ghi phiếu & gửi ERPNext</button>
        </div>
      </form>
    </div>
  )
}

/* ===================== LỊCH THU THEO ĐỢT ===================== */
export function SchedulePage() {
  const { can } = useAuth()
  const nav = useNavigate()
  const [params, setParams] = useSearchParams()
  const project = params.get('project')
  const canCreate = can('finance', 'create')

  const cfg = useMemo<ListConfig>(() => ({
    crumb: ['Tài chính', 'Lịch thu theo đợt'], module: 'finance', source: 'fin_payment_schedule', readOnly: true,
    ownerScopes: false, selectable: false, filteredKpis: true, tabs: L.finPaymentTabs,
    searchKeys: ['project_code', 'project_name', 'customer_name', 'name'], order: { col: 'effective_due', asc: true },
    loadRows: () => finRpc<Row[]>('fin_schedule', { p_project: project }),
    emptyText: 'Chưa có kế hoạch thu',
    filters: [{ key: 'state', label: 'Mọi trạng thái', options: statusOptions(TERM_STATE) }],
    toolbarExtra: project ? <button className="tb-btn" onClick={() => setParams({})}>Đang lọc theo mã đơn ✕</button> : undefined,
    kpis: [
      { label: 'Giá trị các đợt', icon: '∑', count: (r) => fmtMoney(sum(r, 'amount')) },
      { label: 'Đã thu', icon: '✓', tone: 'green', count: (r) => fmtMoney(sum(r, 'collected')) },
      { label: 'Còn phải thu', icon: '⏳', tone: 'amber', count: (r) => fmtMoney(sum(r, 'remaining')) },
      { label: 'Đợt quá hạn', icon: '⏰', tone: 'red', count: (r) => r.filter((x) => x.state === 'overdue').length },
    ],
    columns: [
      { key: 'project_code', label: 'Mã đơn', type: 'code', width: 120 },
      { key: 'name', label: 'Đợt', width: 220, value: (r) => `${r.seq}. ${r.name}`, render: (r) => <>{r.seq}. {r.name}
        <div className="muted small">{[r.percent && `${fmtNum(r.percent)}%`, r.milestone && `Mốc ${r.milestone_name ?? r.milestone}`, r.source === 'contract' && 'Từ hợp đồng'].filter(Boolean).join(' · ')}</div></> },
      { key: 'customer_name', label: 'Khách hàng', width: 200 },
      { key: 'effective_due', label: 'Hạn thu', type: 'date', width: 110 },
      { key: 'amount', label: 'Số tiền', type: 'money', align: 'right' },
      { key: 'billed', label: 'Đã lập HĐ', type: 'money', align: 'right' },
      { key: 'collected', label: 'Đã thu', type: 'money', align: 'right' },
      { key: 'remaining', label: 'Còn lại', type: 'money', align: 'right' },
      { key: 'pending', label: 'Đang chờ ghi sổ', type: 'money', align: 'right' },
      { key: 'state', label: 'Trạng thái', width: 170, value: (r) => statusLabel(TERM_STATE, r.state),
        render: (r) => <><FinBadge map={TERM_STATE} value={r.state} />{r.days_overdue > 0 && <span className="danger-text small"> {r.days_overdue} ngày</span>}</> },
      { key: 'invoices', label: 'Hoá đơn', width: 200, value: (r) => (r.invoices as Row[]).map((i) => i.erp_name ?? i.code).join(', '),
        render: (r) => (r.invoices as Row[]).map((i) => <div key={i.id}>{i.erp_name ? <Erp doctype="Sales Invoice" name={i.erp_name} /> : <>{i.code} <FinBadge map={INVOICE_STATUS} value={i.status} /></>}</div>) },
      { key: 'advances', label: 'Phiếu thu', width: 200, value: (r) => (r.advances as Row[]).map((p) => p.erp_name ?? p.code).join(', '),
        render: (r) => (r.advances as Row[]).map((p) => <div key={p.id}>{p.erp_name ? <Erp doctype="Payment Entry" name={p.erp_name} /> : <>{p.code} <FinBadge map={PAYMENT_STATUS} value={p.status} /></>}</div>) },
    ],
    rowActions: (r) => canCreate && Number(r.remaining) - Number(r.pending) > 0.5
      ? <button className="btn sm" onClick={() => nav(`/finance/payments/new?kind=sales&term=${r.id}`)}>Thu tiền</button> : null,
  }), [project, canCreate, nav, setParams])

  return <ListPage cfg={cfg} active="Lịch thu theo đợt" />
}

/* ===================== CÔNG NỢ & TUỔI NỢ ===================== */
const BUCKETS = [
  ['current', 'Trong hạn'], ['d30', '1–30 ngày'], ['d60', '31–60 ngày'], ['d90', '61–90 ngày'], ['d90p', 'Trên 90 ngày'],
] as const
type Bucket = (typeof BUCKETS)[number][0]
interface Party { key: string; name: string; buckets: Record<Bucket, number>; total: number; advance: number; items: Row[]; advances: Row[] }

function groupByParty(items: Row[], advances: Row[]): Party[] {
  const map = new Map<string, Party>()
  const get = (r: Row) => {
    const key = String(r.party_id ?? r.party_name)
    let p = map.get(key)
    if (!p) map.set(key, p = { key, name: r.party_name ?? '—', buckets: { current: 0, d30: 0, d60: 0, d90: 0, d90p: 0 }, total: 0, advance: 0, items: [], advances: [] })
    return p
  }
  for (const i of items) {
    const p = get(i)
    p.buckets[i.bucket as Bucket] += Number(i.outstanding); p.total += Number(i.outstanding); p.items.push(i)
  }
  for (const a of advances) { const p = get(a); p.advance += Number(a.amount); p.advances.push(a) }
  return [...map.values()].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name, 'vi'))
}

export function AgingPage() {
  const { can } = useAuth()
  const [params] = useSearchParams()
  const kind = asKind(params.get('kind'))
  const [q, setQ] = useState('')
  const [openKey, setOpenKey] = useState<string | null>(null)
  const [exportError, setExportError] = useState<string | null>(null)
  const { data, error, loading, reload } = useLoad(async () => ({
    kind, ...await finRpc<{ as_of: string; items: Row[]; advances: Row[] }>('fin_aging', { p_kind: kind }),
  }), [kind])

  const ready = data?.kind === kind ? data : null
  const parties = groupByParty(ready?.items ?? [], ready?.advances ?? [])
    .filter((p) => !q || p.name.toLowerCase().includes(q.trim().toLowerCase()))
  const bucketTotal = (b: Bucket) => parties.reduce((s, p) => s + p.buckets[b], 0)
  const total = parties.reduce((s, p) => s + p.total, 0)
  const advance = parties.reduce((s, p) => s + p.advance, 0)
  const partyLabel = kind === 'sales' ? 'Khách hàng' : 'Nhà cung cấp'
  const advanceLabel = kind === 'sales' ? 'Khách tạm ứng' : 'Đã trả trước'

  const exportExcel = () => exportWorkbook(kind === 'sales' ? 'Tuổi nợ phải thu' : 'Tuổi nợ phải trả',
    [partyLabel, ...BUCKETS.map(([, l]) => l), 'Tổng còn nợ', advanceLabel, 'Nợ ròng'],
    parties.map((p) => [p.name, ...BUCKETS.map(([b]) => p.buckets[b]), p.total, p.advance, p.total - p.advance]))
    .catch((e) => setExportError(message(e)))

  return (
    <div className="page">
      <Tabs items={[
        { label: 'Phải thu khách hàng', to: '/finance/aging', active: kind === 'sales' },
        { label: 'Phải trả nhà cung cấp', to: '/finance/aging?kind=purchase', active: kind === 'purchase' },
      ]} />
      <ErrorBox error={exportError ?? error} />
      <Kpis items={[
        { label: kind === 'sales' ? 'Tổng phải thu' : 'Tổng phải trả', value: fmtMoney(total), icon: '∑' },
        { label: 'Quá hạn', value: fmtMoney(total - bucketTotal('current')), icon: '⏰', tone: 'red' },
        { label: 'Quá hạn trên 90 ngày', value: fmtMoney(bucketTotal('d90p')), icon: '⚠', tone: 'amber' },
        { label: advanceLabel, value: fmtMoney(advance), icon: '↺', tone: 'green' },
      ]} />
      <div className="panel">
        <div className="toolbar">
          <input className="search" placeholder={`🔍 ${partyLabel}…`} value={q} onChange={(e) => setQ(e.target.value)} />
          <span className="muted small">Tính đến {fmtDate(ready?.as_of)} · theo sổ ERPNext</span>
          <span className="spacer" />
          <button className="btn sm" disabled={loading} onClick={reload}>Làm mới</button>
          {can('finance', 'export') && <button className="btn sm" disabled={!parties.length} onClick={exportExcel}>Xuất Excel</button>}
        </div>
        <div className="table-wrap"><table>
          <thead><tr><th>{partyLabel}</th>{BUCKETS.map(([b, l]) => <th key={b} className="right">{l}</th>)}
            <th className="right">Tổng còn nợ</th><th className="right">{advanceLabel}</th><th className="right">Nợ ròng</th></tr></thead>
          <tbody>
            {parties.map((p) => <Fragment key={p.key}>
              <tr className="clickable" aria-expanded={openKey === p.key} onClick={() => setOpenKey(openKey === p.key ? null : p.key)}>
                <td>{openKey === p.key ? '▾' : '▸'} {p.name}</td>
                {BUCKETS.map(([b]) => <td key={b} className={`right${b !== 'current' && p.buckets[b] > 0 ? ' danger-text' : ''}`}>{p.buckets[b] ? fmtMoney(p.buckets[b]) : '—'}</td>)}
                <td className="right"><b>{fmtMoney(p.total)}</b></td><td className="right">{p.advance ? fmtMoney(p.advance) : '—'}</td>
                <td className="right">{fmtMoney(p.total - p.advance)}</td></tr>
              {openKey === p.key && <tr><td colSpan={BUCKETS.length + 4}>
                <table><thead><tr><th>Chứng từ ERPNext</th><th>Mã đơn</th><th>Số HĐ GTGT</th><th>Ngày</th><th>Hạn</th><th className="right">Quá hạn (ngày)</th><th className="right">Tổng</th><th className="right">Còn nợ</th></tr></thead>
                  <tbody>
                    {p.items.map((i) => <tr key={i.erp_name}>
                      <td><Erp doctype={INVOICE_DOCTYPE[kind]} name={i.erp_name} /> · <Link to={invoicePath(kind, i.erp_name)}>Chi tiết</Link></td>
                      <td>{i.project_code ?? '—'}</td><td>{i.bill_no ?? '—'}</td><td>{fmtDate(i.posting_date)}</td><td>{fmtDate(i.due_date)}</td>
                      <td className="right">{i.days_overdue || '—'}</td><td className="right">{fmtMoney(i.grand_total)}</td><td className="right">{fmtMoney(i.outstanding)}</td></tr>)}
                    {p.advances.map((a) => <tr key={a.erp_name}>
                      <td><Erp doctype="Payment Entry" name={a.erp_name} /> · {advanceLabel}</td><td>{a.project_code ?? '—'}</td><td>—</td><td>{fmtDate(a.posting_date)}</td>
                      <td>—</td><td className="right">—</td><td className="right">—</td><td className="right">−{fmtMoney(a.amount)}</td></tr>)}
                  </tbody></table></td></tr>}
            </Fragment>)}
            {parties.length > 0 && <tr><td><b>Tổng cộng</b></td>{BUCKETS.map(([b]) => <td key={b} className="right"><b>{fmtMoney(bucketTotal(b))}</b></td>)}
              <td className="right"><b>{fmtMoney(total)}</b></td><td className="right"><b>{fmtMoney(advance)}</b></td><td className="right"><b>{fmtMoney(total - advance)}</b></td></tr>}
          </tbody></table></div>
        {loading ? <div className="loading">Đang tải…</div> : !error && parties.length === 0 && <Empty text="Không có công nợ" />}
      </div>
    </div>
  )
}
