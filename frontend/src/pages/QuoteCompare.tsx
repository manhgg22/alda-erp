import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { supabase, translateError } from '../lib/supabase'
import { fmtDate, fmtMoney, fmtNum, todayVN } from '../lib/format'
import { useAuth } from '../lib/auth'
import { Badge, ErrorBox, Modal } from '../components/ui'
import { Icon } from '../config/icons'
import type { Row } from '../components/ListPage'
import { PurchaseForm } from './PurchaseForm'
import { PrFiles } from '../components/PrFiles'

export function QuoteCompare({ pr, lines, onChange }: { pr: Row; lines: Row[]; onChange: () => void }) {
  const { can } = useAuth(), nav = useNavigate()
  const [comparison, setComparison] = useState<Row | null>(null), [error, setError] = useState<string | null>(null), [busy, setBusy] = useState(false)
  const [chosen, setChosen] = useState<Record<string, string>>({}), [form, setForm] = useState<string | null>(null)
  const [dialog, setDialog] = useState<'request' | 'link' | 'reason' | 'unlink' | null>(null), [options, setOptions] = useState<Row[]>([]), [selected, setSelected] = useState<string[]>([])
  const [unlinkTarget, setUnlinkTarget] = useState<Row | null>(null)
  const [reason, setReason] = useState(''), [query, setQuery] = useState(''), [notice, setNotice] = useState('')
  const inFlight = useRef(false), requestId = useRef(crypto.randomUUID())
  const editable = can('purchasing', 'edit'), canSelect = editable && ['approved', 'ordering'].includes(pr.status)
  const load = useCallback(async () => {
    setComparison(null)
    const { data, error: e } = await supabase.rpc('quote_compare', { p_pr: pr.id })
    if (e) setError(translateError(e.message)); else { setComparison(data); setError(null) }
  }, [pr.id])
  useEffect(() => { void load() }, [load])
  const changeChoice = (value: Record<string, string>) => { setChosen(value); requestId.current = crypto.randomUUID() }
  async function open(mode: 'request' | 'link') {
    setError(null); setSelected([]); setQuery('')
    const result = mode === 'request' ? await supabase.from('partners_v').select('id,code,name').eq('active', true).in('kind', ['supplier', 'both']).order('name') : await supabase.from('quotations_v').select('*').neq('status', 'cancelled').order('created_at', { ascending: false })
    if (result.error) { setError(translateError(result.error.message)); return }
    setOptions(result.data ?? []); setDialog(mode)
  }
  async function saveDialog() {
    if (inFlight.current) return
    inFlight.current = true; setBusy(true); setError(null)
    try {
      if (dialog === 'request') {
        const r = await supabase.rpc('quote_request', { p_pr: pr.id, p_suppliers: selected }); if (r.error) throw r.error
        setNotice(r.data.length ? `Đã tạo ${r.data.length} yêu cầu báo giá` : 'Các nhà cung cấp này đã có báo giá đang mở')
      } else {
        for (const id of selected) {
          const quote = options.find(q => q.id === id)!
          const r = await supabase.rpc('quote_action', { p_id: id, p_action: 'link', p_expected_updated_at: quote.updated_at, p_payload: { pr_id: pr.id } }); if (r.error) throw r.error
        }
      }
      setDialog(null); await load(); onChange()
    } catch (e) { setError(translateError((e as Error).message)) }
    finally { inFlight.current = false; setBusy(false) }
  }
  async function unlink(quote: Row) {
    setBusy(true); setError(null)
    const r = await supabase.rpc('quote_action', { p_id: quote.id, p_action: 'unlink', p_expected_updated_at: quote.updated_at, p_payload: { pr_id: pr.id } })
    if (r.error) setError(translateError(r.error.message))
    else { setDialog(null); changeChoice(Object.fromEntries(Object.entries(chosen).filter(([, id]) => id !== quote.id))); await load(); onChange() }
    setBusy(false)
  }
  async function createOrders(selectionReason = reason) {
    if (inFlight.current) return
    inFlight.current = true; setBusy(true); setError(null)
    try {
      const { data, error: e } = await supabase.rpc('quote_select', { p_pr: pr.id, p_choices: Object.entries(chosen).map(([pr_line_id, quotation_id]) => ({ pr_line_id, quotation_id })), p_reason: selectionReason || null, p_request_id: requestId.current })
      if (e) throw e
      changeChoice({}); setDialog(null); onChange(); await load()
      if (data.length === 1) nav(`/purchasing/po/${data[0]}`)
      else setNotice(`Đã tạo ${data.length} PO nháp`)
    } catch (e) { setError(translateError((e as Error).message)) }
    finally { inFlight.current = false; setBusy(false) }
  }
  async function copyRequest() {
    const content = `Yêu cầu báo giá cho ${pr.code} - ${pr.title}\nNgày cần hàng: ${fmtDate(pr.need_date)}\n\n` + lines.filter(l => l.qty > l.ordered_qty).map(l => `- ${l.code ? l.code + ' · ' : ''}${l.name}: ${(l.qty - l.ordered_qty).toFixed(3)} ${l.unit}\n`).join('')
    try { await navigator.clipboard.writeText(content); setNotice('Đã sao chép nội dung yêu cầu báo giá') } catch (e) { setError((e as Error).message) }
  }
  if (form) return <div className="pr-quote-form"><PurchaseForm kind="quote" document={form} initialPrIds={[pr.id]} onClose={() => { setForm(null); void load(); onChange() }} /></div>
  if (!comparison) return <><ErrorBox error={error} />{!error && <div className="loading">Đang tải…</div>}</>
  const quotes = comparison.quotes as Row[], rows = comparison.lines as Row[], cells = comparison.cells as Row[]
  const cell = (qid: string, lid: string) => cells.find(c => c.quotation_id === qid && c.pr_line_id === lid)
  const minimum = (lid: string) => Math.min(...cells.filter(c => c.pr_line_id === lid && c.unit_price != null).map(c => c.unit_price))
  const available = (q: Row, l: Row) => canSelect && l.remaining > 0 && !['requested', 'expired', 'cancelled'].includes(q.status) && (!q.valid_until || q.valid_until >= todayVN()) && cell(q.id, l.id)?.unit_price != null
  const submitChoices = () => { setReason(''); if (Object.entries(chosen).some(([lid, qid]) => cell(qid, lid)?.unit_price > minimum(lid))) setDialog('reason'); else void createOrders('') }
  return <div className="pr-quote-compare"><ErrorBox error={error} />{notice && <p role="status" className="quote-valid">{notice}</p>}
    {editable && <div className="row gap-s wrap pr-quote-toolbar"><button className="btn primary" onClick={() => setForm('new')}><Icon name="post_add_baseline" size={18} />Khai báo báo giá NCC</button><button className="btn" onClick={() => open('link')}><Icon name="add_link_baseline" size={18} />Gắn báo giá có sẵn</button><button className="btn" onClick={() => open('request')}><Icon name="send_outlined" size={18} />Tạo phiếu xin báo giá</button><button className="btn" onClick={copyRequest}><Icon name="content_copy_baseline" size={18} />Sao chép nội dung yêu cầu</button>{Object.keys(chosen).length > 0 && <button className="btn primary" disabled={busy} onClick={submitChoices}>Tạo PO từ lựa chọn ({Object.keys(chosen).length} dòng)</button>}</div>}
    <p className="muted small">{canSelect ? 'Ô tô xanh nhạt là giá thấp nhất của dòng. Bấm một ô giá (hoặc "Chọn cả báo giá") để chọn nhà cung cấp cho dòng, rồi bấm "Tạo PO từ lựa chọn".' : 'Khai báo báo giá NCC gửi về (hoặc gắn báo giá tổng đã có), đính kèm báo giá gốc / bảng so sánh, rồi gửi duyệt PR. Báo giá có vật tư trùng dòng PR tự vào bảng so sánh. PR được duyệt mới chọn giá để tạo PO.'}</p>
    <section className="panel quote-section"><h3>Hồ sơ báo giá & so sánh giá</h3><PrFiles id={pr.id} category="comparison" /><h4>Báo giá nhà cung cấp</h4>{quotes.length ? quotes.map(q => <div className="quote-pr-row" key={q.id}><Link to={`/purchasing/quotes/${q.id}`}>{q.code} · {q.supplier}</Link><Badge value={q.status} /><span className="muted">{q.files} tệp</span></div>) : <p className="muted">Chưa có báo giá. Dùng "Khai báo báo giá NCC" hoặc "Gắn báo giá có sẵn" ở trên.</p>}</section>
    {quotes.length ? <div className="pr-compare-scroll"><table className="pr-compare-table"><thead><tr><th>Vật tư</th><th>SL còn</th><th>Giá gần nhất</th>{quotes.map(q => <th key={q.id}><Link to={`/purchasing/quotes/${q.id}`}>{q.supplier}</Link><small>{q.code}{q.supplier_ref && ` · #${q.supplier_ref}`}{q.files > 0 && ` · ${q.files} tệp`}</small><Badge value={q.status} /><small>Hiệu lực: {fmtDate(q.valid_until)}</small>{editable && <div className="row"><button className="link-btn" disabled={busy} onClick={() => setForm(q.id)}>Sửa giá</button><button className="icon-btn" title="Bỏ khỏi PR này" disabled={busy} onClick={() => { setUnlinkTarget(q); setDialog('unlink') }}><Icon name="link_off_baseline" size={16} /></button></div>}{canSelect && <button className="link-btn" disabled={busy} onClick={() => changeChoice({ ...chosen, ...Object.fromEntries(rows.filter(l => available(q, l)).map(l => [l.id, q.id])) })}>Chọn cả báo giá</button>}</th>)}</tr></thead><tbody>{rows.map(l => <tr key={l.id}><td>{l.code && `${l.code} · `}{l.name}</td><td>{fmtNum(l.remaining)} {l.unit}</td><td>{fmtNum(l.last_price)}</td>{quotes.map(q => { const c = cell(q.id, l.id); return <td key={q.id} className={`${c?.unit_price === minimum(l.id) ? 'lowest' : ''} ${chosen[l.id] === q.id ? 'chosen' : ''}`}><button disabled={busy || !available(q, l)} onClick={() => { const next = { ...chosen }; if (next[l.id] === q.id) delete next[l.id]; else next[l.id] = q.id; changeChoice(next) }}>{c?.unit_price == null ? '—' : <>{fmtNum(c.unit_price)}<small>thuế {fmtNum(c.tax_rate)}%</small>{chosen[l.id] === q.id && <Icon name="check_baseline" size={16} />}</>}</button></td> })}</tr>)}{[['Tổng (gồm thuế)', 'total'], ['Thời gian giao', 'lead'], ['Điều khoản thanh toán', 'payment']].map(([label, key]) => <tr key={key}><td colSpan={3}>{label}</td>{quotes.map(q => <td key={q.id}>{key === 'lead' ? q.lead_time_days == null ? '—' : `${q.lead_time_days} ngày` : key === 'payment' ? q.payment_terms || '—' : fmtMoney(rows.reduce((sum, l) => { const c = cell(q.id, l.id); return sum + (c?.unit_price == null ? 0 : (c.qty_offered ?? l.remaining) * c.unit_price * (1 + c.tax_rate / 100)) }, 0))}</td>)}</tr>)}</tbody></table></div> : <div className="empty muted">Chưa có báo giá. Bấm "Khai báo báo giá NCC" để nhập báo giá nhận qua email/Zalo/giấy, hoặc "Gắn báo giá có sẵn".</div>}
    {(dialog === 'link' || dialog === 'request') && <Modal title={dialog === 'request' ? 'Tạo phiếu xin báo giá' : 'Gắn báo giá có sẵn'} onClose={() => !busy && setDialog(null)} footer={<><button className="btn" disabled={busy} onClick={() => setDialog(null)}>Hủy</button><button className="btn primary" disabled={busy || !selected.length} onClick={saveDialog}>{dialog === 'request' ? 'Tạo phiếu' : 'Gắn báo giá'}</button></>}><ErrorBox error={error} /><input aria-label="Tìm nhà cung cấp hoặc báo giá" placeholder="Tìm…" value={query} onChange={e => setQuery(e.target.value)} /><div className="checklist">{options.filter(o => (dialog === 'request' || !quotes.some(q => q.id === o.id)) && `${o.code} ${o.name || o.supplier_name}`.toLocaleLowerCase('vi').includes(query.toLocaleLowerCase('vi'))).map(o => <label key={o.id}><input type="checkbox" checked={selected.includes(o.id)} onChange={e => setSelected(v => e.target.checked ? [...v, o.id] : v.filter(id => id !== o.id))} />{o.code} · {o.name || o.supplier_name}</label>)}</div></Modal>}
    {dialog === 'unlink' && unlinkTarget && <Modal title={`Bỏ liên kết ${unlinkTarget.code}?`} onClose={() => !busy && setDialog(null)} footer={<><button className="btn" disabled={busy} onClick={() => setDialog(null)}>Hủy</button><button className="btn danger" disabled={busy} onClick={() => unlink(unlinkTarget)}>Bỏ liên kết</button></>}><ErrorBox error={error} /><p>Báo giá sẽ không còn xuất hiện trong bảng so sánh giá của {pr.code}. Gắn lại lúc nào cũng được.</p></Modal>}
    {dialog === 'reason' && <Modal title="Không chọn giá thấp nhất" onClose={() => !busy && setDialog(null)} footer={<><button className="btn" disabled={busy} onClick={() => setDialog(null)}>Hủy</button><button className="btn primary" disabled={busy} onClick={() => createOrders()}>Tạo PO</button></>}><ErrorBox error={error} /><textarea aria-label="Lý do chọn nhà cung cấp" placeholder="Lý do chọn nhà cung cấp này (người duyệt sẽ thấy)" value={reason} onChange={e => setReason(e.target.value)} /></Modal>}
  </div>
}
