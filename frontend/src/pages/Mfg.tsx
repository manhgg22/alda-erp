// Sản xuất: lệnh sản xuất (Work Order ERPNext), báo công đoạn tại xưởng (Job Card), tồn thành phẩm.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { supabase, translateError } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { fmtDate, fmtDateTime, fmtMoney, fmtNum, todayVN } from '../lib/format'
import { Badge, Empty, ErrorBox, Field, Kpis, Modal, PageHeader, Tabs } from '../components/ui'
import { ErpLink } from '../components/ErpStatus'

type Any = any // eslint-disable-line @typescript-eslint/no-explicit-any
const err = (e: unknown) => translateError((e as { message?: string })?.message ?? String(e))
async function rpc<T = Any>(fn: string, args: object): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args); if (error) throw error; return data as T
}
const erpLink = (doctype: string, name?: string | null) => name
  ? <ErpLink doctype={doctype} name={name}>{name} ↗</ErpLink> : null
const pct = (a: number, b: number) => (b > 0 ? Math.round((100 * a) / b) : 0)

function Progress({ value }: { value: number }) {
  return <div style={{ background: 'var(--line, #e5e7eb)', borderRadius: 4, height: 8, minWidth: 80 }}>
    <div style={{ width: `${Math.min(100, value)}%`, background: 'var(--blue, #2563eb)', height: 8, borderRadius: 4 }} /></div>
}

/** Danh sách + chi tiết lệnh sản xuất */
export function WorkOrdersPage() {
  const { can } = useAuth()
  const [params, setParams] = useSearchParams()
  const [tab, setTab] = useState<'run' | 'done' | 'all' | 'fg'>('run')
  const [rows, setRows] = useState<Any[]>([])
  const [fg, setFg] = useState<Any[]>([])
  const [q, setQ] = useState('')
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const openId = params.get('id')

  const load = useCallback(async () => {
    const [w, s] = await Promise.all([
      supabase.from('work_orders_v').select('*').order('created_at', { ascending: false }).limit(300),
      supabase.from('product_stock').select('*').order('code'),
    ])
    if (w.error) setError(err(w.error)); setRows(w.data ?? []); setFg(s.data ?? [])
  }, [])
  useEffect(() => { load() }, [load])
  // Trạng thái thay đổi do bridge (ERPNext xác nhận) → tự làm mới
  useEffect(() => {
    const ch = supabase.channel('wo-live').on('postgres_changes', { event: '*', schema: 'public', table: 'work_orders' }, () => load()).subscribe()
    return () => { supabase.removeChannel(ch) }
  }, [load])

  const shown = rows.filter((r) => (tab === 'run' ? ['draft', 'releasing', 'released', 'in_process', 'stopped', 'cancelling'].includes(r.status)
    : tab === 'done' ? ['completed', 'cancelled'].includes(r.status) : true)
    && (!q || `${r.code} ${r.project_code} ${r.product_code} ${r.product_name}`.toLowerCase().includes(q.toLowerCase())))
  const running = rows.filter((r) => ['released', 'in_process'].includes(r.status))
  const late = running.filter((r) => r.due_date && r.due_date < todayVN())

  return (
    <div className="page">
      <PageHeader actions={can('mfg', 'create') && <button className="btn primary" onClick={() => setCreating(true)}>+ Lệnh sản xuất</button>} />
      <Kpis items={[
        { label: 'Đang sản xuất', value: running.length, icon: '⚙', tone: 'green' },
        { label: 'Trễ hạn', value: late.length, icon: '⏰', tone: late.length ? 'red' : 'gray' },
        { label: 'Giờ chuẩn còn lại', value: fmtNum(Math.round(running.reduce((s, r) => s + Math.max(0, Number(r.planned_hours) - Number(r.actual_hours)), 0))), icon: '⏱' },
        { label: 'Thành phẩm sẵn kho', value: fmtNum(fg.reduce((s, r) => s + Number(r.on_hand), 0)), icon: '📦', tone: 'blue' },
      ]} />
      <Tabs items={[{ label: 'Đang chạy', active: tab === 'run', onClick: () => setTab('run') }, { label: 'Đã xong', active: tab === 'done', onClick: () => setTab('done') },
        { label: 'Tất cả', active: tab === 'all', onClick: () => setTab('all') }, { label: `Tồn thành phẩm (${fg.length})`, active: tab === 'fg', onClick: () => setTab('fg') }]} />
      <ErrorBox error={error} />
      {tab === 'fg' ? <table><thead><tr><th>Mã</th><th>Thành phẩm</th><th>Kho</th><th className="right">Tồn</th>{can('prices') && <th className="right">Giá vốn</th>}</tr></thead>
        <tbody>{fg.map((r) => <tr key={`${r.product_id}-${r.warehouse_id}`}><td className="code">{r.code}</td><td>{r.name}</td><td>{r.warehouse_code}</td>
          <td className="right">{fmtNum(r.on_hand)}</td>{can('prices') && <td className="right">{fmtMoney(Math.round(r.stock_value))}</td>}</tr>)}</tbody></table>
      : <>
        <div className="toolbar"><input className="search" placeholder="🔍 Mã lệnh, mã đơn, thành phẩm…" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        <table><thead><tr><th>Lệnh</th><th>Mã đơn</th><th>Thành phẩm</th><th className="right">SL</th><th>Công đoạn</th><th>Tiến độ</th><th>Giờ chuẩn / thực</th><th>Hạn</th><th>Trạng thái</th></tr></thead>
          <tbody>{shown.map((r) => <tr key={r.id} className="clickable" onClick={() => setParams({ id: r.id })}>
            <td className="code">{r.code}</td><td>{r.project_code ?? '—'}</td><td>{r.product_code} · {r.product_name}<div className="muted small">BOM {r.bom_version}</div></td>
            <td className="right">{fmtNum(r.produced_qty)}/{fmtNum(r.qty)}</td>
            <td>{r.current_op ?? (r.ops_total ? 'Đã xong các công đoạn' : '—')}</td>
            <td><Progress value={pct(Number(r.ops_done), Number(r.ops_total))} /><span className="muted small">{r.ops_done}/{r.ops_total}</span></td>
            <td>{fmtNum(Math.round(Number(r.planned_hours) * 10) / 10)} / {fmtNum(Math.round(Number(r.actual_hours) * 10) / 10)} h</td>
            <td className={r.due_date && r.due_date < todayVN() && !['completed', 'cancelled'].includes(r.status) ? 'danger' : ''}>{fmtDate(r.due_date)}</td>
            <td><Badge value={r.status} />{r.erp_error && <div className="badge badge-red" title={r.erp_error}>● Lỗi ERPNext</div>}</td></tr>)}</tbody></table>
        {shown.length === 0 && <Empty text="Không có lệnh sản xuất" />}
      </>}
      {creating && <CreateWo onClose={() => setCreating(false)} onDone={(id) => { setCreating(false); load(); setParams({ id }) }} />}
      {openId && <WoDetail id={openId} onClose={() => { setParams({}); load() }} />}
    </div>
  )
}

function CreateWo({ onClose, onDone }: { onClose: () => void; onDone: (id: string) => void }) {
  const [projects, setProjects] = useState<Any[]>([])
  const [products, setProducts] = useState<Any[]>([])
  const [whs, setWhs] = useState<Any[]>([])
  const [f, setF] = useState<Any>({ project_id: '', product_id: '', qty: 1, planned_start: todayVN(), due_date: '' })
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    supabase.from('projects').select('id, code, name, product_id, qty, due_date, status').not('status', 'in', '(done,cancelled)').order('code', { ascending: false }).then(({ data }) => setProjects(data ?? []))
    supabase.from('products').select('id, code, name, bom(id, version, status, is_active)').eq('active', true).order('code').then(({ data }) => setProducts(data ?? []))
    supabase.from('warehouses').select('id, code, name').eq('active', true).order('code').then(({ data }) => setWhs(data ?? []))
  }, [])
  const prod = products.find((p) => p.id === f.product_id)
  const bom = prod?.bom?.find((b: Any) => b.is_active && b.status === 'approved')
  function pickProject(id: string) {
    const p = projects.find((x) => x.id === id)
    setF({ ...f, project_id: id, ...(p ? { product_id: p.product_id ?? f.product_id, qty: p.qty ?? 1, due_date: p.due_date ?? '' } : {}) })
  }
  async function save(release: boolean) {
    setError(null)
    try {
      const w = await rpc('wo_save', { p_id: null, p_head: { ...f, bom_id: bom?.id } })
      if (release) await rpc('wo_action', { p_id: w.id, p_action: 'release' })
      onDone(w.id)
    } catch (e) { setError(err(e)) }
  }
  return <Modal title="Lệnh sản xuất mới" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Huỷ</button>
    <button className="btn" disabled={!bom} onClick={() => save(false)}>Lưu nháp</button>
    <button className="btn primary" disabled={!bom} onClick={() => save(true)}>Phát hành sang ERPNext</button></>}>
    <ErrorBox error={error} />
    <div className="form-row">
      <Field label="Mã đơn (dự án)"><select value={f.project_id} onChange={(e) => pickProject(e.target.value)}>
        <option value="">— Sản xuất tồn kho, không theo đơn —</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}</select></Field>
      <Field label="Thành phẩm" required><select value={f.product_id} onChange={(e) => setF({ ...f, product_id: e.target.value })}>
        <option value="">—</option>{products.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}</select></Field>
      <Field label="Số lượng" required><input className="num" type="number" min={1} value={f.qty} onChange={(e) => setF({ ...f, qty: Number(e.target.value) })} /></Field>
      <Field label="Bắt đầu dự kiến"><input type="date" value={f.planned_start} onChange={(e) => setF({ ...f, planned_start: e.target.value })} /></Field>
      <Field label="Hạn hoàn thành"><input type="date" value={f.due_date ?? ''} onChange={(e) => setF({ ...f, due_date: e.target.value })} /></Field>
      <Field label="Kho vật tư"><select value={f.source_warehouse_id ?? ''} onChange={(e) => setF({ ...f, source_warehouse_id: e.target.value })}>
        <option value="">Mặc định (KHO NK)</option>{whs.map((w) => <option key={w.id} value={w.id}>{w.code} · {w.name}</option>)}</select></Field>
    </div>
    {f.product_id && (bom ? <p className="muted small">Dùng BOM {bom.version} (đã duyệt). Phiếu công đoạn sinh theo quy trình của BOM.</p>
      : <div className="alert">Thành phẩm chưa có BOM đã duyệt. Kỹ thuật cần soạn và duyệt BOM trước (BOM là bắt buộc).</div>)}
  </Modal>
}

function WoDetail({ id, onClose }: { id: string; onClose: () => void }) {
  const { can } = useAuth()
  const nav = useNavigate()
  const [w, setW] = useState<Any | null>(null)
  const [jobs, setJobs] = useState<Any[]>([])
  const [items, setItems] = useState<Any[]>([])
  const [logs, setLogs] = useState<Any[]>([])
  const [comps, setComps] = useState<Any[]>([])
  const [docs, setDocs] = useState<Any[]>([])
  const [short, setShort] = useState<Any[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    const [a, b, c, d, e, f] = await Promise.all([
      supabase.from('work_orders_v').select('*').eq('id', id).maybeSingle(),
      supabase.from('job_cards').select('*').eq('work_order_id', id).order('seq'),
      supabase.from('work_order_items').select('*, material:materials(code, name, unit:units(code))').eq('work_order_id', id),
      supabase.from('job_card_logs').select('*, job:job_cards!inner(work_order_id, operation)').eq('job.work_order_id', id).order('created_at', { ascending: false }).limit(50),
      supabase.from('wo_completions').select('*').eq('work_order_id', id).order('created_at', { ascending: false }),
      supabase.from('stock_docs').select('id, doc_no, status, erp_name, erp_error, created_at').eq('work_order_id', id).order('created_at', { ascending: false }),
    ])
    setW(a.data); setJobs(b.data ?? []); setItems(c.data ?? []); setLogs(d.data ?? []); setComps(e.data ?? []); setDocs(f.data ?? [])
  }, [id])
  useEffect(() => { load() }, [load])
  useEffect(() => {
    const ch = supabase.channel(`wo-${id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'work_orders', filter: `id=eq.${id}` }, () => load())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'job_cards', filter: `work_order_id=eq.${id}` }, () => load())
      .subscribe()
    return () => { supabase.removeChannel(ch) }
  }, [id, load])

  const run = async (fn: () => Promise<unknown>) => { setBusy(true); setError(null); try { await fn(); await load() } catch (e) { setError(err(e)) } finally { setBusy(false) } }
  const action = (a: string, confirm?: string) => run(async () => { if (confirm && !window.confirm(confirm)) return; await rpc('wo_action', { p_id: id, p_action: a }) })
  const issue = () => run(async () => { const doc = await rpc<string>('wo_issue_draft', { p_wo: id }); nav(`/warehouse/docs/${doc}`) })
  const complete = () => run(async () => {
    const ready = jobs.length ? Math.min(...jobs.map((j) => Number(j.completed_qty))) : Number(w.qty)
    const left = Math.max(0, Math.min(ready, Number(w.qty)) - Number(w.produced_qty))
    const v = window.prompt(`Số lượng hoàn thành nhập kho thành phẩm (tối đa ${left})`, String(left)); if (!v) return
    await rpc('wo_complete', { p_wo: id, p_qty: Number(v) })
  })
  const checkShort = () => run(async () => setShort(await rpc('wo_shortage', { p_wo: id })))
  const makePr = () => run(async () => {
    const lines = (short ?? []).filter((s) => s.short > 0)
    if (!lines.length) return
    const prId = crypto.randomUUID()
    const { data: wh } = await supabase.from('warehouses').select('id').eq('id', w.source_warehouse_id).maybeSingle()
    const need = new Date(Date.now() + 7 * 86400e3).toLocaleDateString('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' })
    await rpc('save_pr_draft', { p_id: prId, p_expected_updated_at: null,
      p_head: { title: `Vật tư thiếu cho ${w.code}${w.project_code ? ` (${w.project_code})` : ''}`, warehouse_id: wh?.id, need_date: need, reason: `Thiếu theo BOM ${w.bom_version} của lệnh ${w.code}` },
      p_lines: lines.map((s) => ({ material_id: s.material_id, qty: s.short, allocations: w.project_id ? [{ project_id: w.project_id, qty: s.short }] : [] })) })
    nav(`/purchasing/pr/${prId}`)
  })

  if (!w) return <Modal title="Lệnh sản xuất" onClose={onClose}><Empty text="Đang tải…" /></Modal>
  const live = ['released', 'in_process'].includes(w.status)
  const needIssue = items.some((i) => Number(i.required_qty) > Number(i.transferred_qty))
  return <Modal wide title={`${w.code} · ${w.product_code} ${w.product_name}`} onClose={onClose} footer={<>
    {w.status === 'draft' && can('mfg', 'create') && <><button className="btn" disabled={busy} onClick={() => action('cancel', 'Huỷ lệnh nháp?')}>Huỷ</button>
      <button className="btn primary" disabled={busy} onClick={() => action('release')}>Phát hành sang ERPNext</button></>}
    {w.erp_error && can('mfg', 'create') && <button className="btn" disabled={busy} onClick={() => action('retry')}>Gửi lại ERPNext</button>}
    {live && can('mfg', 'edit') && <button className="btn" disabled={busy} onClick={() => action('stop', 'Tạm dừng lệnh?')}>Tạm dừng</button>}
    {w.status === 'stopped' && can('mfg', 'edit') && <button className="btn" disabled={busy} onClick={() => action('resume')}>Chạy tiếp</button>}
    {live && needIssue && (can('warehouse', 'create') || can('mfg', 'edit')) && <button className="btn" disabled={busy} onClick={issue}>Lập phiếu cấp vật tư</button>}
    {live && can('mfg', 'edit') && <button className="btn primary" disabled={busy} onClick={complete}>Hoàn thành → nhập kho TP</button>}
  </>}>
    <ErrorBox error={error} />
    <div className="toolbar" style={{ flexWrap: 'wrap', gap: 10 }}>
      <Badge value={w.status} /> {erpLink('Work Order', w.erp_name)}
      <span>Mã đơn: <b>{w.project_code ?? '—'}</b></span><span>BOM {w.bom_version}</span>
      <span>SL {fmtNum(w.produced_qty)}/{fmtNum(w.qty)} · đã cấp vật tư {fmtNum(w.transferred_qty)} bộ</span>
      <span>Hạn {fmtDate(w.due_date)}</span>
    </div>
    {w.erp_error && <div className="alert">ERPNext: {w.erp_error}</div>}

    <h3>Công đoạn</h3>
    {jobs.length === 0 ? <Empty text={w.status === 'draft' ? 'Phát hành để sinh phiếu công đoạn' : 'BOM không có quy trình công đoạn'} /> :
      <table><thead><tr><th>#</th><th>Công đoạn</th><th>Trạm</th><th className="right">Xong / cần</th><th className="right">Giờ chuẩn</th><th className="right">Giờ thực</th><th>Trạng thái</th></tr></thead>
        <tbody>{jobs.map((j) => <tr key={j.id}><td>{j.seq}</td><td>{j.operation}</td><td>{j.workstation}</td><td className="right">{fmtNum(j.completed_qty)}/{fmtNum(j.for_qty)}</td>
          <td className="right">{fmtNum(Math.round(j.planned_hours * 10) / 10)}</td>
          <td className={`right${Number(j.actual_hours) > Number(j.planned_hours) * 1.15 ? ' danger' : ''}`}>{fmtNum(Math.round(j.actual_hours * 10) / 10)}</td>
          <td><Badge value={j.status} /> {erpLink('Job Card', j.erp_name)}</td></tr>)}</tbody></table>}

    <h3>Vật tư theo BOM</h3>
    {items.length === 0 ? <Empty text="Chưa có (ERPNext trả về sau khi phát hành)" /> :
      <table><thead><tr><th>Mã</th><th>Vật tư</th><th className="right">Cần</th><th className="right">Đã cấp</th><th className="right">Đã tiêu hao</th></tr></thead>
        <tbody>{items.map((i) => <tr key={i.material_id}><td className="code">{i.material?.code}</td><td>{i.material?.name}</td>
          <td className="right">{fmtNum(i.required_qty)} {i.material?.unit?.code}</td>
          <td className={`right${Number(i.transferred_qty) < Number(i.required_qty) ? ' warn' : ''}`}>{fmtNum(i.transferred_qty)}</td><td className="right">{fmtNum(i.consumed_qty)}</td></tr>)}</tbody></table>}
    {live && needIssue && <div className="toolbar"><button className="btn sm" disabled={busy} onClick={checkShort}>Kiểm tra thiếu vật tư</button>
      {short && short.some((s) => s.short > 0) && can('pr', 'create') && <button className="btn sm primary" disabled={busy} onClick={makePr}>Lập PR phần thiếu</button>}
      {short && !short.some((s) => s.short > 0) && <span className="muted small">✓ Kho đủ vật tư — lập phiếu cấp vật tư.</span>}</div>}
    {short && short.some((s) => s.short > 0) && <table><thead><tr><th>Mã</th><th className="right">Cần cấp</th><th className="right">Tồn kho nguồn</th><th className="right">Thiếu</th></tr></thead>
      <tbody>{short.filter((s) => s.short > 0).map((s) => <tr key={s.material_id}><td className="code">{s.code} <span className="muted">{s.name}</span></td>
        <td className="right">{fmtNum(s.need)}</td><td className="right">{fmtNum(s.on_hand)}</td><td className="right danger">{fmtNum(s.short)} {s.unit}</td></tr>)}</tbody></table>}

    {(docs.length > 0 || comps.length > 0) && <><h3>Chứng từ</h3><ul className="small">
      {docs.map((d) => <li key={d.id}><a href={`/warehouse/docs/${d.id}`} onClick={(e) => { e.preventDefault(); nav(`/warehouse/docs/${d.id}`) }}>{d.doc_no}</a> cấp vật tư · <Badge value={d.status} /> {erpLink('Stock Entry', d.erp_name)}{d.erp_error && <span className="danger"> {d.erp_error}</span>}</li>)}
      {comps.map((c) => <li key={c.id}>Nhập kho {fmtNum(c.qty)} TP · {fmtDateTime(c.created_at)} · <Badge value={c.status} /> {erpLink('Stock Entry', c.erp_name)}{c.erp_error && <span className="danger"> {c.erp_error}</span>}</li>)}
    </ul></>}
    {logs.length > 0 && <><h3>Báo công đoạn gần đây</h3><ul className="small">{logs.slice(0, 12).map((l) => <li key={l.id}>
      {fmtDateTime(l.from_time)} → {fmtDateTime(l.to_time)} · {l.job?.operation} · xong {fmtNum(l.completed_qty)} · {l.workers} người · <Badge value={l.status} />{l.erp_error && <span className="danger"> {l.erp_error}</span>}</li>)}</ul></>}
  </Modal>
}

/** Bảng công đoạn tại xưởng — dùng trên điện thoại: chọn trạm, bấm Bắt đầu / Xong */
export function ShopFloorPage() {
  const { can } = useAuth()
  const [jobs, setJobs] = useState<Any[]>([])
  const [ws, setWs] = useState<string>(() => { try { return localStorage.getItem('alda-xuong-ws') ?? '' } catch { return '' } })
  const [report, setReport] = useState<Any | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const starts = (): Record<string, string> => { try { return JSON.parse(localStorage.getItem('alda-xuong-start') ?? '{}') } catch { return {} } }
  const [started, setStarted] = useState<Record<string, string>>(starts)

  const load = useCallback(async () => {
    const { data, error } = await supabase.from('job_cards')
      .select('*, wo:work_orders!inner(id, code, status, qty, project:projects(code, name), product:products(code, name)), logs:job_card_logs(id, status, erp_error, completed_qty, created_at)')
      .not('status', 'in', '(Completed,Cancelled)').in('wo.status', ['released', 'in_process']).order('seq')
    if (error) setError(err(error)); else setJobs(data ?? [])
  }, [])
  useEffect(() => { load() }, [load])
  useEffect(() => {
    const ch = supabase.channel('xuong').on('postgres_changes', { event: '*', schema: 'public', table: 'job_cards' }, () => load())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'job_card_logs' }, () => load()).subscribe()
    return () => { supabase.removeChannel(ch) }
  }, [load])
  const stations = useMemo(() => [...new Set(jobs.map((j) => j.workstation))].sort(), [jobs])
  // Chỉ hiện công đoạn kế tiếp của mỗi lệnh (công đoạn trước đã xong) — tránh báo sai thứ tự
  const nextOf = useMemo(() => {
    const m = new Map<string, number>()
    for (const j of jobs) m.set(j.work_order_id, Math.min(m.get(j.work_order_id) ?? Infinity, j.seq))
    return m
  }, [jobs])
  const shown = jobs.filter((j) => (!ws || j.workstation === ws))
  const setStart = (id: string, v: string | null) => {
    const s = starts(); if (v) s[id] = v; else delete s[id]
    try { localStorage.setItem('alda-xuong-start', JSON.stringify(s)) } catch { /* trình duyệt chặn lưu */ }
    setStarted(s)
  }
  const canReport = can('mfg.report', 'create')

  return (
    <div className="page" style={{ maxWidth: 760 }}>
      <div className="toolbar" style={{ flexWrap: 'wrap', gap: 6 }}>
        <select value={ws} style={{ fontSize: 16, padding: 8 }} onChange={(e) => { setWs(e.target.value); try { localStorage.setItem('alda-xuong-ws', e.target.value) } catch { /* bỏ qua */ } }}>
          <option value="">Tất cả trạm ({jobs.length})</option>{stations.map((s) => <option key={s} value={s}>{s} ({jobs.filter((j) => j.workstation === s).length})</option>)}</select>
        <button className="btn" onClick={load}>↻ Làm mới</button>
      </div>
      <ErrorBox error={error} />
      {msg && <div className="alert" style={{ background: '#ecfdf5' }}>{msg}</div>}
      {shown.length === 0 && <Empty text="Không có công đoạn nào đang chờ ở trạm này" />}
      <div style={{ display: 'grid', gap: 10 }}>{shown.map((j) => {
        const isNext = nextOf.get(j.work_order_id) === j.seq
        const pending = (j.logs ?? []).filter((l: Any) => l.status === 'posting').length
        const failed = (j.logs ?? []).find((l: Any) => l.status === 'failed')
        return <div key={j.id} className="panel" style={{ opacity: isNext ? 1 : 0.55, padding: 14 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
            <div><div style={{ fontSize: 18, fontWeight: 600 }}>{j.seq}. {j.operation}</div>
              <div className="muted">{j.wo.code} · {j.wo.project?.code ?? 'tồn kho'} · {j.wo.product?.code} {j.wo.product?.name}</div>
              <div className="small">{j.workstation} · chuẩn {fmtNum(Math.round(j.planned_hours * 10) / 10)} h · xong {fmtNum(j.completed_qty)}/{fmtNum(j.for_qty)}</div></div>
            <Badge value={j.status} />
          </div>
          {pending > 0 && <div className="small muted">⏳ Đang ghi vào ERPNext…</div>}
          {failed && <div className="small danger">Lỗi lần báo trước: {failed.erp_error}</div>}
          {!isNext && <div className="small muted">Chờ công đoạn trước hoàn thành</div>}
          {canReport && isNext && <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
            {!started[j.id] ? <button className="btn" style={{ flex: 1, padding: 14, fontSize: 16 }} onClick={() => setStart(j.id, new Date().toISOString())}>▶ Bắt đầu</button>
              : <span className="small muted" style={{ flex: 1, alignSelf: 'center' }}>Bắt đầu lúc {fmtDateTime(started[j.id])}</span>}
            <button className="btn primary" style={{ flex: 1, padding: 14, fontSize: 16 }} onClick={() => setReport(j)}>✓ Báo xong</button>
          </div>}
        </div>
      })}</div>
      {report && <ReportJob job={report} start={started[report.id]} onClose={() => setReport(null)}
        onDone={(t) => { setStart(report.id, null); setReport(null); setMsg(t); load() }} />}
    </div>
  )
}

function ReportJob({ job, start, onClose, onDone }: { job: Any; start?: string; onClose: () => void; onDone: (msg: string) => void }) {
  const local = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
  const now = new Date()
  const guess = start ? new Date(start) : new Date(now.getTime() - Math.max(0.25, Number(job.planned_hours)) * 3600e3)
  const left = Math.max(0, Number(job.for_qty) - Number(job.completed_qty))
  const [f, setF] = useState({ from: local(guess), to: local(now), qty: left, workers: 2, note: '' })
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const hours = (new Date(f.to).getTime() - new Date(f.from).getTime()) / 3600e3
  async function send() {
    setBusy(true); setError(null)
    try {
      await rpc('job_report', { p_job: job.id, p_from: new Date(f.from).toISOString(), p_to: new Date(f.to).toISOString(), p_qty: f.qty, p_workers: f.workers, p_note: f.note })
      onDone(`Đã báo "${job.operation}" — ${fmtNum(Math.round(hours * 10) / 10)} giờ, ${f.qty} sản phẩm.`)
    } catch (e) { setError(err(e)) } finally { setBusy(false) }
  }
  return <Modal title={`Báo xong: ${job.operation}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Huỷ</button>
    <button className="btn primary" disabled={busy || hours <= 0} onClick={send}>Gửi</button></>}>
    <ErrorBox error={error} />
    <p className="muted">{job.wo.code} · {job.wo.product?.name} · chuẩn {fmtNum(Math.round(job.planned_hours * 10) / 10)} giờ</p>
    <div className="form-row">
      <Field label="Bắt đầu"><input type="datetime-local" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></Field>
      <Field label="Kết thúc"><input type="datetime-local" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></Field>
      <Field label={`Số sản phẩm xong (còn ${left})`}><input className="num" type="number" min={0} max={left} value={f.qty} onChange={(e) => setF({ ...f, qty: Number(e.target.value) })} /></Field>
      <Field label="Số người làm"><input className="num" type="number" min={1} value={f.workers} onChange={(e) => setF({ ...f, workers: Number(e.target.value) })} /></Field>
      <Field label="Ghi chú / sự cố"><input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
    </div>
    <p className="small">Thời gian: <b>{fmtNum(Math.round(hours * 10) / 10)} giờ</b>{hours > Number(job.planned_hours) * 1.15 && <span className="danger"> — vượt giờ chuẩn, ghi lý do vào ghi chú</span>}</p>
  </Modal>
}
