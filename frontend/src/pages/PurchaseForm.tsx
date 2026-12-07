import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { supabase, translateError } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { fmtDate, fmtMoney, fmtNum, todayVN } from '../lib/format'
import { blankPurchaseLine, parseQuotePaste, purchaseTotals, type PurchaseLine } from '../lib/purchase'
import { Badge, ErrorBox, Field, Modal } from '../components/ui'
import { Icon } from '../config/icons'
import type { Row } from '../components/ListPage'
import './purchase.css'

type Attachment = { name: string; path: string; size: number }

export function PurchaseForm({ kind, document, onClose, initialPrIds = [] }: { kind: 'quote' | 'po'; document: string; onClose?: () => void; initialPrIds?: string[] }) {
  const quote = kind === 'quote'
  const { can, profile } = useAuth()
  const [, setParams] = useSearchParams()
  const docId = useRef(document === 'new' ? crypto.randomUUID() : document)
  const [head, setHead] = useState<Row>({ supplier_id: '', warehouse_id: '', quote_date: todayVN(), order_date: todayVN(), status: 'draft', attachments: [], pr_ids: initialPrIds })
  const [lines, setLines] = useState<PurchaseLine[]>([])
  const [suppliers, setSuppliers] = useState<Row[]>([]), [warehouses, setWarehouses] = useState<Row[]>([]), [materials, setMaterials] = useState<Row[]>([])
  const [prs, setPrs] = useState<Row[]>([]), [prSearch, setPrSearch] = useState('')
  const [loading, setLoading] = useState(true), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [materialQuery, setMaterialQuery] = useState(''), [materialOpen, setMaterialOpen] = useState(false)
  const [supplierQuery, setSupplierQuery] = useState(''), [supplierOpen, setSupplierOpen] = useState(false)
  const [dialog, setDialog] = useState<'paste' | 'pr' | null>(null), [paste, setPaste] = useState(''), [dialogError, setDialogError] = useState<string | null>(null)
  const uploads = useRef<HTMLInputElement>(null)
  const saving = useRef(false)
  const prices = can('prices')
  const editable = !loading && !loadFailed && prices && (head.id ? can('purchasing', 'edit') : can('purchasing', 'create')) && (quote ? head.status !== 'cancelled' : ['draft', 'rejected'].includes(head.status))
  const totals = purchaseTotals(lines)
  const prIds = (head.pr_ids ?? (head.pr_id ? [head.pr_id] : [])) as string[]
  const back = () => onClose ? onClose() : setParams({ tab: quote ? 'quotes' : 'po' })
  const change = (key: string, value: unknown) => setHead(h => ({ ...h, [key]: value }))
  const updateLine = (id: string, patch: Partial<PurchaseLine>) => setLines(ls => ls.map(l => l.id === id ? { ...l, ...patch } : l))

  useEffect(() => {
    let live = true
    void (async () => {
      try {
        const results = await Promise.all([
          supabase.from('partners_v').select('id,code,name,kind').in('kind', ['supplier', 'both']).eq('active', true).order('name'),
          supabase.from('warehouses').select('id,code,name,address').eq('active', true).order('code'),
          supabase.from('materials').select('id,code,name,unit:units(code)').eq('active', true).order('code'),
          supabase.from('purchase_requests_v').select('id,code,title,status,need_date').in('status', ['draft', 'pending', 'approved', 'ordering']).order('created_at', { ascending: false }),
        ])
        for (const r of results) if (r.error) throw r.error
        if (!live) return
        const [s, w, m, p] = results.map(r => r.data ?? []) as Row[][]
        setSuppliers(s); setWarehouses(w); setMaterials(m); setPrs(p)
        if (document !== 'new') {
          const { data, error: e } = await supabase.rpc('purchase_document_get', { p_kind: kind, p_id: docId.current })
          if (e) throw e
          if (!live) return
          setHead(data.head); setLines(data.lines.map((l: PurchaseLine) => ({ ...l, qty: l.qty ?? 0, description: l.description ?? '', note: l.note ?? '', unit: l.unit ?? l.material_unit ?? '' })))
          setSupplierQuery(s.find(x => x.id === data.head.supplier_id)?.name ?? '')
        } else if (w[0]) setHead(h => ({ ...h, warehouse_id: w[0].id, delivery_address: w[0].address ?? '' }))
      } catch (e) { if (live) { setError(translateError((e as Error).message)); setLoadFailed(true) } }
      finally { if (live) setLoading(false) }
    })()
    return () => { live = false }
  }, [kind, document])

  async function save(submit = false) {
    if (!editable || saving.current) return
    if (!head.supplier_id || (!quote && !head.warehouse_id)) { setError('Vui lòng chọn nhà cung cấp và kho nhận.'); return }
    if (!quote && !lines.length) { setError('Chưa có dòng hàng.'); return }
    if (lines.some(l => (!l.material_id && !l.description.trim()) || (quote ? l.qty < 0 : l.qty <= 0) || !Number.isFinite(l.qty))) { setError(quote ? 'Mỗi dòng cần có vật tư hoặc tên hàng, số lượng phải hợp lệ.' : 'Mỗi dòng cần tên hàng và số lượng lớn hơn 0.'); return }
    saving.current = true; setBusy(true); setError(null)
    try {
      const { error: e } = await supabase.rpc('save_purchase_document', { p_kind: kind, p_id: docId.current, p_head: head, p_lines: lines.map(l => ({ ...l, qty: quote && !l.qty ? null : l.qty })), p_expected_updated_at: head.updated_at ?? null, p_submit: submit })
      if (e) throw e
      back()
    } catch (e) { setError(translateError((e as Error).message)) }
    finally { saving.current = false; setBusy(false) }
  }

  function addMaterial(m: Row) {
    setLines(ls => [...ls, { ...blankPurchaseLine(), unit_price: quote ? null : 0, material_id: m.id, material_name: m.name, material_code: m.code, unit: m.unit?.code ?? '', description: m.name }])
    setMaterialOpen(false); setMaterialQuery('')
  }

  async function fromPr() {
    if (!prIds.length) { setDialog('pr'); return }
    setBusy(true)
    try {
      const { data, error: e } = await supabase.from('pr_lines_v').select('*').in('pr_id', prIds)
      if (e) throw e
      setLines(ls => [...ls, ...(data ?? []).filter(l => !ls.some(x => x.pr_line_id === l.id)).map(l => {
        const m = materials.find(m => m.id === l.material_id)
        return { ...blankPurchaseLine(), unit_price: null, pr_line_id: l.id, material_id: l.material_id, description: l.free_name ?? m?.name ?? '', unit: l.free_unit ?? m?.unit?.code ?? '', qty: Number(l.qty), material_name: m?.name, material_code: m?.code }
      })]); setError(null)
    } catch (e) { setError(translateError((e as Error).message)) }
    finally { setBusy(false) }
  }

  async function attach(files: FileList | null) {
    if (!files || !profile || !editable) return
    setBusy(true); setError(null)
    try {
      for (const file of Array.from(files)) {
        const path = `${profile.id}/${docId.current}/${crypto.randomUUID()}`
        const { error: e } = await supabase.storage.from('quotation-files').upload(path, file, { contentType: file.type || 'application/octet-stream' })
        if (e) throw e
        setHead(h => ({ ...h, attachments: [...h.attachments, { name: file.name, size: file.size, path }] }))
      }
    } catch (e) { setError(translateError((e as Error).message)) }
    finally { setBusy(false); if (uploads.current) uploads.current.value = '' }
  }

  async function download(file: Attachment) {
    const { data, error: e } = await supabase.storage.from('quotation-files').download(file.path)
    if (e) { setError(e.message); return }
    const url = URL.createObjectURL(data), a = window.document.createElement('a')
    a.href = url; a.download = file.name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  const textField = (key: string, label: string, placeholder = '', className = '') => <div className={className}><Field label={label}><input disabled={!editable || busy} value={head[key] ?? ''} placeholder={placeholder} onChange={e => change(key, e.target.value)} /></Field></div>
  const dateField = (key: string, label: string) => <Field label={label}><span className="purchase-date"><span>{head[key] ? fmtDate(head[key]) : ''}</span><Icon name="calendar_today_outlined" size={16} /><input aria-label={label} type="date" disabled={!editable || busy} value={head[key] ?? ''} onChange={e => change(key, e.target.value)} onClick={e => e.currentTarget.showPicker?.()} /></span></Field>
  const supplierField = <Field label="Nhà cung cấp" required><span className="combo purchase-supplier"><span className="purchase-combo-input"><input aria-label="Nhà cung cấp" disabled={!editable || busy} placeholder={quote ? 'Bấm để chọn nhà cung cấp' : 'Gõ tên để tìm, hoặc nhập tên mới'} value={supplierQuery} onFocus={() => setSupplierOpen(true)} onChange={e => { setSupplierQuery(e.target.value); change('supplier_id', ''); setSupplierOpen(true) }} /><button className="icon-btn" disabled={!editable || busy} title="Chọn nhà cung cấp" onClick={() => setSupplierOpen(v => !v)}><Icon name="expand_more_baseline" size={18} /></button></span>{supplierOpen && <span className="combo-list">{suppliers.filter(s => !supplierQuery || s.name.toLocaleLowerCase('vi').includes(supplierQuery.toLocaleLowerCase('vi'))).map(s => <button key={s.id} onClick={() => { change('supplier_id', s.id); setSupplierQuery(s.name); setSupplierOpen(false) }}>{s.code} · {s.name}</button>)}<button onClick={() => setSupplierOpen(false)}>Đóng</button></span>}</span></Field>
  const lineNumber = (l: PurchaseLine, key: 'qty' | 'unit_price' | 'tax_rate', label: string, index: number) => <span className={key === 'tax_rate' ? 'purchase-tax' : ''}><input aria-label={`${label} dòng ${index + 1}`} type="number" min="0" max={key === 'tax_rate' ? 100 : undefined} step="any" disabled={!editable || busy} value={key === 'tax_rate' || (quote && key === 'unit_price') ? l[key] ?? '' : l[key] || ''} onChange={e => updateLine(l.id, { [key]: quote && key === 'unit_price' && e.target.value === '' ? null : Number(e.target.value) })} />{key === 'tax_rate' && <span>%</span>}</span>

  return <div className={`page form-page purchase-form ${quote ? 'quotation-form' : 'po-form'}`}>
    <div className="form-head panel"><button className="icon-btn" title="Quay lại" onClick={back}><Icon name="arrow_back_baseline" size={22} /></button><div><div className="muted">{quote && head.id ? `${head.code} · Sửa` : `${quote ? 'Báo giá NCC' : 'Đơn mua (PO)'} · ${head.code ?? (quote ? 'Khai báo mới' : 'Tạo mới')}`}</div><h1>{quote ? head.id ? supplierQuery : 'Báo giá nhà cung cấp' : head.code ?? 'PO mới'} {!quote && head.id && <Badge value={head.status} />}</h1></div></div>
    <ErrorBox error={error} />
    {loading && <div className="loading">Đang tải…</div>}
    <section className="panel purchase-general"><h3><span className="step">1</span> Thông tin chung</h3>
      {quote ? <div className="quote-general-grid">
        <div className="quote-supplier">{supplierField}</div>
        {textField('supplier_quote_no', 'Số báo giá của NCC', 'VD: BG-0925/HT')}
        {dateField('quote_date', 'Ngày báo giá')}
        {dateField('valid_until', 'Hiệu lực đến')}
        <Field label="Thời gian giao (ngày)"><input aria-label="Thời gian giao (ngày)" disabled={!editable || busy} type="number" min="0" value={head.lead_time_days ?? ''} onChange={e => change('lead_time_days', e.target.value)} /></Field>
        {textField('payment_terms', 'Điều khoản thanh toán', 'VD: Công nợ 30 ngày', 'quote-payment')}
        {textField('delivery_terms', 'Giao hàng', 'VD: Giao tại kho, miễn phí vận chuyển', 'quote-delivery')}
        {textField('contact_name', 'Người liên hệ')}
      </div> : <><div className="po-general-grid">{supplierField}<Field label="Kho nhận" required><select disabled={!editable || busy} value={head.warehouse_id} onChange={e => { change('warehouse_id', e.target.value); change('delivery_address', warehouses.find(w => w.id === e.target.value)?.address ?? '') }}>{warehouses.map(w => <option key={w.id} value={w.id}>{w.code} · {w.name}</option>)}</select></Field>{dateField('order_date', 'Ngày đặt')}{dateField('expected_date', 'Giao dự kiến')}{textField('payment_terms', 'Điều khoản thanh toán')}{textField('delivery_address', 'Địa chỉ giao hàng', '', 'po-delivery')}</div>{textField('note', 'Ghi chú', '', 'purchase-note')}</>}
      {quote && <div className="row gap-s purchase-pr-link"><span className="muted">PR liên kết:</span>{prIds.length ? prIds.map(pid => <span className="chip" key={pid}>{prs.find(p => p.id === pid)?.code ?? pid}{editable && <button title="Bỏ gắn PR" onClick={() => { change('pr_ids', prIds.filter(p => p !== pid)); setLines(ls => ls.map(l => ({ ...l, pr_line_id: null }))) }}><Icon name="close_baseline" size={14} /></button>}</span>) : <span className="muted">Chưa gắn — báo giá vẫn lưu được, gắn PR sau cũng được</span>}{editable && <button className="btn" onClick={() => { setDialog('pr'); setDialogError(null) }}><Icon name="add_baseline" size={16} /> Gắn PR</button>}</div>}
    </section>
    <section className="panel purchase-lines"><h3><span className="step">2</span> Dòng hàng ({lines.length})</h3>
      {quote && <div className="muted purchase-line-hint">Có vật tư trong danh mục → tự ghép với dòng PR cùng vật tư khi so sánh giá</div>}
      {editable && <div className="row gap-s purchase-line-toolbar"><div className="combo"><div className="purchase-combo-input"><Icon name="search_baseline" size={18} /><input aria-label="Tìm vật tư" placeholder="Bấm để chọn vật tư, hoặc gõ mã/tên để tìm…" value={materialQuery} onFocus={() => setMaterialOpen(true)} onChange={e => { setMaterialQuery(e.target.value); setMaterialOpen(true) }} /><button className="icon-btn" title="Chọn vật tư" onClick={() => setMaterialOpen(v => !v)}><Icon name="expand_more_baseline" size={18} /></button></div>{materialOpen && <div className="combo-list">{materials.filter(m => `${m.code} ${m.name}`.toLocaleLowerCase('vi').includes(materialQuery.toLocaleLowerCase('vi'))).map(m => <button key={m.id} onClick={() => addMaterial(m)}>{m.code} · {m.name} <span className="muted">{m.unit?.code}</span></button>)}<button onClick={() => setMaterialOpen(false)}>Đóng</button></div>}</div><button className="btn" disabled={busy} onClick={() => setLines(ls => [...ls, { ...blankPurchaseLine(), unit_price: quote ? null : 0 }])}>{quote && <Icon name="add_baseline" size={16} />} Hàng ngoài danh mục</button>{quote && <><button className="btn" disabled={busy} onClick={fromPr}><Icon name="playlist_add_baseline" size={16} /> Lấy dòng từ PR</button><button className="btn" disabled={busy} onClick={() => { setDialog('paste'); setDialogError(null) }}><Icon name="content_paste_baseline" size={16} /> Dán từ Excel</button></>}</div>}
      {!lines.length ? <div className="purchase-empty muted">{quote ? 'Chưa có dòng. Tìm vật tư, lấy dòng từ PR liên kết hoặc dán bảng từ Excel.' : 'Chưa có dòng nào'}</div> : quote ? <div className="table-wrap purchase-line-table"><table><colgroup>{[28, 338, 78, 104, 138, 74, 120, 148, 32].map((width, i) => <col key={i} style={{ width }} />)}</colgroup><thead><tr>{['#', 'HÀNG HÓA', 'ĐVT', 'SL BÁO', 'ĐƠN GIÁ', 'THUẾ', 'THÀNH TIỀN', 'GHI CHÚ', ''].map(t => <th key={t}>{t}</th>)}</tr></thead><tbody>{lines.map((l, i) => <tr key={l.id}><td>{i + 1}</td><td>{l.material_id ? <span>{l.material_code} · {l.material_name}</span> : <input aria-label={`Tên hàng dòng ${i + 1}`} placeholder="Tên hàng / quy cách" disabled={!editable || busy} value={l.description} onChange={e => updateLine(l.id, { description: e.target.value })} />}</td><td><input aria-label={`Đơn vị dòng ${i + 1}`} disabled={!editable || busy || !!l.material_id} value={l.unit} onChange={e => updateLine(l.id, { unit: e.target.value })} /></td><td>{lineNumber(l, 'qty', 'Số lượng', i)}</td><td>{lineNumber(l, 'unit_price', 'Đơn giá', i)}</td><td>{lineNumber(l, 'tax_rate', 'Thuế', i)}</td><td className="right">{l.qty && l.unit_price != null ? fmtNum(l.qty * l.unit_price) : '—'}</td><td><input aria-label={`Ghi chú dòng ${i + 1}`} placeholder="Ghi chú" disabled={!editable || busy} value={l.note} onChange={e => updateLine(l.id, { note: e.target.value })} /></td><td>{editable && <button className="icon-btn" title={`Xóa dòng ${i + 1}`} onClick={() => setLines(ls => ls.filter(x => x.id !== l.id))}><Icon name="delete_outline_baseline" size={18} /></button>}</td></tr>)}</tbody></table></div> : <div className="purchase-po-lines">{lines.map((l, i) => <div key={l.id} className="purchase-po-line"><div className="row gap-s"><span className="muted">{i + 1}.</span>{l.material_id ? <b className="spacer">{l.material_code} · {l.material_name}</b> : <input className="spacer" aria-label={`Tên hàng dòng ${i + 1}`} placeholder="Mô tả hàng ngoài danh mục" disabled={!editable || busy} value={l.description} onChange={e => updateLine(l.id, { description: e.target.value })} />}{editable && <button className="icon-btn" title={`Xóa dòng ${i + 1}`} onClick={() => setLines(ls => ls.filter(x => x.id !== l.id))}><Icon name="close_baseline" size={18} /></button>}</div><div className="purchase-po-fields"><Field label="Số lượng">{lineNumber(l, 'qty', 'Số lượng', i)}</Field><Field label="Đơn vị"><input aria-label={`Đơn vị dòng ${i + 1}`} disabled={!editable || busy || !!l.material_id} value={l.unit} onChange={e => updateLine(l.id, { unit: e.target.value })} /></Field>{prices && <><Field label="Đơn giá">{lineNumber(l, 'unit_price', 'Đơn giá', i)}</Field><Field label="Thuế">{lineNumber(l, 'tax_rate', 'Thuế', i)}</Field><span>Thành tiền: {fmtMoney(l.qty * (l.unit_price ?? 0) * (1 + (l.tax_rate ?? 0) / 100))}</span></>}</div></div>)}</div>}
    </section>
    {quote && <section className="panel purchase-attachments"><h3><span className="step">3</span> Ghi chú & tệp đính kèm</h3><div className="purchase-note"><Field label="Ghi chú"><textarea rows={2} disabled={!editable || busy} value={head.note ?? ''} onChange={e => change('note', e.target.value)} /></Field></div><div className="row gap-s wrap">{(head.attachments as Attachment[]).map(f => <span className="chip" key={f.path}><button onClick={() => download(f)}>{f.name}</button>{editable && <button title={`Bỏ tệp ${f.name}`} onClick={() => change('attachments', head.attachments.filter((a: Attachment) => a.path !== f.path))}><Icon name="close_baseline" size={16} /></button>}</span>)}</div>{editable && <><input hidden ref={uploads} type="file" multiple onChange={e => attach(e.target.files)} /><button className="btn" disabled={busy} onClick={() => uploads.current?.click()}><Icon name="attach_file_baseline" size={16} /> Đính kèm báo giá gốc / so sánh</button></>}</section>}
    <div className="sticky-foot">{prices && <span>Trước thuế {fmtNum(totals.subtotal)} · Thuế {fmtNum(totals.tax)} · Tổng {fmtMoney(totals.total)}</span>}<span className="spacer" /><button className="link-btn" disabled={busy} onClick={back}>Hủy</button>{editable && <>{!quote && <button className="btn" disabled={busy} onClick={() => save()}>Lưu nháp</button>}<button className="btn primary" disabled={busy} onClick={() => save(!quote)}>{quote ? (head.id ? 'Lưu thay đổi' : 'Lưu báo giá') : 'Lưu & gửi duyệt'}</button></>}</div>
    {dialog === 'paste' && <div className="purchase-paste-dialog"><Modal title="Dán bảng báo giá từ Excel" wide onClose={() => setDialog(null)} footer={<><button className="link-btn" onClick={() => setDialog(null)}>Hủy</button><button className="btn primary" onClick={() => { try { const rows = parseQuotePaste(paste, materials as Parameters<typeof parseQuotePaste>[1]); if (!rows.length) throw new Error('Chưa có dữ liệu.'); setLines(ls => [...ls, ...rows]); setPaste(''); setDialog(null) } catch (e) { setDialogError((e as Error).message) } }}>Thêm dòng</button></>}><p className="muted">Chọn các ô trong Excel (Mã hoặc Tên hàng · ĐVT · Số lượng · Đơn giá · Thuế %) rồi dán vào đây. Mã/tên trùng danh mục sẽ tự gắn vật tư; cột số đầu tiên là số lượng, thứ hai là đơn giá.</p><ErrorBox error={dialogError} /><textarea aria-label="Bảng báo giá Excel" placeholder={'VT-001\tCái\t10\t125000\t8'} value={paste} onChange={e => setPaste(e.target.value)} autoFocus /></Modal></div>}
    {dialog === 'pr' && <div className="purchase-pr-dialog"><Modal title="Gắn PR" onClose={() => setDialog(null)}><p className="muted">PR đang mở (nháp, chờ duyệt, đã duyệt, đang đặt hàng)</p><div className="purchase-combo-input"><Icon name="search_baseline" size={18} /><input autoFocus aria-label="Tìm PR" placeholder="Tìm mã hoặc tiêu đề PR…" value={prSearch} onChange={e => setPrSearch(e.target.value)} /></div><div className="purchase-pr-options">{prs.filter(p => !prIds.includes(p.id) && `${p.code} ${p.title}`.toLocaleLowerCase('vi').includes(prSearch.toLocaleLowerCase('vi'))).map(p => <button key={p.id} onClick={() => { change('pr_ids', [...prIds, p.id]); setDialog(null) }}><span>{p.code} · {p.title}<small className="muted">cần {fmtDate(p.need_date)}</small></span><Badge value={p.status} /></button>)}</div></Modal></div>}
  </div>
}
