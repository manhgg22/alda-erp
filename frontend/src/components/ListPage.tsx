import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase, translateError } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { daysAgoVN, fmtDate, fmtMoney, fmtNum, STATUS, todayVN } from '../lib/format'
import { Badge, Empty, ErrorBox, Kpis, Modal, PageHeader, Tabs } from './ui'
import { RecordForm, type FormField } from './RecordForm'
import { Icon, type IconName } from '../config/icons'
import { exportWorkbook, reconcileColumns, sortRows, textValue } from '../lib/table'

export type Row = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

export interface Column {
  key: string
  label: string
  type?: 'text' | 'date' | 'money' | 'num' | 'status' | 'code'
  align?: 'right' | 'center'
  render?: (r: Row) => ReactNode
  value?: (r: Row) => string | number | boolean | null | undefined
  width?: number
  required?: boolean
  permission?: string
}

export interface ListConfig {
  crumb: string[]
  module: string
  /** bảng hoặc view để đọc */
  source: string
  /** bảng để ghi (khi source là view) */
  table?: string
  select?: string
  columns: Column[]
  searchKeys: string[]
  order?: { col: string; asc?: boolean }
  /** có bộ lọc khoảng ngày (mặc định 90 ngày gần nhất) */
  dateField?: string
  kpis?: { label: string; icon?: string; iconName?: IconName; tone?: string; count: (rows: Row[]) => number | string }[]
  loadRows?: (from: string, to: string) => Promise<Row[]>
  toolbarExtra?: ReactNode
  filterExtra?: ReactNode
  ownerScopes?: boolean
  selectable?: boolean
  readOnly?: boolean
  exportAllowed?: boolean
  initialFrom?: string
  emptyIcon?: IconName
  filteredKpis?: boolean
  filterButton?: boolean
  extraFilterCount?: number
  resetFilters?: () => void
  menuActions?: { label: string; icon: IconName; onClick: () => void }[]
  tabs?: { label: string; to: string }[]
  /** bộ lọc cố định, vd [['doc_type','receipt']] */
  where?: [string, string][]
  /** tạo bằng form modal */
  form?: FormField[]
  formDefaults?: Record<string, unknown>
  createLabel?: string
  /** tạo bằng trang riêng */
  createPath?: string
  createPermission?: string
  rowPath?: (r: Row) => string
  emptyText?: string
  rowActions?: (r: Row, reload: () => void) => ReactNode
  ownerKey?: string
  filters?: { key: string; label: string; options?: { value: string; label: string }[] }[]
  /** cây danh mục bên trái (lọc theo node + con cháu) — giống bản gốc màn Vật tư */
  leftTree?: { source: string; parentKey?: string; labelKey?: string; sortKey?: string; filterKey: string; rootLabel: string; title?: string }
}

export function ListPage(props: { cfg: ListConfig; active?: string }) {
  const { profile } = useAuth()
  return <ListPageView key={`${profile?.id}:${props.cfg.crumb.join('/')}`} {...props} />
}

type TablePrefs = { order?: string[]; hidden?: string[]; widths?: Record<string, number>; pageSize?: number; wrap?: boolean }

function ListPageView({ cfg, active }: { cfg: ListConfig; active?: string }) {
  const { can, profile } = useAuth()
  const nav = useNavigate()
  const storageKey = `alda-table:${profile?.id}:${cfg.crumb.join('/')}`
  const [prefs, setPrefs] = useState<TablePrefs>(() => {
    try { return JSON.parse(localStorage.getItem(storageKey) || '{}') } catch { return {} }
  })
  const [rows, setRows] = useState<Row[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [q, setQ] = useState('')
  const [from, setFrom] = useState(cfg.initialFrom ?? daysAgoVN(90))
  const [to, setTo] = useState(todayVN())
  const [editing, setEditing] = useState<Row | null | undefined>(undefined) // undefined = đóng, null = tạo mới
  const [sort, setSort] = useState(cfg.order ?? { col: 'created_at', asc: false })
  const [showSearch, setShowSearch] = useState(false)
  const [showDates, setShowDates] = useState(false)
  const [popup, setPopup] = useState<'filter' | 'more' | 'pageSize' | null>(null)
  const [columnDraft, setColumnDraft] = useState<TablePrefs | null>(null)
  const [header, setHeader] = useState<{ key: string; x: number; y: number } | null>(null)
  const [headerText, setHeaderText] = useState('')
  const [filters, setFilters] = useState<Record<string, string>>({})
  const [columnFilters, setColumnFilters] = useState<Record<string, string>>({})
  const [tree, setTree] = useState<Row[]>([])
  const [treeSel, setTreeSel] = useState('')
  const [scope, setScope] = useState('all')
  const [page, setPage] = useState(0)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [dragged, setDragged] = useState<string | null>(null)
  const fetchVersion = useRef(0)
  const dmy = (s: string) => s.split('-').reverse().join('/')
  const available = cfg.columns.filter(c => !c.permission || can(c.permission))
  const order = reconcileColumns(available.map(c => c.key), prefs.order)
  const columns = order.map(key => available.find(c => c.key === key)!).filter(c => !prefs.hidden?.includes(c.key) || (c.required ?? available.indexOf(c) < 2))
  const pageSize = [10, 20, 50, 100].includes(prefs.pageSize ?? 20) ? prefs.pageSize ?? 20 : 20
  const ownerKey = cfg.ownerKey ?? (cfg.source === 'purchase_requests_v' ? 'requested_by' : 'created_by')

  useEffect(() => { localStorage.setItem(storageKey, JSON.stringify(prefs)) }, [prefs, storageKey])
  useEffect(() => {
    const dismiss = (e: KeyboardEvent) => { if (e.key === 'Escape') { setPopup(null); setHeader(null); setColumnDraft(null) } }
    window.addEventListener('keydown', dismiss)
    return () => window.removeEventListener('keydown', dismiss)
  }, [])

  const value = (c: Column, r: Row) => {
    if (c.value) return c.value(r)
    if (c.type) return r[c.key]
    if (c.render) return textValue(c.render(r)) || (typeof r[c.key] === 'object' ? textValue(r[c.key]) : r[c.key])
    return r[c.key]
  }

  const load = useCallback(async () => {
    const version = ++fetchVersion.current
    setLoading(true); setError(null)
    const all: Row[] = []
    try {
      if (cfg.loadRows) {
        const data = await cfg.loadRows(from, to)
        if (version === fetchVersion.current) setRows(data)
        return
      }
      // Fetch every server page before client-side sorting of joined/calculated columns.
      for (let offset = 0; ; offset += 1000) {
        const serverOrder = cfg.order ?? { col: 'created_at', asc: false }
        let query = supabase.from(cfg.source).select(cfg.select ?? '*').order(serverOrder.col, { ascending: !!serverOrder.asc })
        if (serverOrder.col !== 'id') query = query.order('id')
        for (const [k, v] of cfg.where ?? []) query = query.eq(k, v)
        if (cfg.dateField) query = query.gte(cfg.dateField, from).lte(cfg.dateField, to + 'T23:59:59')
        const { data, error } = await query.range(offset, offset + 999)
        if (version !== fetchVersion.current) return
        if (error) throw new Error(translateError(error.message))
        all.push(...(data ?? []) as unknown as Row[])
        if (!data || data.length < 1000) break
      }
      setRows(all)
    } catch (e) { if (version === fetchVersion.current) { setRows([]); setError((e as Error).message) } }
    finally { if (version === fetchVersion.current) setLoading(false) }
  }, [cfg, from, to])

  useEffect(() => { load(); return () => { fetchVersion.current++ } }, [load])
  useEffect(() => {
    if (!cfg.leftTree) return
    supabase.from(cfg.leftTree.source).select('*').then(({ data }) => setTree((data ?? []) as Row[]))
  }, [cfg.leftTree])

  const subtreeIds = useMemo(() => {
    if (!cfg.leftTree || !treeSel) return null
    const pk = cfg.leftTree.parentKey ?? 'parent_id'
    const ids = new Set<string>([treeSel])
    for (let changed = true; changed;) {
      changed = false
      for (const n of tree) if (n[pk] != null && ids.has(String(n[pk])) && !ids.has(String(n.id))) { ids.add(String(n.id)); changed = true }
    }
    return ids
  }, [cfg.leftTree, treeSel, tree])

  const renderTree = (parentId: string | null, depth: number): ReactNode => {
    const t = cfg.leftTree!, pk = t.parentKey ?? 'parent_id', lk = t.labelKey ?? 'name'
    return tree
      .filter(n => (n[pk] ?? null) === parentId || (parentId === null && (n[pk] === undefined)))
      .sort((a, b) => (Number(a[t.sortKey ?? 'sort'] ?? 0) - Number(b[t.sortKey ?? 'sort'] ?? 0)) || String(a[lk] ?? '').localeCompare(String(b[lk] ?? ''), 'vi'))
      .map(n => <div key={n.id}>
        <button className={treeSel === String(n.id) ? 'cat-node active' : 'cat-node'} style={{ paddingLeft: 14 + depth * 16 }} onClick={() => setTreeSel(String(n.id))}>{String(n[lk] ?? '—')}</button>
        {renderTree(String(n.id), depth + 1)}
      </div>)
  }

  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase()
    const matches = rows.filter(r => {
      if (subtreeIds && !subtreeIds.has(String(r[cfg.leftTree!.filterKey]))) return false
      if (s && !cfg.searchKeys.some(k => textValue(r[k]).toLowerCase().includes(s)) && !available.some(c => textValue(value(c, r)).toLowerCase().includes(s))) return false
      if (scope === 'mine' && r[ownerKey] !== profile?.id) return false
      if (scope === 'pending' && !(typeof r.my_turn === 'boolean' ? r.my_turn : r.status === 'pending' && can(cfg.module, 'approve'))) return false
      if (!Object.entries(filters).every(([key, filter]) => !filter || String(r[key]) === filter)) return false
      return Object.entries(columnFilters).every(([key, filter]) => {
        const column = available.find(c => c.key === key)
        return !filter || !column || textValue(value(column, r)).toLocaleLowerCase('vi').includes(filter.toLocaleLowerCase('vi'))
      })
    })
    const column = available.find(c => c.key === sort.col)
    return sortRows(matches, r => column ? value(column, r) : r[sort.col], !!sort.asc)
  }, [rows, q, cfg, filters, columnFilters, scope, sort, profile?.id, can, subtreeIds])
  const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize))
  const currentPage = Math.min(page, pageCount - 1)
  const pageRows = filtered.slice(currentPage * pageSize, (currentPage + 1) * pageSize)
  useEffect(() => { setPage(0); setSelected(new Set()) }, [q, filters, columnFilters, scope, pageSize, from, to, treeSel])
  const filterFields = cfg.filters ?? [
    ...(available.some(c => c.key === 'status') ? [{ key: 'status', label: 'Mọi trạng thái' }] : []),
    ...(available.some(c => c.key === 'active') ? [{ key: 'active', label: 'Mọi trạng thái' }] : []),
  ]
  const filterCount = Object.values(filters).filter(Boolean).length + Object.values(columnFilters).filter(Boolean).length + (scope !== 'all' ? 1 : 0) + (cfg.extraFilterCount || 0)

  const writable = cfg.table ?? cfg.source
  const canCreate = can(cfg.module, 'create') && (!cfg.createPermission || can(cfg.createPermission)) && (cfg.form || cfg.createPath)
  const canEdit = can(cfg.module, 'edit') && !!cfg.form
  const canDelete = !cfg.readOnly && can(cfg.module, 'delete')

  async function remove(r: Row) {
    if (!window.confirm('Xoá bản ghi này? Thao tác không hoàn tác được.')) return
    const { error } = await supabase.from(writable).delete().eq('id', r.id)
    if (error) setError(translateError(error.message)); else load()
  }

  async function exportExcel() {
    try {
      await exportWorkbook(cfg.crumb[cfg.crumb.length - 1], columns.map(c => c.label), filtered.map(r => columns.map(c => {
        const v = value(c, r)
        return typeof v === 'number' || typeof v === 'boolean' ? v : c.type === 'status' ? STATUS[String(v)]?.[0] ?? textValue(v) : textValue(v)
      })))
      setPopup(null)
    } catch (e) { setError((e as Error).message) }
  }

  function resizeColumn(e: React.PointerEvent<HTMLSpanElement>, c: Column) {
    e.preventDefault(); e.stopPropagation()
    const start = e.clientX, width = e.currentTarget.parentElement!.getBoundingClientRect().width
    const move = (event: PointerEvent) => setPrefs(p => ({ ...p, widths: { ...p.widths, [c.key]: Math.max(70, width + event.clientX - start) } }))
    const end = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', end); window.removeEventListener('pointercancel', end) }
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', end); window.addEventListener('pointercancel', end)
  }

  const cell = (c: Column, r: Row) => {
    if (c.render) return c.render(r)
    const v = r[c.key]
    switch (c.type) {
      case 'date': return fmtDate(v)
      case 'money': return fmtMoney(v)
      case 'num': return fmtNum(v)
      case 'status': return <Badge value={v} />
      case 'code': return <span className="code">{v ?? '—'}</span>
      default: return v == null || v === '' ? <span className="muted">—</span> : String(v)
    }
  }

  return (
    <div className="page list-page">
      <PageHeader crumb={cfg.crumb} />
      <div className={cfg.leftTree ? 'list-body with-tree' : 'list-body'}>
      {cfg.leftTree && <aside className="cat-tree panel">
        <div className="cat-tree-head">{cfg.leftTree.title ?? 'Danh mục'}</div>
        <button className={treeSel === '' ? 'cat-node active' : 'cat-node'} onClick={() => setTreeSel('')}>{cfg.leftTree.rootLabel}</button>
        {renderTree(null, 0)}
      </aside>}
      <div className="panel list-panel">
        <div className="toolbar toolbar-right">
          {cfg.tabs && <Tabs items={cfg.tabs.map((t) => ({ label: t.label, to: t.to, active: t.label === active }))} />}
          <span className="spacer" />
          {showSearch || q
            ? <input className="search" aria-label="Tìm kiếm" autoFocus placeholder="Tìm kiếm" value={q} onChange={(e) => setQ(e.target.value)} onBlur={() => !q && setShowSearch(false)} />
            : <button className="tb-btn icon-only" title="Tìm kiếm" onClick={() => setShowSearch(true)}><Icon name="search_baseline" size={16} /></button>}
          {cfg.filterButton !== false && <button className="tb-btn" title="Lọc danh sách" onClick={() => setPopup(p => p === 'filter' ? null : 'filter')}><Icon name="filter_list_baseline" size={16} /> Lọc{filterCount > 0 && ` (${filterCount})`}</button>}
          {cfg.toolbarExtra}
          {cfg.dateField && (
            showDates
              ? <span className="row gap-s date-range"><input aria-label="Từ ngày" type="date" max={to} value={from} onChange={(e) => setFrom(e.target.value)} /> – <input aria-label="Đến ngày" type="date" min={from} value={to} onChange={(e) => setTo(e.target.value)} /><button className="tb-btn icon-only" title="Xong" onClick={() => setShowDates(false)}><Icon name="check_baseline" size={16} /></button></span>
              : <button className="tb-btn" title="Khoảng ngày tải dữ liệu" onClick={() => setShowDates(true)}><Icon name="calendar_today_baseline" size={16} /> {dmy(from)} – {dmy(to)}</button>
          )}
          <button className="tb-btn" title="Chọn, sắp xếp cột" onClick={() => setColumnDraft({ ...prefs, order, hidden: prefs.hidden ?? [] })}><Icon name="view_column_outlined" size={16} /> Cột</button>
          <button className="tb-btn icon-only" title="Làm mới" onClick={load}><Icon name="refresh_baseline" size={18} /></button>
          <button className="tb-btn icon-only" title="Thêm" onClick={() => setPopup(p => p === 'more' ? null : 'more')}><Icon name="more_horiz_baseline" size={18} /></button>
          <button className="table-count" title={`Số dòng mỗi trang: ${pageSize}`} onClick={() => setPopup(p => p === 'pageSize' ? null : 'pageSize')}>
            {filtered.length > pageSize ? `${currentPage * pageSize + 1}–${Math.min((currentPage + 1) * pageSize, filtered.length)} / ${filtered.length}` : `${filtered.length} dòng`}
          </button>
          {pageCount > 1 && <><button className="icon-btn" title="Trang trước" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}><Icon name="chevron_left_baseline" size={18} /></button><button className="icon-btn" title="Trang sau" disabled={currentPage === pageCount - 1} onClick={() => setPage(currentPage + 1)}><Icon name="chevron_right_baseline" size={18} /></button></>}
          {canCreate && (
            <button className="btn primary" onClick={() => (cfg.createPath ? nav(cfg.createPath) : setEditing(null))}>
              <Icon name="add_baseline" size={18} /> {cfg.createLabel ?? 'Thêm'}
            </button>
          )}
        </div>
        {cfg.kpis && <Kpis items={cfg.kpis.map((k) => ({ label: k.label, icon: k.icon, iconName: k.iconName, tone: k.tone, value: k.count(cfg.filteredKpis ? filtered : rows) }))} />}
        <ErrorBox error={error} />
        {cfg.source === 'purchase_requests_v' && <div className="mobile-pr-list">
          <label className="mobile-pr-search"><Icon name="search_baseline" size={20} /><input aria-label="Tìm PR trên điện thoại" placeholder="Tìm mã, tiêu đề, vật tư..." value={q} onChange={e => setQ(e.target.value)} /></label>
          {filtered.map(r => <button className="mobile-pr-card" key={r.id} onClick={() => cfg.rowPath && nav(cfg.rowPath(r))}><b>{r.code} · {r.title}</b><span className="muted">{r.requested_by_name} · cần {fmtDate(r.need_date)}</span><Badge value={r.status} /><Icon name="chevron_right_baseline" size={24} /></button>)}
          {!loading && !error && !filtered.length && <Empty text={cfg.emptyText ?? 'Chưa có dữ liệu'} />}
        </div>}
        <div className={`table-wrap${prefs.wrap ? ' wrap-cells' : ''}`}>
          <table className="data-table" style={{ minWidth: (cfg.selectable === false ? 0 : 36) + columns.reduce((n, c) => n + (prefs.widths?.[c.key] ?? c.width ?? 150), 0) }}>
            <colgroup>{cfg.selectable !== false && <col style={{ width: 36 }} />}{columns.map(c => <col key={c.key} style={{ width: prefs.widths?.[c.key] ?? c.width ?? 150 }} />)}{(canEdit || canDelete || cfg.rowActions) && <col style={{ width: 160 }} />}</colgroup>
            <thead>
              <tr>
                {cfg.selectable !== false && <th className="select-cell"><input type="checkbox" aria-label="Chọn trang hiện tại" checked={pageRows.length > 0 && pageRows.every(r => selected.has(String(r.id)))} onChange={e => setSelected(s => { const next = new Set(s); pageRows.forEach(r => e.target.checked ? next.add(String(r.id)) : next.delete(String(r.id))); return next })} /></th>}
                {columns.map((c) => (
                  <th key={c.key} className={c.align}>
                    <button className="column-title" title="Bấm để sắp xếp, lọc, xem tổng" onClick={e => {
                      const rect = e.currentTarget.getBoundingClientRect(); setHeader({ key: c.key, x: Math.max(8, Math.min(rect.left, window.innerWidth - 320)), y: Math.min(rect.bottom + 6, window.innerHeight - 330) }); setHeaderText(columnFilters[c.key] ?? '')
                    }}>{c.label}{sort.col === c.key && <Icon name={sort.asc ? 'arrow_upward_baseline' : 'arrow_downward_baseline'} size={12} />}{columnFilters[c.key] && <Icon name="filter_list_baseline" size={12} />}</button>
                    <span className="column-resize" role="separator" aria-label={`Đổi độ rộng ${c.label}`} title="Kéo để đổi độ rộng · bấm đúp để về mặc định" onPointerDown={e => resizeColumn(e, c)} onDoubleClick={() => setPrefs(p => ({ ...p, widths: { ...p.widths, [c.key]: c.width ?? 150 } }))} />
                  </th>
                ))}
                {(canEdit || canDelete || cfg.rowActions) && <th />}
              </tr>
            </thead>
            <tbody>
              {pageRows.map((r) => (
                <tr key={r.id ?? JSON.stringify(r)} className={cfg.rowPath ? 'clickable' : ''}
                    onClick={() => cfg.rowPath && nav(cfg.rowPath(r))}>
                  {cfg.selectable !== false && <td className="select-cell" onClick={e => e.stopPropagation()}><input type="checkbox" aria-label={`Chọn ${r.code ?? r.doc_no ?? r.id}`} checked={selected.has(String(r.id))} onChange={e => setSelected(s => { const next = new Set(s); e.target.checked ? next.add(String(r.id)) : next.delete(String(r.id)); return next })} /></td>}
                  {columns.map((c) => <td key={c.key} className={c.align} title={textValue(value(c, r))}>{cell(c, r)}</td>)}
                  {(canEdit || canDelete || cfg.rowActions) && (
                    <td className="row-actions" onClick={(e) => e.stopPropagation()}>
                      {cfg.rowActions?.(r, load)}
                      {canEdit && <button className="btn sm" onClick={() => setEditing(r)}>Sửa</button>}
                      {canDelete && <button className="btn sm danger" onClick={() => remove(r)}>Xoá</button>}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
          {!loading && !error && filtered.length === 0 && (cfg.emptyIcon ? <div className="empty"><div className="empty-ic"><Icon name={cfg.emptyIcon} size={24} /></div>{cfg.emptyText ?? 'Chưa có dữ liệu'}</div> : <Empty text={cfg.emptyText ?? 'Chưa có dữ liệu'} />)}
          {loading && <div className="loading">Đang tải…</div>}
        </div>
      </div>
      </div>
      {cfg.source === 'purchase_requests_v' && canCreate && <button className="mobile-create-pr" onClick={() => nav(cfg.createPath!)}><Icon name="add_baseline" size={22} />Tạo PR</button>}
      {(popup || header) && <div className="popover-dismiss" onClick={() => { setPopup(null); setHeader(null) }} />}
      {popup === 'filter' && <div className="table-popover table-filter" role="dialog" aria-label="Lọc danh sách">
        <b>Lọc danh sách</b>
        {cfg.ownerScopes !== false && <div className="seg"><button className={scope === 'all' ? 'on' : ''} onClick={() => setScope('all')}>Tất cả</button><button className={scope === 'mine' ? 'on' : ''} onClick={() => setScope('mine')}>Của tôi</button><button className={scope === 'pending' ? 'on' : ''} onClick={() => setScope('pending')}>Chờ tôi xử lý</button></div>}
        {cfg.filterExtra}
        {filterFields.map(f => <select key={f.key} aria-label={f.label} value={filters[f.key] ?? ''} onChange={e => setFilters(s => ({ ...s, [f.key]: e.target.value }))}>
          <option value="">{f.label}</option>{(f.options ?? [...new Set(rows.map(r => r[f.key]).filter(v => v != null))].map(v => {
            const record = rows.find(r => r[f.key] === v)
            return { value: String(v), label: STATUS[String(v)]?.[0] ?? textValue(record?.[`${f.key}_name`] ?? record?.[`${f.key.replace(/_id$/, '')}_name`] ?? v) }
          })).map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>)}
        <div className="row between"><button className="link-btn" disabled={!filterCount} onClick={() => { setFilters({}); setColumnFilters({}); setScope('all'); cfg.resetFilters?.() }}>Bỏ tất cả bộ lọc</button><button className="btn primary sm" onClick={() => setPopup(null)}>Xong</button></div>
      </div>}
      {popup === 'more' && <div className="table-popover table-more" role="menu">
        <button onClick={() => { setPrefs(p => ({ ...p, wrap: !p.wrap })); setPopup(null) }}><span style={{ width: 18 }}>{prefs.wrap && <Icon name="check_baseline" size={18} />}</span>Hiện đầy đủ nội dung ô</button>
        <button onClick={() => { load(); setPopup(null) }}><Icon name="refresh_baseline" size={18} />Làm mới dữ liệu</button>
        {(cfg.exportAllowed ?? can(cfg.module, 'export')) && <button onClick={exportExcel}><Icon name="download_outlined" size={18} />Xuất Excel</button>}
        {cfg.menuActions?.map(a => <button key={a.label} onClick={() => { setPopup(null); a.onClick() }}><Icon name={a.icon} size={18} />{a.label}</button>)}
        <button onClick={() => { setPrefs({}); setFilters({}); setColumnFilters({}); setScope('all'); cfg.resetFilters?.(); setSort(cfg.order ?? { col: 'created_at', asc: false }); setPopup(null) }}><Icon name="restore_baseline" size={18} />Đặt lại bảng (cột, bộ lọc, mật độ)</button>
      </div>}
      {popup === 'pageSize' && <div className="table-popover table-pages" role="menu" aria-label="Số dòng mỗi trang">{[10, 20, 50, 100].map(n => <button key={n} onClick={() => { setPrefs(p => ({ ...p, pageSize: n })); setPopup(null) }}>{n === pageSize && <Icon name="check_baseline" size={18} />}{n} dòng</button>)}</div>}
      {header && (() => {
        const column = available.find(c => c.key === header.key)!
        const values = filtered.map(r => value(column, r)).filter(v => v != null && v !== '')
        const numbers = values.filter(v => typeof v === 'number') as number[]
        return <div className="table-popover column-popover" style={{ left: header.x, top: header.y }} role="dialog" aria-label={`Cột ${column.label}`}>
          <b>{column.label}</b>
          <button onClick={() => { setSort({ col: column.key, asc: true }); setHeader(null) }}><Icon name="arrow_upward_baseline" size={18} />Sắp xếp tăng dần</button>
          <button onClick={() => { setSort({ col: column.key, asc: false }); setHeader(null) }}><Icon name="arrow_downward_baseline" size={18} />Sắp xếp giảm dần</button>
          <label>Lọc theo giá trị<input value={headerText} onChange={e => setHeaderText(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { setColumnFilters(f => ({ ...f, [column.key]: headerText })); setHeader(null) } }} /></label>
          <button className="btn primary" onClick={() => { setColumnFilters(f => ({ ...f, [column.key]: headerText })); setHeader(null) }}>Áp dụng</button>
          <span className="muted small">Thống kê (theo bộ lọc hiện tại)</span><span>Đếm</span><b>{values.length} · {new Set(values.map(textValue)).size} khác nhau</b>
          {numbers.length > 0 && <span>Tổng: {fmtNum(numbers.reduce((a, v) => a + v, 0))} · Trung bình: {fmtNum(numbers.reduce((a, v) => a + v, 0) / numbers.length)}</span>}
        </div>
      })()}
      {columnDraft && <Modal title="Cột của bảng" wide onClose={() => setColumnDraft(null)} footer={<>
        <button className="link-btn" onClick={() => setColumnDraft({ ...columnDraft, order: available.map(c => c.key), hidden: [], widths: {} })}>Về mặc định</button>
        <button className="btn" onClick={() => setColumnDraft(null)}>Hủy</button><button className="btn primary" onClick={() => { setPrefs(columnDraft); setColumnDraft(null) }}>Lưu</button>
      </>}>
        <p className="muted column-hint">Kéo ⠿ để đổi thứ tự, đánh dấu để hiện. Thứ tự và cột ẩn được nhớ theo tài khoản của bạn. Đang hiện {available.length - (columnDraft.hidden?.length ?? 0)} cột</p>
        <table className="column-settings"><thead><tr><th /><th>Tên cột</th><th>Mã cột</th><th>Kiểu dữ liệu</th><th>Bắt buộc</th></tr></thead><tbody>
          {reconcileColumns(available.map(c => c.key), columnDraft.order).map((key, index) => {
            const c = available.find(x => x.key === key)!, required = c.required ?? available.indexOf(c) < 2
            return <tr key={key} draggable onDragStart={() => setDragged(key)} onDragOver={e => e.preventDefault()} onDrop={() => {
              if (!dragged || dragged === key) return
              const next = reconcileColumns(available.map(x => x.key), columnDraft.order).filter(k => k !== dragged); next.splice(index, 0, dragged); setColumnDraft({ ...columnDraft, order: next }); setDragged(null)
            }}><td><button className="drag-handle" title={`Di chuyển ${c.label}; dùng phím lên/xuống`} onKeyDown={e => {
              if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return; e.preventDefault()
              const next = [...(columnDraft.order ?? order)], target = Math.max(0, Math.min(next.length - 1, index + (e.key === 'ArrowUp' ? -1 : 1))); [next[index], next[target]] = [next[target], next[index]]; setColumnDraft({ ...columnDraft, order: next })
            }}><Icon name="drag_indicator_baseline" size={18} /></button></td><td><label className="row gap"><input type="checkbox" aria-label={c.label} disabled={required} checked={required || !columnDraft.hidden?.includes(key)} onChange={e => setColumnDraft({ ...columnDraft, hidden: e.target.checked ? columnDraft.hidden?.filter(k => k !== key) : [...(columnDraft.hidden ?? []), key] })} />{c.label}<span className="muted small">{required ? 'Luôn hiện' : 'Hệ thống'}</span></label></td><td>{c.key}</td><td>{c.type === 'date' ? 'Ngày' : c.type === 'num' || c.type === 'money' ? 'Số' : 'Chữ'}</td><td className="center">–</td></tr>
          })}
        </tbody></table>
      </Modal>}
      {editing !== undefined && cfg.form && (
        <RecordForm
          title={`${editing ? 'Sửa' : 'Thêm'} — ${cfg.crumb[cfg.crumb.length - 1]}`}
          table={writable}
          fields={cfg.form}
          row={editing}
          defaults={cfg.formDefaults}
          onClose={() => setEditing(undefined)}
          onSaved={() => { setEditing(undefined); load() }}
        />
      )}
    </div>
  )
}
