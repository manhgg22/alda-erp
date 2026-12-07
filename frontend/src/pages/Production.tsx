import { useCallback, useEffect, useMemo, useState } from 'react'
import { supabase, translateError } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { fmtDate, fmtNum, todayVN } from '../lib/format'
import { Badge, Empty, ErrorBox, Field, Kpis, Modal, PageHeader, Tabs } from '../components/ui'
import { ListPage, type ListConfig } from '../components/ListPage'
import { RecordForm, type FormField } from '../components/RecordForm'

type Any = any // eslint-disable-line @typescript-eslint/no-explicit-any

const projectForm: FormField[] = [
  { key: 'name', label: 'Tên đơn / dự án', required: true },
  { key: 'customer_id', label: 'Khách hàng', type: 'ref', ref: { table: 'partners_v', label: 'name' } },
  { key: 'product_id', label: 'Sản phẩm', type: 'ref', ref: { table: 'products', label: 'name' } },
  { key: 'sales_order_id', label: 'Theo đơn hàng', type: 'ref', ref: { table: 'sales_orders', label: 'code' } },
  { key: 'qty', label: 'Số lượng', type: 'number', required: true },
  { key: 'due_date', label: 'Hạn giao', type: 'date' },
  { key: 'kind', label: 'Loại' },
  { key: 'status', label: 'Trạng thái', type: 'select', options: [
    { value: 'planning', label: 'Lên kế hoạch' }, { value: 'waiting_tech', label: 'Chờ chuyển kỹ thuật' },
    { value: 'producing', label: 'Đang sản xuất' }, { value: 'blocked', label: 'Vướng' }, { value: 'paused', label: 'Tạm dừng' },
    { value: 'done', label: 'Hoàn thành' }, { value: 'cancelled', label: 'Huỷ' }] },
  { key: 'situation', label: 'Tình hình', type: 'textarea' },
  { key: 'owner_id', label: 'Phụ trách', type: 'ref', ref: { table: 'profiles', label: 'full_name' } },
  { key: 'template_id', label: 'Mẫu tiến độ', type: 'ref', ref: { table: 'progress_templates', label: 'name' }, createOnly: true },
]

const TABS = ['Đơn hàng & dự án', 'Kiểm tra đơn', 'Bảng tiến độ', 'Biểu đồ Gantt', 'Báo cáo sản lượng', 'Lỗi & phát sinh', 'Mẫu tiến độ'] as const

export function ProjectsPage() {
  const [tab, setTab] = useState<(typeof TABS)[number]>(TABS[0])
  return (
    <div className="page">
      <PageHeader crumb={['Sản xuất', 'Quản lý dự án']} />
      <Tabs items={TABS.map((t) => ({ label: t, active: t === tab, onClick: () => setTab(t) }))} />
      {tab === 'Đơn hàng & dự án' && <ProjectList />}
      {tab === 'Kiểm tra đơn' && <ProjectChecks />}
      {tab === 'Bảng tiến độ' && <ProgressBoard />}
      {tab === 'Biểu đồ Gantt' && <Gantt />}
      {tab === 'Báo cáo sản lượng' && <ListPage cfg={outputsCfg} />}
      {tab === 'Lỗi & phát sinh' && <ListPage cfg={issuesCfg} />}
      {tab === 'Mẫu tiến độ' && <Templates />}
    </div>
  )
}

function ProjectList() {
  const { can } = useAuth()
  const [rows, setRows] = useState<Any[]>([])
  const [q, setQ] = useState('')
  const [edit, setEdit] = useState<Any | null | undefined>(undefined)
  const load = useCallback(async () => {
    // PostgREST không nhúng được quan hệ qua view (projects_v) → lấy nhu cầu vật tư bằng truy vấn riêng rồi gộp theo dự án
    const [{ data }, { data: needs }] = await Promise.all([
      supabase.from('projects_v').select('*').order('due_date', { ascending: true, nullsFirst: false }),
      supabase.from('project_material_needs').select('project_id, required_qty, issued_qty'),
    ])
    const byProj = new Map<string, { need: number; got: number }>()
    for (const n of (needs ?? []) as Any[]) {
      const a = byProj.get(n.project_id) ?? { need: 0, got: 0 }
      a.need += Number(n.required_qty); a.got += Math.min(Number(n.issued_qty), Number(n.required_qty)); byProj.set(n.project_id, a)
    }
    setRows(((data ?? []) as Any[]).map((r) => ({ ...r, _need: byProj.get(r.id)?.need ?? 0, _got: byProj.get(r.id)?.got ?? 0 })))
  }, [])
  useEffect(() => { load() }, [load])
  const f = rows.filter((r) => !q || `${r.code} ${r.name} ${r.customer_name ?? ''}`.toLowerCase().includes(q.toLowerCase()))
  return (
    <div className="panel">
      <div className="toolbar"><input className="search" placeholder="Tìm mã, khách hàng, sản phẩm…" value={q} onChange={(e) => setQ(e.target.value)} />
        <span className="spacer" /><span className="muted small">{f.length} dòng</span>
        {can('production', 'create') && <button className="btn primary" onClick={() => setEdit(null)}>+ Tạo đơn / dự án</button>}</div>
      <Kpis items={[
        { label: 'Đang sản xuất', icon: '⚙', tone: 'blue', value: rows.filter((r) => r.status === 'producing').length },
        { label: 'Chờ chuyển kỹ thuật', icon: '👷', tone: 'violet', value: rows.filter((r) => r.status === 'waiting_tech').length },
        { label: 'Giao trong 14 ngày', icon: '📅', tone: 'amber', value: rows.filter((r) => r.due_in_14d).length },
        { label: 'Trễ hạn / tiến độ', icon: '⚠', tone: 'red', value: rows.filter((r) => r.overdue).length },
        { label: 'Vướng / tạm dừng', icon: '⊘', tone: 'red', value: rows.filter((r) => ['blocked', 'paused'].includes(r.status)).length },
      ]} />
      <table><thead><tr><th>Mã đơn / dự án</th><th>Khách hàng / Sản phẩm</th><th>Tình hình</th><th>Tiến độ sản xuất</th><th>Hạn giao</th>
        <th className="right">Số lượng</th><th className="right">Đã giao</th><th>Vật tư</th><th>Trạng thái</th><th>Loại</th><th>Phụ trách</th></tr></thead>
        <tbody>{f.map((r) => {
          const need = r._need ?? 0
          const got = r._got ?? 0
          return <tr key={r.id} className="clickable" onClick={() => can('production', 'edit') && setEdit(r)}>
            <td><span className="code">{r.code}</span><div className="small">{r.name}</div></td>
            <td>{r.customer_name ?? '—'}<div className="muted small">{r.product_name}</div></td>
            <td className="small">{r.situation ?? '—'}</td>
            <td><span className="progress"><span style={{ width: `${r.progress_pct}%` }} /><em>{r.progress_pct}%</em></span></td>
            <td className={r.overdue ? 'danger-text' : ''}>{fmtDate(r.due_date)}</td>
            <td className="right">{fmtNum(r.qty)}</td><td className="right">{fmtNum(r.delivered_qty)}</td>
            <td className="small">{need ? `${Math.round((100 * got) / need)}% đủ` : '—'}</td>
            <td><Badge value={r.status} /></td><td>{r.kind ?? '—'}</td><td>{r.owner_name ?? '—'}</td></tr>
        })}</tbody></table>
      {f.length === 0 && <Empty text="Chưa có đơn hàng hay dự án nào đang chạy" />}
      {edit !== undefined && <RecordForm title={edit ? `Sửa ${edit.code}` : 'Tạo đơn / dự án'} table="projects" fields={projectForm} row={edit}
        defaults={{ status: 'planning', qty: 1 }} onClose={() => setEdit(undefined)}
        onSaved={async () => {
          // áp mẫu tiến độ cho dự án mới tạo
          if (!edit) {
            const { data } = await supabase.from('projects').select('id, template_id').order('created_at', { ascending: false }).limit(1).single()
            if (data?.template_id) await supabase.rpc('apply_progress_template', { p_project: data.id, p_template: data.template_id })
          }
          setEdit(undefined); load()
        }} />}
    </div>
  )
}

function useProjects() {
  const [projects, setProjects] = useState<Any[]>([])
  useEffect(() => { supabase.from('projects').select('id, code, name, due_date, status').not('status', 'in', '(done,cancelled)').order('due_date').then(({ data }) => setProjects(data ?? [])) }, [])
  return projects
}

function ProjectChecks() {
  const { can, profile } = useAuth()
  const projects = useProjects()
  const [pid, setPid] = useState('')
  const [items, setItems] = useState<Any[]>([])
  const [newItem, setNewItem] = useState('')
  const load = useCallback(async () => {
    if (!pid) return
    const { data } = await supabase.from('project_checks').select('*').eq('project_id', pid).order('id'); setItems(data ?? [])
  }, [pid])
  useEffect(() => { load() }, [load])
  const DEFAULTS = ['Bản vẽ đã duyệt', 'BOM đã lập', 'Vật tư chính đã có/đã đặt', 'Tiến độ đã thống nhất với khách', 'Yêu cầu kiểm tra (QC/NDT) đã rõ']
  return (
    <div className="panel">
      <div className="toolbar"><select value={pid} onChange={(e) => setPid(e.target.value)}><option value="">— Chọn dự án —</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}</select>
        {pid && can('production', 'edit') && <>
          {items.length === 0 && <button className="btn" onClick={async () => { await supabase.from('project_checks').insert(DEFAULTS.map((i) => ({ project_id: pid, item: i }))); load() }}>Dùng checklist mẫu</button>}
          <input placeholder="Thêm mục kiểm tra…" value={newItem} onChange={(e) => setNewItem(e.target.value)} />
          <button className="btn primary" onClick={async () => { if (newItem) { await supabase.from('project_checks').insert({ project_id: pid, item: newItem }); setNewItem(''); load() } }}>+ Thêm</button></>}
      </div>
      {!pid ? <Empty text="Chọn một dự án để kiểm tra đơn trước khi chuyển kỹ thuật / sản xuất" /> : (
        <table><thead><tr><th>Mục kiểm tra</th><th>Kết quả</th><th>Ngày kiểm</th><th>Ghi chú</th></tr></thead>
          <tbody>{items.map((i) => <tr key={i.id}><td>{i.item}</td>
            <td><div className="seg">
              <button className={i.ok === true ? 'on' : ''} disabled={!can('production', 'edit')} onClick={async () => { await supabase.from('project_checks').update({ ok: true, checked_by: profile?.id, checked_at: new Date().toISOString() }).eq('id', i.id); load() }}>Đạt</button>
              <button className={i.ok === false ? 'on urgent' : ''} disabled={!can('production', 'edit')} onClick={async () => { await supabase.from('project_checks').update({ ok: false, checked_by: profile?.id, checked_at: new Date().toISOString() }).eq('id', i.id); load() }}>Chưa đạt</button></div></td>
            <td>{fmtDate(i.checked_at)}</td><td>{i.note ?? '—'}</td></tr>)}</tbody></table>
      )}
    </div>
  )
}

function ProgressBoard() {
  const { can } = useAuth()
  const [rows, setRows] = useState<Any[]>([])
  const load = useCallback(async () => {
    const { data } = await supabase.from('project_steps').select('*, project:projects!inner(code, name, status)').not('project.status', 'in', '(done,cancelled)').order('seq')
    setRows(data ?? [])
  }, [])
  useEffect(() => { load() }, [load])
  const byProject = useMemo(() => {
    const m = new Map<string, Any[]>(); for (const r of rows) m.set(r.project_id, [...(m.get(r.project_id) ?? []), r]); return [...m.values()]
  }, [rows])
  const steps = [...new Set(rows.map((r) => r.name))]
  async function setProgress(s: Any, v: number) {
    const patch: Any = { progress: v }
    if (v > 0 && !s.actual_start) patch.actual_start = todayVN()
    if (v === 100) patch.actual_end = todayVN()
    await supabase.from('project_steps').update(patch).eq('id', s.id); load()
  }
  return (
    <div className="panel table-wrap">
      <table><thead><tr><th>Dự án</th>{steps.map((s) => <th key={s} className="center">{s}</th>)}</tr></thead>
        <tbody>{byProject.map((ps) => <tr key={ps[0].project_id}><td><span className="code">{ps[0].project.code}</span><div className="small">{ps[0].project.name}</div></td>
          {steps.map((name) => {
            const s = ps.find((x) => x.name === name)
            if (!s) return <td key={name} className="center muted">—</td>
            return <td key={name} className="center">
              {can('production', 'edit')
                ? <select className={`pct pct-${s.progress >= 100 ? 'done' : s.progress > 0 ? 'wip' : 'todo'}`} value={s.progress} onChange={(e) => setProgress(s, Number(e.target.value))}>
                    {[0, 25, 50, 75, 100].map((v) => <option key={v} value={v}>{v}%</option>)}</select>
                : `${s.progress}%`}
            </td>
          })}</tr>)}</tbody></table>
      {byProject.length === 0 && <Empty text='Chưa có dự án nào áp mẫu tiến độ. Tạo dự án và chọn "Mẫu tiến độ".' />}
    </div>
  )
}

function Gantt() {
  const { can } = useAuth()
  const [rows, setRows] = useState<Any[]>([])
  const [edit, setEdit] = useState<Any | null>(null)
  const load = useCallback(async () => {
    const { data } = await supabase.from('project_steps').select('*, project:projects!inner(code, status, due_date)').not('project.status', 'in', '(done,cancelled)').order('project_id').order('seq')
    setRows(data ?? [])
  }, [])
  useEffect(() => { load() }, [load])
  const dated = rows.filter((r) => r.plan_start && r.plan_end)
  const start = dated.length ? Math.min(...dated.map((r) => +new Date(r.plan_start))) : Date.now()
  const end = dated.length ? Math.max(...dated.map((r) => +new Date(r.plan_end)), ...rows.map((r) => r.project.due_date ? +new Date(r.project.due_date) : 0)) : Date.now() + 30 * 864e5
  const span = Math.max(end - start, 864e5)
  const pct = (d: string) => ((+new Date(d) - start) / span) * 100
  const today = ((Date.now() - start) / span) * 100
  return (
    <div className="panel pad">
      <div className="gantt">
        {rows.map((r) => (
          <div key={r.id} className="g-row">
            <div className="g-label"><span className="code">{r.project.code}</span> {r.name}</div>
            <div className="g-track" onClick={() => can('production', 'edit') && setEdit(r)}>
              {today >= 0 && today <= 100 && <span className="g-today" style={{ left: `${today}%` }} />}
              {r.plan_start && r.plan_end
                ? <span className="g-bar" style={{ left: `${pct(r.plan_start)}%`, width: `${Math.max(pct(r.plan_end) - pct(r.plan_start), 1)}%` }}><span style={{ width: `${r.progress}%` }} /></span>
                : <span className="muted small">bấm để đặt ngày kế hoạch</span>}
            </div>
          </div>
        ))}
      </div>
      {rows.length === 0 && <Empty text="Chưa có bước tiến độ" />}
      {edit && <Modal title={`${edit.project.code} · ${edit.name}`} onClose={() => setEdit(null)} footer={<button className="btn primary" onClick={async () => {
        await supabase.from('project_steps').update({ plan_start: edit.plan_start || null, plan_end: edit.plan_end || null }).eq('id', edit.id); setEdit(null); load()
      }}>Lưu</button>}>
        <div className="form-grid">
          <Field label="Bắt đầu kế hoạch"><input type="date" value={edit.plan_start ?? ''} onChange={(e) => setEdit({ ...edit, plan_start: e.target.value })} /></Field>
          <Field label="Kết thúc kế hoạch"><input type="date" value={edit.plan_end ?? ''} onChange={(e) => setEdit({ ...edit, plan_end: e.target.value })} /></Field>
        </div>
      </Modal>}
    </div>
  )
}

const outputsCfg: ListConfig = {
  crumb: ['Sản xuất', 'Báo cáo sản lượng'], module: 'production', source: 'production_outputs',
  select: '*, project:projects(code, name), step:project_steps(name), reporter:profiles(full_name)', searchKeys: ['note'],
  dateField: 'work_date', order: { col: 'work_date' },
  columns: [
    { key: 'work_date', label: 'Ngày', type: 'date' }, { key: 'project', label: 'Dự án', render: (r) => r.project ? `${r.project.code} · ${r.project.name}` : '—' },
    { key: 'step', label: 'Công đoạn', render: (r) => r.step?.name ?? '—' }, { key: 'qty', label: 'Sản lượng', type: 'num', align: 'right' },
    { key: 'reporter', label: 'Người báo cáo', render: (r) => r.reporter?.full_name ?? '—' }, { key: 'note', label: 'Ghi chú' },
  ],
  form: [
    { key: 'project_id', label: 'Dự án', type: 'ref', required: true, ref: { table: 'projects', label: 'code' } },
    { key: 'step_id', label: 'Công đoạn', type: 'ref', ref: { table: 'project_steps', label: 'name' } },
    { key: 'work_date', label: 'Ngày', type: 'date', required: true }, { key: 'qty', label: 'Sản lượng', type: 'number', required: true },
    { key: 'note', label: 'Ghi chú', type: 'textarea' },
  ],
  createLabel: 'Báo cáo sản lượng',
}

const issuesCfg: ListConfig = {
  crumb: ['Sản xuất', 'Lỗi & phát sinh'], module: 'production', source: 'project_issues',
  select: '*, project:projects(code), assignee:profiles!project_issues_assignee_id_fkey(full_name)', searchKeys: ['title'], order: { col: 'created_at' },
  kpis: [
    { label: 'Đang mở', icon: '⚠', tone: 'amber', count: (r) => r.filter((x) => ['open', 'in_progress'].includes(x.status)).length },
    { label: 'Mức cao', icon: '🔥', tone: 'red', count: (r) => r.filter((x) => x.severity === 'high' && x.status !== 'closed').length },
  ],
  columns: [
    { key: 'created_at', label: 'Ngày', type: 'date' }, { key: 'project', label: 'Dự án', render: (r) => r.project?.code ?? '—' },
    { key: 'title', label: 'Nội dung' },
    { key: 'kind', label: 'Loại', render: (r) => ({ defect: 'Lỗi', change: 'Thay đổi', delay: 'Chậm trễ', other: 'Khác' } as Record<string, string>)[r.kind] },
    { key: 'severity', label: 'Mức độ', render: (r) => ({ low: 'Thấp', medium: 'Trung bình', high: 'Cao' } as Record<string, string>)[r.severity] },
    { key: 'cost', label: 'Chi phí PS', type: 'money', align: 'right' }, { key: 'assignee', label: 'Xử lý', render: (r) => r.assignee?.full_name ?? '—' },
    { key: 'status', label: 'Trạng thái', type: 'status' },
  ],
  form: [
    { key: 'project_id', label: 'Dự án', type: 'ref', required: true, ref: { table: 'projects', label: 'code' } },
    { key: 'title', label: 'Nội dung', required: true },
    { key: 'kind', label: 'Loại', type: 'select', options: [{ value: 'defect', label: 'Lỗi' }, { value: 'change', label: 'Thay đổi' }, { value: 'delay', label: 'Chậm trễ' }, { value: 'other', label: 'Khác' }] },
    { key: 'severity', label: 'Mức độ', type: 'select', options: [{ value: 'low', label: 'Thấp' }, { value: 'medium', label: 'Trung bình' }, { value: 'high', label: 'Cao' }] },
    { key: 'cost', label: 'Chi phí phát sinh (₫)', type: 'number' },
    { key: 'assignee_id', label: 'Người xử lý', type: 'ref', ref: { table: 'profiles', label: 'full_name' } },
    { key: 'status', label: 'Trạng thái', type: 'select', options: [{ value: 'open', label: 'Đang mở' }, { value: 'in_progress', label: 'Đang xử lý' }, { value: 'resolved', label: 'Đã xử lý' }, { value: 'closed', label: 'Đã đóng' }] },
  ],
  formDefaults: { kind: 'defect', severity: 'medium', status: 'open' }, createLabel: 'Ghi lỗi / phát sinh',
}

function Templates() {
  const { can } = useAuth()
  const [tpls, setTpls] = useState<Any[]>([])
  const [error, setError] = useState<string | null>(null)
  const load = useCallback(async () => { const { data } = await supabase.from('progress_templates').select('*, steps:progress_template_steps(*)').order('name'); setTpls(data ?? []) }, [])
  useEffect(() => { load() }, [load])
  async function addStep(t: Any) {
    const name = window.prompt('Tên công đoạn'); if (!name) return
    const { error } = await supabase.from('progress_template_steps').insert({ template_id: t.id, seq: (t.steps?.length ?? 0) + 1, name, weight: 1 })
    if (error) setError(translateError(error.message)); else load()
  }
  return (
    <div className="panel pad">
      <ErrorBox error={error} />
      {can('production', 'create') && <button className="btn primary" onClick={async () => { const n = window.prompt('Tên mẫu tiến độ'); if (n) { await supabase.from('progress_templates').insert({ name: n }); load() } }}>+ Mẫu tiến độ</button>}
      {tpls.map((t) => (
        <div key={t.id} className="tpl">
          <div className="row between"><b>{t.name}</b>{can('production', 'edit') && <button className="btn sm" onClick={() => addStep(t)}>+ Công đoạn</button>}</div>
          <ol>{[...(t.steps ?? [])].sort((a: Any, b: Any) => a.seq - b.seq).map((s: Any) => <li key={s.id}>{s.name} <span className="muted small">trọng số {s.weight}</span></li>)}</ol>
        </div>
      ))}
      {tpls.length === 0 && <Empty text="Chưa có mẫu tiến độ" />}
    </div>
  )
}

/* ======================= SỔ CẮT VẬT LIỆU ======================= */
export function CuttingPage() {
  const { can, profile } = useAuth()
  const [tab, setTab] = useState<'cut' | 'pending'>('cut')
  const [rows, setRows] = useState<Any[]>([])
  const [q, setQ] = useState('')
  const [creating, setCreating] = useState(false)
  const [guide, setGuide] = useState(false)
  const load = useCallback(async () => {
    const { data } = await supabase.from('cutting_jobs').select('*, material:materials(code,name), project:projects(code), pieces:cutting_pieces(*)').order('created_at', { ascending: false })
    setRows(data ?? [])
  }, [])
  useEffect(() => { load() }, [load])
  const counts = { cut: rows.filter((r) => r.status === 'cut').length, pending: rows.filter((r) => r.status === 'pending').length }
  const f = rows.filter((r) => r.status === tab).filter((r) => {
    const s = q.toLowerCase(); if (!s) return true
    return [r.plate_code, r.heat_no, r.material?.code, r.material?.name, r.project?.code, ...(r.pieces ?? []).flatMap((p: Any) => [p.piece_code, p.part_name])]
      .some((x) => String(x ?? '').toLowerCase().includes(s))
  })
  async function markCut(r: Any) {
    await supabase.from('cutting_jobs').update({ status: 'cut', cut_by: profile?.id, cut_at: new Date().toISOString() }).eq('id', r.id); load()
  }
  return (
    <div className="page">
      <PageHeader crumb={['Sản xuất', 'Sổ cắt vật liệu']} actions={<>
        <button className="btn" onClick={() => setGuide(true)}>📘 Cách cắt (chi tiết)</button>
        {can('cutting', 'create') && <button className="btn primary" onClick={() => setCreating(true)}>✂ Cắt vật liệu</button>}</>} />
      <Tabs items={[{ label: `Đã cắt (${counts.cut})`, active: tab === 'cut', onClick: () => setTab('cut') }, { label: `Chờ cắt (${counts.pending})`, active: tab === 'pending', onClick: () => setTab('pending') }]} />
      <input className="search wide mb" placeholder="🔍 Mã tấm, mã miếng, heat, vật tư, dự án, tên chi tiết…" value={q} onChange={(e) => setQ(e.target.value)} />
      {f.length === 0 ? <Empty icon="✂" text={tab === 'cut' ? 'Chưa có lần cắt nào' : 'Không có lệnh chờ cắt'} /> : f.map((r) => (
        <div key={r.id} className="panel pad mb">
          <div className="row between"><div><span className="code">{r.code}</span> · <b>{r.material?.code} {r.material?.name}</b> · Tấm <span className="code">{r.plate_code ?? '—'}</span> · Heat <span className="code">{r.heat_no ?? '—'}</span> {r.project && <> · Dự án <span className="code">{r.project.code}</span></>}</div>
            <div className="row gap-s"><Badge value={r.status} />{r.status === 'pending' && can('cutting', 'edit') && <button className="btn sm primary" onClick={() => markCut(r)}>Đã cắt xong</button>}</div></div>
          <table className="mt"><thead><tr><th>Mã miếng</th><th>Tên chi tiết</th><th className="right">Dài</th><th className="right">Rộng</th><th className="right">Dày</th><th className="right">SL</th><th>Phần dư</th></tr></thead>
            <tbody>{(r.pieces ?? []).map((p: Any) => <tr key={p.id}><td className="code">{p.piece_code}</td><td>{p.part_name}</td><td className="right">{fmtNum(p.length_mm)}</td><td className="right">{fmtNum(p.width_mm)}</td><td className="right">{fmtNum(p.thickness_mm)}</td><td className="right">{p.qty}</td><td>{p.remnant ? '♻ Tái sử dụng' : ''}</td></tr>)}</tbody></table>
          {r.method_note && <div className="muted small mt">Cách cắt: {r.method_note}</div>}
        </div>
      ))}
      {creating && <CuttingForm onClose={() => setCreating(false)} onSaved={() => { setCreating(false); load() }} />}
      {guide && <Modal title="Cách cắt vật liệu (hướng dẫn)" onClose={() => setGuide(false)} wide>
        <ol className="guide">
          <li>Chọn vật tư (tấm/cây) và ghi <b>mã tấm</b> + <b>số heat</b> để truy vết nguồn gốc.</li>
          <li>Nhập từng <b>miếng cắt</b>: mã miếng, tên chi tiết, kích thước (mm), số lượng.</li>
          <li>Đánh dấu <b>phần dư</b> còn tái sử dụng được để nhập lại kho.</li>
          <li>Lệnh mới ở tab <b>Chờ cắt</b>; cắt xong bấm <b>Đã cắt xong</b> để chuyển sang tab Đã cắt.</li>
          <li>Xuất vật tư khỏi kho bằng phiếu xuất gắn dự án tương ứng.</li>
        </ol>
      </Modal>}
    </div>
  )
}

function CuttingForm({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [job, setJob] = useState<Any>({ material_id: '', project_id: '', plate_code: '', heat_no: '', method_note: '' })
  const [pieces, setPieces] = useState<Any[]>([{ piece_code: '', part_name: '', length_mm: '', width_mm: '', thickness_mm: '', qty: 1, remnant: false }])
  const [mats, setMats] = useState<Any[]>([])
  const projects = useProjects()
  const [error, setError] = useState<string | null>(null)
  useEffect(() => { supabase.from('materials').select('id,code,name').eq('active', true).order('code').then(({ data }) => setMats(data ?? [])) }, [])
  async function save() {
    if (!job.material_id) { setError('Chọn vật tư.'); return }
    const { data, error } = await supabase.from('cutting_jobs').insert({ ...job, project_id: job.project_id || null, status: 'pending' }).select('id').single()
    if (error || !data) { setError(translateError(error?.message ?? '')); return }
    const rows = pieces.filter((p) => p.part_name || p.piece_code).map((p) => ({ ...p, job_id: data.id,
      length_mm: p.length_mm === '' ? null : Number(p.length_mm), width_mm: p.width_mm === '' ? null : Number(p.width_mm), thickness_mm: p.thickness_mm === '' ? null : Number(p.thickness_mm), qty: Number(p.qty) || 1 }))
    if (rows.length) { const r = await supabase.from('cutting_pieces').insert(rows); if (r.error) { setError(translateError(r.error.message)); return } }
    onSaved()
  }
  return (
    <Modal title="Lệnh cắt vật liệu" wide onClose={onClose} footer={<><button className="btn" onClick={onClose}>Huỷ</button><button className="btn primary" onClick={save}>Lưu (Chờ cắt)</button></>}>
      <ErrorBox error={error} />
      <div className="form-grid">
        <Field label="Vật tư" required><select value={job.material_id} onChange={(e) => setJob({ ...job, material_id: e.target.value })}><option value="">— Chọn —</option>{mats.map((m) => <option key={m.id} value={m.id}>{m.code} · {m.name}</option>)}</select></Field>
        <Field label="Dự án"><select value={job.project_id} onChange={(e) => setJob({ ...job, project_id: e.target.value })}><option value="">— Không —</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}</select></Field>
        <Field label="Mã tấm"><input value={job.plate_code} onChange={(e) => setJob({ ...job, plate_code: e.target.value })} /></Field>
        <Field label="Số heat"><input value={job.heat_no} onChange={(e) => setJob({ ...job, heat_no: e.target.value })} /></Field>
      </div>
      <Field label="Cách cắt (ghi chú)"><textarea rows={2} value={job.method_note} onChange={(e) => setJob({ ...job, method_note: e.target.value })} /></Field>
      <table className="mt"><thead><tr><th>Mã miếng</th><th>Tên chi tiết</th><th>Dài</th><th>Rộng</th><th>Dày</th><th>SL</th><th>Dư</th><th /></tr></thead>
        <tbody>{pieces.map((p, i) => {
          const u = (k: string, v: unknown) => setPieces((s) => s.map((x, j) => (j === i ? { ...x, [k]: v } : x)))
          return <tr key={i}><td><input value={p.piece_code} onChange={(e) => u('piece_code', e.target.value)} /></td><td><input value={p.part_name} onChange={(e) => u('part_name', e.target.value)} /></td>
            <td><input className="num" value={p.length_mm} onChange={(e) => u('length_mm', e.target.value)} /></td><td><input className="num" value={p.width_mm} onChange={(e) => u('width_mm', e.target.value)} /></td>
            <td><input className="num" value={p.thickness_mm} onChange={(e) => u('thickness_mm', e.target.value)} /></td><td><input className="num" value={p.qty} onChange={(e) => u('qty', e.target.value)} /></td>
            <td><input type="checkbox" checked={p.remnant} onChange={(e) => u('remnant', e.target.checked)} /></td>
            <td><button className="icon-btn" onClick={() => setPieces((s) => s.filter((_, j) => j !== i))}>🗑</button></td></tr>
        })}</tbody></table>
      <button className="btn sm mt" onClick={() => setPieces((s) => [...s, { piece_code: '', part_name: '', length_mm: '', width_mm: '', thickness_mm: '', qty: 1, remnant: false }])}>+ Thêm miếng</button>
    </Modal>
  )
}

/* ======================= HÀN & KIỂM TRA ======================= */
const weldsCfg: ListConfig = {
  crumb: ['Sản xuất', 'Hàn & kiểm tra', 'Mối hàn'], module: 'welding', source: 'welds',
  select: '*, project:projects(code), welder:welders(code, full_name), wps:wps(code), inspector:profiles(full_name)',
  searchKeys: ['code', 'note', 'inspection_method'], order: { col: 'created_at' },
  kpis: [
    { label: 'Chờ kiểm tra', icon: '⏳', tone: 'amber', count: (r) => r.filter((x) => x.result === 'pending').length },
    { label: 'Đạt', icon: '✓', tone: 'blue', count: (r) => r.filter((x) => x.result === 'pass').length },
    { label: 'Không đạt / sửa', icon: '✕', tone: 'red', count: (r) => r.filter((x) => ['fail', 'repair'].includes(x.result)).length },
  ],
  columns: [
    { key: 'code', label: 'Mã mối hàn', type: 'code' }, { key: 'project', label: 'Dự án', render: (r) => r.project?.code ?? '—' },
    { key: 'welder', label: 'Thợ hàn', render: (r) => r.welder ? `${r.welder.code} · ${r.welder.full_name}` : '—' },
    { key: 'wps', label: 'WPS', render: (r) => r.wps?.code ?? '—' }, { key: 'welded_at', label: 'Ngày hàn', type: 'date' },
    { key: 'inspection_method', label: 'PP kiểm tra' }, { key: 'inspector', label: 'Người kiểm', render: (r) => r.inspector?.full_name ?? '—' },
    { key: 'result', label: 'Kết quả', type: 'status' },
  ],
  form: [
    { key: 'code', label: 'Mã mối hàn', required: true },
    { key: 'project_id', label: 'Dự án', type: 'ref', ref: { table: 'projects', label: 'code' } },
    { key: 'welder_id', label: 'Thợ hàn', type: 'ref', ref: { table: 'welders', label: 'full_name' } },
    { key: 'wps_id', label: 'WPS', type: 'ref', ref: { table: 'wps', label: 'code' } },
    { key: 'welded_at', label: 'Ngày hàn', type: 'date' },
    { key: 'inspection_method', label: 'Phương pháp kiểm tra', type: 'select', options: ['VT', 'UT', 'MT', 'PT', 'RT'].map((v) => ({ value: v, label: v })) },
    { key: 'inspector_id', label: 'Người kiểm', type: 'ref', ref: { table: 'profiles', label: 'full_name' } },
    { key: 'result', label: 'Kết quả', type: 'select', options: [{ value: 'pending', label: 'Chờ kiểm' }, { value: 'pass', label: 'Đạt' }, { value: 'fail', label: 'Không đạt' }, { value: 'repair', label: 'Sửa lại' }] },
    { key: 'note', label: 'Ghi chú', type: 'textarea' },
  ],
  formDefaults: { result: 'pending' }, createLabel: 'Ghi mối hàn', emptyText: 'Chưa có mối hàn nào',
}
const weldersCfg: ListConfig = {
  crumb: ['Sản xuất', 'Hàn & kiểm tra', 'Thợ hàn'], module: 'welding', source: 'welders', searchKeys: ['code', 'full_name', 'certificate'], order: { col: 'code', asc: true },
  columns: [
    { key: 'code', label: 'Mã', type: 'code' }, { key: 'full_name', label: 'Họ tên' }, { key: 'certificate', label: 'Chứng chỉ' },
    { key: 'cert_expiry', label: 'Hết hạn CC', render: (r) => <span className={r.cert_expiry && r.cert_expiry < todayVN() ? 'danger-text' : ''}>{fmtDate(r.cert_expiry)}</span> },
    { key: 'active', label: 'Trạng thái', type: 'status' },
  ],
  form: [
    { key: 'code', label: 'Mã thợ', required: true }, { key: 'full_name', label: 'Họ tên', required: true },
    { key: 'employee_id', label: 'Nhân sự', type: 'ref', ref: { table: 'employees', label: 'full_name' } },
    { key: 'certificate', label: 'Chứng chỉ' }, { key: 'cert_expiry', label: 'Hết hạn chứng chỉ', type: 'date' }, { key: 'active', label: 'Đang làm', type: 'bool' },
  ],
  formDefaults: { active: true }, createLabel: 'Thêm thợ hàn',
}
const wpsCfg: ListConfig = {
  crumb: ['Sản xuất', 'Hàn & kiểm tra', 'WPS'], module: 'welding', source: 'wps', searchKeys: ['code', 'process', 'base_material'], order: { col: 'code', asc: true },
  columns: [
    { key: 'code', label: 'Mã WPS', type: 'code' }, { key: 'process', label: 'Phương pháp' }, { key: 'base_material', label: 'Vật liệu cơ bản' },
    { key: 'filler', label: 'Vật liệu hàn' }, { key: 'position', label: 'Tư thế' }, { key: 'thickness_range', label: 'Chiều dày' },
  ],
  form: [
    { key: 'code', label: 'Mã WPS', required: true },
    { key: 'process', label: 'Phương pháp', type: 'select', options: ['SMAW', 'GMAW', 'FCAW', 'GTAW', 'SAW'].map((v) => ({ value: v, label: v })) },
    { key: 'base_material', label: 'Vật liệu cơ bản' }, { key: 'filler', label: 'Vật liệu hàn' }, { key: 'position', label: 'Tư thế hàn' },
    { key: 'thickness_range', label: 'Phạm vi chiều dày' }, { key: 'note', label: 'Ghi chú', type: 'textarea' },
  ],
  createLabel: 'Thêm WPS',
}

export function WeldingPage() {
  const [tab, setTab] = useState<'welds' | 'welders' | 'wps'>('welds')
  return (
    <div>
      <div className="page" style={{ paddingBottom: 0 }}>
        <Tabs items={[{ label: 'Mối hàn', active: tab === 'welds', onClick: () => setTab('welds') }, { label: 'Thợ hàn', active: tab === 'welders', onClick: () => setTab('welders') }, { label: 'WPS', active: tab === 'wps', onClick: () => setTab('wps') }]} />
      </div>
      {tab === 'welds' && <ListPage cfg={weldsCfg} />}
      {tab === 'welders' && <ListPage cfg={weldersCfg} />}
      {tab === 'wps' && <ListPage cfg={wpsCfg} />}
    </div>
  )
}
