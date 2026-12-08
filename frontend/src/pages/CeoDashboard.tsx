import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { must, supabase } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { fmtDate, fmtDateTime, fmtMoney, fmtNum } from '../lib/format'
import { Badge, ErrorBox, PageHeader } from '../components/ui'
import './portal.css'

/* Kết quả RPC ceo_dashboard() — xem migration 20261209000810_ceo_dashboard.sql.
   Mỗi khối có thể là { error } khi khối đó lỗi; các khối khác vẫn hiển thị. */
/* eslint-disable @typescript-eslint/no-explicit-any */
type Block = Record<string, any> & { error?: string }
interface CeoData {
  generated_at: string; today: string
  orders: Block; production: Block; inventory: Block; purchasing: Block; quality: Block; finance: Block; portal: Block
}

interface Kpi { label: string; value: string; sub?: string; tone?: 'blue' | 'green' | 'amber' | 'red' | 'violet'; to?: string; module?: string }

const num = (v: unknown) => Number(v ?? 0)
const pct = (v: unknown) => (v == null ? '—' : `${fmtNum(num(v))}%`)

function KpiGrid({ items }: { items: Kpi[] }) {
  const { can } = useAuth()
  return (
    <div className="ceo-kpis">
      {items.map((k) => {
        const body = <>
          <span className={`kdot tone-${k.tone ?? 'blue'}`} />
          <div><div className="kval">{k.value}</div><div className="klabel">{k.label}</div>{k.sub && <div className="muted small">{k.sub}</div>}</div>
        </>
        return k.to && (!k.module || can(k.module))
          ? <Link key={k.label} to={k.to} className="ceo-kpi">{body}</Link>
          : <div key={k.label} className="ceo-kpi">{body}</div>
      })}
    </div>
  )
}

function Section({ title, block, children }: { title: string; block: Block | undefined; children: (b: Block) => ReactNode }) {
  return (
    <section className="panel pad ceo-section">
      <h3>{title}</h3>
      {!block ? <div className="muted">Không có dữ liệu</div>
        : block.error ? <div className="error-box">Không tính được khối này: {block.error}</div>
          : children(block)}
    </section>
  )
}

function Bars({ rows, format = fmtNum }: { rows: { label: string; value: number; title?: string }[]; format?: (v: number) => string }) {
  if (!rows.length) return <div className="muted small">Chưa có dữ liệu</div>
  const max = Math.max(1, ...rows.map((r) => r.value))
  return (
    <div className="bars ceo-bars">
      {rows.map((r, i) => (
        <div key={`${r.label}-${i}`} className="bar-row" title={r.title ?? r.label}>
          <span className="bar-label">{r.label}</span>
          <span className="bar"><span style={{ width: `${(Math.max(0, r.value) / max) * 100}%` }} /></span>
          <span className="bar-val">{format(r.value)}</span>
        </div>
      ))}
    </div>
  )
}

function MiniTable({ head, rows, empty, limit = 8 }: { head: string[]; rows: ReactNode[][]; empty: string; limit?: number }) {
  const [all, setAll] = useState(false)
  if (!rows.length) return <div className="muted small mt">{empty}</div>
  return (
    <div className="table-wrap mt">
      <table className="ceo-table">
        <thead><tr>{head.map((h) => <th key={h}>{h}</th>)}</tr></thead>
        <tbody>{(all ? rows : rows.slice(0, limit)).map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody>
      </table>
      {rows.length > limit && <button className="btn sm mt" onClick={() => setAll((v) => !v)}>{all ? 'Thu gọn' : `Xem tất cả (${rows.length})`}</button>}
    </div>
  )
}

const dueText = (days: number | null | undefined) =>
  days == null ? '—' : days < 0 ? <span className="danger-text">Trễ {-days} ngày</span> : `Còn ${days} ngày`

export function CeoDashboardPage() {
  const [data, setData] = useState<CeoData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)

  const load = useCallback(async () => {
    setLoading(true); setError(null)
    try { setData(await must<CeoData>(supabase.rpc('ceo_dashboard'))) }
    catch (e) { setError((e as Error).message) }
    finally { setLoading(false) }
  }, [])
  useEffect(() => { void load() }, [load])

  return (
    <div className="page">
      <PageHeader actions={<button className="btn" onClick={() => void load()} disabled={loading}>{loading ? 'Đang tải…' : 'Làm mới'}</button>} />
      <ErrorBox error={error} />
      {!data && loading && <div className="muted pad">Đang tổng hợp số liệu…</div>}
      {data && <>
        <div className="muted small mb">Toàn công ty · số liệu lúc {fmtDateTime(data.generated_at)}</div>
        <Orders block={data.orders} />
        <div className="grid-2 mt">
          <Finance block={data.finance} />
          <Quality block={data.quality} />
          <Inventory block={data.inventory} />
          <Production block={data.production} />
          <Purchasing block={data.purchasing} />
          <Portal block={data.portal} />
        </div>
      </>}
    </div>
  )
}

function Orders({ block }: { block: Block }) {
  return (
    <Section title="Đơn hàng đang chạy" block={block}>{(o) => {
      const funnel = (o.funnel ?? []) as { seq: number; label: string; count: number }[]
      const max = Math.max(1, ...funnel.map((f) => f.count))
      return <>
        <KpiGrid items={[
          { label: 'Đơn đang chạy', value: fmtNum(num(o.active)), to: '/orders', module: 'production' },
          { label: 'Trễ hạn', value: fmtNum(num(o.overdue)), tone: num(o.overdue) ? 'red' : 'green' },
          { label: 'Đến hạn trong 14 ngày', value: fmtNum(num(o.due_14d)), tone: 'amber' },
          { label: 'Đang vướng', value: fmtNum(num(o.blocked)), tone: num(o.blocked) ? 'red' : 'green' },
          { label: 'Hoàn thành 30 ngày', value: fmtNum(num(o.done_30d)), tone: 'green' },
        ]} />
        <h4>Phễu theo mốc (đơn đang chờ ở mốc nào)</h4>
        <div className="colchart">
          {funnel.map((f) => (
            <div key={f.seq} className="colbar" title={`${f.label}: ${f.count} đơn`}>
              <div className="muted small">{f.count || ''}</div>
              <div className="colbar-track"><span style={{ height: `${(f.count / max) * 100}%`, opacity: f.count ? 1 : .25 }} /></div>
              <div className="colbar-lbl">{f.seq === 10 ? 'Xong' : `T${f.seq}`}</div>
            </div>
          ))}
        </div>
        <MiniTable empty="Không có đơn đang chạy" head={['Mã đơn', 'Tên / khách hàng', 'Mốc', 'Tiến độ', 'Hạn giao', 'Còn lại', 'Trạng thái', 'Vướng mắc mở']}
          rows={((o.items ?? []) as Block[]).map((p) => [
            <b>{p.code}</b>,
            <>{p.name}<div className="muted small">{p.customer ?? '—'}{p.owner ? ` · ${p.owner}` : ''}</div></>,
            p.stage === 10 ? 'Xong' : `T${p.stage}`,
            pct(p.progress), fmtDate(p.due_date), dueText(p.days_left), <Badge value={p.status} />,
            p.open_issues ? fmtNum(p.open_issues) : '—',
          ])} />
        {((o.blocked_list ?? []) as Block[]).length > 0 && <>
          <h4>Đơn đang vướng</h4>
          {((o.blocked_list ?? []) as Block[]).map((b) => (
            <div key={b.code} className="activity"><b>{b.code}</b> · {b.name}<div className="muted small">{b.reason ?? 'Chưa ghi lý do'}</div></div>
          ))}
        </>}
      </>
    }}</Section>
  )
}

function Finance({ block }: { block: Block }) {
  return (
    <Section title="Tài chính" block={block}>{(f) => {
      const items: Kpi[] = []
      if (f.ar_source) items.push(
        { label: 'Doanh thu theo hoá đơn', value: fmtMoney(num(f.revenue)), tone: 'green' },
        { label: 'Phải thu', value: fmtMoney(num(f.receivable)), sub: `quá hạn ${fmtMoney(num(f.receivable_overdue))}`, tone: num(f.receivable_overdue) ? 'red' : 'blue' },
      )
      if (f.ap_source) items.push({ label: 'Phải trả', value: fmtMoney(num(f.payable)), sub: `quá hạn ${fmtMoney(num(f.payable_overdue))}`, tone: num(f.payable_overdue) ? 'red' : 'amber' })
      items.push(
        { label: 'Hợp đồng đang hiệu lực', value: fmtMoney(num(f.contract_value_active)), tone: 'violet' },
        { label: 'Giá trị đơn bán (chưa huỷ)', value: fmtMoney(num(f.sales_orders_value)), tone: 'violet' },
      )
      return <>
        {!f.available && <div className="muted small mb">Chưa có dữ liệu hoá đơn từ module Tài chính — đây là <b>số tạm</b> theo hợp đồng / đơn bán.</div>}
        <KpiGrid items={items} />
        {[f.ar_error, f.ap_error, f.pnl_error].filter(Boolean).map((m) => <div key={m} className="error-box">{m}</div>)}
        {f.pnl_source && <MiniTable empty="Chưa có số liệu lãi lỗ theo đơn" head={['Mã đơn', 'Doanh thu', 'Chi phí', 'Lãi / lỗ']}
          rows={((f.pnl ?? []) as Block[]).map((p) => [
            p.project_code ?? '—', fmtMoney(num(p.revenue)), fmtMoney(num(p.cost)),
            <span className={num(p.margin) < 0 ? 'danger-text' : 'ok-text'}>{fmtMoney(num(p.margin))}</span>,
          ])} />}
      </>
    }}</Section>
  )
}

function Quality({ block }: { block: Block }) {
  return (
    <Section title="Chất lượng" block={block}>{(q) => <>
      <KpiGrid items={[
        { label: 'Mối hàn đạt', value: pct(q.weld_pass_rate), sub: `${fmtNum(num(q.weld_pass))}/${fmtNum(num(q.weld_total))} mối đã kiểm`, tone: 'green', to: '/welding', module: 'welding' },
        { label: 'Phiếu kiểm QC đạt', value: q.qc_available ? pct(q.qc_pass_rate) : '—', sub: q.qc_available ? `${fmtNum(num(q.qc_pass))}/${fmtNum(num(q.qc_total))} phiếu` : 'chưa có module QC' },
        { label: 'NCR / lỗi đang mở', value: fmtNum(num(q.ncr_open)), sub: q.ncr_source === 'project_issues' ? 'theo lỗi dự án' : undefined, tone: num(q.ncr_open) ? 'red' : 'green' },
      ]} />
      <MiniTable empty="Không có NCR đang mở" head={['Mã', 'Đơn', 'Nội dung', 'Mức độ', 'Trạng thái']}
        rows={((q.ncr_list ?? []) as Block[]).map((n) => [n.code ?? '—', n.project_code ?? '—', n.title || '—', n.severity ?? '—', <Badge value={n.status} />])} />
    </>}</Section>
  )
}

function Inventory({ block }: { block: Block }) {
  return (
    <Section title="Tồn kho" block={block}>{(i) => <>
      <KpiGrid items={[
        { label: 'Giá trị tồn vật tư', value: fmtMoney(num(i.material_value)), to: '/warehouse/stock', module: 'stock' },
        { label: 'Vật tư dưới tối thiểu', value: fmtNum(num(i.materials_below_min)), tone: num(i.materials_below_min) ? 'amber' : 'green', to: '/warehouse/stock', module: 'stock' },
        { label: 'Thành phẩm sẵn giao', value: fmtNum(num(i.fg_qty)), sub: fmtMoney(num(i.fg_value)), tone: 'green' },
      ]} />
      <h4>Giá trị theo kho</h4>
      <Bars format={fmtMoney} rows={((i.by_warehouse ?? []) as Block[]).map((w) => ({ label: w.warehouse, value: num(w.value) }))} />
      <h4>Vật tư giữ vốn nhiều nhất</h4>
      <Bars format={fmtMoney} rows={((i.top_materials ?? []) as Block[]).slice(0, 5).map((m) => ({ label: m.name, value: num(m.value), title: `${m.code} · ${m.name}` }))} />
      <MiniTable empty="Không có thành phẩm gắn với đơn đang tồn" head={['Đơn', 'Thành phẩm còn tồn', 'SL', 'Giá trị']}
        rows={((i.fg_by_project ?? []) as Block[]).map((p) => [p.project_code, p.project_name, fmtNum(num(p.qty)), fmtMoney(num(p.value))])} />
    </>}</Section>
  )
}

function Production({ block }: { block: Block }) {
  return (
    <Section title="Sản xuất" block={block}>{(p) => <>
      <KpiGrid items={[
        { label: 'Lệnh sản xuất đang chạy', value: fmtNum(num(p.wo_running)), sub: `xong 30 ngày: ${fmtNum(num(p.wo_completed_30d))}`, to: '/mfg', module: 'mfg' },
        { label: 'Công đoạn còn mở', value: fmtNum(num(p.ops_open)), sub: `đang làm: ${fmtNum(num(p.ops_running))}`, tone: 'amber' },
        { label: 'Giờ thực tế (đã xong)', value: fmtNum(num(p.done_actual_hours)), sub: `giờ chuẩn ${fmtNum(num(p.done_planned_hours))}`, tone: num(p.done_actual_hours) > num(p.done_planned_hours) ? 'red' : 'green' },
      ]} />
      <MiniTable empty="Không có lệnh sản xuất đang chạy" head={['LSX', 'Đơn', 'Sản phẩm', 'Công đoạn', 'SL', 'Hạn']}
        rows={((p.work_orders ?? []) as Block[]).map((w) => [
          <b>{w.code}</b>, w.project_code ?? '—', w.product ?? '—',
          <>{fmtNum(num(w.ops_done))}/{fmtNum(num(w.ops_total))}{w.current_op && <div className="muted small">{w.current_op}</div>}</>,
          `${fmtNum(num(w.produced_qty))}/${fmtNum(num(w.qty))}`, fmtDate(w.due_date),
        ])} />
      <h4>Tải còn lại theo trạm (giờ)</h4>
      <Bars rows={((p.stations ?? []) as Block[]).filter((s) => num(s.open_ops) > 0).map((s) => ({
        label: s.name, value: num(s.remaining_hours), title: `${s.name}: ${s.open_ops} công đoạn mở, ${s.running_ops}/${s.capacity} đang chạy`,
      }))} />
    </>}</Section>
  )
}

function Purchasing({ block }: { block: Block }) {
  return (
    <Section title="Mua hàng" block={block}>{(m) => <>
      <KpiGrid items={[
        { label: 'PO chờ duyệt', value: fmtNum(num(m.po_pending)), sub: fmtMoney(num(m.po_pending_value)), tone: 'amber', to: '/purchasing?tab=po', module: 'purchasing' },
        { label: 'PO trễ hẹn', value: fmtNum(num(m.po_late)), tone: num(m.po_late) ? 'red' : 'green', to: '/purchasing?tab=po', module: 'purchasing' },
        { label: 'PO đang mở', value: fmtNum(num(m.po_open)), sub: fmtMoney(num(m.po_open_value)) },
        { label: 'PR chờ duyệt', value: fmtNum(num(m.pr_pending)), tone: 'violet', to: '/purchasing', module: 'pr' },
      ]} />
      <h4>PO chờ duyệt</h4>
      <MiniTable empty="Không có PO chờ duyệt" head={['PO', 'Nhà cung cấp', 'Đơn hàng', 'Giá trị']}
        rows={((m.po_pending_list ?? []) as Block[]).map((p) => [<b>{p.code}</b>, p.supplier, p.projects ?? '—', fmtMoney(num(p.total))])} />
      <h4>PO trễ</h4>
      <MiniTable empty="Không có PO trễ" head={['PO', 'Nhà cung cấp', 'Đơn hàng', 'Hẹn về', 'Trễ']}
        rows={((m.po_late_list ?? []) as Block[]).map((p) => [<b>{p.code}</b>, p.supplier, p.projects ?? '—', fmtDate(p.expected_date), <span className="danger-text">{p.days_late} ngày</span>])} />
    </>}</Section>
  )
}

function Portal({ block }: { block: Block }) {
  return (
    <Section title="Cổng khách B2B" block={block}>{(p) =>
      <KpiGrid items={[
        { label: 'Yêu cầu chờ ALDA trả lời', value: fmtNum(num(p.requests_open)), tone: num(p.requests_open) ? 'red' : 'green', to: '/b2b?tab=requests', module: 'portal' },
        { label: 'Bản vẽ chờ khách duyệt', value: fmtNum(num(p.drawings_pending)), tone: 'amber', to: '/b2b?tab=docs', module: 'portal' },
        { label: 'Tài khoản khách đang dùng', value: fmtNum(num(p.customer_accounts)), tone: 'blue' },
      ]} />
    }</Section>
  )
}
