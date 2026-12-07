import { useEffect, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { ErrorBox } from '../components/ui'
import { Icon } from '../config/icons'
import { useAuth } from '../lib/auth'
import { useDocumentCode } from '../lib/documentCode'
import { fmtDateTime, fmtMoney, fmtNum } from '../lib/format'
import { supabase, translateError } from '../lib/supabase'
import type { Row } from '../components/ListPage'
import './stock.css'

export function StockBadge({ value }: { value: string }) {
  return <span className={`badge badge-${value === 'out' ? 'red' : value === 'low' ? 'amber' : 'green'}`} data-status={value}>● {value === 'out' ? 'Hết hàng' : value === 'low' ? 'Dưới tối thiểu' : 'Đủ'}</span>
}

export function StockDetail() {
  const { id } = useParams(), [params] = useSearchParams(), { can } = useAuth()
  const [data, setData] = useState<Row | null>(null), [error, setError] = useState<string | null>(null), [revision, setRevision] = useState(0)
  const warehouse = params.get('wh') || null
  useDocumentCode(data?.material.code)
  useEffect(() => {
    let live = true
    setData(null); setError(null)
    void supabase.rpc('stock_detail', { p_material: id, p_wh: warehouse }).then(({ data, error }) => {
      if (!live) return
      if (error) setError(translateError(error.message)); else setData(data)
    })
    return () => { live = false }
  }, [id, warehouse, revision])
  if (error) return <div className="page"><ErrorBox error={error} /><button className="btn" onClick={() => setRevision(r => r + 1)}>Thử lại</button></div>
  if (!data) return <div className="loading">Đang tải…</div>
  const m = data.material, quantity = (n: number | null) => n == null ? '—' : `${fmtNum(n)} ${m.unit || ''}`
  const kinds: Record<string, string> = { receipt: 'Nhập kho', issue: 'Xuất kho', transfer: 'Điều chuyển', stocktake: 'Điều chỉnh kiểm kê' }
  return <div className="page stock-detail">
    <section className="panel stock-detail-head">
      <Link className="icon-btn" to="/warehouse/stock" aria-label="Quay lại"><Icon name="arrow_back_baseline" size={20} /></Link>
      <div className="stock-head-content"><div className="row gap"><span className="muted">{m.code}</span><StockBadge value={m.stock_status} /><span className="spacer" />
        <Link className="btn sm" to={`/materials/${m.id}`}>Mở vật tư</Link><Link className="btn primary sm" to={`/warehouse/trace?material=${m.id}`}>Xem truy vết</Link></div>
        <h1>{m.name}</h1><div className="stock-unit"><span className="muted">Đơn vị</span><div>{m.unit || '—'}</div></div>
      </div>
    </section>
    <section className="panel"><h3>Số lượng</h3><dl className="stock-metrics">
      <div><dt>Tồn thực</dt><dd>{quantity(m.on_hand)}</dd></div><div><dt>Khả dụng</dt><dd>{quantity(m.available)}</dd></div>
      <div><dt>Đã đặt chỗ</dt><dd>{quantity(m.reserved)}</dd></div><div><dt>Tối thiểu</dt><dd>{quantity(m.min_stock)}</dd></div>
      <div><dt>Tối đa</dt><dd>{quantity(m.max_stock)}</dd></div>{can('prices') && <div><dt>Giá trị tồn</dt><dd>{fmtMoney(m.stock_value)}</dd></div>}
    </dl></section>
    <section className="panel"><h3>Tồn từng kho</h3><dl className="stock-metrics single">{data.balances.map((w: Row) => <div key={w.id}><dt>{w.name}</dt><dd>{quantity(w.qty)} · đặt chỗ {fmtNum(w.reserved)}</dd></div>)}</dl>{!data.balances.length && <p className="muted">Không có</p>}</section>
    <section className="panel"><h3>Lô / serial đang tồn</h3>{!data.lots.length ? <p className="muted">Không có</p> : <dl className="stock-metrics single">{data.lots.map((l: Row, i: number) => <div key={i}><dt>{l.warehouse}</dt><dd>{[l.lot_no, l.serial_no, l.heat_no].filter(Boolean).join(' · ')} · {quantity(l.qty)}</dd></div>)}</dl>}</section>
    <section className="panel"><h3>Đang dùng trong dự án</h3>{!data.projects.length ? <p className="muted">Chưa có dự án nào đang giữ vật tư này</p> : data.projects.map((p: Row) => <div className="stock-project" key={p.id}><Link to={`/orders/${p.id}`}>{p.code} · {p.name}</Link><span>{quantity(p.qty)}</span></div>)}</section>
    <section className="panel"><h3>Đang đặt mua</h3><strong className="stock-ordered">{quantity(data.on_order)}</strong></section>
    <section className="panel"><h3>Giao dịch gần nhất</h3>{!data.transactions.length ? <p className="muted">Chưa có giao dịch</p> : <div className="stock-transactions">{data.transactions.map((t: Row) => <div key={t.id}>
      <div><b>{kinds[t.source] || t.source}</b>{t.doc_id && <Link to={`/warehouse/docs/${t.doc_id}`}>{t.doc_no}</Link>}<span className={t.qty > 0 ? 'ok-text' : 'danger-text'}>{t.qty > 0 ? '+' : ''}{quantity(t.qty)}</span><span>{t.warehouse}</span></div>
      <small className="muted">{[fmtDateTime(t.at), t.created_by_name, t.lot_no && `Lô ${t.lot_no}`, t.serial_no, t.reason].filter(Boolean).join(' · ')}</small>
    </div>)}</div>}</section>
  </div>
}
