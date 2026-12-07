import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useAuth } from '../lib/auth'
import { supabase, translateError } from '../lib/supabase'
import { daysAgoVN, fmtDate, fmtNum, STATUS, todayVN } from '../lib/format'
import { exportWorkbook } from '../lib/table'
import { REPORTS, type ReportColumn, type ReportDefinition } from '../config/reports'
import { Icon } from '../config/icons'
import { ErrorBox, Forbidden, Modal } from '../components/ui'

type Filters = Record<string,string>
type Result = { rows: Record<string,unknown>[]; total: number; totals: Record<string,number | null>; generated_at: string }
type ViewConfig = { filters: Filters; hidden: string[]; widths: Record<string,number>; sort: string; direction: 'asc' | 'desc' }
type SavedView = { id: string; name: string; configuration: ViewConfig }

export function ReportsPage() {
  const { can } = useAuth()
  const [params] = useSearchParams()
  const reports = REPORTS.filter(r => can(r.permission))
  const selected = reports.find(r => r.id === params.get('r'))
  if (!reports.length) return <div className="page muted">Bạn chưa được cấp quyền xem báo cáo nào. Liên hệ quản trị viên để được cấp quyền.</div>
  if (params.get('r') && !selected) return <Forbidden />
  return <div className="reports-page">
    <aside className="report-nav panel">
      {[...new Set(reports.map(r => r.group))].map(group => <div key={group}><p className="muted">{group}</p>{reports.filter(r => r.group === group).map(r => <Link key={r.id} className={selected?.id === r.id ? 'active' : ''} to={`/reports?r=${r.id}`}><Icon name={r.icon} size={18} />{r.name}</Link>)}</div>)}
    </aside>
    {selected ? <ReportTable key={selected.id} report={selected} /> : <div className="report-cards">{reports.map(r => <Link className="report-card panel" key={r.id} to={`/reports?r=${r.id}`}><div className="row gap"><Icon name={r.icon} size={18} /><b>{r.name}</b><span className="spacer" /><span className="muted">{r.group}</span></div><p>{r.description}</p></Link>)}</div>}
  </div>
}

function ReportTable({ report }: { report: ReportDefinition }) {
  const { can, profile } = useAuth()
  const initial = (): Filters => ({ ...(report.days ? { from: daysAgoVN(report.days), to: todayVN() } : { status: 'active' }), ...(report.id === 'spend' ? { group: 'supplier' } : report.id === 'cycle_time' ? { group: 'type' } : {}) })
  const [filters, setFilters] = useState<Filters>(initial)
  const [hidden, setHidden] = useState<string[]>([])
  const [widths, setWidths] = useState<Record<string,number>>({})
  const [sort, setSort] = useState(report.sort)
  const [direction, setDirection] = useState<'asc' | 'desc'>('desc')
  const [page, setPage] = useState(0)
  const [result, setResult] = useState<Result | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [menu, setMenu] = useState<'views' | 'columns' | null>(null)
  const [savedViews, setSavedViews] = useState<SavedView[]>([])
  const [viewName, setViewName] = useState('Mặc định')
  const [saveName, setSaveName] = useState<string | null>(null)
  const [options, setOptions] = useState<{ suppliers: {id:string; name:string}[]; projects: {id:string; name:string}[]; categories: {id:string; name:string}[] }>({ suppliers: [], projects: [], categories: [] })
  const sequence = useRef(0)
  useEffect(() => {
    const close = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenu(null) }
    window.addEventListener('keydown',close)
    return () => window.removeEventListener('keydown',close)
  }, [])
  const cols = report.columns.filter(c => !hidden.includes(c.key))
  const change = (key: string, value: string) => { setFilters(f => ({ ...f, [key]: value })); setPage(0) }
  const load = useCallback(async () => {
    const request = ++sequence.current
    setLoading(true); setError(null)
    const { data, error } = await supabase.rpc('report_run', { p_id: report.id, p_filters: filters, p_page: page, p_size: 50, p_sort: sort, p_dir: direction, p_sum: report.sum })
    if (request !== sequence.current) return
    if (error) { setError(translateError(error.message)); setResult(null) } else setResult(data)
    setLoading(false)
  }, [report,filters,page,sort,direction])
  useEffect(() => { void load(); return () => { sequence.current++ } }, [load])
  useEffect(() => {
    let live = true
    Promise.all([
      supabase.from('partners_v').select('id,name').in('kind',['supplier','both']).order('name'),
      supabase.from('projects').select('id,name').order('name'),
      supabase.from('material_categories').select('id,name').order('name'),
      supabase.from('report_saved_views').select('id,name,configuration').eq('report_id',report.id).order('name'),
    ]).then(([suppliers,projects,categories,views]) => {
      if (!live) return
      const failure = [suppliers,projects,categories,views].find(r => r.error)?.error
      if (failure) setError(translateError(failure.message))
      setOptions({ suppliers: suppliers.data ?? [], projects: projects.data ?? [], categories: categories.data ?? [] })
      setSavedViews((views.data ?? []) as SavedView[])
    })
    return () => { live = false }
  }, [report.id])

  async function saveView() {
    if (!saveName?.trim()) return
    const configuration: ViewConfig = { filters, hidden, widths, sort, direction }
    const { data, error } = await supabase.from('report_saved_views').upsert({ user_id: profile!.id, report_id: report.id, name: saveName.trim(), configuration }, { onConflict: 'user_id,report_id,name' }).select('id,name,configuration').single()
    if (error) { setError(translateError(error.message)); return }
    setSavedViews(v => [...v.filter(x => x.id !== data.id), data as SavedView]); setViewName(data.name); setSaveName(null)
  }
  function applyView(v?: SavedView) {
    const cfg = v?.configuration
    setFilters(cfg?.filters ?? initial()); setHidden(cfg?.hidden ?? []); setWidths(cfg?.widths ?? {}); setSort(cfg?.sort ?? report.sort); setDirection(cfg?.direction ?? 'desc'); setViewName(v?.name ?? 'Mặc định'); setPage(0); setMenu(null)
  }
  async function exportRows() {
    setExporting(true); setError(null)
    try {
      const all: Record<string,unknown>[] = []
      for (let p = 0; ; p++) {
        const { data, error } = await supabase.rpc('report_run', { p_id: report.id, p_filters: filters, p_page: p, p_size: 1000, p_sort: sort, p_dir: direction, p_sum: [] })
        if (error) throw error
        all.push(...data.rows)
        if (all.length >= data.total || !data.rows.length) break
      }
      await exportWorkbook(report.name, cols.map(c => c.label), all.map(row => cols.map(c => typeof row[c.key] === 'number' ? row[c.key] as number : display(c,row[c.key]))))
    } catch (e) { setError(translateError((e as Error).message)) }
    finally { setExporting(false) }
  }
  function resize(e: React.PointerEvent, c: ReportColumn) {
    e.preventDefault(); e.stopPropagation()
    const start = e.clientX, width = e.currentTarget.parentElement!.getBoundingClientRect().width
    const move = (e: PointerEvent) => setWidths(w => ({ ...w, [c.key]: Math.max(70,width+e.clientX-start) }))
    const end = () => { window.removeEventListener('pointermove',move); window.removeEventListener('pointerup',end); window.removeEventListener('pointercancel',end) }
    window.addEventListener('pointermove',move); window.addEventListener('pointerup',end); window.addEventListener('pointercancel',end)
  }
  return <section className="report-content">
    <div className="report-filters">
      {report.days && <><label className="report-date"><Icon name="calendar_today_baseline" size={18} />Từ ngày:<span>{fmtDate(filters.from)}</span><input aria-label="Từ ngày" type="date" max={filters.to} value={filters.from} onChange={e => change('from',e.target.value)} /></label><label className="report-date"><Icon name="calendar_today_baseline" size={18} />Đến ngày:<span>{fmtDate(filters.to)}</span><input aria-label="Đến ngày" type="date" min={filters.from} value={filters.to} onChange={e => change('to',e.target.value)} /></label></>}
      {report.id === 'spend' && <select aria-label="Nhóm theo" value={filters.group} onChange={e => change('group',e.target.value)}>{[['supplier','Nhà cung cấp'],['material','Vật tư'],['category','Nhóm vật tư'],['month','Tháng'],['project','Dự án']].map(([v,l]) => <option key={v} value={v}>Nhóm theo: {l}</option>)}</select>}
      {report.id === 'cycle_time' && <select aria-label="Nhóm theo" value={filters.group} onChange={e => change('group',e.target.value)}><option value="type">Nhóm theo: Loại chứng từ</option><option value="approver">Nhóm theo: Người duyệt</option></select>}
      {['spend','po_status','price_trend'].includes(report.id) && <select aria-label="Nhà cung cấp" value={filters.supplier ?? ''} onChange={e => change('supplier',e.target.value)}><option value="">Tất cả NCC</option>{options.suppliers.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}</select>}
      {['spend','project_short'].includes(report.id) && <select aria-label="Dự án" value={filters.project ?? ''} onChange={e => change('project',e.target.value)}><option value="">Tất cả dự án</option>{options.projects.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}</select>}
      {report.id === 'spend' && <select aria-label="Nhóm vật tư" value={filters.category ?? ''} onChange={e => change('category',e.target.value)}><option value="">Tất cả nhóm</option>{options.categories.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}</select>}
      {['po_status','project_short'].includes(report.id) && <select aria-label="Trạng thái" value={filters.status ?? ''} onChange={e => change('status',e.target.value)}><option value="">Trạng thái: tất cả</option>{(report.id === 'po_status' ? ['draft','pending','approved','sent','partial','received','cancelled'] : ['active','planning','producing','done','cancelled']).map(s => <option key={s} value={s}>{s === 'active' ? 'Đang sản xuất' : STATUS[s]?.[0] ?? s}</option>)}</select>}
    </div>
    <div className="report-actions row gap">
      <button className="btn" title="Chế độ xem đã lưu" onClick={() => setMenu(m => m === 'views' ? null : 'views')}><Icon name="bookmark_border_baseline" size={18} />{viewName}<Icon name="expand_more_baseline" size={16} /></button>
      <button className="btn" title="Ẩn/hiện cột" onClick={() => setMenu(m => m === 'columns' ? null : 'columns')}><Icon name="view_column_outlined" size={18} />Cột<Icon name="expand_more_baseline" size={16} /></button>
      {can('reports','export') && <button className="btn" title="Xuất" disabled={exporting} onClick={exportRows}><Icon name="download_outlined" size={18} />{exporting ? 'Đang xuất…' : 'Xuất'}<Icon name="expand_more_baseline" size={16} /></button>}
      <button className="icon-btn" title="Làm mới" onClick={load}><Icon name="refresh_baseline" size={22} /></button>
      {menu && <><div className="popover-dismiss" onClick={() => setMenu(null)} /><div className={`report-menu ${menu}`} role="menu">
        {menu === 'columns' ? report.columns.map(c => <button key={c.key} onClick={() => setHidden(h => h.includes(c.key) ? h.filter(k => k !== c.key) : h.length < report.columns.length - 1 ? [...h,c.key] : h)}><span>{!hidden.includes(c.key) && <Icon name="check_baseline" size={20} />}</span>{c.label}</button>) : <>
          <button onClick={() => applyView()}><span>{viewName === 'Mặc định' && <Icon name="check_baseline" size={20} />}</span>Mặc định</button>
          {savedViews.map(v => <button key={v.id} onClick={() => applyView(v)}><span>{viewName === v.name && <Icon name="check_baseline" size={20} />}</span>{v.name}</button>)}
          <button className="report-save-view" onClick={() => { setMenu(null); setSaveName('') }}>Lưu thành chế độ xem mới...</button>
        </>}
      </div></>}
    </div>
    <ErrorBox error={error} />
    <div className="report-table panel">
      <div className="report-table-scroll"><table style={{ minWidth: cols.reduce((sum,c) => sum+(widths[c.key] ?? c.width ?? 150),0) }}><colgroup>{cols.map(c => <col key={c.key} style={{ width: widths[c.key] ?? c.width ?? 150 }} />)}</colgroup><thead><tr>{cols.map(c => <th key={c.key} className={c.type && c.type !== 'date' ? 'right' : ''}><button onClick={() => { setSort(c.key); setDirection(sort === c.key && direction === 'desc' ? 'asc' : 'desc'); setPage(0) }}>{c.label.toLocaleUpperCase('vi')}{sort === c.key && <Icon name={direction === 'asc' ? 'arrow_upward_baseline' : 'arrow_downward_baseline'} size={12} />}</button><span className="column-resize" role="separator" aria-label={`Đổi độ rộng ${c.label}`} onPointerDown={e => resize(e,c)} onDoubleClick={() => setWidths(w => ({ ...w,[c.key]: c.width ?? 150 }))} /></th>)}</tr></thead><tbody>{result?.rows.map((row,i) => <tr key={i}>{cols.map(c => <td key={c.key} className={c.type && c.type !== 'date' ? 'right' : ''}>{display(c,row[c.key])}</td>)}</tr>)}</tbody>{result && result.rows.length > 0 && report.sum.length > 0 && <tfoot><tr>{cols.map((c,i) => <td key={c.key} className="right">{i === 0 ? 'Tổng' : report.sum.includes(c.key) ? display(c,result.totals[c.key]) : ''}</td>)}</tr></tfoot>}</table>
        {loading ? <div className="loading">Đang tải…</div> : !error && !result?.rows.length && <div className="report-empty"><span><Icon name="search_off_baseline" size={24} /></span>Không có dữ liệu phù hợp bộ lọc</div>}
      </div>
      <footer className="report-footer"><span className="muted">{result && `Cập nhật lúc ${fmtDate(result.generated_at)} ${new Date(result.generated_at).toLocaleTimeString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit' })}`}</span><span className="spacer" /><span>{result?.total ? page*50+1 : 0}-{Math.min((page+1)*50,result?.total ?? 0)} / {result?.total ?? 0}</span><button className="icon-btn" title="Trang trước" disabled={page === 0 || loading} onClick={() => setPage(p => p-1)}><Icon name="chevron_left_baseline" size={22} /></button><button className="icon-btn" title="Trang sau" disabled={!result || (page+1)*50 >= result.total || loading} onClick={() => setPage(p => p+1)}><Icon name="chevron_right_baseline" size={22} /></button></footer>
    </div>
    {saveName !== null && <Modal title="Lưu chế độ xem" onClose={() => setSaveName(null)} footer={<><button className="btn" onClick={() => setSaveName(null)}>Hủy</button><button className="btn primary" disabled={!saveName.trim()} onClick={saveView}>Lưu</button></>}><label className="field">Tên chế độ xem<input autoFocus value={saveName} onChange={e => setSaveName(e.target.value)} /></label></Modal>}
  </section>
}

function display(c: ReportColumn, value: unknown): string {
  if (value == null) return '—'
  if (c.type === 'date') return fmtDate(String(value))
  if (c.type === 'percent') return `${fmtNum(Math.round(Number(value)*100)/100)}%`
  if (c.type === 'days') return `${fmtNum(Math.round(Number(value)*100)/100)} ngày`
  if (c.type === 'money' || c.type === 'number') return fmtNum(Number(value))
  if (c.key === 'status') return STATUS[String(value)]?.[0] ?? String(value)
  return String(value)
}
