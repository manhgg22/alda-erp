import { useEffect, useMemo, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { ListPage, type Column, type ListConfig, type Row } from '../components/ListPage'
import { ErrorBox, Tabs } from '../components/ui'
import { StockBadge } from './StockDetail'
import { Icon } from '../config/icons'
import { useAuth } from '../lib/auth'
import { supabase, translateError } from '../lib/supabase'
import { fmtMoney, fmtNum, todayVN } from '../lib/format'
import './stock.css'

export function StockPage() {
  const { can } = useAuth(), [params, setParams] = useSearchParams(), nav = useNavigate()
  const [warehouses, setWarehouses] = useState<Row[]>([]), [departments, setDepartments] = useState<Row[]>([]), [factories, setFactories] = useState<Row[]>([])
  const [error, setError] = useState<string | null>(null), [warehouse, setWarehouse] = useState(''), [byWarehouse, setByWarehouse] = useState(false)
  const [node, setNode] = useState('all:'), prices = can('prices')
  const tab = ['movement', 'bins'].includes(params.get('tab') || '') ? params.get('tab')! : 'now'
  useEffect(() => {
    void Promise.all([supabase.from('warehouses').select('id,code,name,department_id').order('code'), supabase.from('departments').select('id,code,name,factory_id').order('name'), supabase.from('factories').select('id,code,name').order('name')]).then(([w, d, f]) => {
      const failure = w.error || d.error || f.error
      if (failure) setError(translateError(failure.message))
      setWarehouses(w.data || []); setDepartments(d.data || []); setFactories(f.data || [])
    })
  }, [])
  const cfg = useMemo<ListConfig>(() => {
    const [level, nodeId] = node.split(':')
    const numeric = (key: string, label: string): Column => ({ key, label, type: 'num', align: 'right', width: 140 })
    const base: ListConfig = { crumb: ['Kho', 'Tồn kho', tab], module: 'warehouse.stock', source: `stock-${tab}`, readOnly: true, selectable: false, ownerScopes: false, exportAllowed: true,
      emptyIcon: 'assignment_turned_in_outlined', searchKeys: ['code', 'name'], order: { col: 'code', asc: true }, columns: [] }
    if (tab === 'now') return { ...base,
      filteredKpis: true, extraFilterCount: !byWarehouse && warehouse ? 1 : 0, resetFilters: () => setWarehouse(byWarehouse ? warehouses[0]?.id || '' : ''),
      rowPath: r => `/warehouse/stock/${r.id}${warehouse ? `?wh=${warehouse}` : ''}`,
      menuActions: [{ label: 'Hàng chưa có vị trí', icon: 'place_outlined', onClick: () => nav(`/warehouse/locations?view=stock&missing=1${warehouse ? `&wh=${warehouse}` : ''}`) }],
      loadRows: async () => { const r = await supabase.rpc('stock_snapshot', { p_wh: warehouse || null }); if (r.error) throw new Error(translateError(r.error.message)); return r.data },
      toolbarExtra: <><div className="seg stock-group"><button className={!byWarehouse ? 'on' : ''} onClick={() => setByWarehouse(false)}>Theo vật tư</button><button className={byWarehouse ? 'on' : ''} onClick={() => { setByWarehouse(true); if (!warehouse) setWarehouse(warehouses[0]?.id || '') }}>Theo kho</button></div>{byWarehouse && <select aria-label="Kho đang xem" value={warehouse} onChange={e => setWarehouse(e.target.value)}>{warehouses.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}</select>}</>,
      filterExtra: !byWarehouse && <select aria-label="Tất cả kho" value={warehouse} onChange={e => setWarehouse(e.target.value)}><option value="">Tất cả kho</option>{warehouses.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}</select>,
      filters: [{ key: 'category_id', label: 'Tất cả danh mục' }, { key: 'stock_status', label: 'Mọi cảnh báo', options: [{ value: 'ok', label: 'Đủ hàng' }, { value: 'low', label: 'Dưới tối thiểu' }, { value: 'out', label: 'Hết hàng' }] }],
      kpis: [{ label: 'Dưới mức tối thiểu', iconName: 'trending_down_baseline', tone: 'amber', count: rows => rows.filter(r => r.stock_status === 'low').length }, { label: 'Hết hàng', iconName: 'remove_shopping_cart_outlined', tone: 'red', count: rows => rows.filter(r => r.stock_status === 'out').length }, ...(prices ? [{ label: 'Tổng giá trị tồn (bình quân gia quyền)', iconName: 'account_balance_wallet_outlined' as const, tone: 'teal', count: (rows: Row[]) => fmtMoney(rows.reduce((s, r) => s + Number(r.stock_value), 0)) }] : [])],
      columns: [{ key: 'code', label: 'Mã hàng', width: 140, render: r => <span className="pr-code">{r.code}</span> }, { key: 'name', label: 'Tên hàng', width: 220, render: r => <div className="stock-material-name">{r.name}{r.category_name && <small>{r.category_name}</small>}</div> }, { key: 'class1', label: 'Loại vật tư', render: r => r.class1 ? <><span className="stock-class-dot" />{r.class1}</> : '—' }, { key: 'class2', label: 'Nhóm vật tư' }, { key: 'class3', label: 'Nhóm mua' }, { key: 'warehouse', label: 'Kho chứa', width: 160 }, { key: 'unit', label: 'ĐVT' }, numeric('on_hand', 'Tồn thực tế'), { ...numeric('pending_out', 'Chờ xuất'), render: r => r.pending_out ? <span className="stock-waiting">{fmtNum(r.pending_out)}</span> : '—' }, { ...numeric('available', 'Khả dụng'), render: r => <span className={r.available <= 0 ? 'danger-text' : 'ok-text'}>{fmtNum(r.available)}</span> }, numeric('min_stock', 'Tối thiểu'), ...(prices ? [{ key: 'stock_value', label: 'Giá trị tồn', type: 'num' as const, align: 'right' as const }] : []), { key: 'stock_status', label: 'Trạng thái', render: r => <StockBadge value={r.stock_status} /> }],
      emptyText: 'Chưa có vật tư nào trong kho',
    }
    if (tab === 'movement') return { ...base, filterButton: false, dateField: 'at', initialFrom: todayVN().slice(0, 8) + '01', filters: [],
      loadRows: async (from, to) => { const r = await supabase.rpc('stock_node_report', { p_level: level, p_id: nodeId || null, p_from: from, p_to: to }); if (r.error) throw new Error(translateError(r.error.message)); return r.data.rows },
      columns: [{ key: 'code', label: 'Mã', width: 140 }, { key: 'name', label: 'Vật tư', width: 240 }, { key: 'unit', label: 'ĐVT', width: 90 }, numeric('opening', 'Tồn đầu'), numeric('qty_in', 'Nhập'), numeric('qty_out', 'Xuất'), numeric('transfer_in', 'Chuyển đến'), numeric('transfer_out', 'Chuyển đi'), numeric('adjustment', 'Điều chỉnh'), numeric('closing', 'Tồn cuối'), ...(prices ? [numeric('closing_value', 'Giá trị tồn cuối')] : [])], emptyText: 'Không có phát sinh hay tồn trong phạm vi và kỳ này' }
    return { ...base, filterButton: false, filters: [],
      loadRows: async () => { const r = await supabase.rpc('stock_node_bins', { p_level: level, p_id: nodeId || null }); if (r.error) throw new Error(translateError(r.error.message)); return r.data },
      columns: [{ key: 'bin', label: 'Vị trí', width: 160 }, { key: 'warehouse', label: 'Kho', width: 200 }, { key: 'code', label: 'Mã', width: 140 }, { key: 'name', label: 'Vật tư', width: 240 }, { key: 'lot', label: 'Lô / mã tấm', width: 180, value: r => r.lot_no || r.serial_no, render: r => r.lot_no || r.serial_no || '—' }, numeric('qty', 'Số lượng')], emptyText: 'Không có hàng trong phạm vi này' }
  }, [tab, warehouse, byWarehouse, warehouses, node, prices, nav])
  const nodeButton = (level: string, row: Row, depth: number) => <button key={level + row.id} className={node === `${level}:${row.id}` ? 'active' : ''} style={{ paddingLeft: 12 + depth * 18 }} onClick={() => setNode(`${level}:${row.id}`)}><Icon name={level === 'warehouse' ? 'warehouse_outlined' : 'account_tree_outlined'} size={18} /><span>{row.name}<small>{row.code}</small></span></button>
  const departmentNode = (d: Row, depth: number) => <div key={d.id}>{nodeButton('department', d, depth)}{warehouses.filter(w => w.department_id === d.id).map(w => nodeButton('warehouse', w, depth + 1))}</div>
  return <div className="page stock-page"><Tabs items={['Tồn hiện tại', 'Nhập – xuất – tồn', 'Theo vị trí'].map((label, i) => ({ label, active: ['now', 'movement', 'bins'][i] === tab, onClick: () => setParams(i ? { tab: ['now', 'movement', 'bins'][i] } : {}) }))} /><ErrorBox error={error} /><div className={tab === 'now' ? '' : 'stock-with-tree'}>{tab !== 'now' && <aside className="panel stock-tree"><button className={node === 'all:' ? 'active' : ''} onClick={() => setNode('all:')}><Icon name="account_tree_outlined" size={18} />Toàn công ty</button>{factories.map(f => <div key={f.id}>{nodeButton('factory', f, 0)}{departments.filter(d => d.factory_id === f.id).map(d => departmentNode(d, 1))}</div>)}{departments.filter(d => !d.factory_id).map(d => departmentNode(d, 0))}{warehouses.filter(w => !w.department_id).map(w => nodeButton('warehouse', w, 0))}</aside>}<ListPage cfg={cfg} /></div></div>
}
