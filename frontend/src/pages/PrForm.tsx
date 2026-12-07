import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { supabase, translateError, clean } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { fmtDateTime, fmtMoney } from '../lib/format'
import { Badge, ErrorBox, Field, Modal } from '../components/ui'
import { Icon } from '../config/icons'
import { useDocumentCode } from '../lib/documentCode'

interface Pr {
  id?: string; code?: string; title: string; warehouse_id: string; need_date: string; priority: 'normal' | 'urgent'
  reason: string; status: string; requested_by?: string; reject_reason?: string | null; created_at?: string; updated_at?: string
}
interface Line {
  id?: string; material_id: string | null; free_name: string | null; free_unit: string | null; qty: number; note: string | null
  ordered_qty?: number; received_qty?: number; estimated_unit_price?: number | null; suggested_supplier_id?: string | null
  _label?: string; _unit?: string
  allocations: { project_id: string; qty: number }[]
}
interface Mat { id: string; code: string; name: string; unit?: { code: string } | null }

const EMPTY: Pr = { title: '', warehouse_id: '', need_date: '', priority: 'normal', reason: '', status: 'draft' }

export function PrForm({ onClose }: { onClose?: () => void }) {
  const { id } = useParams()
  const nav = useNavigate()
  const { can, profile } = useAuth()
  const [pr, setPr] = useState<Pr>(EMPTY)
  useDocumentCode(pr.code)
  const [lines, setLines] = useState<Line[]>([])
  const [projects, setProjects] = useState<{ id: string; code: string; name: string }[]>([])
  const [projectIds, setProjectIds] = useState<string[]>([])
  const [warehouses, setWarehouses] = useState<{ id: string; code: string; name: string }[]>([])
  const [matQuery, setMatQuery] = useState('')
  const [matHits, setMatHits] = useState<Mat[]>([])
  const [error, setError] = useState<string | null>(null)
  const [savedAt, setSavedAt] = useState<string | null>(null)
  const [materialOpen, setMaterialOpen] = useState(false)
  const [projectOpen, setProjectOpen] = useState(false)
  const [suppliers, setSuppliers] = useState<{ id: string; name: string }[]>([])
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(!!id)
  const [loadFailed, setLoadFailed] = useState(false)
  const [rejecting, setRejecting] = useState(false)
  const [rejectReason, setRejectReason] = useState('')
  const revision = useRef(0)
  const savedRevision = useRef(0)
  const saving = useRef<Promise<string | null> | null>(null)
  const documentId = useRef(id ?? crypto.randomUUID())
  const version = useRef<string | null>(null)

  const editable = !loading && !loadFailed && can('pr', 'create') && (!pr.id || (['draft', 'rejected'].includes(pr.status) && (pr.requested_by === profile?.id || profile?.role_id === 'admin')))

  // ---- tải dữ liệu ----
  useEffect(() => {
    supabase.from('warehouses').select('id, code, name').eq('active', true).order('name').then(({ data }) => {
      setWarehouses((data ?? []) as never)
      if (!id && data?.[0]) setPr((p) => ({ ...p, warehouse_id: p.warehouse_id || data[0].id }))
    })
    supabase.from('partners_v').select('id,name').in('kind', ['supplier', 'both']).order('name').then(({ data, error }) => {
      if (error) setError(translateError(error.message)); else setSuppliers(data ?? [])
    })
    supabase.from('projects').select('id, code, name').not('status', 'in', '(done,cancelled)').order('created_at', { ascending: false })
      .then(({ data }) => setProjects((data ?? []) as never))
  }, [id])

  useEffect(() => {
    if (!id) return
    ;(async () => {
      const { data: r, error: headError } = await supabase.from('purchase_requests').select('*').eq('id', id).single()
      const { data: ls, error: lineError } = await supabase.from('pr_lines_v')
        .select('*, material:materials(code, name, unit:units(code)), allocations:pr_line_allocations(project_id, qty)').eq('pr_id', id)
      if (headError || lineError || !r) {
        setError(translateError(headError?.message ?? lineError?.message ?? 'Không tìm thấy PR'))
        setLoadFailed(true); setLoading(false); return
      }
      version.current = r.updated_at
      setPr(r as Pr)
      const mapped = ((ls ?? []) as any[]).map((l) => ({
        ...l, _label: l.material ? l.material.code + ' · ' + l.material.name : l.free_name,
        _unit: l.material?.unit?.code ?? l.free_unit, allocations: l.allocations ?? [],
      }))
      setLines(mapped)
      setProjectIds([...new Set(mapped.flatMap(l => l.allocations.map((a: { project_id: string }) => a.project_id)))])
      setLoading(false)
    })()
  }, [id])

  // ---- tìm vật tư ----
  useEffect(() => {
    const t = setTimeout(async () => {
      const like = `%${clean(matQuery)}%`
      const { data } = await supabase.from('materials').select('id, code, name, unit:units(code)').eq('active', true)
        .or(`code.ilike.${like},name.ilike.${like}`).order('code').limit(20)
      setMatHits((data ?? []) as unknown as Mat[])
    }, 200)
    return () => clearTimeout(t)
  }, [matQuery])

  const touch = () => { revision.current++ }
  const setField = <K extends keyof Pr>(k: K, v: Pr[K]) => { setPr((p) => ({ ...p, [k]: v })); touch() }

  function addMaterial(m: Mat) {
    if (lines.some((l) => l.material_id === m.id)) return
    setLines((s) => [...s, { id: crypto.randomUUID(), material_id: m.id, free_name: null, free_unit: null, qty: 1, note: null, _label: `${m.code} · ${m.name}`, _unit: m.unit?.code, allocations: [] }])
    setMatQuery(''); setMaterialOpen(false); touch()
  }
  function addFree() {
    setLines(s => [...s, { id: crypto.randomUUID(), material_id: null, free_name: '', free_unit: '', qty: 0, note: null, allocations: [] }])
    touch()
  }

  /** Lấy nhanh phần còn thiếu theo BOM của các dự án đã chọn */
  async function fillFromBom() {
    if (!projectIds.length) { setError('Chọn ít nhất một dự án căn cứ.'); return }
    const { data } = await supabase.from('project_material_needs').select('project_id, material_id, required_qty, issued_qty').in('project_id', projectIds)
    const needs = ((data ?? []) as { project_id: string; material_id: string; required_qty: number; issued_qty: number }[])
      .map((n) => ({ ...n, missing: Number(n.required_qty) - Number(n.issued_qty) })).filter((n) => n.missing > 0)
    if (!needs.length) { setError('Các dự án đã đủ vật tư theo BOM.'); return }
    const ids = [...new Set(needs.map((n) => n.material_id))]
    const { data: mats } = await supabase.from('materials').select('id, code, name, unit:units(code)').in('id', ids)
    const byId = new Map(((mats ?? []) as unknown as Mat[]).map((m) => [m.id, m]))
    setLines((cur) => {
      const next = [...cur]
      for (const mid of ids) {
        const parts = needs.filter((n) => n.material_id === mid)
        const qty = parts.reduce((s, n) => s + n.missing, 0)
        const m = byId.get(mid)
        const allocations = parts.map((n) => ({ project_id: n.project_id, qty: n.missing }))
        const i = next.findIndex((l) => l.material_id === mid)
        if (i >= 0) next[i] = { ...next[i], qty, allocations }
        else next.push({ id: crypto.randomUUID(), material_id: mid, free_name: null, free_unit: null, qty, note: null, _label: m ? `${m.code} · ${m.name}` : mid, _unit: m?.unit?.code, allocations })
      }
      return next
    })
    setError(null); touch()
  }

  // Serialize saves and retain edits made while the server is committing the previous revision.
  const save = useCallback(async (quiet = false): Promise<string | null> => {
    if (saving.current) {
      await saving.current
      if (savedRevision.current === revision.current) return documentId.current
    }
    if (!editable) return null
    if (!pr.title.trim() || !pr.warehouse_id || !pr.need_date) {
      if (!quiet) setError('Vui lòng nhập Tiêu đề, Kho nhận và Ngày cần hàng.')
      return null
    }
    if (lines.some(l => !Number.isFinite(l.qty) || l.qty <= 0 || (!l.material_id && !l.free_name?.trim()))) {
      if (!quiet) setError('Mỗi dòng cần có vật tư hoặc mô tả hàng và số lượng lớn hơn 0.')
      return null
    }
    if (lines.some(l => l.allocations.filter(a => projectIds.includes(a.project_id)).reduce((sum, a) => sum + a.qty, 0) > l.qty)) {
      setError('Tổng số lượng phân bổ dự án không được vượt số lượng cần mua.'); return null
    }
    const capturedRevision = revision.current
    const operation = (async () => {
      setBusy(true)
      try {
        const { data, error } = await supabase.rpc('save_pr_draft', {
          p_id: documentId.current,
          p_expected_updated_at: version.current,
          p_head: { title: pr.title, warehouse_id: pr.warehouse_id, need_date: pr.need_date, priority: pr.priority, reason: pr.reason },
          p_lines: lines.map(l => ({
            id: l.id, material_id: l.material_id, free_name: l.free_name, free_unit: l.free_unit,
            qty: l.qty, note: l.note, estimated_unit_price: l.estimated_unit_price ?? null,
            suggested_supplier_id: l.suggested_supplier_id || null,
            allocations: l.allocations.filter(a => a.qty > 0 && projectIds.includes(a.project_id)),
          })),
        })
        if (error) throw error
        version.current = data.updated_at
        setPr(p => ({ ...p, id: data.id, code: data.code, requested_by: data.requested_by, status: data.status, updated_at: data.updated_at }))
        window.history.replaceState(window.history.state, '', '/purchasing/pr/' + data.id)
        savedRevision.current = capturedRevision
        setSavedAt(data.updated_at); setError(null)
        return data.id as string
      } catch (e) { setError(translateError((e as Error).message)); return null }
      finally { setBusy(false) }
    })()
    saving.current = operation
    try { return await operation } finally { if (saving.current === operation) saving.current = null }
  }, [pr, lines, projectIds, editable])

  useEffect(() => {
    if (!editable) return
    const t = setInterval(() => { if (revision.current !== savedRevision.current && !saving.current) void save(true) }, 5000)
    return () => clearInterval(t)
  }, [save, editable])

  async function submit() {
    if (!lines.length) { setError('PR chưa có dòng vật tư nào.'); return }
    const prId = await save()
    if (!prId) return
    setBusy(true)
    const { error } = await supabase.rpc('submit_pr', { p_id: prId })
    setBusy(false)
    if (error) { setError(translateError(error.message)); return }
    nav('/purchasing')
  }
  async function decide(ok: boolean) {
    const { error } = await supabase.rpc('decide_pr', { p_id: pr.id, p_approve: ok, p_reason: ok ? null : rejectReason })
    if (error) { setError(translateError(error.message)); return }
    nav('/purchasing')
  }

  const projName = (pid: string) => projects.find((p) => p.id === pid)?.code ?? '—'

  return (
    <div className="page form-page pr-form">
      <div className="form-head panel pad">
        <button className="icon-btn" title="Quay lại" onClick={() => onClose ? onClose() : nav('/purchasing')}><Icon name="arrow_back_baseline" /></button>
        <div>
          <div className="muted small">Yêu cầu mua (PR) · {pr.code ?? 'Tạo mới'}</div>
          <h1>{pr.id ? pr.title || pr.code : 'Yêu cầu mua mới'} {pr.id && <Badge value={pr.status} />}</h1>
          {pr.status === 'rejected' && pr.reject_reason && <div className="error-box">Lý do từ chối: {pr.reject_reason}</div>}
        </div>
      </div>
      <ErrorBox error={error} />
      {loading && <div className="loading">Đang tải…</div>}

      <section className="panel pad">
        <h3><span className="step">1</span> Thông tin chung</h3>
        <div className="form-row">
          <Field label="Tiêu đề" required><input disabled={!editable} value={pr.title} onChange={(e) => setField('title', e.target.value)} /></Field>
          <Field label="Kho nhận" required>
            <select disabled={!editable} value={pr.warehouse_id} onChange={(e) => setField('warehouse_id', e.target.value)}>
              {warehouses.map((w) => <option key={w.id} value={w.id}>{w.code} · {w.name}</option>)}
            </select>
          </Field>
          <Field label="Ngày cần hàng" required><input disabled={!editable} type="date" value={pr.need_date} onChange={(e) => setField('need_date', e.target.value)} /></Field>
          <Field label="Ưu tiên">
            <div className="seg">
              <button type="button" disabled={!editable} className={pr.priority === 'normal' ? 'on' : ''} onClick={() => setField('priority', 'normal')}>Thường</button>
              <button type="button" disabled={!editable} className={pr.priority === 'urgent' ? 'on urgent' : ''} onClick={() => setField('priority', 'urgent')}>Gấp</button>
            </div>
          </Field>
        </div>
        <div className="pr-reason"><Field label="Lý do / mục đích"><input disabled={!editable} value={pr.reason ?? ''} onChange={(e) => setField('reason', e.target.value)} /></Field></div>
        <div className="hint-box">
          <div className="row between"><b>Dự án căn cứ</b>{editable && <button className="link-btn" onClick={() => setProjectOpen(v => !v)}><Icon name="add_baseline" size={16} /> Thêm dự án</button>}</div>
          <div className="muted small">Không gắn dự án = mua dự trữ kho. Thêm dự án để chia số lượng từng dòng cho dự án (dự kiến bao nhiêu), hoặc lấy nhanh phần còn thiếu trong BOM dự án.</div>
          <div className="row gap-s wrap mt">
            {projectIds.map((pid) => <span key={pid} className="chip">{projName(pid)} {editable && <button onClick={() => { setProjectIds((s) => s.filter((x) => x !== pid)); touch() }}>✕</button>}</span>)}
            {editable && projectOpen && (
              <select value="" onChange={(e) => { if (e.target.value) { setProjectIds((s) => [...new Set([...s, e.target.value])]); touch(); setProjectOpen(false) } }}>
                <option value="">+ Thêm dự án</option>
                {projects.filter((p) => !projectIds.includes(p.id)).map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}
              </select>
            )}
            {editable && projectIds.length > 0 && <button className="btn sm" onClick={fillFromBom}><Icon name="bolt_outlined" size={16} /> Lấy phần còn thiếu theo BOM</button>}
          </div>
        </div>
      </section>

      <section className="panel pad">
        <h3><span className="step">2</span> Vật tư ({lines.length} dòng)</h3>
        {editable && (
          <div className="row gap-s">
            <div className="combo">
              <div className="pr-material-search"><Icon name="search_baseline" size={18} /><input aria-label="Tìm vật tư" placeholder="Bấm để chọn vật tư, hoặc gõ mã/tên để tìm…" value={matQuery} onFocus={() => setMaterialOpen(true)} onChange={(e) => { setMatQuery(e.target.value); setMaterialOpen(true) }} /><button className="icon-btn" title="Chọn vật tư" onClick={() => setMaterialOpen(v => !v)}><Icon name="expand_more_baseline" size={18} /></button></div>
              {materialOpen && (
                <div className="combo-list">
                  {matHits.map((m) => <button key={m.id} onClick={() => addMaterial(m)}>{m.code} · {m.name} <span className="muted small">{m.unit?.code}</span></button>)}
                  {matHits.length === 0 && <div className="muted pad">Không tìm thấy — dùng "Hàng ngoài danh mục"</div>}
                </div>
              )}
            </div>
            <button className="btn" onClick={addFree}>Hàng ngoài danh mục</button>
          </div>
        )}
        {lines.length === 0 ? <div className="empty muted">Chưa có dòng nào. Tìm vật tư ở trên hoặc thêm hàng ngoài danh mục.</div> : (
          <div className="pr-lines">
            {lines.map((l, i) => {
              const allocated = l.allocations.filter(a => projectIds.includes(a.project_id)).reduce((sum, a) => sum + a.qty, 0)
              const upd = (patch: Partial<Line>) => { setLines(s => s.map((x, j) => j === i ? { ...x, ...patch } : x)); touch() }
              return <div className="pr-line" key={l.id ?? i}>
                <div className="row gap">
                  <span className="muted">{i + 1}.</span>
                  {l.material_id ? <b className="spacer">{l._label}</b> : <input className="spacer" aria-label={'Mô tả hàng ' + (i + 1)} placeholder="Mô tả hàng ngoài danh mục" disabled={!editable} value={l.free_name ?? ''} onChange={e => upd({ free_name: e.target.value })} />}
                  {editable && <button className="icon-btn" title={'Xóa dòng ' + (i + 1)} onClick={() => { setLines(s => s.filter((_, j) => j !== i)); touch() }}><Icon name="close_baseline" size={18} /></button>}
                </div>
                <div className={`pr-line-fields${can('prices') ? '' : ' without-prices'}`}>
                  <Field label="Số lượng" required><input aria-label={'Số lượng dòng ' + (i + 1)} type="number" min="0" step="any" disabled={!editable} value={l.qty || ''} onChange={e => upd({ qty: Number(e.target.value) })} /></Field>
                  <Field label="Đơn vị"><input aria-label={'Đơn vị dòng ' + (i + 1)} disabled={!editable || !!l.material_id} value={l.material_id ? l._unit ?? '' : l.free_unit ?? ''} onChange={e => upd({ free_unit: e.target.value })} /></Field>
                  {can('prices') && <Field label="Đơn giá ước tính"><input aria-label={'Đơn giá dòng ' + (i + 1)} type="number" min="0" step="any" disabled={!editable} value={l.estimated_unit_price ?? ''} onChange={e => upd({ estimated_unit_price: e.target.value === '' ? null : Number(e.target.value) })} /></Field>}
                  <Field label="NCC gợi ý"><select aria-label={'Nhà cung cấp dòng ' + (i + 1)} disabled={!editable} value={l.suggested_supplier_id ?? ''} onChange={e => upd({ suggested_supplier_id: e.target.value || null })}><option value="">Gõ tên NCC</option>{suppliers.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
                  <Field label="Ghi chú"><input aria-label={'Ghi chú dòng ' + (i + 1)} disabled={!editable} value={l.note ?? ''} onChange={e => upd({ note: e.target.value })} /></Field>
                </div>
                {projectIds.length > 0 && <div className="row gap wrap">
                  {projectIds.map(pid => <Field key={pid} label={projName(pid)}><input className="num" type="number" min="0" step="any" disabled={!editable} value={l.allocations.find(a => a.project_id === pid)?.qty ?? 0} onChange={e => upd({ allocations: [...l.allocations.filter(a => a.project_id !== pid), { project_id: pid, qty: Number(e.target.value) }] })} /></Field>)}
                  <span className={allocated > l.qty ? 'danger-text' : 'muted'}>Dự trữ kho: {l.qty - allocated}</span>
                </div>}
                {pr.id && !['draft', 'rejected'].includes(pr.status) && <span className="muted">Đã đặt: {l.ordered_qty ?? 0} · Đã nhận: {l.received_qty ?? 0}</span>}
              </div>
            })}
          </div>
        )}
      </section>

      <div className="sticky-foot">
        <span className="muted small">{editable ? (savedAt ? `Đã lưu nháp lúc ${fmtDateTime(savedAt)}` : 'Bản nháp tự lưu sau vài giây') : `Tạo lúc ${fmtDateTime(pr.created_at)}`} {can('prices') && lines.length > 0 && <> · Tổng ước tính {fmtMoney(lines.reduce((sum, l) => sum + l.qty * (l.estimated_unit_price ?? 0), 0))}</>}</span>
        <span className="spacer" />
        <button className="btn" onClick={() => onClose ? onClose() : nav('/purchasing')}>Hủy</button>
        {editable && <button className="btn" disabled={busy} onClick={async () => { if (await save()) onClose?.() }}>Lưu nháp</button>}
        {editable && <button className="btn primary" disabled={busy} onClick={submit}>Gửi duyệt</button>}
        {pr.status === 'pending' && can('pr', 'approve') && <>
          <button className="btn danger" onClick={() => setRejecting(true)}>Từ chối</button>
          <button className="btn primary" onClick={() => decide(true)}>Duyệt</button>
        </>}
      </div>

      {rejecting && (
        <Modal title="Từ chối PR" onClose={() => setRejecting(false)} footer={<button className="btn danger" onClick={() => decide(false)}>Xác nhận từ chối</button>}>
          <Field label="Lý do"><textarea rows={3} value={rejectReason} onChange={(e) => setRejectReason(e.target.value)} /></Field>
        </Modal>
      )}
    </div>
  )
}
