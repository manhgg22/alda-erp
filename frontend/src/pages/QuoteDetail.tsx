import { Fragment, useCallback, useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useAuth } from '../lib/auth'
import { supabase, translateError } from '../lib/supabase'
import { fmtDate, fmtMoney, fmtNum, todayVN } from '../lib/format'
import { purchaseTotals, type PurchaseLine } from '../lib/purchase'
import { Icon } from '../config/icons'
import { Badge, ErrorBox, Modal } from '../components/ui'
import type { Row } from '../components/ListPage'
import { PurchaseForm } from './PurchaseForm'
import { QuotePrint } from '../components/QuotePrint'
import { QuoteCollaboration } from '../components/QuoteCollaboration'
import { useDocumentCode } from '../lib/documentCode'
import './purchase.css'

export function QuoteDetail() {
  const { id = '' } = useParams(), nav = useNavigate()
  const { can, profile } = useAuth()
  const [doc, setDoc] = useState<Row | null>(null), [error, setError] = useState<string | null>(null)
  useDocumentCode(doc?.head?.code)
  const [loading, setLoading] = useState(true), [busy, setBusy] = useState(false), [editing, setEditing] = useState(false)
  const [menu, setMenu] = useState(false), [dialog, setDialog] = useState<'cancel' | 'link' | 'unlink' | 'print' | null>(null)
  const [reason, setReason] = useState(''), [prs, setPrs] = useState<Row[]>([]), [unlink, setUnlink] = useState<Row | null>(null)
  const fileInput = useRef<HTMLInputElement>(null), inFlight = useRef(false), menuRef = useRef<HTMLDivElement>(null)
  const prices = can('prices')
  const load = useCallback(async () => {
    setError(null)
    try {
      const { data, error: e } = await supabase.rpc('purchase_document_get', { p_kind: 'quote', p_id: id })
      if (e) throw e
      setDoc(data)
    } catch (e) { setError(translateError((e as Error).message)) }
    finally { setLoading(false) }
  }, [id])
  useEffect(() => { setDoc(null); setLoading(true); if (prices) void load(); else setLoading(false) }, [load, prices])
  useEffect(() => {
    const dismiss = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenu(false) }
    const outside = (e: MouseEvent) => { if (!menuRef.current?.contains(e.target as Node)) setMenu(false) }
    window.addEventListener('keydown', dismiss); window.addEventListener('mousedown', outside)
    return () => { window.removeEventListener('keydown', dismiss); window.removeEventListener('mousedown', outside) }
  }, [])
  async function action(name: string, payload: Row = {}) {
    if (!doc || inFlight.current) return
    inFlight.current = true; setBusy(true); setError(null)
    try {
      const { data, error: e } = await supabase.rpc('quote_action', { p_id: id, p_action: name, p_expected_updated_at: doc.head.updated_at, p_payload: payload })
      if (e) throw e
      setDoc(data); setDialog(null); setMenu(false)
    } catch (e) { setError(translateError((e as Error).message)) }
    finally { inFlight.current = false; setBusy(false) }
  }
  async function openLinks() {
    setError(null)
    const { data, error: e } = await supabase.rpc('quote_pr_options')
    if (e) { setError(translateError(e.message)); return }
    setPrs(data ?? []); setDialog('link')
  }
  async function upload(files: FileList | null) {
    if (!files || !profile || !doc || inFlight.current) return
    inFlight.current = true; setBusy(true); setError(null)
    let current = doc
    try {
      for (const file of Array.from(files)) {
        const path = `${profile.id}/${id}/${crypto.randomUUID()}`
        const uploaded = await supabase.storage.from('quotation-files').upload(path, file, { contentType: file.type || 'application/octet-stream' })
        if (uploaded.error) throw uploaded.error
        const r = await supabase.rpc('quote_action', { p_id: id, p_action: 'attach', p_expected_updated_at: current.head.updated_at, p_payload: { file: { path, name: file.name, size: file.size } } })
        if (r.error) { await supabase.storage.from('quotation-files').remove([path]); throw r.error }
        current = r.data; setDoc(current)
      }
    } catch (e) { setError(translateError((e as Error).message)) }
    finally { inFlight.current = false; setBusy(false); if (fileInput.current) fileInput.current.value = '' }
  }
  async function download(file: Row) {
    const r = await supabase.storage.from('quotation-files').download(file.path)
    if (r.error) { setError(translateError(r.error.message)); return }
    const url = URL.createObjectURL(r.data), a = document.createElement('a'); a.href = url; a.download = file.name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  if (!prices) return <div className="purchase-restricted"><Icon name="lock_outline_baseline" size={22} /><span>Báo giá chỉ dành cho bộ phận Mua hàng</span></div>
  if (loading) return <div className="loading">Đang tải…</div>
  if (!doc) return <div className="page"><ErrorBox error={error} /><button className="btn" onClick={load}>Tải lại</button></div>
  if (editing) return <PurchaseForm kind="quote" document={id} onClose={() => { setEditing(false); void load() }} />
  const h = doc.head, lines = doc.lines as PurchaseLine[], totals = purchaseTotals(lines)
  const mayEdit = doc.can_edit && h.status !== 'cancelled'
  const mayCancel = mayEdit && doc.can_cancel && doc.pos.length === 0
  const expiry = h.valid_until ? Math.round((Date.parse(h.valid_until) - Date.parse(todayVN())) / 86400000) : null
  const details = [['Nhà cung cấp', h.supplier_name], ['Số BG của NCC', h.supplier_quote_no], ['Ngày báo giá', fmtDate(h.quote_date)], ['Hiệu lực đến', fmtDate(h.valid_until)], ['Thời gian giao', h.lead_time_days == null ? null : `${h.lead_time_days} ngày`], ['Thanh toán', h.payment_terms], ['Giao hàng', h.delivery_terms], ['Người liên hệ', h.contact_name], ['Nguồn', 'Khai báo trực tiếp'], ['Người tạo', `${h.creator || '—'} · ${fmtDate(h.created_at)}`], ['Ghi chú', h.note], ...(h.cancel_reason ? [['Lý do hủy', h.cancel_reason]] : [])]
  const linkButton = <button className="btn" disabled={busy} onClick={openLinks}><Icon name="link_baseline" size={18} />Gắn PR</button>
  return <div className="page quote-detail">
    <ErrorBox error={error} />
    <section className="panel po-detail-head"><button className="icon-btn" title="Quay lại" onClick={() => nav('/purchasing?tab=quotes')}><Icon name="arrow_back_baseline" size={20} /></button><div className="po-head-content"><div className="row gap-s"><span className="muted">{h.code}</span><Badge value={h.status} /><span className="spacer" /><button className="btn" disabled={busy} onClick={() => setDialog('print')}><Icon name="print_outlined" size={18} />In (có mã QR)</button>{mayEdit && <>{linkButton}<button className="btn primary" disabled={busy} onClick={() => setEditing(true)}><Icon name="edit_outlined" size={18} />Sửa báo giá</button></>}{mayCancel && <div className="po-action-menu" ref={menuRef}><button className="icon-btn" title="Thao tác khác" onClick={() => setMenu(v => !v)}><Icon name="more_horiz_baseline" size={22} /></button>{menu && <div className="dropdown"><button className="danger-text" onClick={() => { setMenu(false); setReason(''); setDialog('cancel') }}>Hủy báo giá</button></div>}</div>}</div><h1>{h.supplier_name}</h1><div className="po-head-info"><div><span className="muted">Số báo giá của NCC</span><div>{h.supplier_quote_no || '—'}</div></div></div></div></section>
    <div className="quote-kpis">{[['Tổng (gồm thuế)', fmtMoney(h.total)], ['Dòng hàng', lines.length], ['Hiệu lực', expiry == null ? '—' : expiry < 0 ? 'Hết hiệu lực' : `Còn ${expiry} ngày`], ['PR liên kết', doc.prs.length]].map(([label, value]) => <div className="panel" key={label} title={label === 'Hiệu lực' ? `Đến ${fmtDate(h.valid_until)}` : undefined}><span>{label}</span><b className={label === 'Hiệu lực' && expiry != null ? expiry < 0 ? 'danger-text' : 'quote-valid' : ''}>{value}</b></div>)}</div>
    <section className="panel quote-section"><div className="row between"><h3>Dòng hàng báo giá</h3><b>Trước thuế {fmtNum(totals.subtotal)} · Tổng {fmtMoney(totals.total)}</b></div>{lines.length ? <table className="quote-detail-lines"><thead><tr>{['#', 'Hàng hóa', 'ĐVT', 'SL', 'Đơn giá', 'Thuế', 'Thành tiền', 'dòng PR'].map(t => <th key={t}>{t}</th>)}</tr></thead><tbody>{lines.map((l, i) => <tr key={l.id}><td>{i + 1}</td><td>{l.material_name || l.description}<small>{l.material_code || 'Ngoài danh mục'}</small></td><td>{l.unit || l.material_unit || '—'}</td><td>{fmtNum(l.qty)}</td><td>{fmtNum(l.unit_price)}</td><td>{fmtNum(l.tax_rate)}%</td><td><b>{l.qty == null || l.unit_price == null ? '—' : fmtNum(l.qty * l.unit_price)}</b></td><td>{l.pr_line_id ? <Link to={`/purchasing/pr/${h.pr_id}`}>PR</Link> : '—'}</td></tr>)}</tbody></table> : <p className="muted">Chưa có dòng nào. Bấm "Sửa báo giá" để nhập dòng hàng.</p>}</section>
    <section className="panel quote-section"><h3>Thông tin báo giá</h3><dl className="quote-metadata">{details.map(([label, value]) => <Fragment key={label}><dt>{label}</dt><dd>{value || '—'}</dd></Fragment>)}</dl></section>
    <section className="panel quote-section"><div className="row between"><h3>PR liên kết ({doc.prs.length})</h3>{mayEdit && linkButton}</div>{doc.prs.length ? doc.prs.map((pr: Row) => <div className="quote-pr-row" key={pr.id}><Link to={`/purchasing/pr/${pr.id}`}><b>{pr.code}</b><span>{pr.title}</span></Link><Badge value={pr.status} /><span className="spacer" />{mayEdit && <button className="icon-btn" title="Bỏ liên kết" disabled={busy} onClick={() => { setUnlink(pr); setDialog('unlink') }}><Icon name="link_off_baseline" size={18} /></button>}</div>) : <p className="muted">Chưa gắn PR nào. Gắn PR để báo giá xuất hiện trong bảng so sánh giá của PR đó.</p>}</section>
    <QuoteCollaboration id={id} />
    {doc.pos.length > 0 && <section className="panel quote-section"><h3>PO tạo từ báo giá</h3>{doc.pos.map((po: Row) => <div className="quote-pr-row" key={po.id}><Link to={`/purchasing/po/${po.id}`}>{po.code}</Link><Badge value={po.status} /><span className="spacer" />{fmtMoney(po.total)}</div>)}</section>}
    <section className="panel quote-section"><div className="row between"><h3>Tệp báo giá gốc ({h.attachments.length})</h3>{mayEdit && <button className="link-btn" disabled={busy} onClick={() => fileInput.current?.click()}><Icon name="upload_outlined" size={18} />Tải lên</button>}</div>{h.attachments.length ? h.attachments.map((f: Row) => <div className="quote-pr-row" key={f.path}><button className="link-btn" onClick={() => download(f)}><Icon name="attach_file_baseline" size={20} />{f.name}</button><span className="muted">{fmtNum(Math.ceil(f.size / 1024))} KB</span><span className="spacer" />{mayEdit && <button className="icon-btn" title="Xóa tệp" disabled={busy} onClick={() => action('remove_file', { path: f.path })}><Icon name="delete_outline_baseline" size={18} /></button>}</div>) : <p className="muted">Chưa có tệp. Tải báo giá gốc (PDF/ảnh/Excel) để người duyệt đối chiếu.</p>}<input type="file" hidden multiple ref={fileInput} onChange={e => upload(e.target.files)} /></section>
    {dialog === 'cancel' && <div className="quote-reason-dialog"><Modal title={`Hủy báo giá ${h.code}`} onClose={() => !busy && setDialog(null)} footer={<><button className="link-btn" disabled={busy} onClick={() => setDialog(null)}>Hủy</button><button className="btn danger" disabled={busy || !reason.trim()} onClick={() => action('cancel', { reason })}>Hủy báo giá</button></>}><ErrorBox error={error} /><textarea autoFocus aria-label="Lý do hủy" placeholder="Lý do hủy (NCC rút báo giá, nhập nhầm…)" value={reason} onChange={e => setReason(e.target.value)} /></Modal></div>}
    {dialog === 'link' && <div className="purchase-pr-dialog"><Modal title="Gắn PR" onClose={() => !busy && setDialog(null)} footer={<button className="link-btn" disabled={busy} onClick={() => setDialog(null)}>Đóng</button>}><ErrorBox error={error} /><div className="purchase-pr-options">{prs.filter(pr => !h.pr_ids.includes(pr.id)).map(pr => <button key={pr.id} disabled={busy} onClick={() => action('link', { pr_id: pr.id })}><span>{pr.code} · {pr.title}<small className="muted">{pr.line_count ?? 0} dòng</small></span><Badge value={pr.status} /></button>)}</div></Modal></div>}
    {dialog === 'unlink' && unlink && <Modal title={`Bỏ liên kết ${unlink.code}?`} onClose={() => !busy && setDialog(null)} footer={<><button className="btn" disabled={busy} onClick={() => setDialog(null)}>Hủy</button><button className="btn danger" disabled={busy} onClick={() => action('unlink', { pr_id: unlink.id })}>Bỏ liên kết</button></>}><ErrorBox error={error} /><p>Báo giá sẽ không còn xuất hiện trong bảng so sánh giá của {unlink.code}. Gắn lại lúc nào cũng được.</p></Modal>}
    {dialog === 'print' && <QuotePrint head={h} lines={lines} onClose={() => setDialog(null)} />}
  </div>
}
