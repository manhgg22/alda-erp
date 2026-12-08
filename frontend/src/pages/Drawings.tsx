// Kỹ thuật: hồ sơ bản vẽ, phiên bản (file tải lên hoặc sinh bằng OmniCAD), duyệt, tải DXF.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { supabase, translateError } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { fmtDateTime, fmtNum } from '../lib/format'
import { Badge, Empty, ErrorBox, Field, Modal, PageHeader, Tabs } from '../components/ui'
import {
  MAX_LANDS, buildFlange, buildShaft, defaultFlange, defaultShaft, flangeFrom, shaftFrom,
  type FlangeForm, type LandForm, type ShaftForm,
} from '../lib/drawingParams'

type Any = any // eslint-disable-line @typescript-eslint/no-explicit-any
const err = (e: unknown) => translateError((e as { message?: string })?.message ?? String(e))
async function rpc<T = Any>(fn: string, args: object): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args); if (error) throw error; return data as T
}

const KINDS: Record<string, string> = { assembly: 'Cụm lắp', part: 'Chi tiết', detail: 'Trích chi tiết', layout: 'Mặt bằng', pid: 'Sơ đồ P&ID', other: 'Khác' }
const DRAWING_STATUS: Record<string, string> = { draft: 'Nháp', active: 'Đang hiệu lực', obsolete: 'Hết hiệu lực' }
const REV_STATUS: Record<string, string> = { generating: 'Đang sinh', failed: 'Lỗi', draft: 'Nháp', pending: 'Chờ duyệt', approved: 'Đã duyệt', rejected: 'Từ chối', obsolete: 'Hết hiệu lực' }
const FILE_EXT = ['dxf', 'pdf', 'dwg', 'png', 'jpg', 'jpeg', 'svg', 'webp']
const MAX_FILE = 50 * 1024 * 1024
// không lấy cột content (DXF có thể lớn) — chỉ tải qua drawing_content khi cần
const REV_COLS = 'id, drawing_id, rev, seq, status, source, file_name, file_type, storage_path, size_bytes, params, audit, customer_visible, change_note, created_by, created_at, submitted_by, submitted_at, approved_by, approved_at, reject_reason, erp_error'

function RevBadge({ value }: { value?: string | null }) {
  return value === 'generating' ? <span className="badge badge-violet">● {REV_STATUS.generating}</span> : <Badge value={value} />
}

const fmtSize = (n?: number | null) => (n == null ? '—' : n < 1024 * 1024 ? `${fmtNum(Math.max(1, Math.round(n / 1024)))} KB` : `${fmtNum(Math.round(n / 104857.6) / 10)} MB`)

function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url; a.download = name; a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function DrawingsPage() {
  const [params] = useSearchParams()
  const id = params.get('id') // thông báo của hệ thống mở thẳng /engineering/drawings?id=…
  return id ? <DrawingDetail key={id} id={id} /> : <DrawingList />
}

function DrawingList() {
  const { can } = useAuth()
  const [, setParams] = useSearchParams()
  const [rows, setRows] = useState<Any[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [q, setQ] = useState('')
  const [f, setF] = useState({ project_id: '', product_id: '', status: '', latest_status: '' })

  const load = useCallback(async () => {
    setLoading(true)
    const { data, error } = await supabase.from('drawings_v').select('*').order('created_at', { ascending: false })
    setError(error ? err(error) : null); setRows(data ?? []); setLoading(false)
  }, [])
  useEffect(() => { load() }, [load])

  const options = (idKey: string, codeKey: string, nameKey: string) =>
    [...new Map(rows.filter((r) => r[idKey]).map((r) => [r[idKey] as string, `${r[codeKey] ?? '—'} · ${r[nameKey] ?? ''}`]))]
      .sort((a, b) => a[1].localeCompare(b[1], 'vi'))
  const s = q.trim().toLowerCase()
  const shown = rows.filter((r) => Object.entries(f).every(([k, v]) => !v || r[k] === v)
    && (!s || `${r.code} ${r.title} ${r.project_code ?? ''} ${r.product_code ?? ''} ${r.product_name ?? ''} ${r.material_code ?? ''}`.toLowerCase().includes(s)))
  const filter = (key: keyof typeof f, all: string, opts: [string, string][]) => (
    <select aria-label={all} value={f[key]} onChange={(e) => setF({ ...f, [key]: e.target.value })}>
      <option value="">{all}</option>{opts.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
    </select>
  )

  return (
    <div className="page">
      <PageHeader actions={can('drawings', 'create') && <button className="btn primary" onClick={() => setCreating(true)}>+ Hồ sơ bản vẽ</button>} />
      <div className="panel">
        <div className="toolbar">
          <input className="search" placeholder="🔍 Mã, tên bản vẽ, mã đơn, thành phẩm…" value={q} onChange={(e) => setQ(e.target.value)} />
          {filter('project_id', 'Mọi dự án', options('project_id', 'project_code', 'project_name'))}
          {filter('product_id', 'Mọi sản phẩm', options('product_id', 'product_code', 'product_name'))}
          {filter('status', 'Mọi trạng thái hồ sơ', Object.entries(DRAWING_STATUS))}
          {filter('latest_status', 'Mọi trạng thái phiên bản', Object.entries(REV_STATUS))}
          <span className="spacer" />
          <span className="muted small">{shown.length} bản vẽ</span>
          <button className="btn sm" onClick={load}>Làm mới</button>
        </div>
        <ErrorBox error={error} />
        <div className="table-wrap">
          <table>
            <thead><tr><th>Mã</th><th>Tên bản vẽ</th><th>Loại</th><th>Mã đơn</th><th>Sản phẩm</th><th>Rev hiệu lực</th><th>Phiên bản mới nhất</th><th>Hồ sơ</th></tr></thead>
            <tbody>{shown.map((r) => (
              <tr key={r.id} className="clickable" onClick={() => setParams({ id: r.id })}>
                <td className="code"><Link to={`?id=${r.id}`} onClick={(e) => e.stopPropagation()}>{r.code}</Link></td>
                <td>{r.title}</td>
                <td>{KINDS[r.kind] ?? r.kind}</td>
                <td>{r.project_code ?? '—'}</td>
                <td>{r.product_code ? `${r.product_code} · ${r.product_name}` : '—'}</td>
                <td>{r.current_rev ? <>Rev {r.current_rev}{r.current_shared && <span className="muted small"> · khách xem được</span>}</> : '—'}</td>
                <td>{r.latest_status ? <RevBadge value={r.latest_status} /> : <span className="muted">—</span>}</td>
                <td><Badge value={r.status} /></td>
              </tr>
            ))}</tbody>
          </table>
        </div>
        {loading ? <div className="loading">Đang tải…</div> : !error && shown.length === 0 && <Empty text={rows.length ? 'Không có bản vẽ khớp bộ lọc' : 'Chưa có hồ sơ bản vẽ'} />}
      </div>
      {creating && <DrawingForm onClose={() => setCreating(false)} onSaved={(id) => setParams({ id })} />}
    </div>
  )
}

/** Tạo / sửa hồ sơ (drawing_save ghi đè toàn bộ trường → luôn gửi đủ) */
function DrawingForm({ row, onClose, onSaved }: { row?: Any; onClose: () => void; onSaved: (id: string) => void }) {
  const [f, setF] = useState({
    title: row?.title ?? '', kind: row?.kind ?? 'part', project_id: row?.project_id ?? '', product_id: row?.product_id ?? '',
    bom_id: row?.bom_id ?? '', material_id: row?.material_id ?? '', note: row?.note ?? '',
  })
  const [projects, setProjects] = useState<Any[]>([])
  const [products, setProducts] = useState<Any[]>([])
  const [boms, setBoms] = useState<Any[]>([])
  const [materials, setMaterials] = useState<Any[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    supabase.from('projects').select('id, code, name').order('code', { ascending: false }).then(({ data }) => setProjects(data ?? []))
    supabase.from('products').select('id, code, name').eq('active', true).order('code').then(({ data }) => setProducts(data ?? []))
    supabase.from('materials').select('id, code, name').eq('active', true).order('code').then(({ data }) => setMaterials(data ?? []))
  }, [])
  useEffect(() => {
    setBoms([])
    if (!f.product_id) return
    let live = true
    supabase.from('bom').select('id, version, status').eq('product_id', f.product_id).order('created_at', { ascending: false })
      .then(({ data }) => { if (live) setBoms(data ?? []) })
    return () => { live = false }
  }, [f.product_id])

  async function save() {
    if (!f.title.trim()) { setError('Nhập tên bản vẽ'); return }
    setBusy(true); setError(null)
    try { const d = await rpc('drawing_save', { p_id: row?.id ?? null, p_head: f }); onSaved(d.id) }
    catch (e) { setError(err(e)); setBusy(false) }
  }
  // giữ được giá trị đang gắn dù nó không còn trong danh sách (vd. thành phẩm đã ngừng dùng)
  const select = (key: 'project_id' | 'product_id' | 'bom_id' | 'material_id', items: Any[], label: (x: Any) => string, extra?: Partial<typeof f>) => (
    <select value={f[key]} onChange={(e) => setF({ ...f, ...extra, [key]: e.target.value })}>
      <option value="">—</option>
      {f[key] && !items.some((x) => x.id === f[key]) && <option value={f[key]}>(đang gắn)</option>}
      {items.map((x) => <option key={x.id} value={x.id}>{label(x)}</option>)}
    </select>
  )
  const named = (x: Any) => `${x.code} · ${x.name}`

  return (
    <Modal title={row ? `Sửa hồ sơ ${row.code}` : 'Hồ sơ bản vẽ mới'} onClose={onClose} footer={<>
      <button className="btn" onClick={onClose}>Huỷ</button><button className="btn primary" disabled={busy} onClick={save}>Lưu</button></>}>
      <ErrorBox error={error} />
      <div className="form-row">
        <Field label="Tên bản vẽ" required><input autoFocus value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
        <Field label="Loại"><select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>
          {Object.entries(KINDS).map(([v, label]) => <option key={v} value={v}>{label}</option>)}</select></Field>
        <Field label="Mã đơn (dự án)">{select('project_id', projects, named)}</Field>
        <Field label="Sản phẩm">{select('product_id', products, named, { bom_id: '' })}</Field>
        <Field label="BOM">{select('bom_id', boms, (b) => `${b.version} (${REV_STATUS[b.status] ?? b.status})`)}</Field>
        <Field label="Vật tư">{select('material_id', materials, named)}</Field>
        <Field label="Ghi chú"><textarea rows={2} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
      </div>
    </Modal>
  )
}

function DrawingDetail({ id }: { id: string }) {
  const { can, profile } = useAuth()
  const [d, setD] = useState<Any | null>(null)
  const [revs, setRevs] = useState<Any[]>([])
  const [names, setNames] = useState<Record<string, string>>({})
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [selected, setSelected] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const [adding, setAdding] = useState(false)
  const version = useRef(0)

  const load = useCallback(async () => {
    const v = ++version.current
    const [head, list] = await Promise.all([
      supabase.from('drawings_v').select('*').eq('id', id).maybeSingle(),
      supabase.from('drawing_revisions').select(REV_COLS).eq('drawing_id', id).order('seq', { ascending: false }),
    ])
    if (v !== version.current) return
    const failed = head.error ?? list.error
    setLoadError(failed ? err(failed) : null); setLoading(false)
    if (failed) return
    setD(head.data); setRevs(list.data ?? [])
  }, [id])
  useEffect(() => { load(); return () => { version.current++ } }, [load])

  // Bridge sinh DXF ở nền → hỏi lại mỗi 3 giây cho tới khi thành 'draft' hoặc 'failed'
  const generating = revs.some((r) => r.status === 'generating')
  useEffect(() => {
    if (!generating) return
    const t = setInterval(load, 3000)
    return () => clearInterval(t)
  }, [generating, load])

  const userIds = [...new Set(revs.flatMap((r) => [r.created_by, r.submitted_by, r.approved_by]).filter(Boolean))].sort().join(',')
  useEffect(() => {
    if (!userIds) return
    supabase.from('profiles').select('id, full_name').in('id', userIds.split(',')).then(({ data }) =>
      setNames(Object.fromEntries((data ?? []).map((p: Any) => [p.id, p.full_name]))))
  }, [userIds])
  const who = (uid?: string | null) => (uid ? names[uid] ?? '' : '')

  const canCreate = can('drawings', 'create')
  const canApprove = can('drawings', 'approve') || can('engineering', 'approve')
  const canShare = canApprove || can('sales', 'edit')
  const open = revs.find((r) => ['draft', 'pending', 'generating'].includes(r.status))
  const rev = revs.find((r) => r.id === selected) ?? revs[0] ?? null

  async function run(fn: () => Promise<unknown>) {
    setBusy(true); setError(null)
    try { await fn() } catch (e) { setError(err(e)) } finally { await load(); setBusy(false) }
  }

  function act(r: Any, action: string) {
    let reason: string | null = null
    if (action === 'reject') { reason = window.prompt('Lý do từ chối')?.trim() || null; if (!reason) return }
    if (action === 'delete' && !window.confirm(`Xoá phiên bản Rev ${r.rev}?`)) return
    if (action === 'approve' && !window.confirm(`Duyệt Rev ${r.rev}? Bản đã duyệt trước đó sẽ hết hiệu lực.`)) return
    if (action === 'obsolete' && !window.confirm(`Cho ngừng hiệu lực TOÀN BỘ hồ sơ ${d.code}? Không thể thêm phiên bản mới nữa.`)) return
    run(async () => {
      // xoá file trước: chính sách storage chỉ cho xoá khi phiên bản còn tồn tại
      if (action === 'delete' && r.storage_path) {
        const { error } = await supabase.storage.from('drawings').remove([r.storage_path])
        if (error) throw error
      }
      await rpc('drawing_rev_action', { p_rev: r.id, p_action: action, p_reason: reason })
    })
  }

  const download = (r: Any) => run(async () => {
    if (r.storage_path) {
      const { data, error } = await supabase.storage.from('drawings').download(r.storage_path)
      if (error) throw new Error(`Không tải được file: ${error.message}`)
      saveBlob(data, r.file_name)
    } else {
      const text = await rpc<string | null>('drawing_content', { p_rev: r.id })
      if (!text) throw new Error('Phiên bản chưa có nội dung bản vẽ')
      saveBlob(new Blob([text], { type: 'application/dxf' }), r.file_name ?? `${d.code}-${r.rev}.dxf`)
    }
  })

  const back = <Link className="btn sm" to="/engineering/drawings">← Danh sách</Link>
  if (loading) return <div className="page"><div className="loading">Đang tải…</div></div>
  if (!d) return <div className="page">{back}<ErrorBox error={loadError} />{!loadError && <Empty text="Không tìm thấy bản vẽ" />}</div>

  const actions = (r: Any) => {
    const btn = (label: string, action: string, cls = '', title?: string, disabled = false) =>
      <button key={action} className={`btn sm ${cls}`} disabled={busy || disabled} title={title} onClick={() => act(r, action)}>{label}</button>
    const selfSubmitted = r.submitted_by === profile?.id && profile?.role_id !== 'admin'
    const selfTitle = selfSubmitted ? 'Không tự duyệt bản vẽ mình gửi' : undefined
    return <>
      {canCreate && ['draft', 'rejected'].includes(r.status) && d.status !== 'obsolete' && btn('Gửi duyệt', 'submit', 'primary')}
      {canApprove && r.status === 'pending' && <>{btn('Duyệt', 'approve', 'primary', selfTitle, selfSubmitted)}{btn('Từ chối', 'reject', '', selfTitle, selfSubmitted)}</>}
      {canCreate && r.status === 'failed' && r.source === 'omnicad' && btn('Chạy lại', 'retry', 'primary')}
      {canShare && r.status === 'approved' && (r.customer_visible ? btn('Ngừng chia sẻ khách', 'unshare')
        : btn('Chia sẻ cho khách', 'share', '', d.project_id ? undefined : 'Gắn mã đơn cho hồ sơ trước khi chia sẻ', !d.project_id))}
      {canApprove && r.status === 'approved' && d.status !== 'obsolete' && btn('Ngừng hiệu lực', 'obsolete', 'danger')}
      {canCreate && ['draft', 'rejected', 'failed'].includes(r.status) && btn('Xoá', 'delete', 'danger')}
    </>
  }

  const info: [string, string | null][] = [
    ['Loại', KINDS[d.kind] ?? d.kind],
    ['Mã đơn', d.project_code ? `${d.project_code} · ${d.project_name}` : null],
    ['Sản phẩm', d.product_code ? `${d.product_code} · ${d.product_name}` : null],
    ['BOM', d.bom_version], ['Vật tư', d.material_code], ['Ghi chú', d.note],
  ]

  return (
    <div className="page">
      <div className="panel mb">
        <div className="toolbar">
          {back}
          <span className="code">{d.code}</span> <b>{d.title}</b> <Badge value={d.status} />
          {d.current_rev && <span className="muted small">Rev hiệu lực: {d.current_rev}</span>}
          <span className="spacer" />
          {can('drawings', 'edit') && <button className="btn sm" onClick={() => setEditing(true)}>Sửa hồ sơ</button>}
          {canCreate && d.status !== 'obsolete' && <button className="btn sm primary" disabled={!!open}
            title={open ? `Rev ${open.rev} đang ${REV_STATUS[open.status].toLowerCase()} — xử lý xong mới thêm được` : undefined}
            onClick={() => setAdding(true)}>+ Phiên bản mới</button>}
        </div>
        <div className="pad small row gap" style={{ flexWrap: 'wrap' }}>
          {info.filter(([, v]) => v).map(([k, v]) => <span key={k}><span className="muted">{k}:</span> {v}</span>)}
        </div>
      </div>
      <ErrorBox error={loadError} />
      <ErrorBox error={error} />
      {canCreate && open && d.status !== 'obsolete' && <p className="muted small">Muốn thêm phiên bản mới, hãy gửi duyệt / duyệt xong (hoặc xoá bản nháp) Rev {open.rev}.</p>}

      <div className="panel mb">
        <div className="table-wrap">
          <table>
            <thead><tr><th>Rev</th><th>Trạng thái</th><th>Nguồn</th><th>File</th><th>Nội dung thay đổi</th><th>Tạo lúc</th><th /></tr></thead>
            <tbody>{revs.map((r) => (
              <tr key={r.id} className="clickable" aria-selected={rev?.id === r.id} style={rev?.id === r.id ? { background: 'var(--blue-50)' } : undefined} onClick={() => setSelected(r.id)}>
                <td><button className="link-btn" aria-label={`Xem Rev ${r.rev}`}><b>{r.rev}</b></button>{d.current_rev_id === r.id && ' ★'}</td>
                <td><RevBadge value={r.status} />{r.customer_visible && <div className="muted small">Khách xem được</div>}</td>
                <td>{r.source === 'omnicad' ? 'OmniCAD' : 'Tải lên'}</td>
                <td>{r.file_name ?? '—'}<div className="muted small">{fmtSize(r.size_bytes)}</div></td>
                <td>{r.change_note ?? '—'}</td>
                <td>{fmtDateTime(r.created_at)}<div className="muted small">{who(r.created_by)}</div></td>
                <td className="row-actions" onClick={(e) => e.stopPropagation()}><div className="row gap-s" style={{ flexWrap: 'wrap', justifyContent: 'flex-end' }}>{actions(r)}</div></td>
              </tr>
            ))}</tbody>
          </table>
        </div>
        {revs.length === 0 && <Empty text={canCreate ? 'Chưa có phiên bản. Bấm "+ Phiên bản mới" để tải file hoặc sinh bằng OmniCAD.' : 'Chưa có phiên bản đã duyệt'} />}
      </div>

      {rev && <RevisionInfo rev={rev} who={who} busy={busy} onDownload={() => download(rev)} />}

      {editing && <DrawingForm row={d} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); load() }} />}
      {adding && <AddRevision drawing={d} previous={revs.find((r) => r.source === 'omnicad')?.params}
        onClose={() => setAdding(false)} onDone={(revId) => { setAdding(false); setSelected(revId); setError(null); load() }} />}
    </div>
  )
}

function RevisionInfo({ rev, who, busy, onDownload }: { rev: Any; who: (id?: string | null) => string; busy: boolean; onDownload: () => void }) {
  const ready = !['generating', 'failed'].includes(rev.status)
  return (
    <div className="panel">
      <div className="toolbar">
        <b>Rev {rev.rev}</b> <RevBadge value={rev.status} /> <span className="muted small">{rev.file_name}</span>
        <span className="spacer" />
        {ready && <button className="btn sm primary" disabled={busy} onClick={onDownload}>Tải về {rev.file_type ? `.${rev.file_type}` : 'file'}</button>}
      </div>
      <div className="pad">
        {rev.status === 'generating' && <div className="info-box">OmniCAD đang dựng bản vẽ… trang tự làm mới mỗi 3 giây. Nếu chờ quá vài phút, kiểm tra dịch vụ bridge.</div>}
        {rev.status === 'failed' && <div className="error-box">{rev.erp_error ?? 'Sinh bản vẽ thất bại'}</div>}
        {rev.status === 'rejected' && <div className="error-box">Bị từ chối: {rev.reject_reason}</div>}
        {(rev.submitted_at || rev.approved_at) && <p className="muted small">
          {rev.submitted_at && <>Gửi duyệt {fmtDateTime(rev.submitted_at)} {who(rev.submitted_by)}. </>}
          {rev.approved_at && <>Duyệt {fmtDateTime(rev.approved_at)} {who(rev.approved_by)}.</>}</p>}
        {rev.audit && <Audit audit={rev.audit} />}
        {rev.params && <details className="mt"><summary>Thông số đầu vào OmniCAD</summary>
          <pre className="small" style={{ overflowX: 'auto' }}>{JSON.stringify(rev.params, null, 2)}</pre></details>}
        {rev.source === 'upload' && <p className="muted small">File tải lên — không có kết quả kiểm tra tự động.</p>}
      </div>
    </div>
  )
}

/** Kết quả kiểm tra hình học OmniCAD (bridge ghi vào cột audit) */
function Audit({ audit }: { audit: Any }) {
  const rows: [string, string | null][] = [
    ['Tỷ lệ bản vẽ', audit.scale_denominator != null ? `1:${audit.scale_denominator}` : null],
    ['Đơn vị mm', audit.units_mm == null ? null : audit.units_mm ? 'Đúng' : 'Sai'],
    ['Chữ có thể chồng nhau', audit.overlaps != null ? fmtNum(audit.overlaps) : null],
    ['Đối tượng trùng', audit.duplicates != null ? fmtNum(audit.duplicates) : null],
    ['Đối tượng', audit.entity_types ? Object.entries(audit.entity_types).map(([k, v]) => `${k}: ${v}`).join(' · ') : null],
    ['SHA-256', audit.sha256 ?? null],
    ['Lỗi kiểm tra', audit.error ?? null],
  ]
  return <>
    <p><b>Kiểm tra OmniCAD: </b>{audit.ok == null ? <span className="muted">không có kết luận</span>
      : <span className={`badge badge-${audit.ok ? 'green' : 'amber'}`}>● {audit.ok ? 'Không phát hiện lỗi' : 'Cần xem lại'}</span>}</p>
    <table><tbody>{rows.filter(([, v]) => v != null).map(([k, v]) => <tr key={k}><td className="muted" style={{ width: 200 }}>{k}</td><td style={{ wordBreak: 'break-all' }}>{v}</td></tr>)}</tbody></table>
  </>
}

function AddRevision({ drawing, previous, onClose, onDone }: { drawing: Any; previous?: Any; onClose: () => void; onDone: (revId: string) => void }) {
  const [tab, setTab] = useState<'file' | 'omnicad'>('omnicad')
  const [kind, setKind] = useState<'boss_flange' | 'stepped_shaft'>(previous?.kind === 'stepped_shaft' ? 'stepped_shaft' : 'boss_flange')
  const [flange, setFlange] = useState<FlangeForm>(() => (previous?.kind === 'boss_flange' ? flangeFrom(previous) : defaultFlange()))
  const [shaft, setShaft] = useState<ShaftForm>(() => (previous?.kind === 'stepped_shaft' ? shaftFrom(previous) : defaultShaft()))
  const [file, setFile] = useState<File | null>(null)
  const [note, setNote] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const built = useMemo(() => (kind === 'boss_flange' ? buildFlange(flange) : buildShaft(shaft)), [kind, flange, shaft])
  const fileError = !file ? null
    : !FILE_EXT.includes(file.name.split('.').pop()!.toLowerCase()) ? 'Chỉ nhận DXF, PDF, DWG, PNG, JPG, SVG, WEBP'
    : file.size > MAX_FILE ? 'File quá 50 MB' : null
  const invalid = tab === 'file' ? !file || !!fileError : built.errors.length > 0
  const close = useCallback(() => { if (!busy) onClose() }, [busy, onClose])

  async function upload(f: File): Promise<string> {
    const row = await rpc('drawing_rev_upload', { p_drawing: drawing.id, p_file_name: f.name, p_size: f.size, p_note: note.trim() || null })
    try {
      const { error } = await supabase.storage.from('drawings').upload(row.storage_path, f)
      if (error) throw error
    } catch (e) {
      // không để lại phiên bản nháp rỗng (nó chặn việc thêm phiên bản khác)
      const { error: cleanup } = await supabase.rpc('drawing_rev_action', { p_rev: row.id, p_action: 'delete' })
      throw new Error(`Tải file lên thất bại: ${err(e)}${cleanup ? ` — phiên bản nháp Rev ${row.rev} còn lại, hãy xoá nó.` : ''}`)
    }
    return row.id
  }

  async function save() {
    setBusy(true); setError(null)
    try {
      const revId = tab === 'file' ? await upload(file!)
        : (await rpc('drawing_generate', { p_drawing: drawing.id, p_params: built.params, p_note: note.trim() || null })).id
      onDone(revId)
    } catch (e) { setError(err(e)); setBusy(false) }
  }

  const input = (value: string, onChange: (v: string) => void, label?: string) =>
    <input className="num" type="number" min={0} step="any" aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} />
  const fl = (key: keyof FlangeForm, label: string, req = true) =>
    <Field label={label} required={req}>{input(flange[key], (v) => setFlange({ ...flange, [key]: v }))}</Field>
  const setLand = (i: number, patch: Partial<LandForm>) => setShaft({ ...shaft, lands: shaft.lands.map((l, k) => (k === i ? { ...l, ...patch } : l)) })

  return (
    <Modal wide title={`Phiên bản mới — ${drawing.code}`} onClose={close} footer={<>
      <button className="btn" disabled={busy} onClick={onClose}>Huỷ</button>
      <button className="btn primary" disabled={busy || invalid} onClick={save}>{busy ? 'Đang gửi…' : tab === 'file' ? 'Tải lên' : 'Sinh bản vẽ'}</button></>}>
      <Tabs items={[{ label: 'Sinh bằng OmniCAD', active: tab === 'omnicad', onClick: () => setTab('omnicad') },
        { label: 'Tải file lên', active: tab === 'file', onClick: () => setTab('file') }]} />
      <ErrorBox error={error} />
      {tab === 'file' ? <>
        <Field label="File bản vẽ (tối đa 50 MB)" required>
          <input type="file" accept={FILE_EXT.map((e) => `.${e}`).join(',')} onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></Field>
        <ErrorBox error={fileError} />
      </> : <>
        <Field label="Kiểu chi tiết"><select value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
          <option value="boss_flange">Mặt bích có cổ</option><option value="stepped_shaft">Trục bậc</option></select></Field>
        <p className="muted small">Kích thước tính bằng mm. Tỷ lệ bản vẽ được chọn tự động.</p>
        {kind === 'boss_flange' ? <div className="form-row">
          {fl('diameter', 'Đường kính ngoài')}{fl('thickness', 'Chiều dày đế')}{fl('boss_diameter', 'Đường kính cổ')}{fl('boss_height', 'Chiều cao cổ')}
          {fl('bore', 'Lỗ trong')}{fl('edge_chamfer', 'Vát mép', false)}{fl('count', 'Số lỗ bulông (chẵn)')}{fl('pcd', 'PCD (đường kính vòng lỗ)')}
          {fl('bolt_diameter', 'Đường kính lỗ bulông')}
        </div> : <>
          <div className="table-wrap"><table>
            <thead><tr><th>Đoạn</th><th>Đường kính *</th><th>Chiều dài *</th><th>Góc lượn với đoạn sau</th><th /></tr></thead>
            <tbody>{shaft.lands.map((l, i) => <tr key={i}>
              <td>{i + 1}</td>
              <td>{input(l.diameter, (v) => setLand(i, { diameter: v }), `Đường kính đoạn ${i + 1}`)}</td>
              <td>{input(l.length, (v) => setLand(i, { length: v }), `Chiều dài đoạn ${i + 1}`)}</td>
              <td>{i < shaft.lands.length - 1 ? input(l.fillet, (v) => setLand(i, { fillet: v }), `Góc lượn sau đoạn ${i + 1}`) : <span className="muted">—</span>}</td>
              <td>{shaft.lands.length > 2 && <button className="icon-btn" title="Bỏ đoạn" onClick={() => setShaft({ ...shaft, lands: shaft.lands.filter((_, k) => k !== i) })}>🗑</button>}</td>
            </tr>)}</tbody>
          </table></div>
          <button className="btn sm" disabled={shaft.lands.length >= MAX_LANDS}
            onClick={() => setShaft({ ...shaft, lands: [...shaft.lands, { diameter: '', length: '', fillet: '' }] })}>+ Đoạn trục</button>
          <div className="form-row mt">
            <Field label="Vát đầu trái">{input(shaft.chamfer_left, (v) => setShaft({ ...shaft, chamfer_left: v }))}</Field>
            <Field label="Vát đầu phải">{input(shaft.chamfer_right, (v) => setShaft({ ...shaft, chamfer_right: v }))}</Field>
            <Field label="Ghi chú vật liệu trên bản vẽ"><input value={shaft.material} placeholder="Vật liệu: thép C45" onChange={(e) => setShaft({ ...shaft, material: e.target.value })} /></Field>
          </div>
        </>}
        {built.errors.length > 0 && <div className="error-box">{built.errors.map((m) => <div key={m}>{m}</div>)}</div>}
      </>}
      <Field label="Nội dung thay đổi"><input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
    </Modal>
  )
}
