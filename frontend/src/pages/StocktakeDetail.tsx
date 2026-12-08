import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { Badge, ErrorBox } from '../components/ui'
import { QuotePrint } from '../components/QuotePrint'
import { QuoteCollaboration } from '../components/QuoteCollaboration'
import { Icon } from '../config/icons'
import { ErpStatus } from '../components/ErpStatus'
import { useDocumentCode } from '../lib/documentCode'
import { fmtDate, fmtDateTime, fmtNum } from '../lib/format'
import { supabase, translateError } from '../lib/supabase'
import type { Row } from '../components/ListPage'
import './purchase.css'
import './stock.css'

export function StocktakeDetail({ onEdit }: { onEdit?: () => void }) {
  const { id = '' } = useParams(), [data, setData] = useState<Row | null>(null), [error, setError] = useState<string | null>(null), [printing, setPrinting] = useState(false), [retry, setRetry] = useState(0)
  useDocumentCode(data?.head.code)
  useEffect(() => {
    let live = true
    setData(null); setError(null)
    void supabase.rpc('stocktake_detail', { p_id: id }).then(({ data, error }) => { if (live) { if (error) setError(translateError(error.message)); else setData(data) } })
    return () => { live = false }
  }, [id, retry])
  const download = async (f: Row) => {
    const r = await supabase.storage.from('stocktake-files').download(f.path)
    if (r.error) { setError(translateError(r.error.message)); return }
    const url = URL.createObjectURL(r.data), a = document.createElement('a'); a.href = url; a.download = f.name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  if (!data) return <div className="page">{error ? <><ErrorBox error={error} /><button className="btn" onClick={() => setRetry(n => n + 1)}>Thử lại</button></> : <div className="loading">Đang tải…</div>}</div>
  const h = data.head, complete = h.status === 'closed'
  return <div className="page count-detail"><ErrorBox error={error} /><ErpStatus status={h.status} doctype={h.erp_doctype} name={h.erp_name} error={h.erp_error} /><section className="panel count-head"><Link className="icon-btn" to="/warehouse/counts" aria-label="Quay lại"><Icon name="arrow_back_baseline" size={20} /></Link><div className="count-head-content"><div className="row gap-s"><span className="muted">Phiếu kiểm kê · {h.code}</span><Badge value={complete ? 'done' : h.status === 'counting' ? 'draft' : h.status} /><span className="spacer" />{data.can_edit && onEdit && <button className="btn sm" onClick={onEdit}>Sửa thông tin</button>}<button className="icon-btn" title="In phiếu (có mã QR)" onClick={() => setPrinting(true)}><Icon name="print_outlined" size={20} /></button></div><h1>Kiểm kê {h.warehouse}</h1><div className="count-metadata">{[['Ngày chứng từ', fmtDate(h.doc_date)], ['Lý do', h.reason || 'Kiểm kê định kỳ'], ['Số dòng kiểm', data.lines.length], ['Người lập', h.creator || '—']].map(([label, value]) => <div key={label}><span className="muted">{label}</span><div>{value}</div></div>)}</div></div></section>
    <section className="panel count-process"><span className={!complete ? 'current' : ''}><i />Nháp</span><hr /><span className={complete ? 'current' : ''}><i />Hoàn thành</span></section>
    <section className="panel count-section"><h3><span>1</span>Kho kiểm kê</h3><div className="count-warehouse"><div className="muted"><Icon name="warehouse_outlined" size={16} />Kho kiểm kê</div><p>{h.warehouse}</p><div className="muted">Người kiểm</div><p>{h.counter_name || '—'}</p></div></section>
    <section className="panel count-section"><h3><span>2</span>Kết quả kiểm đếm ({data.lines.length})</h3>{!data.lines.length ? <p className="muted small">Chưa có dòng nào</p> : <div className="table-wrap"><table><thead><tr><th>Vật tư</th><th>ĐVT</th><th className="right">Sổ sách</th><th className="right">Thực đếm</th><th className="right">Chênh lệch</th></tr></thead><tbody>{data.lines.map((l: Row) => <tr key={l.id}><td>{l.code} · {l.name}{l.bin && <small className="muted"> · {l.bin}</small>}</td><td>{l.unit}</td><td className="right">{fmtNum(l.system_qty)}</td><td className="right">{l.counted_qty == null ? '—' : fmtNum(l.counted_qty)}</td><td className={`right ${l.counted_qty != null && l.counted_qty < l.system_qty ? 'danger-text' : ''}`}>{l.counted_qty == null ? '—' : fmtNum(l.counted_qty - l.system_qty)}</td></tr>)}</tbody></table></div>}</section>
    <section className="panel count-section"><h3><span>3</span>Thông tin khác</h3><div className="count-note"><span className="muted">Ghi chú</span><span>{h.note || '—'}</span></div></section>
    <section className="panel count-section"><h3><span>4</span>Ảnh & tệp đính kèm ({data.files.length})</h3>{data.files.length ? data.files.map((f: Row) => <button className="link-btn" key={f.id} onClick={() => download(f)}><Icon name="attach_file_baseline" size={16} />{f.name}</button>) : <p className="muted small">Chưa có. Chụp ảnh hàng hóa, biên bản giao nhận, hóa đơn, phiếu cân… để lưu cùng phiếu.</p>}</section>
    <section className="panel count-events"><h3>Diễn biến</h3><div><i /><span>Lập phiếu<small>{h.creator || '—'} · {fmtDateTime(h.created_at)}</small></span></div>{complete && <div><i /><span>Hoàn thành<small>{h.closer || '—'} · {fmtDateTime(h.closed_at)}</small></span></div>}</section>
    <QuoteCollaboration id={id} kind="stocktake" />
    {printing && <QuotePrint kind="stocktake" head={h} lines={data.lines} onClose={() => setPrinting(false)} />}
  </div>
}
