import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { supabase, translateError, clean } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { fmtDate, fmtDateTime, fmtNum, todayVN } from '../lib/format'
import { Badge, Empty, ErrorBox, Field, Modal, PageHeader, Tabs } from '../components/ui'
import { Icon } from '../config/icons'
import { ErpStatus } from '../components/ErpStatus'

type Any = any // eslint-disable-line @typescript-eslint/no-explicit-any
interface DocLine { id?: string; material_id: string; qty: number; lot_no: string; heat_no: string; serial_no: string; from_bin_id?: string | null; to_bin_id?: string | null; note?: string | null; po_line_id?: string | null; _label?: string; _unit?: string; _remaining?: number }

/* ======================= PHIẾU KHO ======================= */
export function StockDocForm() {
  const { id } = useParams()
  const [sp] = useSearchParams()
  const nav = useNavigate()
  const { can } = useAuth()
  const [doc, setDoc] = useState<Any>({ doc_type: sp.get('type') ?? 'receipt', doc_date: todayVN(), status: 'draft', reason: '', giver_name: '', receiver_name: '' })
  const [lines, setLines] = useState<DocLine[]>([])
  const [whs, setWhs] = useState<Any[]>([])
  const [partners, setPartners] = useState<Any[]>([])
  const [projects, setProjects] = useState<Any[]>([])
  const [pos, setPos] = useState<Any[]>([]) // PO đã gửi NCC, chờ nhận hàng (không có giá)
  const [q, setQ] = useState('')
  const [hits, setHits] = useState<Any[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [ready, setReady] = useState(false)
  const documentId = useRef(id ?? crypto.randomUUID())
  const saving = useRef(false)
  const module = doc.doc_type === 'receipt' ? 'warehouse.in' : doc.doc_type === 'issue' ? 'warehouse.out' : 'warehouse.transfer'
  const editable = ready && !busy && doc.status === 'draft' && can('warehouse', id ? 'edit' : 'create') && can(module, id ? 'edit' : 'create')

  useEffect(() => {
    let live = true
    documentId.current = id || crypto.randomUUID(); setReady(false); setError(null)
    void (async () => {
      const [w, p, pr] = await Promise.all([supabase.from('warehouses').select('id,code,name'), supabase.from('partners_v').select('id,name,kind').order('name'), supabase.from('projects').select('id,code,name').not('status', 'in', '(done,cancelled)')])
      const failure = w.error || p.error || pr.error
      if (failure) throw failure
      if (!live) return
      setWhs(w.data || []); setPartners(p.data || []); setProjects(pr.data || [])
      const po = await supabase.rpc('po_receivable', {})
      if (!po.error && live) setPos(po.data || [])
      if (id) {
        const [head, detail] = await Promise.all([supabase.from('stock_docs').select('*').eq('id', id).single(), supabase.from('stock_doc_lines').select('*, material:materials(code,name,unit:units(code))').eq('doc_id', id)])
        if (head.error || detail.error) throw head.error || detail.error
        if (!live) return
        setDoc(head.data); setLines((detail.data || []).map((l: Any) => ({ ...l, lot_no: l.lot_no || '', heat_no: l.heat_no || '', serial_no: l.serial_no || '', _label: `${l.material?.code || ''} · ${l.material?.name || ''}`, _unit: l.material?.unit?.code })))
      }
      setReady(true)
    })().catch(e => { if (live) setError(translateError(e.message)) })
    return () => { live = false }
  }, [id])

  useEffect(() => {
    if (!q) { setHits([]); return }
    const t = setTimeout(async () => {
      const like = `%${clean(q)}%`
      const { data } = await supabase.from('materials').select('id,code,name,unit:units(code)').or(`code.ilike.${like},name.ilike.${like}`).limit(15)
      setHits(data ?? [])
    }, 200)
    return () => clearTimeout(t)
  }, [q])

  const set = (k: string, v: unknown) => setDoc((d: Any) => ({ ...d, [k]: v }))
  const po = pos.find((p) => p.id === doc.po_id)
  /** Chọn PO: bên giao = NCC của PO, kho nhận = kho của PO, nạp các dòng còn thiếu (giá lấy từ PO bên ERPNext, thủ kho không cần nhập giá) */
  function pickPo(poId: string) {
    const p = pos.find((x) => x.id === poId)
    setDoc((d: Any) => ({ ...d, po_id: poId || null, ...(p ? { partner_id: p.supplier_id, to_warehouse_id: d.to_warehouse_id || p.warehouse_id, reason: d.reason || `Nhập hàng theo ${p.code}` } : {}) }))
    if (p) setLines(p.lines.filter((l: Any) => l.remaining > 0).map((l: Any) => ({ material_id: l.material_id, qty: l.remaining, lot_no: '', heat_no: '', serial_no: '',
      po_line_id: l.po_line_id, _label: `${l.code} · ${l.name}`, _unit: l.unit, _remaining: l.remaining })))
    else setLines((s) => s.map((l) => ({ ...l, po_line_id: null, _remaining: undefined })))
  }
  const title = { receipt: 'Phiếu nhập kho', issue: 'Phiếu xuất kho', transfer: 'Phiếu điều chuyển' }[doc.doc_type as string]

  async function save(): Promise<string | null> {
    if (saving.current || !editable) return null
    setError(null)
    if (doc.doc_type !== 'receipt' && !doc.from_warehouse_id) { setError('Chọn kho xuất.'); return null }
    if (doc.doc_type !== 'issue' && !doc.to_warehouse_id) { setError('Chọn kho nhận.'); return null }
    if (!lines.length) { setError('Phiếu chưa có dòng vật tư.'); return null }
    const head = {
      doc_type: doc.doc_type, doc_date: doc.doc_date, from_warehouse_id: doc.from_warehouse_id || null, to_warehouse_id: doc.to_warehouse_id || null,
      partner_id: doc.partner_id || null, project_id: doc.project_id || null, reason: doc.reason || null,
      po_id: doc.doc_type === 'receipt' ? doc.po_id || null : null,
      giver_name: doc.giver_name || null, receiver_name: doc.receiver_name || null, note: doc.note || null,
    }
    saving.current = true; setBusy(true)
    try {
      const stableLines = lines.map(l => ({ ...l, id: l.id || crypto.randomUUID() }))
      const { data, error } = await supabase.rpc('save_stock_draft', { p_id: documentId.current, p_head: head, p_expected_updated_at: doc.updated_at || null,
        p_lines: stableLines.map(l => ({ id: l.id, material_id: l.material_id, qty: l.qty, lot_no: l.lot_no || null, heat_no: l.heat_no || null, serial_no: l.serial_no || null, from_bin_id: l.from_bin_id || null, to_bin_id: l.to_bin_id || null, note: l.note || null, po_line_id: l.po_line_id || null })) })
      if (error) throw error
      setLines(stableLines); setDoc(data); return data.id
    } catch (e) { setError(translateError((e as Error).message)); return null }
    finally { saving.current = false; setBusy(false) }
  }

  async function post() {
    const docId = await save(); if (!docId) return
    saving.current = true; setBusy(true)
    try {
      const { error } = await supabase.rpc('post_stock_doc', { p_doc: docId })
      if (error) throw error
      nav(doc.doc_type === 'receipt' ? '/warehouse/receipts' : '/warehouse/issue')
    } catch (e) { setError(translateError((e as Error).message)) }
    finally { saving.current = false; setBusy(false) }
  }

  const showFrom = doc.doc_type !== 'receipt'
  const showTo = doc.doc_type !== 'issue'
  return (
    <div className="page form-page">
      <PageHeader crumb={['Kho', title, doc.doc_no ?? 'Tạo mới']} title={`${title} ${doc.doc_no ?? ''}`} actions={doc.id && <Badge value={doc.status} />} />
      <ErrorBox error={error} />
      <ErpStatus status={doc.status} doctype={doc.erp_doctype} name={doc.erp_name} error={doc.erp_error} />
      <section className="panel pad">
        <div className="form-row">
          {!doc.id && <Field label="Loại phiếu"><select value={doc.doc_type} onChange={(e) => set('doc_type', e.target.value)}>
            <option value="receipt">Nhập kho</option><option value="issue">Xuất kho</option><option value="transfer">Điều chuyển</option></select></Field>}
          <Field label="Ngày"><input type="date" disabled={!editable} value={doc.doc_date ?? ''} onChange={(e) => set('doc_date', e.target.value)} /></Field>
          {showFrom && <Field label="Kho xuất" required><select disabled={!editable} value={doc.from_warehouse_id ?? ''} onChange={(e) => set('from_warehouse_id', e.target.value)}>
            <option value="">— Chọn —</option>{whs.map((w) => <option key={w.id} value={w.id}>{w.code} · {w.name}</option>)}</select></Field>}
          {showTo && <Field label="Kho nhận" required><select disabled={!editable} value={doc.to_warehouse_id ?? ''} onChange={(e) => set('to_warehouse_id', e.target.value)}>
            <option value="">— Chọn —</option>{whs.map((w) => <option key={w.id} value={w.id}>{w.code} · {w.name}</option>)}</select></Field>}
          {doc.doc_type === 'receipt' && (pos.length > 0 || doc.po_id) && <Field label="Nhập theo PO"><select disabled={!editable} value={doc.po_id ?? ''} onChange={(e) => pickPo(e.target.value)}>
            <option value="">— Không theo PO —</option>{pos.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.supplier_name}{p.expected_date ? ` · hẹn ${fmtDate(p.expected_date)}` : ''}</option>)}
            {doc.po_id && !po && <option value={doc.po_id}>PO đã chọn</option>}</select></Field>}
          {doc.doc_type !== 'transfer' && <Field label={doc.doc_type === 'receipt' ? 'Bên giao (NCC)' : 'Bên nhận (khách hàng)'}>
            <select disabled={!editable || !!doc.po_id} value={doc.partner_id ?? ''} onChange={(e) => set('partner_id', e.target.value)}>
              <option value="">— Không —</option>{partners.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>}
          <Field label="Dự án"><select disabled={!editable} value={doc.project_id ?? ''} onChange={(e) => set('project_id', e.target.value)}>
            <option value="">— Không —</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}</select></Field>
        </div>
        <div className="form-row">
          <Field label="Lý do"><input disabled={!editable} value={doc.reason ?? ''} onChange={(e) => set('reason', e.target.value)} /></Field>
          <Field label="Người giao"><input disabled={!editable} value={doc.giver_name ?? ''} onChange={(e) => set('giver_name', e.target.value)} /></Field>
          <Field label="Người nhận"><input disabled={!editable} value={doc.receiver_name ?? ''} onChange={(e) => set('receiver_name', e.target.value)} /></Field>
        </div>
      </section>
      <section className="panel pad">
        <h3>Vật tư ({lines.length} dòng · tổng SL {fmtNum(lines.reduce((s, l) => s + Number(l.qty), 0))})</h3>
        {editable && <div className="combo"><input placeholder="🔍 Gõ mã/tên vật tư…" value={q} onChange={(e) => setQ(e.target.value)} />
          {hits.length > 0 && <div className="combo-list">{hits.map((m) => <button key={m.id} onClick={() => {
            setLines((s) => [...s, { material_id: m.id, qty: 1, lot_no: '', heat_no: '', serial_no: '', _label: `${m.code} · ${m.name}`, _unit: m.unit?.code }]); setQ('')
          }}>{m.code} · {m.name}</button>)}</div>}</div>}
        {lines.length > 0 && <table className="mt"><thead><tr><th>#</th><th>Vật tư</th><th>ĐVT</th><th className="right">SL</th>{doc.po_id && <th className="right">PO còn</th>}<th>Số lô</th><th>Heat</th><th>Serial</th>{editable && <th />}</tr></thead>
          <tbody>{lines.map((l, i) => {
            const upd = (p: Partial<DocLine>) => setLines((s) => s.map((x, j) => (j === i ? { ...x, ...p } : x)))
            return <tr key={i}><td>{i + 1}</td><td>{l._label}</td><td>{l._unit}</td>
              <td className="right"><input className="num" type="number" min={0} disabled={!editable} value={l.qty} onChange={(e) => upd({ qty: Number(e.target.value) })} /></td>
              {doc.po_id && <td className="right muted">{l.po_line_id ? fmtNum(l._remaining ?? po?.lines.find((x: Any) => x.po_line_id === l.po_line_id)?.remaining) : 'ngoài PO'}</td>}
              <td><input disabled={!editable} value={l.lot_no} onChange={(e) => upd({ lot_no: e.target.value })} /></td>
              <td><input disabled={!editable} value={l.heat_no} onChange={(e) => upd({ heat_no: e.target.value })} /></td>
              <td><input disabled={!editable} value={l.serial_no} onChange={(e) => upd({ serial_no: e.target.value })} /></td>
              {editable && <td><button className="icon-btn" onClick={() => setLines((s) => s.filter((_, j) => j !== i))}>🗑</button></td>}</tr>
          })}</tbody></table>}
      </section>
      <div className="sticky-foot">
        {doc.posted_at && <span className="muted small">Ghi sổ lúc {fmtDateTime(doc.posted_at)}</span>}
        <span className="spacer" />
        <button className="btn" onClick={() => nav(-1)}>Quay lại</button>
        {editable && <button className="btn" disabled={busy} onClick={async () => { if (await save()) nav(doc.doc_type === 'receipt' ? '/warehouse/receipts' : '/warehouse/issue') }}>Lưu nháp</button>}
        {editable && (can('warehouse', 'edit') || can('warehouse', 'approve')) && <button className="btn primary" disabled={busy} onClick={post}>Ghi sổ</button>}
      </div>
    </div>
  )
}

/* ======================= KIỂM KÊ CHI TIẾT ======================= */
export function StocktakeDetail() {
  const { id } = useParams()
  const nav = useNavigate()
  const { can } = useAuth()
  const [st, setSt] = useState<Any>(null)
  const [lines, setLines] = useState<Any[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    setError(null)
    const [head, detail] = await Promise.all([supabase.from('stocktakes').select('*, warehouse:warehouses(name)').eq('id', id!).single(), supabase.from('stocktake_lines').select('*, material:materials(code,name,unit:units(code))').eq('stocktake_id', id!).order('id')])
    if (head.error || detail.error) { setError(translateError((head.error || detail.error)!.message)); return }
    setSt(head.data); setLines(detail.data || [])
  }, [id])
  useEffect(() => { load() }, [load])

  /** Nạp toàn bộ vật tư đang có tồn ở kho vào phiếu (tồn sổ sách tại thời điểm nạp) */
  async function loadBook() {
    if (busy) return
    setBusy(true); setError(null)
    try {
    const { data, error: fetchError } = await supabase.from('v_stock_balances').select('material_id,on_hand').eq('warehouse_id', st.warehouse_id).neq('on_hand', 0)
    if (fetchError) throw fetchError
    const existing = new Set(lines.map((l) => l.material_id))
    const rows = (data ?? []).filter((b: Any) => !existing.has(b.material_id)).map((b: Any) => ({ stocktake_id: id, material_id: b.material_id, system_qty: b.on_hand }))
    if (!rows.length) { setError('Không có vật tư tồn mới để nạp.'); return }
    const { error } = await supabase.from('stocktake_lines').insert(rows)
    if (error) throw error
    const updated = await supabase.from('stocktakes').update({ status: 'counting' }).eq('id', id!)
    if (updated.error) throw updated.error
    await load()
    } catch (e) { setError(translateError((e as Error).message)) }
    finally { setBusy(false) }
  }
  async function setCount(l: Any, v: string) {
    if (busy || !can('stocktake', 'edit')) return
    if (v !== '' && (!Number.isFinite(Number(v)) || Number(v) < 0)) { setError('Số lượng kiểm đếm phải từ 0 trở lên.'); return }
    setBusy(true); setError(null)
    try {
      const { data, error } = await supabase.from('stocktake_lines').update({ counted_qty: v === '' ? null : Number(v) }).eq('id', l.id).select('id,counted_qty').single()
      if (error) throw error
      setLines((s) => s.map((x) => (x.id === l.id ? { ...x, counted_qty: data.counted_qty } : x)))
    } catch (e) { setError(translateError((e as Error).message)) }
    finally { setBusy(false) }
  }
  async function close() {
    if (busy) return
    if (!window.confirm('Chốt kiểm kê? Chênh lệch sẽ được gửi sang ERPNext ghi sổ và không sửa được nữa.')) return
    setBusy(true); setError(null)
    try {
      const { error } = await supabase.rpc('close_stocktake', { p_id: id })
      if (error) throw error
      await load()
    } catch (e) { setError(translateError((e as Error).message)) }
    finally { setBusy(false) }
  }

  if (!st) return error ? <div className="page"><ErrorBox error={error} /><button className="btn" onClick={load}>Thử lại</button></div> : <div className="loading">Đang tải…</div>
  const open = !['closed', 'cancelled', 'posting'].includes(st.status)
  return (
    <div className="page">
      <PageHeader crumb={['Kho', 'Kiểm kê', st.doc_no]} title={`Kiểm kê ${st.doc_no} · ${st.warehouse?.name}`} actions={<Badge value={st.status} />} />
      <ErrorBox error={error} />
      <ErpStatus status={st.status} doctype={st.erp_doctype} name={st.erp_name} error={st.erp_error} />
      <div className="panel">
        <div className="toolbar">
          <span className="muted small">Ngày {fmtDate(st.doc_date)} · Người kiểm: {st.counter_name ?? '—'}</span><span className="spacer" />
          {open && can('stocktake', 'edit') && <button className="btn" disabled={busy} onClick={loadBook}>Nạp tồn sổ sách</button>}
          {open && can('stocktake', 'approve') && <button className="btn primary" disabled={busy} onClick={close}>Chốt kiểm kê</button>}
        </div>
        <table><thead><tr><th>Mã</th><th>Tên vật tư</th><th>ĐVT</th><th className="right">Tồn sổ</th><th className="right">Thực tế</th><th className="right">Chênh lệch</th></tr></thead>
          <tbody>{lines.map((l) => {
            const diff = l.counted_qty == null ? null : Number(l.counted_qty) - Number(l.system_qty)
            return <tr key={l.id}><td className="code">{l.material.code}</td><td>{l.material.name}</td><td>{l.material.unit?.code}</td>
              <td className="right">{fmtNum(l.system_qty)}</td>
              <td className="right">{open && can('stocktake', 'edit') ? <input className="num" type="number" min={0} disabled={busy} defaultValue={l.counted_qty ?? ''} onBlur={(e) => setCount(l, e.target.value)} /> : fmtNum(l.counted_qty)}</td>
              <td className={diff ? (diff < 0 ? 'right danger-text' : 'right ok-text') : 'right'}>{diff == null ? '—' : (diff > 0 ? '+' : '') + fmtNum(diff)}</td></tr>
          })}</tbody></table>
        {lines.length === 0 && <Empty text='Chưa có dòng. Bấm "Nạp tồn sổ sách" để bắt đầu đếm.' />}
      </div>
      <button className="btn mt" onClick={() => nav('/warehouse/counts')}>← Danh sách kiểm kê</button>
    </div>
  )
}

/* ======================= TRUY XUẤT NGUỒN GỐC ======================= */
export function TracePage() {
  const [sp] = useSearchParams()
  const [mode, setMode] = useState<'material' | 'lot' | 'heat'>('material')
  const [q, setQ] = useState(sp.get('q') ?? '')
  const [mats, setMats] = useState<Any[]>([])
  const [mat, setMat] = useState<Any | null>(null)
  const [kind, setKind] = useState('')
  const [rows, setRows] = useState<Any[]>([])
  const [error, setError] = useState<string | null>(null), [loading, setLoading] = useState(false)
  const [dateDialog, setDateDialog] = useState(false), [dates, setDates] = useState({ from: '', to: '' }), [draftDates, setDraftDates] = useState(dates)
  const [picking, setPicking] = useState(false)
  const materialId = sp.get('material')

  useEffect(() => {
    if (!materialId) return
    let live = true
    void supabase.from('materials').select('id,code,name').eq('id', materialId).single().then(({ data, error }) => {
      if (!live) return
      if (error) setError(translateError(error.message)); else { setMode('material'); setMat(data) }
    })
    return () => { live = false }
  }, [materialId])

  useEffect(() => {
    if (mode !== 'material' || mat || !picking) { setMats([]); return }
    let live = true
    const t = setTimeout(async () => {
      const like = `%${clean(q)}%`
      const { data, error } = await supabase.from('materials').select('id,code,name').or(`code.ilike.${like},name.ilike.${like}`).limit(30)
      if (!live) return
      if (error) setError(translateError(error.message)); else setMats(data ?? [])
    }, 200)
    return () => { live = false; clearTimeout(t) }
  }, [q, mode, mat, picking])

  useEffect(() => {
    let live = true
    setRows([]); setError(null)
    if (mode === 'material' ? !mat : !q.trim()) { setLoading(false); return }
    setLoading(true)
    void (async () => {
      const records: Any[] = []
      for (let offset = 0; ; offset += 1000) {
        let query = supabase.from('v_trace').select('*').order('at', { ascending: false }).order('id', { ascending: false })
        if (mode === 'material') query = query.eq('material_id', mat.id)
        else query = mode === 'lot' ? query.or(`lot_no.eq."${q.replace(/["\\]/g, '')}",serial_no.eq."${q.replace(/["\\]/g, '')}"`) : query.eq('heat_no', q)
        if (kind) query = query.eq('source', kind)
        if (dates.from) query = query.gte('at', `${dates.from}T00:00:00+07:00`)
        if (dates.to) query = query.lt('at', new Date(Date.parse(`${dates.to}T00:00:00+07:00`) + 86400000).toISOString())
        const { data, error } = await query.range(offset, offset + 999)
        if (!live) return
        if (error) throw error
        records.push(...(data || [])); if (!data || data.length < 1000) break
      }
      setRows(records)
    })().catch(e => { if (live) setError(translateError(e.message)) }).finally(() => { if (live) setLoading(false) })
    return () => { live = false }
  }, [mode, mat, q, kind, dates])

  const label: Record<string, string> = { receipt: 'Nhập kho', issue: 'Xuất kho', transfer: 'Điều chuyển', stocktake: 'Điều chỉnh kiểm kê' }
  return (
    <div className="page trace-page">
      <PageHeader crumb={['Kho', 'Truy xuất nguồn gốc']} />
      <div className="trace-box">
        <div className="seg center">
          <button className={mode === 'material' ? 'on' : ''} onClick={() => { setMode('material'); setMat(null) }}>Theo vật tư</button>
          <button className={mode === 'lot' ? 'on' : ''} onClick={() => setMode('lot')}>Lô / serial</button>
          <button className={mode === 'heat' ? 'on' : ''} onClick={() => setMode('heat')}>Mã truy vết / heat</button>
        </div>
        <div className="combo">
          <Icon name="search_baseline" size={20} /><input aria-label="Vật tư hoặc mã truy vết" onFocus={() => setPicking(true)} onBlur={() => setTimeout(() => setPicking(false), 150)} placeholder={mode === 'material' ? 'Bấm để chọn vật tư, hoặc gõ mã/tên để tìm…' : mode === 'lot' ? 'Nhập số lô hoặc serial…' : 'Nhập số heat / mã truy vết…'}
            value={mat && mode === 'material' ? `${mat.code} · ${mat.name}` : q} onChange={(e) => { setMat(null); setQ(e.target.value); setPicking(true) }} />
          {mats.length > 0 && <div className="combo-list">{mats.map((m) => <button key={m.id} onMouseDown={e => e.preventDefault()} onClick={() => { setMat(m); setPicking(false) }}>{m.code} · {m.name}</button>)}</div>}
        </div>
        <div className="row gap-s"><button className="btn sm" onClick={() => { setDraftDates(dates); setDateDialog(true) }}><Icon name="calendar_today_baseline" size={16} />{dates.from || dates.to ? `${fmtDate(dates.from)} – ${fmtDate(dates.to)}` : 'Mọi thời gian'}</button>{(dates.from || dates.to) && <button className="icon-btn" title="Bỏ khoảng ngày" onClick={() => setDates({ from: '', to: '' })}><Icon name="close_baseline" size={18} /></button>}<select value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="">Mọi loại giao dịch</option>{Object.entries(label).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
      </div>
      <ErrorBox error={error} />
      {loading ? <div className="loading">Đang tải…</div> : error ? null : rows.length === 0 ? <div className="trace-empty"><span><Icon name="manage_search_baseline" size={24} /></span><p>{mat || q.trim() ? 'Không có giao dịch phù hợp' : 'Chọn vật tư hoặc nhập số lô/serial để xem dòng thời gian'}</p></div> : (
        <div className="timeline panel pad">
          {rows.map((r, i) => (
            <div key={i} className="tl-item">
              <span className={Number(r.qty) > 0 ? 'tl-dot in' : 'tl-dot out'} />
              <div><b>{label[r.source] ?? r.source}</b> {r.doc_no && <span className="code">{r.doc_no}</span>} · <span className={Number(r.qty) > 0 ? 'ok-text' : 'danger-text'}>{Number(r.qty) > 0 ? '+' : ''}{fmtNum(r.qty)}</span> · {r.warehouse}
                <div className="muted small">{fmtDateTime(r.at)} · {r.material_code} {r.material_name}{r.lot_no && ` · Lô ${r.lot_no}`}{r.heat_no && ` · Heat ${r.heat_no}`}{r.serial_no && ` · SN ${r.serial_no}`}{r.reason && ` · ${r.reason}`}</div></div>
            </div>
          ))}
        </div>
      )}
      {dateDialog && <Modal title="Chọn phạm vi" onClose={() => setDateDialog(false)} footer={<><button className="btn" onClick={() => setDateDialog(false)}>Đóng</button><button className="btn primary" disabled={!draftDates.from || !draftDates.to || draftDates.from > draftDates.to} onClick={() => { setDates(draftDates); setDateDialog(false) }}>Lưu</button></>}><div className="form-row"><Field label="Ngày bắt đầu"><input type="date" max={draftDates.to || undefined} value={draftDates.from} onChange={e => setDraftDates(d => ({ ...d, from: e.target.value }))} /></Field><Field label="Ngày kết thúc"><input type="date" min={draftDates.from || undefined} value={draftDates.to} onChange={e => setDraftDates(d => ({ ...d, to: e.target.value }))} /></Field></div></Modal>}
    </div>
  )
}

/* ======================= CÀI ĐẶT KHO ======================= */
export function WarehouseSettings() {
  const { can } = useAuth()
  const [tab, setTab] = useState<'org' | 'bins'>('org')
  const [factories, setFactories] = useState<Any[]>([])
  const [bins, setBins] = useState<Any[]>([])
  const [whId, setWhId] = useState('')
  const [newBin, setNewBin] = useState('')
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    const { data } = await supabase.from('factories').select('*, departments(*, warehouses(*, bin_locations(id)))').order('name')
    setFactories(data ?? [])
    if (whId) { const { data: b } = await supabase.from('bin_locations').select('*').eq('warehouse_id', whId).order('code'); setBins(b ?? []) }
  }, [whId])
  useEffect(() => { load() }, [load])

  const allWh = factories.flatMap((f) => f.departments.flatMap((d: Any) => d.warehouses))
  const counts = { f: factories.length, d: factories.reduce((s, f) => s + f.departments.length, 0), w: allWh.length }
  async function add(table: string, row: Any) {
    const { error } = await supabase.from(table).insert(row); if (error) setError(translateError(error.message)); else load()
  }
  const ask = (q: string) => window.prompt(q)?.trim()

  return (
    <div className="page">
      <PageHeader crumb={['Kho', 'Cài đặt kho']} />
      <Tabs items={[{ label: 'Nhà máy · bộ phận · kho', active: tab === 'org', onClick: () => setTab('org') }, { label: 'Vị trí trong kho', active: tab === 'bins', onClick: () => setTab('bins') }]} />
      <ErrorBox error={error} />
      {tab === 'org' ? (
        <div className="panel pad">
          <div className="row between"><span className="muted small">{counts.f} nhà máy · {counts.d} bộ phận · {counts.w} kho</span>
            {can('warehouse_settings', 'create') && <button className="btn sm" onClick={() => { const n = ask('Tên nhà máy'); const c = n && ask('Mã nhà máy'); if (n && c) add('factories', { name: n, code: c }) }}>+ Nhà máy</button>}</div>
          {factories.map((f) => (
            <div key={f.id} className="tree">
              <div className="tree-row">🏭 <b>{f.name}</b> <span className="muted small">{f.code} · {f.address}</span><span className="spacer" />
                {can('warehouse_settings', 'create') && <button className="btn sm" onClick={() => { const n = ask('Tên bộ phận'); const c = n && ask('Mã bộ phận'); if (n && c) add('departments', { factory_id: f.id, name: n, code: c }) }}>+ Bộ phận</button>}</div>
              {f.departments.map((d: Any) => (
                <div key={d.id} className="tree-sub">
                  <div className="tree-row">👥 {d.name} <span className="muted small">{d.code}</span><span className="spacer" />
                    {can('warehouse_settings', 'create') && <button className="btn sm" onClick={() => { const n = ask('Tên kho'); const c = n && ask('Mã kho'); if (n && c) add('warehouses', { department_id: d.id, name: n, code: c, address: f.address }) }}>+ Kho</button>}</div>
                  {d.warehouses.map((w: Any) => (
                    <div key={w.id} className="tree-row tree-sub">🏬 {w.name} <span className="muted small">{w.code} · {w.address} · {w.bin_locations.length} vị trí</span><span className="spacer" />
                      <button className="link-btn" onClick={() => { setWhId(w.id); setTab('bins') }}>📍 Vị trí</button></div>
                  ))}
                </div>
              ))}
            </div>
          ))}
          {factories.length === 0 && <Empty text="Chưa cấu hình nhà máy" />}
        </div>
      ) : (
        <div className="panel">
          <div className="toolbar">
            <select value={whId} onChange={(e) => setWhId(e.target.value)}><option value="">— Chọn kho —</option>{allWh.map((w: Any) => <option key={w.id} value={w.id}>{w.code} · {w.name}</option>)}</select>
            {whId && can('warehouse_settings', 'create') && <><input placeholder="Mã vị trí (vd A-01-02)" value={newBin} onChange={(e) => setNewBin(e.target.value)} />
              <button className="btn primary" onClick={() => { if (newBin) { add('bin_locations', { warehouse_id: whId, code: newBin }); setNewBin('') } }}>+ Thêm vị trí</button></>}
          </div>
          <table><thead><tr><th>Mã vị trí</th><th>Tên</th></tr></thead><tbody>{bins.map((b) => <tr key={b.id}><td className="code">{b.code}</td><td>{b.name ?? '—'}</td></tr>)}</tbody></table>
          {whId && bins.length === 0 && <Empty text="Kho chưa có vị trí" />}
        </div>
      )}
    </div>
  )
}
