// Kỹ thuật: BOM có phiên bản + duyệt (sổ gốc ERPNext), trạm làm việc, quy trình công đoạn.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { supabase, translateError } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { fmtDateTime, fmtNum } from '../lib/format'
import { Badge, Empty, ErrorBox, Field, Modal, PageHeader, Tabs } from '../components/ui'
import { ErpLink } from '../components/ErpStatus'

type Any = any // eslint-disable-line @typescript-eslint/no-explicit-any
type Line = { material_id: string; qty: number; note?: string | null; code?: string; name?: string; unit?: string }

const err = (e: unknown) => translateError((e as { message?: string })?.message ?? String(e))

/** BOM thành phẩm: danh sách phiên bản, soạn nháp, gửi duyệt, duyệt → ERPNext */
export function BomProducts() {
  const { can } = useAuth()
  const [params, setParams] = useSearchParams()
  const [products, setProducts] = useState<Any[]>([])
  const [q, setQ] = useState('')
  const [prodId, setProdId] = useState<string | null>(null)
  const [boms, setBoms] = useState<Any[]>([])
  const [bom, setBom] = useState<Any | null>(null)
  const [lines, setLines] = useState<Line[]>([])
  const [dirty, setDirty] = useState(false)
  const [mats, setMats] = useState<Any[]>([])
  const [routings, setRoutings] = useState<Any[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [matQ, setMatQ] = useState('')

  const loadProducts = useCallback(async () => {
    const { data } = await supabase.from('products').select('id, code, name, bom(id, version, status, is_active)').eq('active', true).order('code')
    setProducts(data ?? [])
  }, [])
  useEffect(() => {
    loadProducts()
    supabase.from('materials').select('id, code, name, unit:units(code)').eq('active', true).order('code').then(({ data }) => setMats(data ?? []))
    supabase.from('routings').select('id, code, name, routing_ops(hours)').eq('active', true).order('name').then(({ data }) => setRoutings(data ?? []))
  }, [loadProducts])

  const loadBoms = useCallback(async (pid: string, pick?: string) => {
    const { data } = await supabase.from('bom').select('*, routing:routings(name)').eq('product_id', pid).order('created_at', { ascending: false })
    setBoms(data ?? [])
    const target = (data ?? []).find((b: Any) => b.id === pick) ?? (data ?? []).find((b: Any) => ['draft', 'pending', 'rejected'].includes(b.status))
      ?? (data ?? []).find((b: Any) => b.is_active) ?? (data ?? [])[0] ?? null
    openBom(target)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // Mở thẳng từ thông báo (?bom=…)
  useEffect(() => {
    const id = params.get('bom'); if (!id) return
    supabase.from('bom').select('product_id').eq('id', id).maybeSingle().then(({ data }) => { if (data) { setProdId(data.product_id); loadBoms(data.product_id, id) } })
  }, [params, loadBoms])

  async function openBom(b: Any | null) {
    setBom(b); setDirty(false); setError(null)
    if (!b) { setLines([]); return }
    const { data } = await supabase.from('bom_items').select('material_id, qty, note, material:materials(code, name, unit:units(code))').eq('bom_id', b.id)
    setLines((data ?? []).map((i: Any) => ({ material_id: i.material_id, qty: Number(i.qty), note: i.note, code: i.material?.code, name: i.material?.name, unit: i.material?.unit?.code }))
      .sort((a: Line, b: Line) => (a.code ?? '').localeCompare(b.code ?? '')))
  }

  const editable = !!bom && ['draft', 'rejected'].includes(bom.status) && can('engineering', 'edit')
  const canCreate = can('engineering', 'create')
  const canApprove = can('engineering', 'approve')

  async function run(fn: () => Promise<unknown>) {
    setBusy(true); setError(null)
    try { await fn() } catch (e) { setError(err(e)) } finally { setBusy(false) }
  }
  const rpc = async (fn: string, args: object) => { const { data, error } = await supabase.rpc(fn, args); if (error) throw error; return data }

  const save = () => run(async () => {
    await rpc('bom_save', { p_id: bom.id, p_head: { routing_id: bom.routing_id ?? '', qty: bom.qty, note: bom.note ?? '' },
      p_items: lines.map((l) => ({ material_id: l.material_id, qty: l.qty, note: l.note ?? '' })) })
    setDirty(false); await loadBoms(prodId!, bom.id)
  })
  const newDraft = () => run(async () => {
    const active = boms.find((b) => b.is_active) ?? boms.find((b) => b.status === 'approved')
    const id = active ? await rpc('bom_new_revision', { p_from: active.id })
      : (await rpc('bom_save', { p_id: null, p_head: { product_id: prodId, qty: 1 }, p_items: [] }) as Any).id
    await loadProducts(); await loadBoms(prodId!, id as string)
  })
  const act = (action: string) => run(async () => {
    let reason: string | null = null
    if (action === 'reject') { reason = window.prompt('Lý do từ chối'); if (!reason) return }
    if (action === 'delete' && !window.confirm('Xoá bản nháp này?')) return
    if (action === 'submit' && dirty) await rpc('bom_save', { p_id: bom.id, p_head: { routing_id: bom.routing_id ?? '', qty: bom.qty, note: bom.note ?? '' },
      p_items: lines.map((l) => ({ material_id: l.material_id, qty: l.qty })) })
    await rpc('bom_action', { p_id: bom.id, p_action: action, p_reason: reason })
    await loadProducts(); await loadBoms(prodId!, action === 'delete' ? undefined : bom.id)
  })

  const setLine = (i: number, patch: Partial<Line>) => { setLines((s) => s.map((l, k) => (k === i ? { ...l, ...patch } : l))); setDirty(true) }
  const addMat = (id: string) => {
    const m = mats.find((x) => x.id === id); if (!m) return
    if (lines.some((l) => l.material_id === id)) { setError(`${m.code} đã có trong BOM`); return }
    setLines((s) => [...s, { material_id: id, qty: 1, code: m.code, name: m.name, unit: m.unit?.code }]); setDirty(true); setMatQ('')
  }
  const routing = routings.find((r) => r.id === bom?.routing_id)
  const routeHours = routing?.routing_ops?.reduce((s: number, o: Any) => s + Number(o.hours), 0) ?? 0
  const f = products.filter((p) => !q || `${p.code} ${p.name}`.toLowerCase().includes(q.toLowerCase()))
  const matHits = useMemo(() => !matQ ? [] : mats.filter((m) => `${m.code} ${m.name}`.toLowerCase().includes(matQ.toLowerCase())).slice(0, 8), [mats, matQ])

  return (
    <div className="split">
      <div className="panel">
        <div className="toolbar"><input className="search" placeholder="🔍 Tìm mã, tên thành phẩm…" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        <div className="list">{f.map((p) => {
          const act = p.bom?.find((b: Any) => b.is_active); const open = p.bom?.find((b: Any) => ['draft', 'pending', 'rejected'].includes(b.status))
          return <button key={p.id} className={prodId === p.id ? 'active' : ''} onClick={() => { setProdId(p.id); setParams({}); loadBoms(p.id) }}>
            <span className="code">{p.code}</span> {p.name}
            <span className="muted small"> · {act ? `hiệu lực ${act.version}` : 'chưa có BOM duyệt'}{open ? ` · ${open.version} ${open.status === 'pending' ? 'chờ duyệt' : 'nháp'}` : ''}</span>
          </button>
        })}{f.length === 0 && <Empty text="Chưa có thành phẩm" />}</div>
      </div>
      <div className="panel">
        <ErrorBox error={error} />
        {!prodId ? <Empty text="Chọn thành phẩm bên trái. BOM là bắt buộc trước khi tạo lệnh sản xuất." /> : <>
          <div className="toolbar" style={{ flexWrap: 'wrap', gap: 6 }}>
            {boms.map((b) => <button key={b.id} className={`btn sm${bom?.id === b.id ? ' primary' : ''}`} onClick={() => openBom(b)}>{b.version}{b.is_active ? ' ★' : ''}</button>)}
            <span className="spacer" />
            {canCreate && !boms.some((b) => ['draft', 'pending', 'rejected'].includes(b.status)) &&
              <button className="btn sm" disabled={busy} onClick={newDraft}>+ {boms.length ? 'Phiên bản mới' : 'Tạo BOM'}</button>}
          </div>
          {!bom ? <Empty text="Thành phẩm chưa có BOM" /> : <>
            <div className="toolbar" style={{ flexWrap: 'wrap', gap: 8 }}>
              <b>{bom.version}</b> <Badge value={bom.status} /> {bom.is_active && <span className="badge badge-green">● Đang dùng cho sản xuất</span>}
              {bom.erp_name && <span className="small"><ErpLink doctype="BOM" name={bom.erp_name}>ERPNext {bom.erp_name} ↗</ErpLink></span>}
              {bom.erp_error && <span className="badge badge-red" title={bom.erp_error}>● Lỗi ERPNext</span>}
              <span className="spacer" />
              {editable && <button className="btn sm" disabled={busy || !dirty} onClick={save}>Lưu nháp</button>}
              {editable && <button className="btn sm primary" disabled={busy || !lines.length} onClick={() => act('submit')}>Gửi duyệt</button>}
              {editable && <button className="btn sm" disabled={busy} onClick={() => act('delete')}>Xoá nháp</button>}
              {bom.status === 'pending' && canCreate && <button className="btn sm" disabled={busy} onClick={() => act('recall')}>Rút lại</button>}
              {bom.status === 'pending' && canApprove && <><button className="btn sm primary" disabled={busy} onClick={() => act('approve')}>Duyệt</button>
                <button className="btn sm" disabled={busy} onClick={() => act('reject')}>Từ chối</button></>}
            </div>
            {bom.status === 'rejected' && bom.reject_reason && <div className="alert">Bị từ chối: {bom.reject_reason}</div>}
            {bom.erp_error && <div className="alert">ERPNext: {bom.erp_error}</div>}
            <div className="form-row">
              <Field label="Quy trình công đoạn">
                <select disabled={!editable} value={bom.routing_id ?? ''} onChange={(e) => { setBom({ ...bom, routing_id: e.target.value || null }); setDirty(true) }}>
                  <option value="">— Chưa chọn (không có phiếu công đoạn) —</option>
                  {routings.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select>
              </Field>
              <Field label="Định mức cho số lượng"><input className="num" type="number" min={1} disabled={!editable} value={bom.qty}
                onChange={(e) => { setBom({ ...bom, qty: Number(e.target.value) }); setDirty(true) }} /></Field>
              <Field label="Ghi chú"><input disabled={!editable} value={bom.note ?? ''} onChange={(e) => { setBom({ ...bom, note: e.target.value }); setDirty(true) }} /></Field>
            </div>
            {routing && <p className="muted small">{routing.routing_ops?.length} công đoạn · {fmtNum(routeHours)} giờ chuẩn / sản phẩm</p>}
            <table><thead><tr><th>Mã</th><th>Vật tư</th><th>ĐVT</th><th className="right">Định mức</th><th>Ghi chú</th>{editable && <th />}</tr></thead>
              <tbody>{lines.map((l, i) => <tr key={l.material_id}><td className="code">{l.code}</td><td>{l.name}</td><td>{l.unit}</td>
                <td className="right">{editable ? <input className="num" type="number" min={0} step="any" value={l.qty} onChange={(e) => setLine(i, { qty: Number(e.target.value) })} /> : fmtNum(l.qty)}</td>
                <td>{editable ? <input value={l.note ?? ''} onChange={(e) => setLine(i, { note: e.target.value })} /> : l.note}</td>
                {editable && <td><button className="icon-btn" title="Bỏ dòng" onClick={() => { setLines((s) => s.filter((_, k) => k !== i)); setDirty(true) }}>🗑</button></td>}</tr>)}</tbody></table>
            {lines.length === 0 && <Empty text="Chưa có vật tư" />}
            {editable && <div style={{ position: 'relative', maxWidth: 420, marginTop: 8 }}>
              <input className="search" placeholder="+ Thêm vật tư: gõ mã hoặc tên…" value={matQ} onChange={(e) => setMatQ(e.target.value)} />
              {matHits.length > 0 && <div className="list" style={{ position: 'absolute', zIndex: 5, width: '100%', background: 'var(--bg, #fff)', boxShadow: '0 4px 16px #0003' }}>
                {matHits.map((m) => <button key={m.id} onClick={() => addMat(m.id)}><span className="code">{m.code}</span> {m.name} <span className="muted small">{m.unit?.code}</span></button>)}</div>}
            </div>}
            <p className="muted small" style={{ marginTop: 12 }}>
              {bom.submitted_at && <>Gửi duyệt {fmtDateTime(bom.submitted_at)}. </>}{bom.approved_at && <>Duyệt {fmtDateTime(bom.approved_at)}. </>}
              BOM đã duyệt bị khoá; muốn thay đổi thì tạo phiên bản mới, duyệt xong bản mới tự thay bản cũ.</p>
          </>}
        </>}
      </div>
    </div>
  )
}

/** Trạm làm việc + quy trình công đoạn (giờ chuẩn) */
export function RoutingPage() {
  const { can } = useAuth()
  const [tab, setTab] = useState<'routing' | 'ws'>('routing')
  const [ws, setWs] = useState<Any[]>([])
  const [routings, setRoutings] = useState<Any[]>([])
  const [types, setTypes] = useState<Any[]>([])
  const [editWs, setEditWs] = useState<Any | null>(null)
  const [editRt, setEditRt] = useState<Any | null>(null)
  const [error, setError] = useState<string | null>(null)
  const canEdit = can('engineering', 'edit') || can('engineering', 'create')

  const load = useCallback(async () => {
    const [w, r, t, links] = await Promise.all([
      supabase.from('workstations').select('*').order('code'),
      supabase.from('routings').select('*, routing_ops(*)').order('name'),
      supabase.from('product_types').select('id, name').order('name'),
      supabase.from('erp_links').select('entity, entity_id, erp_name').in('entity', ['workstation', 'routing']),
    ])
    const erp = new Map((links.data ?? []).map((l: Any) => [l.entity_id, l.erp_name]))
    setWs((w.data ?? []).map((x: Any) => ({ ...x, erp_name: erp.get(x.id) })))
    setRoutings((r.data ?? []).map((x: Any) => ({ ...x, erp_name: erp.get(x.id), routing_ops: [...(x.routing_ops ?? [])].sort((a: Any, b: Any) => a.seq - b.seq) })))
    setTypes(t.data ?? [])
  }, [])
  useEffect(() => { load() }, [load])
  const wsName = (id: string) => ws.find((w) => w.id === id)?.name ?? '—'

  async function saveWs() {
    const { error } = await supabase.rpc('workstation_save', { p_id: editWs.id ?? null, p_row: editWs })
    if (error) setError(err(error)); else { setEditWs(null); load() }
  }
  async function saveRt() {
    const { error } = await supabase.rpc('routing_save', { p_id: editRt.id ?? null, p_head: { name: editRt.name, product_type_id: editRt.product_type_id ?? '', note: editRt.note ?? '', active: editRt.active ?? true },
      p_ops: editRt.routing_ops.map((o: Any) => ({ name: o.name, workstation_id: o.workstation_id, hours: o.hours, note: o.note ?? '' })) })
    if (error) setError(err(error)); else { setEditRt(null); load() }
  }

  return (
    <div className="page">
      <PageHeader actions={canEdit && (tab === 'ws'
        ? <button className="btn primary" onClick={() => setEditWs({ code: '', name: '', capacity: 1, hour_rate: 0, active: true })}>+ Trạm</button>
        : <button className="btn primary" onClick={() => setEditRt({ name: '', routing_ops: [{ name: '', workstation_id: ws[0]?.id, hours: 1 }] })}>+ Quy trình</button>)} />
      <Tabs items={[{ label: `Quy trình công đoạn (${routings.length})`, active: tab === 'routing', onClick: () => setTab('routing') },
        { label: `Trạm làm việc (${ws.length})`, active: tab === 'ws', onClick: () => setTab('ws') }]} />
      <ErrorBox error={error} />
      {tab === 'ws' ? <table><thead><tr><th>Mã</th><th>Tên trạm</th><th>Nhịp</th><th className="right">Vị trí song song</th><th className="right">Đơn giá giờ</th><th>ERPNext</th><th /></tr></thead>
        <tbody>{ws.map((w) => <tr key={w.id}><td className="code">{w.code}</td><td>{w.name}<div className="muted small">{w.note}</div></td><td>{w.bay}</td>
          <td className="right">{w.capacity}</td><td className="right">{fmtNum(w.hour_rate)}</td>
          <td>{w.erp_name ? <ErpLink doctype="Workstation" name={w.erp_name}>↗</ErpLink> : <span className="muted">chờ đồng bộ</span>}</td>
          <td>{canEdit && <button className="btn sm" onClick={() => setEditWs(w)}>Sửa</button>}</td></tr>)}</tbody></table>
      : <div className="cards" style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))' }}>
        {routings.map((r) => <div className="panel" key={r.id}>
          <div className="toolbar"><b>{r.name}</b><span className="spacer" />{canEdit && <button className="btn sm" onClick={() => setEditRt(r)}>Sửa</button>}</div>
          <div className="muted small">{r.code} · {r.routing_ops.length} công đoạn · {fmtNum(r.routing_ops.reduce((s: number, o: Any) => s + Number(o.hours), 0))} giờ chuẩn
            {r.erp_name && <> · <ErpLink doctype="Routing" name={r.erp_name}>ERPNext ↗</ErpLink></>}</div>
          <ol className="small" style={{ margin: '8px 0 0', paddingLeft: 20 }}>{r.routing_ops.map((o: Any) => <li key={o.id}>{o.name} <span className="muted">· {wsName(o.workstation_id)} · {fmtNum(o.hours)} h</span></li>)}</ol>
          {r.note && <p className="muted small">{r.note}</p>}
        </div>)}
      </div>}

      {editWs && <Modal title={editWs.id ? `Sửa trạm ${editWs.code}` : 'Thêm trạm'} onClose={() => setEditWs(null)}
        footer={<><button className="btn" onClick={() => setEditWs(null)}>Huỷ</button><button className="btn primary" onClick={saveWs}>Lưu</button></>}>
        <div className="form-row">
          <Field label="Mã" required><input value={editWs.code} onChange={(e) => setEditWs({ ...editWs, code: e.target.value })} /></Field>
          <Field label="Tên trạm" required><input value={editWs.name} onChange={(e) => setEditWs({ ...editWs, name: e.target.value })} /></Field>
          <Field label="Nhịp xưởng"><input value={editWs.bay ?? ''} onChange={(e) => setEditWs({ ...editWs, bay: e.target.value })} /></Field>
          <Field label="Số vị trí làm song song"><input className="num" type="number" min={1} value={editWs.capacity} onChange={(e) => setEditWs({ ...editWs, capacity: Number(e.target.value) })} /></Field>
          <Field label="Đơn giá giờ (máy + nhân công)"><input className="num" type="number" min={0} value={editWs.hour_rate} onChange={(e) => setEditWs({ ...editWs, hour_rate: Number(e.target.value) })} /></Field>
          <Field label="Ghi chú"><input value={editWs.note ?? ''} onChange={(e) => setEditWs({ ...editWs, note: e.target.value })} /></Field>
        </div>
      </Modal>}

      {editRt && <Modal wide title={editRt.id ? `Sửa ${editRt.name}` : 'Quy trình mới'} onClose={() => setEditRt(null)}
        footer={<><button className="btn" onClick={() => setEditRt(null)}>Huỷ</button><button className="btn primary" onClick={saveRt}>Lưu & đồng bộ ERPNext</button></>}>
        <div className="form-row">
          <Field label="Tên quy trình" required><input value={editRt.name} onChange={(e) => setEditRt({ ...editRt, name: e.target.value })} /></Field>
          <Field label="Loại thành phẩm"><select value={editRt.product_type_id ?? ''} onChange={(e) => setEditRt({ ...editRt, product_type_id: e.target.value || null })}>
            <option value="">—</option>{types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></Field>
          <Field label="Ghi chú"><input value={editRt.note ?? ''} onChange={(e) => setEditRt({ ...editRt, note: e.target.value })} /></Field>
        </div>
        <table><thead><tr><th>#</th><th>Công đoạn</th><th>Trạm</th><th className="right">Giờ chuẩn / SP</th><th /></tr></thead>
          <tbody>{editRt.routing_ops.map((o: Any, i: number) => {
            const upd = (p: Any) => setEditRt({ ...editRt, routing_ops: editRt.routing_ops.map((x: Any, k: number) => (k === i ? { ...x, ...p } : x)) })
            const move = (d: number) => { const a = [...editRt.routing_ops]; const j = i + d; if (j < 0 || j >= a.length) return; [a[i], a[j]] = [a[j], a[i]]; setEditRt({ ...editRt, routing_ops: a }) }
            return <tr key={i}><td>{i + 1}</td><td><input value={o.name} onChange={(e) => upd({ name: e.target.value })} /></td>
              <td><select value={o.workstation_id ?? ''} onChange={(e) => upd({ workstation_id: e.target.value })}>{ws.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select></td>
              <td className="right"><input className="num" type="number" min={0.1} step={0.5} value={o.hours} onChange={(e) => upd({ hours: Number(e.target.value) })} /></td>
              <td style={{ whiteSpace: 'nowrap' }}><button className="icon-btn" onClick={() => move(-1)}>↑</button><button className="icon-btn" onClick={() => move(1)}>↓</button>
                <button className="icon-btn" onClick={() => setEditRt({ ...editRt, routing_ops: editRt.routing_ops.filter((_: Any, k: number) => k !== i) })}>🗑</button></td></tr>
          })}</tbody></table>
        <button className="btn sm" onClick={() => setEditRt({ ...editRt, routing_ops: [...editRt.routing_ops, { name: '', workstation_id: ws[0]?.id, hours: 1 }] })}>+ Công đoạn</button>
        <p className="muted small">Đổi quy trình chỉ áp dụng cho BOM duyệt sau đó. BOM đã duyệt giữ nguyên công đoạn cũ.</p>
      </Modal>}
    </div>
  )
}
