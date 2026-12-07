import { Fragment, useCallback, useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useAuth } from '../lib/auth'
import { supabase, translateError } from '../lib/supabase'
import { fmtDate, fmtDateTime, fmtMoney, fmtNum } from '../lib/format'
import { useDocumentCode } from '../lib/documentCode'
import { Icon } from '../config/icons'
import { Badge, ErrorBox, Field, Modal } from '../components/ui'
import type { Row } from '../components/ListPage'
import { PrFiles } from '../components/PrFiles'
import { QuoteCollaboration } from '../components/QuoteCollaboration'
import { QuotePrint } from '../components/QuotePrint'
import { PrForm } from './PrForm'
import { QuoteCompare } from './QuoteCompare'
import './purchase.css'

const EVENTS: Record<string, string> = { created: 'Tạo PR', pending: 'Gửi duyệt', approved: 'Đã duyệt', approval_step: 'Duyệt một cấp', rejected: 'Từ chối', cancelled: 'Hủy PR', ordering: 'Đặt hàng', done: 'Hoàn thành' }

export function PrDetail() {
  const { id = '' } = useParams(), nav = useNavigate(), { can } = useAuth()
  const [params, setParams] = useSearchParams()
  const [doc, setDoc] = useState<Row | null>(null), [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false), [editing, setEditing] = useState(false), [menu, setMenu] = useState(false)
  const [dialog, setDialog] = useState<'approve' | 'reject' | 'cancel' | 'print' | null>(null)
  const [reason, setReason] = useState(''), [comment, setComment] = useState(''), [earlier, setEarlier] = useState(false), [notice, setNotice] = useState('')
  const inFlight = useRef(false), menuRef = useRef<HTMLDivElement>(null)
  useDocumentCode(doc?.head?.code)
  const prices = can('prices'), tab = params.get('tab') || 'detail'
  const load = useCallback(async () => {
    const r = await supabase.rpc('pr_detail', { p_id: id })
    if (r.error) setError(translateError(r.error.message)); else { setDoc(r.data); setError(null) }
  }, [id])
  useEffect(() => { setDoc(null); setEditing(false); void load() }, [load])
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenu(false) }
    const click = (e: MouseEvent) => { if (!menuRef.current?.contains(e.target as Node)) setMenu(false) }
    window.addEventListener('keydown', key); window.addEventListener('mousedown', click)
    return () => { window.removeEventListener('keydown', key); window.removeEventListener('mousedown', click) }
  }, [])
  async function run(operation: () => Promise<void>) {
    if (inFlight.current) return
    inFlight.current = true; setBusy(true); setError(null)
    try { await operation() } catch (e) { setError(translateError((e as Error).message)) }
    finally { inFlight.current = false; setBusy(false) }
  }
  const action = (name: string) => run(async () => {
    const round = Math.max(0, ...doc!.steps.map((s: Row) => s.round))
    const step = doc!.steps.find((s: Row) => s.round === round && s.status === 'pending')
    const r = await supabase.rpc('pr_action', { p_id: id, p_action: name, p_expected_updated_at: doc!.head.updated_at, p_expected_step: step?.id || null, p_reason: reason || null })
    if (r.error) throw r.error
    setDoc(r.data); setDialog(null); setReason(''); setMenu(false)
  })
  const copy = () => run(async () => {
    const r = await supabase.rpc('pr_copy', { p_id: id }); if (r.error) throw r.error
    setMenu(false); nav(`/purchasing/pr/${r.data}`)
  })
  const order = () => run(async () => {
    const r = await supabase.rpc('pr_to_po', { p_id: id }); if (r.error) throw r.error
    await load()
    if (r.data.length === 1) nav(`/purchasing/po/${r.data[0]}`)
    else setNotice(r.data.length ? `Đã tạo ${r.data.length} PO nháp` : 'Các dòng đã được đặt đủ số lượng')
  })
  const addComment = () => run(async () => {
    const r = await supabase.from('pr_comments').insert({ pr_id: id, body: comment.trim() }); if (r.error) throw r.error
    setComment(''); await load()
  })
  const open = (value: 'approve' | 'reject' | 'cancel') => { setReason(''); setMenu(false); setDialog(value) }
  if (!doc) return <div className="page"><ErrorBox error={error} />{!error && <div className="loading">Đang tải…</div>}</div>
  if (editing) return <PrForm onClose={() => { setEditing(false); void load() }} />
  const h = doc.head as Row, lines = doc.lines as Row[], round = Math.max(0, ...doc.steps.map((s: Row) => s.round))
  const steps = (doc.steps as Row[]).filter(s => earlier || s.round === round)
  const phase = h.status === 'pending' ? 3 : ['approved', 'ordering'].includes(h.status) ? 5 : ['done', 'closed'].includes(h.status) ? 6 : 1
  const canOrder = doc.can_order
  const details = [['Tiêu đề', h.title], ['Người yêu cầu', h.requester], ['Ngày cần hàng', fmtDate(h.need_date)], ['Ưu tiên', h.priority === 'urgent' ? 'Gấp' : 'Thường'], ['Kho nhận', h.warehouse], ...(prices ? [['Tổng ước tính', fmtMoney(h.total)]] : []), ['Lý do', h.reason], ['Người tạo', h.creator], ...(h.cancel_reason ? [['Lý do hủy', h.cancel_reason]] : []), ...(h.reject_reason ? [['Lý do từ chối', h.reject_reason]] : [])]
  return <div className="page po-detail pr-detail">
    <ErrorBox error={error} />{notice && <p role="status">{notice}</p>}
    <section className="panel po-detail-head"><button className="icon-btn" title="Quay lại" onClick={() => nav('/purchasing')}><Icon name="arrow_back_baseline" size={20} /></button><div className="po-head-content"><div className="row gap-s"><span className="muted">{h.code}</span><Badge value={h.status} /><span className="spacer" /><button className="btn" disabled={busy} onClick={() => setDialog('print')}>In PR (có mã QR)</button>{doc.can_submit && <button className="btn primary" disabled={busy} onClick={() => action('submit')}>Gửi duyệt</button>}{canOrder && <button className="btn primary" disabled={busy} onClick={order}>Tạo PO từ PR này</button>}{doc.can_decide && <><button className="btn danger" disabled={busy} onClick={() => open('reject')}>Từ chối</button><button className="btn primary" disabled={busy} onClick={() => open('approve')}>Duyệt</button></>}<div className="po-action-menu" ref={menuRef}><button className="icon-btn" title="Thao tác khác" onClick={() => setMenu(v => !v)}><Icon name="more_horiz_baseline" size={22} /></button>{menu && <div className="dropdown">{doc.can_edit && <button onClick={() => { setMenu(false); setEditing(true) }}>Sửa thông tin</button>}{doc.can_copy && <button disabled={busy} onClick={copy}>Sao chép thành PR mới</button>}{doc.can_cancel && <button className="danger-text" onClick={() => open('cancel')}>Hủy PR</button>}</div>}</div></div><h1>{h.title}</h1><div className="po-head-info">{[['Người đề nghị', h.requester], ['Cần ngày', fmtDate(h.need_date)], ['Kho nhận', h.warehouse], ...(prices ? [['Tổng tiền', fmtMoney(h.total)]] : [])].map(([label, value]) => <div key={label}><span className="muted">{label}</span><div>{value || '—'}</div></div>)}</div></div></section>
    <section className="panel po-workflow"><div className="row gap-s"><Icon name="account_tree_outlined" size={16} /><span className="muted">Quy trình:</span><b>Phê duyệt PR theo quy tắc động</b></div><div className="po-flow">{['Tạo PR', 'Báo giá & so sánh', 'Gửi duyệt', 'Các cấp duyệt', 'Đã duyệt', 'Đặt hàng (PO)', 'Hoàn thành'].map((label, i) => <div key={label} className={`${i === 0 || i === 4 && phase >= 5 || i === 2 && round > 0 || i === 3 && phase > 3 && round > 0 ? 'done' : ''} ${i === phase ? 'current' : ''}`}><span className="po-flow-dot">{(i === 0 || i === 4 && phase >= 5 || i === 2 && round > 0 || i === 3 && phase > 3 && round > 0) && <Icon name="check_baseline" size={15} />}</span><span>{label}</span>{i === 0 && <small>{h.code}</small>}{i === 1 && prices && <small>{doc.quote_count ? `${doc.quote_count} báo giá` : 'không có'}</small>}</div>)}</div></section>
    <div className="po-detail-grid"><section className="panel po-main-detail"><div className="tabs">{[['detail', 'Chi tiết'], ...(prices ? [['quotes', 'Báo giá']] : []), ['history', 'Lịch sử & trao đổi']].map(([key, name]) => <button key={key} className={`tab ${tab === key ? 'active' : ''}`} onClick={() => setParams(key === 'detail' ? {} : { tab: key }, { replace: true })}>{name}</button>)}</div><div className="po-tab-content">
      {tab === 'detail' && <><h3>Dòng vật tư ({lines.length})</h3><table className="po-detail-lines"><thead><tr><th>#</th><th>Vật tư</th><th className="right">SL</th><th>NCC gợi ý</th><th className="right">Đã đặt</th></tr></thead><tbody>{lines.map((l, i) => <Fragment key={l.id}><tr><td>{i + 1}</td><td>{l.code && `${l.code} · `}{l.name}{l.note && <small className="muted">{l.note}</small>}{l.allocations.map((a: Row) => <small className="muted" key={a.project_id}>{a.project}: {fmtNum(a.qty)} {l.unit}</small>)}</td><td className="right">{fmtNum(l.qty)} {l.unit}</td><td>{l.supplier || '—'}</td><td className="right">{fmtNum(l.ordered_qty)}/{fmtNum(l.qty)}</td></tr><tr className="po-line-files"><td /><td colSpan={4}><PrFiles id={id} lineId={l.id} /></td></tr></Fragment>)}</tbody></table>{prices && <div className="po-totals"><b>Tổng ước tính: {fmtMoney(h.total)}</b></div>}{doc.pos.length > 0 && <div className="pr-linked-orders"><h3>Đơn mua hàng (PO)</h3>{doc.pos.map((po: Row) => <div className="quote-pr-row" key={po.id}><Link to={`/purchasing/po/${po.id}`}>{po.code}</Link><Badge value={po.status} /></div>)}</div>}</>}
      {tab === 'quotes' && prices && <QuoteCompare pr={h} lines={lines} onChange={() => { void load() }} />}
      {tab === 'history' && <><h3>Lịch sử</h3><div className="po-event-list">{doc.events.map((e: Row) => <div key={e.id}><Icon name="history_baseline" size={18} /><div><b>{EVENTS[e.action] || e.action}</b><div className="muted">{e.actor || 'Hệ thống'} · {fmtDateTime(e.at)}</div>{e.note && <p>{e.note}</p>}</div></div>)}</div><h3>Thảo luận</h3><div className="po-comments">{doc.comments.map((c: Row) => <div key={c.id}><b>{c.author}</b><small className="muted">{fmtDateTime(c.at)}</small><p>{c.body}</p></div>)}</div><textarea aria-label="Nội dung thảo luận" placeholder="Viết bình luận…" value={comment} onChange={e => setComment(e.target.value)} rows={3} /><div className="row"><span className="spacer" /><button className="btn primary" disabled={busy || !comment.trim()} onClick={addComment}>Gửi</button></div></>}
    </div></section><aside className="po-detail-aside"><section className="panel"><h3>Thông tin chung</h3><dl>{details.map(([label, value]) => <Fragment key={label}><dt>{label}</dt><dd>{value || '—'}</dd></Fragment>)}</dl></section><section className="panel"><div className="row between"><h3>Phê duyệt{round > 1 ? ` · lượt ${round}` : ''}</h3>{round > 1 && <button className="link-btn" onClick={() => setEarlier(v => !v)}>{earlier ? 'Lượt hiện tại' : 'Lượt trước'}</button>}</div>{steps.length ? <div className="po-approval-list">{steps.map(s => <div key={s.id}><div className="row between"><b>{s.level}. {s.role_name}</b><Badge value={s.status} /></div>{s.decider && <div className="muted">{s.decider} · {fmtDateTime(s.decided_at)}</div>}{s.comment && <p>{s.comment}</p>}</div>)}</div> : <p className="muted small">Chưa gửi duyệt. Các cấp duyệt dự kiến xem ở lưu đồ phía trên.</p>}</section><QuoteCollaboration id={id} kind="pr" /><section className="panel"><PrFiles id={id} /></section></aside></div>
    {dialog && dialog !== 'print' && <Modal title={`${dialog === 'approve' ? 'Duyệt' : dialog === 'reject' ? 'Từ chối' : 'Hủy'} ${h.code}`} onClose={() => !busy && setDialog(null)} footer={<><button className="btn" disabled={busy} onClick={() => setDialog(null)}>Hủy</button><button className={`btn ${dialog === 'approve' ? 'primary' : 'danger'}`} disabled={busy || dialog !== 'approve' && !reason.trim()} onClick={() => action(dialog)}>{dialog === 'approve' ? 'Duyệt' : dialog === 'reject' ? 'Từ chối' : 'Hủy PR'}</button></>}><ErrorBox error={error} /><Field label={dialog === 'approve' ? 'Ý kiến (tùy chọn)' : dialog === 'reject' ? 'Lý do từ chối' : 'Lý do hủy'}><textarea value={reason} onChange={e => setReason(e.target.value)} rows={4} /></Field></Modal>}
    {dialog === 'print' && <QuotePrint kind="pr" head={h} lines={lines} onClose={() => setDialog(null)} />}
  </div>
}
