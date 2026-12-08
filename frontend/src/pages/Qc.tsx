// Chất lượng: danh sách phiếu kiểm / NCR (ListPage), việc chờ kiểm, mẫu kiểm, lập phiếu mới, xử lý NCR.
// Trạng thái màn hình nằm trên URL: ?tab=pending|ncr|templates · ?new=1 (lập phiếu) · ?ncr=<id|new> (link thông báo của backend).
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { fmtDate, fmtDateTime, fmtMoney, fmtNum } from '../lib/format'
import { Empty, ErrorBox, Field, Kpis, Modal, Tabs } from '../components/ui'
import { ListPage } from '../components/ListPage'
import { NCR_DISPOSITION, NCR_STATUS, QC_KIND, QC_METHOD, QC_TABS, QC_TARGET, QcBadge, QcErpLink, qcError, qcRpc } from '../lib/qc'
import * as L from '../config/lists'

type Any = any // eslint-disable-line @typescript-eslint/no-explicit-any
const WELD_METHODS = ['VT', 'PT', 'UT', 'RT']
const NEW_KEYS = ['new', 'retest', 'template', 'kind', 'type', 'target', 'label']

export function QcPage() {
  const [params, setParams] = useSearchParams()
  const [version, setVersion] = useState(0)
  const tab = params.get('tab') ?? ''
  const ncr = params.get('ncr')

  const drop = (keys: string[]) => {
    const next = new URLSearchParams(params)
    keys.forEach((k) => next.delete(k))
    setParams(next, { replace: true })
  }
  const active = QC_TABS[tab === 'pending' ? 1 : tab === 'ncr' ? 2 : tab === 'templates' ? 3 : 0].label

  return <>
    {tab === 'pending' ? <QcShell active={active}><Pending /></QcShell>
      : tab === 'templates' ? <QcShell active={active}><Templates /></QcShell>
        // key = version: ListPage không có API tải lại từ ngoài, nên dựng lại sau khi đóng NCR
        : <ListPage key={`${tab}:${version}`} cfg={tab === 'ncr' ? L.qcNcrs : L.qcInspections} active={active} />}
    {params.get('new') && <NewInspection params={params} onClose={() => drop(NEW_KEYS)} />}
    {ncr && <NcrModal key={ncr} id={ncr === 'new' ? null : ncr}
      onClose={() => { drop(['ncr']); setVersion((v) => v + 1) }}
      onCreated={(id) => { const next = new URLSearchParams(params); next.set('ncr', id); setParams(next, { replace: true }) }} />}
  </>
}

function QcShell({ active, children }: { active: string; children: ReactNode }) {
  return <div className="page">
    <Tabs items={QC_TABS.map((t) => ({ ...t, active: t.label === active }))} />
    {children}
  </div>
}

function Section({ title, empty, head, rows }: { title: string; empty: string; head: string[]; rows: ReactNode[] }) {
  return <div className="panel mb" style={{ overflowX: 'auto' }}>
    <div className="toolbar"><b>{title} ({rows.length})</b></div>
    {rows.length === 0 ? <Empty text={empty} /> : <table><thead><tr>{head.map((h, i) => <th key={i}>{h}</th>)}</tr></thead><tbody>{rows}</tbody></table>}
  </div>
}

/** Việc chờ kiểm — RPC qc_pending() */
function Pending() {
  const { can } = useAuth()
  const [data, setData] = useState<Any | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => { qcRpc('qc_pending').then(setData).catch((e) => setError(qcError(e))) }, [])
  if (error) return <ErrorBox error={error} />
  if (!data) return <Empty text="Đang tải…" />

  const canMake = can('qc', 'create') && can('qc.final', 'create')
  const make = (kind: string, type: string, id: string, label: string) => canMake
    && <Link className="btn sm" to={`/qc?${new URLSearchParams({ tab: 'pending', new: '1', kind, type, target: id, label })}`}>Lập phiếu</Link>
  const woRow = (r: Any, extra: ReactNode, key: string) => <tr key={key}>
    <td className="code">{r.wo_code}</td><td>{r.project_code ?? '—'}</td><td>{r.product_code} · {r.product_name}</td>{extra}
    <td>{fmtNum(r.passed_qty)}/{fmtNum(r.qty)}</td>
    <td>{Number(r.drafts) > 0 && <span className="badge badge-amber">● {r.drafts} phiếu nháp</span>} {Number(r.open_ncr) > 0 && <span className="badge badge-red">● {r.open_ncr} NCR mở</span>}</td>
    <td>{make('final', 'work_order', r.work_order_id, `${r.wo_code} · ${r.product_code} ${r.product_name}`)}</td></tr>

  return <>
    <Kpis items={[
      { label: 'Phiếu đang soạn', value: data.draft_count, icon: '✎', tone: 'amber' },
      { label: 'NCR chưa đóng', value: data.ncr_open, icon: '!', tone: data.ncr_open ? 'red' : 'gray' },
      { label: 'Chờ duyệt nhân nhượng', value: data.ncr_pending_approval, icon: '⏳', tone: 'violet' },
    ]} />
    <Section title="Chờ thử áp" empty="Không có công đoạn thử áp chờ kiểm" head={['Lệnh', 'Mã đơn', 'Thành phẩm', 'Đã làm xong', 'Đạt / cần', 'Tình trạng', '']}
      rows={data.pressure.map((r: Any) => woRow(r, <td>{fmtNum(r.done_qty)}</td>, r.job_card_id))} />
    <Section title="Chờ kiểm cuối cùng" empty="Không có lệnh chờ kiểm cuối" head={['Lệnh', 'Mã đơn', 'Thành phẩm', 'Đã nhập kho', 'Đạt / cần', 'Tình trạng', '']}
      rows={data.final.map((r: Any) => woRow(r, <td>{fmtNum(r.produced_qty)}</td>, r.work_order_id))} />
    <Section title="Chờ kiểm đầu vào (120 ngày, tối đa 100 dòng)" empty="Không có vật tư chờ kiểm đầu vào" head={['Phiếu nhập', 'Ngày', 'Mã đơn', 'Vật tư', 'SL', 'Heat / Lô', '']}
      rows={data.incoming.map((r: Any) => <tr key={r.doc_line_id}>
        <td className="code">{r.doc_no}</td><td>{fmtDate(r.created_at)}</td><td>{r.project_code ?? '—'}</td><td>{r.material_code} · {r.material_name}</td>
        <td>{fmtNum(r.qty)} {r.unit}</td><td>{r.heat_no ?? r.lot_no ?? '—'}</td>
        <td>{Number(r.drafts) > 0 && <span className="badge badge-amber">● Đã có nháp </span>}{make('incoming', 'doc_line', r.doc_line_id, `${r.doc_no} · ${r.material_code} ${r.material_name}`)}</td></tr>)} />
  </>
}

const limitText = (p: Any) => p.kind !== 'numeric' ? '—'
  : p.min_value != null && p.max_value != null ? `${fmtNum(p.min_value)} – ${fmtNum(p.max_value)}`
    : p.min_value != null ? `≥ ${fmtNum(p.min_value)}` : p.max_value != null ? `≤ ${fmtNum(p.max_value)}`
      : p.limits_editable ? 'Nhập khi lập phiếu' : '—'
const PARAM_KIND: Record<string, string> = { numeric: 'Số đo', pass_fail: 'Đạt / không đạt', text: 'Ghi chữ' }

function ParamTable({ params }: { params: Any[] }) {
  return <div style={{ overflowX: 'auto' }}><table>
    <thead><tr><th>#</th><th>Hạng mục kiểm</th><th>Kiểu</th><th>Đơn vị</th><th>Giới hạn</th><th>Bắt buộc</th></tr></thead>
    <tbody>{[...params].sort((a, b) => a.seq - b.seq).map((p) => <tr key={p.seq}>
      <td>{p.seq}</td><td>{p.name}{p.hint && <div className="muted small">{p.hint}</div>}</td><td>{PARAM_KIND[p.kind]}</td>
      <td>{p.unit ?? '—'}</td><td>{limitText(p)}</td><td>{p.required ? 'Có' : 'Không'}</td></tr>)}</tbody>
  </table></div>
}

function useTemplates(activeOnly: boolean) {
  const [rows, setRows] = useState<Any[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let query = supabase.from('qc_templates').select('*, params:qc_template_params(*)').order('kind').order('code')
    if (activeOnly) query = query.eq('active', true)
    query.then(({ data, error: e }) => { if (e) setError(qcError(e)); setRows(data ?? []) })
  }, [activeOnly])
  return { rows, error }
}

/** Mẫu kiểm: xem + áp dụng (soạn mẫu qua qc_template_save chưa có giao diện) */
function Templates() {
  const { can } = useAuth()
  const { rows, error } = useTemplates(false)
  const [open, setOpen] = useState<string | null>(null)
  if (!rows) return <Empty text="Đang tải…" />
  const canApply = (t: Any) => t.active && can('qc', 'create') && (t.kind === 'in_process' || can('qc.final', 'create'))
  return <>
    <ErrorBox error={error} />
    {rows.length === 0 && <Empty text="Chưa có mẫu kiểm" />}
    {rows.map((t) => <div className="panel mb" key={t.id}>
      <div className="toolbar">
        <button className="btn sm" aria-expanded={open === t.id} onClick={() => setOpen(open === t.id ? null : t.id)}>{open === t.id ? '▾' : '▸'} {t.params.length} hạng mục</button>
        <span className="code">{t.code}</span><b>{t.name}</b>
        <span className="muted small">{QC_KIND[t.kind]}{t.method && ` · ${QC_METHOD[t.method] ?? t.method}`}</span>
        {t.gate && <span className="badge badge-violet">● Mở cổng nhập kho TP</span>}
        {!t.active && <span className="badge badge-gray">● Ngừng dùng</span>}
        {t.erp_name && <span className="small">ERPNext: <QcErpLink doctype="Quality Inspection Template" name={t.erp_name} /></span>}
        {t.erp_error && <span className="badge badge-red" title={t.erp_error}>● Lỗi ERPNext</span>}
        <span style={{ flex: 1 }} />
        {canApply(t) && <Link className="btn sm primary" to={`/qc?${new URLSearchParams({ tab: 'templates', new: '1', template: t.id })}`}>Lập phiếu từ mẫu</Link>}
      </div>
      {open === t.id && <>{t.note && <div className="pad muted small">{t.note}</div>}<ParamTable params={t.params} /></>}
    </div>)}
  </>
}

/** Lập phiếu: chọn mẫu → chọn đúng một đối tượng → lưu nháp (qc_inspection_save), nhập kết quả ở trang chi tiết */
function NewInspection({ params, onClose }: { params: URLSearchParams; onClose: () => void }) {
  const { can } = useAuth()
  const nav = useNavigate()
  const { rows: templates, error: loadError } = useTemplates(true)
  const retestId = params.get('retest')
  const [prev, setPrev] = useState<Any | null>(null)
  const [templateId, setTemplateId] = useState(params.get('template') ?? '')
  const [target, setTarget] = useState<Any | null>(() => params.get('target')
    ? { type: params.get('type'), id: params.get('target'), label: params.get('label') } : null)
  const [search, setSearch] = useState('')
  const [targets, setTargets] = useState<Any[] | null>(null)
  const [qty, setQty] = useState('')
  const [heat, setHeat] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Phiếu kiểm lại: phải cùng đối tượng (gửi đúng MỘT id theo target_type) và cùng loại kiểm
  useEffect(() => {
    if (!retestId) return
    qcRpc<Any>('qc_inspection_get', { p_id: retestId }).then((i) => {
      const o = i.target_type === 'doc_line' ? i.stock_line : i[i.target_type]
      const label = i.target_type === 'doc_line' ? `${o.doc_no} · ${i.material?.code ?? ''}`
        : i.target_type === 'job_card' ? `${i.work_order?.code ?? ''} · ${o.operation}` : o.code
      setPrev(i); setTarget({ type: i.target_type, id: o.id, label }); setTemplateId(i.template.id); setQty(String(i.qty)); setHeat(i.heat_no ?? '')
    }).catch((e) => setError(qcError(e)))
  }, [retestId])

  const wantKind = prev?.kind ?? params.get('kind')
  const locked = !!retestId || !!params.get('target')
  const usable = (templates ?? []).filter((t) => (!wantKind || t.kind === wantKind)
    && (t.kind === 'in_process' || can('qc.final', 'create'))
    && (!locked || !WELD_METHODS.includes(t.method) || target?.type === 'weld'))
  const tpl = usable.find((t) => t.id === templateId)
  const kind: string | undefined = tpl?.kind
  const weldOnly = !!tpl && WELD_METHODS.includes(tpl.method)

  useEffect(() => {
    if (!kind || locked) return
    let live = true
    setTargets(null)
    const timer = setTimeout(() => qcRpc<Any[]>('qc_targets', { p_kind: kind, p_q: search || null })
      .then((r) => { if (live) setTargets(r) }).catch((e) => { if (live) { setTargets([]); setError(qcError(e)) } }), 250)
    return () => { live = false; clearTimeout(timer) }
  }, [kind, search, locked])

  const options = (targets ?? []).filter((t) => !weldOnly || t.type === 'weld')

  function pickTemplate(id: string) {
    setTemplateId(id); setError(null)
    if (!locked) { setTarget(null); setQty(''); setHeat('') }
  }

  async function save() {
    if (!tpl || !target) return
    setBusy(true); setError(null)
    try {
      const created = await qcRpc<Any>('qc_inspection_save', {
        p_id: null,
        p_head: { template_id: tpl.id, [`${target.type}_id`]: target.id, qty, heat_no: heat, note, retest_of_id: retestId ?? '' },
        p_results: [],
      })
      nav(`/qc/${created.id}`)
    } catch (e) { setError(qcError(e)); setBusy(false) }
  }

  return <Modal wide title={prev ? `Kiểm lại phiếu ${prev.code}` : 'Lập phiếu kiểm'} onClose={onClose} footer={<>
    <button className="btn" onClick={onClose}>Huỷ</button>
    <button className="btn primary" disabled={busy || !tpl || !target || (!!retestId && !prev) || !can('qc', 'create')} onClick={save}>Lập phiếu nháp</button></>}>
    <ErrorBox error={error ?? loadError} />
    <Field label="Mẫu kiểm" required>
      <select value={tpl ? templateId : ''} onChange={(e) => pickTemplate(e.target.value)}>
        <option value="">— Chọn mẫu —</option>
        {usable.map((t) => <option key={t.id} value={t.id}>[{QC_KIND[t.kind]}] {t.code} · {t.name}</option>)}
      </select>
    </Field>
    {templates && usable.length === 0 && <p className="muted small">Không có mẫu kiểm phù hợp với vai trò của bạn hoặc đối tượng này.</p>}

    {tpl && <>
      {locked ? target && <p className="mt">Đối tượng kiểm: <b>{QC_TARGET[target.type]}</b> · {target.label}</p> : <div className="mt">
        <Field label={`Đối tượng kiểm${weldOnly ? ' (mẫu này chỉ gắn vào mối hàn)' : ''}`} required>
          <input className="search wide" placeholder="Tìm theo mã, tên, mã đơn…" value={search} onChange={(e) => setSearch(e.target.value)} />
        </Field>
        <select size={6} style={{ width: '100%', marginTop: 6 }} aria-label="Danh sách đối tượng kiểm" value={target ? `${target.type}:${target.id}` : ''}
          onChange={(e) => {
            const hit = options.find((t) => `${t.type}:${t.id}` === e.target.value)
            if (hit) { setTarget(hit); setHeat(hit.heat_no ?? ''); setQty('') }
          }}>
          {options.map((t) => <option key={`${t.type}:${t.id}`} value={`${t.type}:${t.id}`}>
            {QC_TARGET[t.type]} · {t.label}{t.project_code ? ` · ${t.project_code}` : ''} · SL {fmtNum(t.qty)}{t.heat_no ? ` · Heat ${t.heat_no}` : ''}</option>)}
        </select>
        {!targets ? <p className="muted small">Đang tải đối tượng…</p> : options.length === 0 && <p className="muted small">Không có đối tượng phù hợp.</p>}
        {target && <p className="small">Đã chọn: <b>{target.label}</b></p>}
      </div>}
      <div className="form-row mt">
        <Field label={kind === 'incoming' ? 'Số lượng (trống = cả dòng nhập)' : 'Số lượng (trống = 1)'}><input type="number" min={0} step="any" value={qty} onChange={(e) => setQty(e.target.value)} /></Field>
        <Field label="Heat No. / Lô"><input value={heat} onChange={(e) => setHeat(e.target.value)} /></Field>
        <Field label="Ghi chú"><input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      </div>
      <h3>Hạng mục sẽ kiểm</h3>
      {tpl.note && <p className="muted small">{tpl.note}</p>}
      <ParamTable params={tpl.params} />
    </>}
  </Modal>
}

/** Xem / xử lý / mở mới NCR — qc_ncr_save, qc_ncr_action, qc_ncr_set_cost */
function NcrModal({ id, onClose, onCreated }: { id: string | null; onClose: () => void; onCreated: (id: string) => void }) {
  const { can } = useAuth()
  const [n, setN] = useState<Any | null>(null)
  const [f, setF] = useState<Record<string, string>>({})
  const [dirty, setDirty] = useState(false)
  const [actionNote, setActionNote] = useState('')
  const [cost, setCost] = useState('')
  const [people, setPeople] = useState<Any[]>([])
  const [projects, setProjects] = useState<Any[]>([])
  const [orders, setOrders] = useState<Any[]>([])
  const [busy, setBusy] = useState(false)
  const [loaded, setLoaded] = useState(!id)
  const [error, setError] = useState<string | null>(null)
  const seePrice = can('prices')

  const load = useCallback(async () => {
    if (!id) return
    const { data, error: e } = await supabase.from('qc_ncrs_v').select('*').eq('id', id).maybeSingle()
    if (e) setError(qcError(e))
    setN(data); setLoaded(true); setDirty(false)
    if (data) setF({ description: data.description ?? '', cause: data.cause ?? '', disposition: data.disposition ?? '', disposition_note: data.disposition_note ?? '', assignee_id: data.assignee_id ?? '' })
    if (data && seePrice) {
      const c = await supabase.from('qc_ncr_costs').select('cost').eq('ncr_id', id).maybeSingle()
      setCost(c.data ? String(c.data.cost) : '')
    }
  }, [id, seePrice])
  useEffect(() => { load() }, [load])
  useEffect(() => {
    supabase.from('profiles').select('id, full_name').eq('active', true).neq('role_id', 'customer').order('full_name').then(({ data }) => setPeople(data ?? []))
    if (id) return
    // bảng projects / work_orders bị RLS với vai trò QC → lấy qua RPC của QC
    qcRpc<Any[]>('qc_dossier_list').then(setProjects).catch(() => setProjects([]))
    qcRpc<Any[]>('qc_targets', { p_kind: 'final', p_q: null }).then(setOrders).catch(() => setOrders([]))
  }, [id])

  const set = (k: string, v: string) => { setF((s) => ({ ...s, [k]: v })); setDirty(true) }
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true); setError(null)
    try { await fn(); await load() } catch (e) { setError(qcError(e)) } finally { setBusy(false) }
  }
  const create = async () => {
    setBusy(true); setError(null)
    try { const r = await qcRpc<Any>('qc_ncr_save', { p_id: null, p_head: f }); onCreated(r.id) } catch (e) { setError(qcError(e)); setBusy(false) }
  }
  const save = () => run(() => qcRpc('qc_ncr_save', { p_id: id, p_head: f }))
  // hỏi xác nhận NGOÀI run(): bấm "Không" thì không tải lại, giữ nguyên chữ đang gõ
  const action = (a: string, confirm: string) => window.confirm(confirm) && run(async () => {
    // đóng: lưu nguyên nhân / hướng xử lý đang gõ dở trước, vì backend kiểm tra trên dữ liệu đã lưu
    if (a === 'close' && dirty) { await qcRpc('qc_ncr_save', { p_id: id, p_head: f }); await load() }
    await qcRpc('qc_ncr_action', { p_id: id, p_action: a, p_note: actionNote || null })
    setActionNote('')
  })

  const assignee = <Field label="Người xử lý"><select value={f.assignee_id ?? ''} disabled={!!n && !can('qc', 'edit')} onChange={(e) => set('assignee_id', e.target.value)}>
    <option value="">—</option>{people.map((p) => <option key={p.id} value={p.id}>{p.full_name}</option>)}</select></Field>

  if (!id) return <Modal title="Mở NCR mới" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Huỷ</button>
    <button className="btn primary" disabled={busy || !f.description?.trim() || !can('qc', 'create')} onClick={create}>Mở NCR</button></>}>
    <ErrorBox error={error} />
    <Field label="Tiêu đề"><input value={f.title ?? ''} onChange={(e) => set('title', e.target.value)} /></Field>
    <Field label="Mô tả lỗi" required><textarea rows={3} value={f.description ?? ''} onChange={(e) => set('description', e.target.value)} /></Field>
    <Field label="Nguyên nhân (nếu đã biết)"><textarea rows={2} value={f.cause ?? ''} onChange={(e) => set('cause', e.target.value)} /></Field>
    <Field label="Mã đơn"><select value={f.project_id ?? ''} onChange={(e) => set('project_id', e.target.value)}>
      <option value="">—</option>{projects.map((p) => <option key={p.project_id} value={p.project_id}>{p.code} · {p.name}</option>)}</select></Field>
    <Field label="Lệnh sản xuất"><select value={f.work_order_id ?? ''} onChange={(e) => set('work_order_id', e.target.value)}>
      <option value="">—</option>{orders.map((w) => <option key={w.id} value={w.id}>{w.label}</option>)}</select></Field>
    {assignee}
  </Modal>

  if (!n) return <Modal title="NCR" onClose={onClose}><ErrorBox error={error} /><Empty text={loaded ? 'Không thấy NCR' : 'Đang tải…'} /></Modal>

  const closed = n.status === 'closed' || n.status === 'cancelled'
  const editable = !closed && can('qc', 'edit')
  const canApprove = can('qc', 'approve')
  const showNote = !closed && (editable || canApprove)

  return <Modal wide title={`${n.code} · ${n.title}`} onClose={onClose} footer={<>
    {!closed && canApprove && <button className="btn danger" disabled={busy} onClick={() => action('cancel', 'Huỷ NCR này?')}>Huỷ NCR</button>}
    {n.status === 'pending_approval' && canApprove && <>
      <button className="btn" disabled={busy || dirty} onClick={() => action('reject_concession', 'Không chấp nhận nhân nhượng?')}>Từ chối nhân nhượng</button>
      <button className="btn primary" disabled={busy || dirty} onClick={() => action('approve_concession', 'Duyệt chấp nhận nhân nhượng?')}>Duyệt nhân nhượng</button></>}
    {editable && <button className="btn" disabled={busy || !dirty} onClick={save}>Lưu</button>}
    {n.status === 'in_progress' && editable && <button className="btn primary" disabled={busy} onClick={() => action('close', 'Đóng NCR?')}>Đóng NCR</button>}
  </>}>
    <ErrorBox error={error} />
    <div className="row gap wrap mb">
      <QcBadge map={NCR_STATUS} value={n.status} />
      <span>Mã đơn: <b>{n.project_code ?? '—'}</b></span>
      {n.wo_code && <span>Lệnh: <b>{n.wo_code}</b></span>}
      {n.inspection_id && <span>Phiếu không đạt: <Link to={`/qc/${n.inspection_id}`}>{n.inspection_code}</Link></span>}
      {n.last_inspection_id && n.last_inspection_id !== n.inspection_id && <span>Kiểm lại: <Link to={`/qc/${n.last_inspection_id}`}>{n.last_inspection_code}</Link> ({n.last_result === 'pass' ? 'đạt' : 'không đạt'})</span>}
      <span className="muted small">Mở bởi {n.opened_by_name ?? '—'} · {fmtDateTime(n.created_at)}</span>
    </div>
    <Field label="Mô tả lỗi"><textarea rows={3} value={f.description ?? ''} disabled={!editable} onChange={(e) => set('description', e.target.value)} /></Field>
    <Field label="Nguyên nhân (bắt buộc trước khi đóng)"><textarea rows={2} value={f.cause ?? ''} disabled={!editable} onChange={(e) => set('cause', e.target.value)} /></Field>
    <div className="form-row mt">
      <Field label="Hướng xử lý"><select value={f.disposition ?? ''} disabled={!editable} onChange={(e) => set('disposition', e.target.value)}>
        <option value="">— Chưa chọn —</option>{Object.entries(NCR_DISPOSITION).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
      {assignee}
    </div>
    <Field label="Ghi chú xử lý"><textarea rows={2} value={f.disposition_note ?? ''} disabled={!editable} onChange={(e) => set('disposition_note', e.target.value)} /></Field>
    {f.disposition === 'concession' && !n.concession_by_name && <div className="info-box">Nhân nhượng cần người có quyền duyệt QC chấp thuận (lưu để chuyển sang "Chờ duyệt").</div>}
    {n.concession_by_name && <p className="small">Nhân nhượng được duyệt bởi <b>{n.concession_by_name}</b> · {fmtDateTime(n.concession_at)}{n.concession_note && ` — ${n.concession_note}`}</p>}
    {!closed && n.disposition === 'rework' && n.inspection_id && <div className="info-box row gap between wrap">
      <span>Sửa lại: cần phiếu kiểm lại ĐẠT đã chốt trước khi đóng NCR.</span>
      {n.last_result === 'fail' && can('qc', 'create') && <Link className="btn sm" to={`/qc?${new URLSearchParams({ new: '1', retest: n.last_inspection_id })}`}>Lập phiếu kiểm lại</Link>}
    </div>}
    {showNote && <Field label="Ghi chú thao tác (bắt buộc khi huỷ, từ chối, đóng loại bỏ hoặc đóng sửa lại không có phiếu)">
      <textarea rows={2} value={actionNote} onChange={(e) => setActionNote(e.target.value)} /></Field>}
    {closed && <p className="small">{n.status === 'closed' ? 'Đóng' : 'Huỷ'} bởi <b>{n.closed_by_name ?? '—'}</b> · {fmtDateTime(n.closed_at)}{n.close_note && ` — ${n.close_note}`}</p>}
    {seePrice && (can('qc.cost', 'edit') ? <div className="row gap mt wrap">
      <Field label="Chi phí phát sinh (₫)"><input type="number" min={0} value={cost} onChange={(e) => setCost(e.target.value)} /></Field>
      <button className="btn sm" disabled={busy || cost === '' || dirty} onClick={() => run(() => qcRpc('qc_ncr_set_cost', { p_id: id, p_cost: Number(cost) }))}>Lưu chi phí</button>
    </div> : <p className="small">Chi phí phát sinh: <b>{cost === '' ? '—' : fmtMoney(Number(cost))}</b></p>)}
  </Modal>
}
