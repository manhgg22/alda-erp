import { Fragment, useCallback, useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useAuth } from '../lib/auth'
import { supabase, translateError } from '../lib/supabase'
import { fmtDate, fmtDateTime, fmtMoney, fmtNum } from '../lib/format'
import { purchaseTotals, type PurchaseLine } from '../lib/purchase'
import { Icon } from '../config/icons'
import { Badge, ErrorBox, Field, Modal } from '../components/ui'
import type { Row } from '../components/ListPage'
import './purchase.css'
import { useDocumentCode } from '../lib/documentCode'

const EVENTS: Record<string, string> = { created: 'Tạo PO', pending: 'Gửi duyệt', approved: 'Đã duyệt', approval_step: 'Duyệt một cấp', rejected: 'Từ chối', sent: 'Đã gửi NCC', cancelled: 'Hủy PO', partial: 'Nhận một phần', received: 'Đã nhận đủ' }

export function PurchaseDetail() {
  const { id = '' } = useParams()
  const { can, profile } = useAuth()
  const nav = useNavigate()
  const [doc, setDoc] = useState<Row | null>(null), [files, setFiles] = useState<Row[]>([])
  useDocumentCode(doc?.head?.code)
  const [error, setError] = useState<string | null>(null), [busy, setBusy] = useState(false), [loading, setLoading] = useState(true)
  const [tab, setTab] = useState('detail'), [menu, setMenu] = useState(false)
  const [dialog, setDialog] = useState<'approve' | 'reject' | 'cancel' | null>(null), [reason, setReason] = useState('')
  const [comment, setComment] = useState(''), [earlierRounds, setEarlierRounds] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null), fileLine = useRef<string | null>(null), inFlight = useRef(false)
  const prices = can('prices')
  const load = useCallback(async () => {
    try {
      const { data, error: e } = await supabase.rpc('purchase_document_get', { p_kind: 'po', p_id: id })
      if (e) throw e
      setDoc(data)
      if (prices) {
        const r = await supabase.from('po_files').select('*').eq('po_id', id).order('created_at')
        if (r.error) throw r.error
        setFiles(r.data ?? [])
      }
    } catch (e) { setError(translateError((e as Error).message)) }
    finally { setLoading(false) }
  }, [id, prices])
  useEffect(() => { void load() }, [load])
  useEffect(() => { const dismiss = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenu(false) }; window.addEventListener('keydown', dismiss); return () => window.removeEventListener('keydown', dismiss) }, [])
  async function action(name: string, note?: string) {
    if (inFlight.current) return
    inFlight.current = true; setBusy(true); setError(null)
    try {
      const latestRound = Math.max(0, ...(doc?.steps ?? []).map((s: Row) => s.round))
      const step = (doc?.steps ?? []).find((s: Row) => s.round === latestRound && s.status === 'pending')
      const { error: e } = await supabase.rpc('po_action', { p_id: id, p_action: name, p_comment: note ?? null, p_expected_step: step?.id ?? null })
      if (e) throw e
      setDialog(null); setReason(''); setMenu(false); await load()
    } catch (e) { setError(translateError((e as Error).message)) }
    finally { inFlight.current = false; setBusy(false) }
  }
  async function copy() {
    if (inFlight.current) return
    inFlight.current = true; setBusy(true); setError(null)
    try {
      const { data, error: e } = await supabase.rpc('po_copy', { p_id: id })
      if (e) throw e
      nav(`/purchasing/po/${data}`); setMenu(false)
    } catch (e) { setError(translateError((e as Error).message)) }
    finally { inFlight.current = false; setBusy(false) }
  }
  async function addComment() {
    if (!comment.trim() || busy) return
    setBusy(true); setError(null)
    const { error: e } = await supabase.from('po_comments').insert({ po_id: id, body: comment.trim() })
    if (e) setError(e.message)
    else { setComment(''); await load() }
    setBusy(false)
  }
  async function upload(selected: FileList | null) {
    if (!selected || !profile || busy) return
    setBusy(true); setError(null)
    try {
      for (const file of Array.from(selected)) {
        const path = `${profile.id}/${id}/${crypto.randomUUID()}`
        const r = await supabase.storage.from('po-files').upload(path, file, { contentType: file.type || 'application/octet-stream' })
        if (r.error) throw r.error
        const saved = await supabase.from('po_files').insert({ po_id: id, line_id: fileLine.current, name: file.name, size: file.size, path })
        if (saved.error) { await supabase.storage.from('po-files').remove([path]); throw saved.error }
      }
      await load()
    } catch (e) { setError((e as Error).message) }
    finally { setBusy(false); if (fileInput.current) fileInput.current.value = '' }
  }
  async function download(file: Row) {
    const { data, error: e } = await supabase.storage.from('po-files').download(file.path)
    if (e) { setError(e.message); return }
    const url = URL.createObjectURL(data), a = document.createElement('a'); a.href = url; a.download = file.name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  async function pdf() {
    if (!doc || busy) return
    setBusy(true); setError(null)
    try { const { exportPurchasePdf } = await import('../lib/purchasePdf'); await exportPurchasePdf(doc.head, doc.lines) }
    catch (e) { setError((e as Error).message) }
    finally { setBusy(false) }
  }
  if (loading) return <div className="loading">Đang tải…</div>
  if (!doc) return <div className="page"><ErrorBox error={error} /></div>
  const h = doc.head, lines = doc.lines as PurchaseLine[], totals = purchaseTotals(lines)
  const round = Math.max(0, ...doc.steps.map((s: Row) => s.round))
  const steps = doc.steps.filter((s: Row) => earlierRounds || s.round === round) as Row[]
  const mayEdit = can('purchasing', 'edit') && prices
  const status = h.status as string
  const canSubmit = mayEdit && ['draft', 'rejected'].includes(status)
  const canSend = mayEdit && status === 'approved'
  const canCancel = mayEdit && ['draft', 'pending', 'rejected'].includes(status)
  const canCopy = mayEdit && ['draft', 'rejected', 'cancelled', 'received', 'closed'].includes(status)
  const phase = ({ draft: 1, rejected: 1, pending: 2, approved: 4, sent: 5, partial: 5, received: 6, closed: 6 } as Record<string, number>)[status] ?? 0
  const openReason = (value: 'approve' | 'reject' | 'cancel') => { setDialog(value); setReason(''); setMenu(false) }
  return <div className="page po-detail">
    <ErrorBox error={error} />
    <section className="panel po-detail-head"><button className="icon-btn" title="Quay lại" onClick={() => nav('/purchasing?tab=po')}><Icon name="arrow_back_baseline" size={20} /></button><div className="po-head-content"><div className="row gap-s"><span className="muted">{h.code}</span><Badge value={status} /><span className="spacer" />{prices && status !== 'draft' && <button className="btn" disabled={busy} onClick={pdf}>Xuất PDF</button>}{canSubmit && <button className="btn primary" disabled={busy} onClick={() => action('submit')}>Gửi duyệt</button>}{canSend && <button className="btn primary" disabled={busy} onClick={() => action('sent')}>Đánh dấu đã gửi NCC</button>}{doc.can_decide && <><button className="btn danger" disabled={busy} onClick={() => openReason('reject')}>Từ chối</button><button className="btn primary" disabled={busy} onClick={() => openReason('approve')}>Duyệt</button></>}<div className="po-action-menu"><button className="icon-btn" title="Thao tác khác" onClick={() => setMenu(v => !v)}><Icon name="more_horiz_baseline" size={22} /></button>{menu && <div className="dropdown">{mayEdit && ['draft', 'rejected'].includes(status) && <button onClick={() => nav(`/purchasing?tab=po&document=${id}`)}>Sửa thông tin</button>}{mayEdit && <button disabled={!canCopy || busy} onClick={copy}>Sao chép thành PO mới</button>}{canCancel && <button className="danger-text" onClick={() => openReason('cancel')}>Hủy PO</button>}</div>}</div></div><h1>{h.supplier_name}</h1><div className="po-head-info">{[['Kho nhận', h.warehouse_name], ['Ngày giao', fmtDate(h.expected_date)], ['Thanh toán', h.payment_terms], ...(prices ? [['Tổng tiền', fmtMoney(h.total)]] : [])].map(([label, value]) => <div key={label}><span className="muted">{label}</span><div>{value || '—'}</div></div>)}</div></div></section>
    <section className="panel po-workflow"><div className="row gap-s"><Icon name="account_tree_outlined" size={16} /><span className="muted">Quy trình:</span><b>Phê duyệt PO theo quy tắc động</b></div>{status === 'rejected' && <p className="danger-text">Bị từ chối — sửa rồi gửi duyệt lại (tạo lượt duyệt mới)</p>}<div className="po-flow">{['Tạo PO', 'Gửi duyệt', 'Các cấp duyệt', 'Đã duyệt', 'Gửi NCC', 'Nhận hàng', 'Hoàn tất'].map((label, i) => <div key={label} className={`${i < phase ? 'done' : ''} ${i === phase ? 'current' : ''}`}><span className="po-flow-dot">{i < phase && <Icon name="check_baseline" size={15} />}</span><span>{label}</span>{i === 0 && <small>{h.code}</small>}</div>)}</div></section>
    <div className="po-detail-grid"><section className="panel po-main-detail"><div className="tabs">{[['detail', 'Chi tiết'], ['receipts', 'Nhận hàng'], ['history', 'Lịch sử & trao đổi']].map(([key, name]) => <button key={key} className={`tab ${tab === key ? 'active' : ''}`} onClick={() => setTab(key)}>{name}</button>)}</div><div className="po-tab-content">
      {tab === 'detail' && <><h3>Dòng vật tư ({lines.length})</h3><table className="po-detail-lines"><thead><tr><th>#</th><th>Vật tư</th><th className="right">SL</th>{prices && <><th className="right">Đơn giá</th><th>Thuế</th><th className="right">Thành tiền</th></>}<th className="right">Đã nhận</th>{prices && <th>So lần trước</th>}</tr></thead><tbody>{lines.map((l, i) => <Fragment key={l.id}><tr><td>{i + 1}</td><td><span>{l.material_code && `${l.material_code} · `}{l.material_name || l.description}</span>{l.note && <small className="muted">{l.note}</small>}</td><td className="right">{fmtNum(l.qty)} {l.unit}</td>{prices && <><td className="right">{fmtNum(l.unit_price)}</td><td>{fmtNum(l.tax_rate)}%</td><td className="right"><b>{fmtNum(l.qty * (l.unit_price ?? 0) * (1 + (l.tax_rate ?? 0) / 100))}</b></td></>}<td className="right">{fmtNum(l.received_qty ?? 0)}/{fmtNum(l.qty)}</td>{prices && <td className="right">—</td>}</tr>{prices && <tr className="po-line-files"><td /><td colSpan={7}>{files.filter(f => f.line_id === l.id).map(f => <button key={f.id} className="link-btn" onClick={() => download(f)}>{f.name}</button>)}{mayEdit && <button className="link-btn" disabled={busy} onClick={() => { fileLine.current = l.id; fileInput.current?.click() }}><Icon name="add_photo_alternate_outlined" size={17} /> Thêm ảnh</button>}</td></tr>}</Fragment>)}</tbody></table>{prices && <div className="po-totals"><div>Trước thuế: {fmtMoney(totals.subtotal)}</div><div>Thuế: {fmtMoney(totals.tax)}</div><b>Tổng cộng: {fmtMoney(totals.total)}</b></div>}</>}
      {tab === 'receipts' && <><h3>Nhận hàng</h3>{doc.receipts.length ? <table><thead><tr><th>Số phiếu</th><th>Ngày</th><th>Trạng thái</th></tr></thead><tbody>{doc.receipts.map((r: Row) => <tr key={r.id}><td><Link to={`/warehouse/docs/${r.id}`}>{r.code}</Link></td><td>{fmtDate(r.date)}</td><td><Badge value={r.status} /></td></tr>)}</tbody></table> : <div className="empty muted">Chưa có phiếu nhập từ PO này</div>}</>}
      {tab === 'history' && <><h3>Lịch sử</h3><div className="po-event-list">{doc.events.map((e: Row) => <div key={e.id}><Icon name="history_baseline" size={18} /><div><b>{EVENTS[e.action] ?? e.action}</b><div className="muted">{e.actor || 'Hệ thống'} · {fmtDateTime(e.at)}</div>{e.note && <p>{e.note}</p>}</div></div>)}</div><h3>Thảo luận</h3><div className="po-comments">{doc.comments.map((c: Row) => <div key={c.id}><b>{c.author}</b><small className="muted">{fmtDateTime(c.at)}</small><p>{c.body}</p></div>)}</div><textarea aria-label="Nội dung thảo luận" placeholder="Viết bình luận…" value={comment} onChange={e => setComment(e.target.value)} rows={3} /><div className="row"><span className="spacer" /><button className="btn primary" disabled={!comment.trim() || busy} onClick={addComment}>Gửi</button></div></>}
    </div></section><aside className="po-detail-aside"><section className="panel pad"><h3>Thông tin chung</h3><dl>{[['Nhà cung cấp', h.supplier_name], ['Kho nhận', h.warehouse_name], ['Từ PR', h.pr_codes], ['Từ báo giá', h.quote_code], ['Ngày đặt', fmtDate(h.order_date)], ['Giao dự kiến', fmtDate(h.expected_date)], ['Thanh toán', h.payment_terms], ['Địa chỉ giao', h.delivery_address], ['Ghi chú', h.note], ['Người tạo', h.creator], ...(status === 'cancelled' ? [['Lý do hủy', h.cancel_reason]] : [])].map(([label, value]) => <Fragment key={label}><dt>{label}</dt><dd>{value || '—'}</dd></Fragment>)}</dl></section><section className="panel pad"><div className="row between"><h3>Phê duyệt{round > 1 ? ` · lượt ${round}` : ''}</h3>{round > 1 && <button className="link-btn" onClick={() => setEarlierRounds(v => !v)}>{earlierRounds ? 'Lượt hiện tại' : 'Lượt trước'}</button>}</div>{steps.length ? <div className="po-approval-list">{steps.map(s => <div key={s.id}><div className="row between"><b>{s.level}. {s.role_name || s.role_id}</b><Badge value={s.status} /></div>{s.decider && <div className="muted">{s.decider} · {fmtDateTime(s.decided_at)}</div>}{s.comment && <p>{s.comment}</p>}</div>)}</div> : <p className="muted small">Chưa gửi duyệt. Các cấp duyệt dự kiến xem ở lưu đồ phía trên.</p>}</section><section className="panel pad"><h3>Trao đổi</h3><button className="btn" onClick={() => setTab('history')}><Icon name="chat_bubble_outline_baseline" size={18} /> Thảo luận</button></section>{prices && <section className="panel pad"><div className="row between"><h3>Tệp đính kèm ({files.filter(f => !f.line_id).length})</h3>{mayEdit && <button className="link-btn" disabled={busy} onClick={() => { fileLine.current = null; fileInput.current?.click() }}><Icon name="add_baseline" size={16} />Thêm</button>}</div>{files.filter(f => !f.line_id).map(f => <button className="link-btn po-file-link" key={f.id} onClick={() => download(f)}><Icon name="attach_file_baseline" size={17} />{f.name}</button>)}{!files.some(f => !f.line_id) && <p className="muted small">Chưa có tệp đính kèm</p>}</section>}</aside></div>
    <input hidden ref={fileInput} type="file" multiple onChange={e => upload(e.target.files)} />
    {dialog && <Modal title={dialog === 'approve' ? `Duyệt ${h.code}` : dialog === 'reject' ? `Từ chối ${h.code}` : `Hủy ${h.code}`} onClose={() => !busy && setDialog(null)} footer={<><button className="btn" disabled={busy} onClick={() => setDialog(null)}>Hủy</button><button className={`btn ${dialog === 'approve' ? 'primary' : 'danger'}`} disabled={busy || (dialog !== 'approve' && !reason.trim())} onClick={() => action(dialog, reason)}>{dialog === 'approve' ? 'Duyệt' : dialog === 'reject' ? 'Từ chối' : 'Hủy chứng từ'}</button></>}><Field label={dialog === 'approve' ? 'Ý kiến (tùy chọn)' : dialog === 'reject' ? 'Lý do từ chối (bắt buộc)' : 'Lý do hủy (bắt buộc)'}><textarea rows={4} value={reason} onChange={e => setReason(e.target.value)} /></Field></Modal>}
  </div>
}
