import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Icon } from '../config/icons'
import { ErrorBox } from '../components/ui'
import type { Row } from '../components/ListPage'
import { fmtNum } from '../lib/format'
import { supabase, translateError } from '../lib/supabase'
import './stock.css'

export function StockLocations() {
  const [params, setParams] = useSearchParams(), [warehouses, setWarehouses] = useState<Row[]>([]), [warehouse, setWarehouse] = useState(params.get('wh') || '')
  const [locations, setLocations] = useState<Row[]>([]), [rows, setRows] = useState<Row[]>([]), [error, setError] = useState<string | null>(null), [loading, setLoading] = useState(true)
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set()), [query, setQuery] = useState(''), [retry, setRetry] = useState(0)
  const stock = params.get('view') === 'stock', missing = params.get('missing') === '1'
  useEffect(() => {
    let live = true
    void supabase.from('warehouses').select('id,code,name').eq('active', true).order('code').then(({ data, error }) => {
      if (!live) return
      if (error) { setError(translateError(error.message)); setLoading(false) }
      else { setWarehouses(data || []); setWarehouse(w => w || data?.[0]?.id || ''); if (!data?.length) setLoading(false) }
    })
    return () => { live = false }
  }, [retry])
  useEffect(() => {
    if (!warehouse) return
    let live = true
    setLoading(true); setError(null); setRows([]); setLocations([])
    void Promise.all([supabase.rpc('location_list', { p_wh: warehouse }), stock ? supabase.rpc('stock_location_rows', { p_wh: warehouse, p_missing: missing }) : Promise.resolve({ data: [], error: null })]).then(([l, r]) => {
      if (!live) return
      if (l.error || r.error) setError(translateError((l.error || r.error)!.message))
      else { setLocations(l.data || []); setRows(r.data || []) }
      setLoading(false)
    })
    return () => { live = false }
  }, [warehouse, stock, missing, retry])
  const update = (key: string, value: string) => { const next = new URLSearchParams(params); if (value) next.set(key, value); else next.delete(key); setParams(next) }
  const branch = (parent: string | null, depth = 0): React.ReactNode => locations.filter(l => l.parent_id === parent).map(l => {
    const children = locations.some(x => x.parent_id === l.id), closed = collapsed.has(l.id)
    return <div key={l.id}><div className="location-branch" style={{ paddingLeft: 12 + depth * 22 }}><span className="location-expand">{children && <button className="icon-btn" title={closed ? 'Mở' : 'Thu gọn'} onClick={() => setCollapsed(s => { const n = new Set(s); if (closed) n.delete(l.id); else n.add(l.id); return n })}><Icon name={closed ? 'chevron_right_baseline' : 'expand_more_baseline'} size={18} /></button>}</span><Icon name="place_outlined" size={18} /><span>{l.code} <span className="muted">{l.name}</span></span><span className="spacer" />{!l.active ? <span className="muted">Ngừng dùng</span> : l.items > 0 && <span className="muted small">{l.items} mục hàng</span>}</div>{!closed && branch(l.id, depth + 1)}</div>
  })
  const filtered = rows.filter(r => `${r.code} ${r.name} ${r.lot_no || ''} ${r.heat_no || ''}`.toLocaleLowerCase('vi').includes(query.trim().toLocaleLowerCase('vi')))
  return <div className="page location-page"><div className="location-controls"><div className="location-warehouse"><Icon name="warehouse_outlined" size={18} /><select aria-label="Kho đang xem" value={warehouse} onChange={e => { setWarehouse(e.target.value); update('wh', e.target.value) }}>{warehouses.map(w => <option key={w.id} value={w.id}>{w.code} · {w.name}</option>)}</select></div>
    <div className="seg"><button className={!stock ? 'on' : ''} onClick={() => update('view', '')}>Sơ đồ vị trí</button><button className={stock ? 'on' : ''} onClick={() => update('view', 'stock')}>Hàng theo vị trí</button></div>
    {stock && <><button className={`btn sm location-missing${missing ? ' selected' : ''}`} aria-pressed={missing} onClick={() => update('missing', missing ? '' : '1')}>{missing && <Icon name="check_baseline" size={16} />}Chỉ hàng chưa có vị trí</button><label className="location-search"><Icon name="search_baseline" size={18} /><input aria-label="Tìm mã, tên, heat" placeholder="Tìm mã, tên, heat" value={query} onChange={e => setQuery(e.target.value)} /></label></>}
  </div><ErrorBox error={error} />{error && <button className="btn" onClick={() => setRetry(n => n + 1)}>Thử lại</button>}<section className="panel location-content">{loading ? <div className="loading">Đang tải…</div> : error ? null : !warehouse ? <div className="empty">Chưa có kho</div> : stock ? filtered.length ? filtered.map((r, i) => <div key={i} className="location-stock-row"><div>{r.lot_no && `${r.lot_no} · `}{r.code} {r.name}<div className="muted small">{fmtNum(r.qty)} {r.unit}{r.heat_no && ` · Heat ${r.heat_no}`}</div></div><span className={r.location ? 'muted' : 'location-unassigned'}>{r.location || 'Chưa có vị trí'}</span></div>) : <div className="empty"><Icon name="place_outlined" size={32} /><p>{query ? 'Không có hàng phù hợp' : missing ? 'Mọi hàng trong kho đã có vị trí' : 'Kho này chưa có hàng'}</p></div> : locations.length ? branch(null) : <div className="empty"><Icon name="place_outlined" size={32} /><p>Kho này chưa có vị trí</p></div>}</section></div>
}
