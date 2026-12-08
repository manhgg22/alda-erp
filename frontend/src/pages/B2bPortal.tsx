/** Quản trị Cổng B2B (phía ALDA). Đọc qua các view portal_*_v; mọi thao tác ghi đi qua RPC portal_* (bảng bị thu hồi quyền ghi).
 *  Đường dẫn /b2b?tab=requests&id=… và /b2b?tab=docs&project=… là link thông báo do DB gửi (portal_notify_staff). */
import { useCallback, useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { must, supabase, translateError } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { fmtDate, fmtDateTime, fmtNum } from '../lib/format'
import { Empty, ErrorBox, Field, Modal, Tabs } from '../components/ui'
import './portal.css'

type Tone = 'gray' | 'amber' | 'green' | 'blue' | 'red' | 'violet'
type Labels = Record<string, [string, Tone]>

const REQUEST_STATUS: Labels = { open: ['Chờ ALDA', 'amber'], answered: ['Đã trả lời', 'green'], closed: ['Đã đóng', 'gray'] }
const REQUEST_KIND: Record<string, string> = { question: 'Hỏi đáp', change: 'Thay đổi', schedule: 'Tiến độ', quality: 'Chất lượng', other: 'Khác' }
const DELIVERY_STATUS: Labels = { planned: ['Dự kiến', 'amber'], shipped: ['Đang giao', 'violet'], delivered: ['Đã giao', 'green'], cancelled: ['Đã huỷ', 'gray'] }
const DOC_KIND: Record<string, string> = {
  drawing: 'Bản vẽ', pressure_test: 'Biên bản thử áp', quality_dossier: 'Hồ sơ chất lượng', delivery_record: 'Biên bản giao hàng',
  certificate: 'Chứng chỉ', photo: 'Ảnh', other: 'Khác',
}
const APPROVAL: Labels = { pending: ['Chờ khách duyệt', 'amber'], approved: ['Khách đã duyệt', 'green'], rejected: ['Khách từ chối', 'red'] }
const EVENT: Record<string, string> = {
  account_invited: 'Mời tài khoản khách', doc_added: 'Thêm tài liệu', doc_shared: 'Chia sẻ tài liệu', doc_unshared: 'Gỡ chia sẻ tài liệu',
  drawing_sent_for_approval: 'Gửi bản vẽ chờ duyệt', drawing_approved: 'Khách duyệt bản vẽ', drawing_rejected: 'Khách từ chối bản vẽ',
  request_created: 'Khách gửi yêu cầu', request_message: 'Khách bổ sung ý kiến', request_replied: 'ALDA trả lời yêu cầu',
}
const DETAIL_KEY: Record<string, string> = { request: 'Yêu cầu', subject: 'Tiêu đề', title: 'Tài liệu', version: 'Phiên bản', comment: 'Ý kiến', email: 'Email' }

interface Request {
  id: string; code: string; project_id: string; kind: string; subject: string; status: string; created_at: string; updated_at: string
  project_code: string; project_name: string; customer_name: string; author_name: string | null; messages: number; awaiting_staff: boolean | null
}
interface Message { id: string; from_customer: boolean; body: string; created_at: string; author: { full_name: string | null } | null }
interface Delivery { id: string; project_id: string; planned_date: string; qty: number | null; status: string; actual_date: string | null; note: string | null; project_code: string; project_name: string }
interface Doc {
  id: string; project_id: string; kind: string; title: string; note: string | null; bucket: string; file_path: string; file_name: string | null
  size: number; version: number; shared: boolean; shared_at: string | null; shared_by_name: string | null; approval_status: string
  customer_comment: string | null; customer_decided_at: string | null; decided_by_name: string | null; created_at: string
  project_code: string; project_name: string; customer_name: string | null
}
interface PortalEvent { id: number; event: string; detail: Record<string, unknown> | null; at: string; project_code: string | null; actor_name: string | null }
interface Project { id: string; code: string; name: string; customer_name: string | null }

const TABS = [['requests', 'Yêu cầu của khách'], ['deliveries', 'Lịch giao hàng'], ['docs', 'Tài liệu chia sẻ'], ['events', 'Nhật ký']] as const

function Pill({ map, value }: { map: Labels; value: string }) {
  const [label, tone] = map[value] ?? [value, 'gray']
  return <span className={`badge badge-${tone}`}>● {label}</span>
}

/** Tải một danh sách; lỗi hiện ra thay vì danh sách rỗng giả */
function useRows<T>(query: () => PromiseLike<{ data: unknown; error: { message: string } | null }>, deps: unknown[]) {
  const [rows, setRows] = useState<T[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const seq = useRef(0)
  const reload = useCallback(async () => {
    const mine = ++seq.current
    const { data, error } = await query()
    if (mine !== seq.current) return
    setError(error ? translateError(error.message) : null)
    setRows(error ? [] : (data ?? []) as T[])
  }, deps) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { void reload() }, [reload])
  return { rows, error, reload }
}

/** Chạy một thao tác ghi: chặn bấm đúp + hiện lỗi. Trả về true khi thành công. */
function useAction() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true); setError(null)
    try { await fn(); return true }
    catch (e) { setError(translateError((e as Error).message)); return false }
    finally { setBusy(false) }
  }
  return { busy, error, setError, run }
}

const useProjects = () => useRows<Project>(() => supabase.from('portal_projects_v').select('id,code,name,customer_name').order('code', { ascending: false }), [])

export function B2bPortalPage() {
  const [params] = useSearchParams()
  const tab = TABS.some(([k]) => k === params.get('tab')) ? params.get('tab')! : 'requests'
  return (
    <div className="page">
      <Tabs items={TABS.map(([k, label]) => ({ label, to: `/b2b?tab=${k}`, active: k === tab }))} />
      {tab === 'requests' && <Requests />}
      {tab === 'deliveries' && <Deliveries />}
      {tab === 'docs' && <Documents />}
      {tab === 'events' && <Events />}
    </div>
  )
}

// ================= Yêu cầu của khách =================
function Requests() {
  const [params, setParams] = useSearchParams()
  const selectedId = params.get('id')
  const [filter, setFilter] = useState('active')
  const [q, setQ] = useState('')
  const { rows, error, reload } = useRows<Request>(() => supabase.from('portal_requests_v').select('*').order('updated_at', { ascending: false }).limit(500), [])
  // mở từ link thông báo: yêu cầu có thể nằm ngoài danh sách đã tải
  const [linked, setLinked] = useState<Request | null>(null)
  const inList = rows?.find((r) => r.id === selectedId)
  useEffect(() => {
    if (!selectedId || !rows || inList) return
    supabase.from('portal_requests_v').select('*').eq('id', selectedId).maybeSingle().then(({ data }) => setLinked(data as Request | null))
  }, [selectedId, rows, inList])
  const selected = inList ?? (linked?.id === selectedId ? linked : null)

  const needle = q.trim().toLowerCase()
  const shown = (rows ?? []).filter((r) =>
    (filter === 'all' || (filter === 'active' ? r.status !== 'closed' : r.status === filter)) &&
    (!needle || `${r.code} ${r.subject} ${r.customer_name} ${r.project_code}`.toLowerCase().includes(needle)))

  return <>
    <ErrorBox error={error} />
    <div className="row gap wrap mb">
      <select value={filter} onChange={(e) => setFilter(e.target.value)}>
        <option value="active">Chưa đóng</option><option value="open">Chờ ALDA trả lời</option><option value="answered">Đã trả lời</option>
        <option value="closed">Đã đóng</option><option value="all">Tất cả</option>
      </select>
      <input className="search" placeholder="Tìm mã, tiêu đề, khách…" value={q} onChange={(e) => setQ(e.target.value)} />
      <button className="btn" onClick={() => void reload()}>Làm mới</button>
    </div>
    <div className="panel b2b-split">
      <div className="b2b-list">
        {rows === null && <div className="muted pad">Đang tải…</div>}
        {rows !== null && shown.length === 0 && <Empty text="Không có yêu cầu nào" />}
        {shown.map((r) => (
          <button key={r.id} className={`b2b-item${r.id === selectedId ? ' active' : ''}${r.status !== 'closed' && r.awaiting_staff ? ' waiting' : ''}`}
            onClick={() => setParams({ tab: 'requests', id: r.id })}>
            <div className="row between gap"><b>{r.code}</b><Pill map={REQUEST_STATUS} value={r.status} /></div>
            <div>{r.subject}</div>
            <div className="muted small">{r.customer_name} · {r.project_code}</div>
            <div className="muted small">{REQUEST_KIND[r.kind] ?? r.kind} · {fmtNum(r.messages)} tin · {fmtDateTime(r.updated_at)}</div>
          </button>
        ))}
      </div>
      {selected ? <Thread key={selected.id} request={selected} onChanged={reload} />
        : <div className="chat-empty"><div className="muted">{selectedId && rows !== null ? 'Không tìm thấy yêu cầu, hoặc đang tải…' : 'Chọn một yêu cầu để xem hội thoại'}</div></div>}
    </div>
  </>
}

function Thread({ request, onChanged }: { request: Request; onChanged: () => Promise<void> }) {
  const { can } = useAuth()
  const [text, setText] = useState('')
  const action = useAction()
  const { rows: msgs, error, reload } = useRows<Message>(() => supabase.from('portal_request_messages')
    .select('id,from_customer,body,created_at,author:profiles(full_name)').eq('request_id', request.id).order('created_at'), [request.id, request.updated_at])
  const endRef = useRef<HTMLDivElement>(null)
  useEffect(() => { endRef.current?.scrollIntoView({ block: 'nearest' }) }, [msgs])

  async function reply(status: 'open' | 'answered' | 'closed', body: string) {
    const ok = await action.run(() => must(supabase.rpc('portal_request_reply', { p_request: request.id, p_body: body, p_status: status })))
    if (!ok) return
    if (body) setText('')
    await Promise.all([reload(), onChanged()])
  }
  const body = text.trim()

  return (
    <div className="b2b-thread">
      <div className="b2b-thread-head">
        <div className="row between gap wrap"><b>{request.code} · {request.subject}</b><Pill map={REQUEST_STATUS} value={request.status} /></div>
        <div className="muted small">{request.customer_name} · người gửi {request.author_name ?? '—'} · đơn {request.project_code} — {request.project_name} · {REQUEST_KIND[request.kind] ?? request.kind}</div>
      </div>
      <div className="chat-msgs">
        <ErrorBox error={error} />
        {msgs === null && <div className="muted">Đang tải…</div>}
        {msgs?.map((m) => (
          <div key={m.id} className={m.from_customer ? 'msg' : 'msg mine'}>
            <div className="muted small">{m.author?.full_name ?? (m.from_customer ? 'Khách hàng' : 'ALDA')} · {fmtDateTime(m.created_at)}</div>
            <div className="bubble">{m.body}</div>
          </div>
        ))}
        <div ref={endRef} />
      </div>
      {can('portal', 'edit') ? (
        <div className="b2b-reply">
          <ErrorBox error={action.error} />
          <textarea rows={3} maxLength={4000} value={text} placeholder="Trả lời khách (khách sẽ đọc được nội dung này)…" onChange={(e) => setText(e.target.value)} />
          <div className="row gap wrap between">
            {request.status === 'closed'
              ? <button className="btn" disabled={action.busy} onClick={() => void reply('open', '')}>Mở lại</button>
              : <button className="btn" disabled={action.busy} onClick={() => void reply('closed', body)}>{body ? 'Trả lời & đóng' : 'Đóng yêu cầu'}</button>}
            <button className="btn primary" disabled={action.busy || !body} onClick={() => void reply('answered', body)}>Gửi trả lời</button>
          </div>
        </div>
      ) : <div className="b2b-reply muted small">Bạn chỉ có quyền xem, không trả lời được.</div>}
    </div>
  )
}

// ================= Lịch giao hàng =================
type DeliveryForm = { id: string | null; project_id: string; planned_date: string; qty: string; status: string; actual_date: string; note: string }

function Deliveries() {
  const { can } = useAuth()
  const edit = can('portal', 'edit')
  const { rows, error, reload } = useRows<Delivery>(() => supabase.from('portal_deliveries_v').select('*').order('planned_date', { ascending: false }).limit(500), [])
  const projects = useProjects()
  const [form, setForm] = useState<DeliveryForm | null>(null)
  const action = useAction()

  const open = (d?: Delivery) => {
    action.setError(null)
    setForm(d
      ? { id: d.id, project_id: d.project_id, planned_date: d.planned_date, qty: d.qty == null ? '' : String(d.qty), status: d.status, actual_date: d.actual_date ?? '', note: d.note ?? '' }
      : { id: null, project_id: '', planned_date: '', qty: '', status: 'planned', actual_date: '', note: '' })
  }
  async function save(f: DeliveryForm) {
    const ok = await action.run(() => must(supabase.rpc('portal_delivery_save', {
      p_id: f.id, p_project: f.project_id, p_planned: f.planned_date, p_qty: f.qty ? Number(f.qty) : null,
      p_status: f.status, p_actual: f.actual_date || null, p_note: f.note.trim() || null,
    })))
    if (ok) { setForm(null); await reload() }
  }
  async function remove(d: Delivery) {
    if (!window.confirm(`Xoá lịch giao ${fmtDate(d.planned_date)} của đơn ${d.project_code}?`)) return
    if (await action.run(() => must(supabase.rpc('portal_delivery_delete', { p_id: d.id })))) await reload()
  }

  return <>
    <ErrorBox error={error ?? (form ? null : action.error)} />
    <div className="row between gap wrap mb">
      <div className="muted small">Lịch giao nhập trên cổng (khách xem được, trừ phiếu đã huỷ). Phiếu giao của module Bán hàng cũng hiện cho khách nhưng quản lý bên Bán hàng.</div>
      {edit && <button className="btn primary" onClick={() => open()}>Thêm lịch giao</button>}
    </div>
    <div className="panel table-wrap">
      <table className="b2b-table">
        <thead><tr><th>Đơn hàng</th><th>Ngày dự kiến</th><th className="right">Số lượng</th><th>Trạng thái</th><th>Ngày giao thực tế</th><th>Ghi chú cho khách</th><th /></tr></thead>
        <tbody>{rows?.map((d) => (
          <tr key={d.id}>
            <td><b>{d.project_code}</b><div className="muted small">{d.project_name}</div></td>
            <td>{fmtDate(d.planned_date)}</td><td className="right">{fmtNum(d.qty)}</td>
            <td><Pill map={DELIVERY_STATUS} value={d.status} /></td><td>{fmtDate(d.actual_date)}</td><td>{d.note ?? '—'}</td>
            <td className="row-actions">{edit && <>
              <button className="btn sm" onClick={() => open(d)}>Sửa</button>
              <button className="btn sm danger" disabled={action.busy} onClick={() => void remove(d)}>Xoá</button></>}</td>
          </tr>
        ))}</tbody>
      </table>
      {rows === null && <div className="muted pad">Đang tải…</div>}
      {rows?.length === 0 && <Empty text="Chưa có lịch giao hàng" />}
    </div>
    {form && (
      <Modal title={form.id ? 'Sửa lịch giao' : 'Thêm lịch giao'} onClose={() => setForm(null)}
        footer={<><button className="btn" onClick={() => setForm(null)}>Huỷ</button>
          <button className="btn primary" disabled={action.busy || !form.project_id || !form.planned_date || (form.qty !== '' && !(Number(form.qty) > 0))} onClick={() => void save(form)}>Lưu</button></>}>
        <ErrorBox error={action.error ?? projects.error} />
        <div className="form-grid">
          {/* RPC không chuyển lịch sang đơn khác khi sửa → khoá ô đơn hàng */}
          <Field label="Đơn hàng" required>
            <select value={form.project_id} disabled={!!form.id} onChange={(e) => setForm({ ...form, project_id: e.target.value })}>
              <option value="">— Chọn đơn —</option>
              {projects.rows?.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}
            </select>
          </Field>
          <Field label="Ngày dự kiến" required><input type="date" value={form.planned_date} onChange={(e) => setForm({ ...form, planned_date: e.target.value })} /></Field>
          <Field label="Số lượng"><input type="number" min="0" step="any" value={form.qty} onChange={(e) => setForm({ ...form, qty: e.target.value })} /></Field>
          <Field label="Trạng thái">
            <select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
              {Object.entries(DELIVERY_STATUS).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </Field>
          <Field label="Ngày giao thực tế"><input type="date" value={form.actual_date} onChange={(e) => setForm({ ...form, actual_date: e.target.value })} /></Field>
          <Field label="Ghi chú (khách đọc được)"><input value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} /></Field>
        </div>
      </Modal>
    )}
  </>
}

// ================= Tài liệu chia sẻ =================
/** Khoá Storage không nhận tiếng Việt có dấu / ký tự lạ */
const safeName = (name: string) => name.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D')
  .replace(/[^a-zA-Z0-9._-]+/g, '-').slice(-120)

function Documents() {
  const { can } = useAuth()
  const [params, setParams] = useSearchParams()
  const projectId = params.get('project') ?? ''
  const { rows, error, reload } = useRows<Doc>(() => {
    const q = supabase.from('portal_documents_v').select('*').order('created_at', { ascending: false }).limit(500)
    return projectId ? q.eq('project_id', projectId) : q
  }, [projectId])
  const projects = useProjects()
  const [upload, setUpload] = useState(false)
  const action = useAction()

  async function act(fn: () => Promise<unknown>) { if (await action.run(fn)) await reload() }
  const share = (d: Doc, p_share: boolean, p_request_approval = false) =>
    act(() => must(supabase.rpc('portal_doc_share', { p_doc: d.id, p_share, p_request_approval })))

  async function download(d: Doc) {
    await action.run(async () => {
      const { data, error } = await supabase.storage.from(d.bucket).download(d.file_path)
      if (error) throw error
      const url = URL.createObjectURL(data)
      const a = document.createElement('a')
      a.href = url; a.download = d.file_name ?? d.file_path.split('/').pop() ?? 'tai-lieu'; a.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    })
  }
  async function remove(d: Doc) {
    if (!window.confirm(`Xoá tài liệu "${d.title}"?`)) return
    await act(async () => {
      await must(supabase.rpc('portal_doc_delete', { p_doc: d.id }))
      // tệp thuộc bucket của module khác thì để module đó quản lý
      if (d.bucket === 'portal-docs') await supabase.storage.from(d.bucket).remove([d.file_path])
    })
  }

  return <>
    <ErrorBox error={error ?? action.error} />
    <div className="row between gap wrap mb">
      <select value={projectId} onChange={(e) => setParams(e.target.value ? { tab: 'docs', project: e.target.value } : { tab: 'docs' })}>
        <option value="">Tất cả đơn hàng</option>
        {projects.rows?.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}
      </select>
      {can('portal', 'create') && <button className="btn primary" onClick={() => setUpload(true)}>Tải tài liệu lên</button>}
    </div>
    <div className="panel table-wrap">
      <table className="b2b-table">
        <thead><tr><th>Tài liệu</th><th>Đơn hàng</th><th>Loại</th><th>Khách thấy?</th><th>Khách duyệt</th><th /></tr></thead>
        <tbody>{rows?.map((d) => (
          <tr key={d.id}>
            <td><b>{d.title}</b> <span className="muted small">v{d.version}</span>
              <div className="muted small">{d.file_name ?? '—'}{d.size ? ` · ${fmtNum(Math.ceil(d.size / 1024))} KB` : ''} · {fmtDate(d.created_at)}</div>
              {d.note && <div className="muted small">{d.note}</div>}</td>
            <td>{d.project_code}<div className="muted small">{d.customer_name ?? '—'}</div></td>
            <td>{DOC_KIND[d.kind] ?? d.kind}</td>
            <td>{d.shared ? <><span className="badge badge-green">● Đã chia sẻ</span><div className="muted small">{d.shared_by_name ?? ''} {d.shared_at ? fmtDate(d.shared_at) : ''}</div></> : <span className="badge badge-gray">● Nội bộ</span>}</td>
            <td>{d.approval_status === 'none' ? '—' : <><Pill map={APPROVAL} value={d.approval_status} />
              {d.customer_decided_at && <div className="muted small">{d.decided_by_name} · {fmtDateTime(d.customer_decided_at)}</div>}
              {d.customer_comment && <div className="small">“{d.customer_comment}”</div>}</>}</td>
            <td className="row-actions">
              <button className="btn sm" disabled={action.busy} onClick={() => void download(d)}>Tải</button>
              {can('portal', 'edit') && <>
                {!d.shared && <button className="btn sm" disabled={action.busy} onClick={() => window.confirm(`Chia sẻ "${d.title}" cho khách?`) && void share(d, true)}>Chia sẻ</button>}
                {d.kind === 'drawing' && d.approval_status !== 'pending' && d.approval_status !== 'approved' &&
                  <button className="btn sm" disabled={action.busy} onClick={() => window.confirm(`Gửi "${d.title}" cho khách duyệt?`) && void share(d, true, true)}>Xin khách duyệt</button>}
                {d.shared && <button className="btn sm" disabled={action.busy} onClick={() => window.confirm(`Gỡ chia sẻ "${d.title}"? Khách sẽ không xem được nữa.`) && void share(d, false)}>Gỡ chia sẻ</button>}
              </>}
              {can('portal', 'delete') && d.approval_status !== 'approved' && <button className="btn sm danger" disabled={action.busy} onClick={() => void remove(d)}>Xoá</button>}
            </td>
          </tr>
        ))}</tbody>
      </table>
      {rows === null && <div className="muted pad">Đang tải…</div>}
      {rows?.length === 0 && <Empty text="Chưa có tài liệu" />}
    </div>
    {upload && <UploadModal projects={projects.rows ?? []} defaultProject={projectId} onClose={() => setUpload(false)}
      onDone={async () => { setUpload(false); await reload() }} />}
  </>
}

function UploadModal({ projects, defaultProject, onClose, onDone }: { projects: Project[]; defaultProject: string; onClose: () => void; onDone: () => Promise<void> }) {
  const [project, setProject] = useState(defaultProject)
  const [kind, setKind] = useState('drawing')
  const [title, setTitle] = useState('')
  const [note, setNote] = useState('')
  const [replaces, setReplaces] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const action = useAction()
  const older = useRows<Doc>(() => supabase.from('portal_documents_v').select('id,title,version,kind').eq('project_id', project || '00000000-0000-0000-0000-000000000000').order('created_at', { ascending: false }), [project])

  async function submit() {
    if (!file || !project) return
    const ok = await action.run(async () => {
      // thư mục đầu tiên phải là id của đơn (RPC kiểm tra)
      const path = `${project}/${crypto.randomUUID()}/${safeName(file.name)}`
      const up = await supabase.storage.from('portal-docs').upload(path, file)
      if (up.error) throw up.error
      const { error } = await supabase.rpc('portal_doc_register', {
        p_project: project, p_kind: kind, p_title: title.trim(), p_path: path, p_file_name: file.name, p_size: file.size,
        p_mime: file.type || null, p_note: note.trim() || null, p_replaces: replaces || null,
      })
      if (error) { await supabase.storage.from('portal-docs').remove([path]); throw error }
    })
    if (ok) await onDone()
  }

  return (
    <Modal title="Tải tài liệu lên cổng" onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Huỷ</button>
        <button className="btn primary" disabled={action.busy || !project || !title.trim() || !file} onClick={() => void submit()}>{action.busy ? 'Đang tải…' : 'Tải lên'}</button></>}>
      <ErrorBox error={action.error} />
      <div className="muted small mb">Tài liệu mới ở trạng thái nội bộ; khách chỉ thấy sau khi bấm “Chia sẻ”.</div>
      <div className="form-grid">
        <Field label="Đơn hàng" required>
          <select value={project} onChange={(e) => { setProject(e.target.value); setReplaces('') }}>
            <option value="">— Chọn đơn —</option>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}
          </select>
        </Field>
        <Field label="Loại"><select value={kind} onChange={(e) => setKind(e.target.value)}>{Object.entries(DOC_KIND).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
        <Field label="Tên tài liệu" required><input value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
        <Field label="Thay thế bản cũ">
          <select value={replaces} onChange={(e) => setReplaces(e.target.value)}>
            <option value="">Không (tài liệu mới)</option>
            {older.rows?.map((d) => <option key={d.id} value={d.id}>{d.title} (v{d.version})</option>)}
          </select>
        </Field>
        <Field label="Ghi chú"><input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        <Field label="Tệp" required><input type="file" onChange={(e) => {
          const f = e.target.files?.[0] ?? null
          setFile(f); if (f && !title) setTitle(f.name.replace(/\.[^.]+$/, ''))
        }} /></Field>
      </div>
    </Modal>
  )
}

// ================= Nhật ký =================
function Events() {
  const { rows, error, reload } = useRows<PortalEvent>(() => supabase.from('portal_events_v').select('*').order('at', { ascending: false }).limit(300), [])
  const detail = (d: PortalEvent['detail']) => Object.entries(d ?? {})
    .filter(([k, v]) => DETAIL_KEY[k] && v != null && v !== '')
    .map(([k, v]) => `${DETAIL_KEY[k]}: ${String(v)}`).join(' · ') || '—'
  return <>
    <ErrorBox error={error} />
    <div className="row between gap mb"><div className="muted small">300 hoạt động gần nhất trên cổng</div><button className="btn" onClick={() => void reload()}>Làm mới</button></div>
    <div className="panel table-wrap">
      <table className="b2b-table">
        <thead><tr><th>Thời điểm</th><th>Người thực hiện</th><th>Hoạt động</th><th>Đơn hàng</th><th>Chi tiết</th></tr></thead>
        <tbody>{rows?.map((e) => (
          <tr key={e.id}><td>{fmtDateTime(e.at)}</td><td>{e.actor_name ?? 'Hệ thống'}</td><td>{EVENT[e.event] ?? e.event}</td><td>{e.project_code ?? '—'}</td><td>{detail(e.detail)}</td></tr>
        ))}</tbody>
      </table>
      {rows === null && <div className="muted pad">Đang tải…</div>}
      {rows?.length === 0 && <Empty text="Chưa có hoạt động" />}
    </div>
  </>
}
