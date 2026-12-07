import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { daysAgoVN, fmtDateTime, fmtMoney, fmtNum } from '../lib/format'
import { PageHeader } from '../components/ui'

/* eslint-disable @typescript-eslint/no-explicit-any */
const MONTHS = ['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8', 'T9', 'T10', 'T11', 'T12']

interface Kpi { tone: string; value: string; label: string; sub?: string; to: string }

export function Dashboard() {
  const { can, profile } = useAuth()
  const [range, setRange] = useState(30)
  const [kpis, setKpis] = useState<Kpi[]>([])
  const [todo, setTodo] = useState<{ label: string; to: string }[]>([])
  const [activity, setActivity] = useState<{ at: string; text: string }[]>([])
  const [months, setMonths] = useState<number[]>(Array(12).fill(0))
  const [myProjects, setMyProjects] = useState<{ id: string; code: string; name: string; status: string }[]>([])
  const [topSup, setTopSup] = useState<{ name: string; total: number }[]>([])

  useEffect(() => {
    const since = daysAgoVN(range)
    const count = async (table: string, f: (q: any) => any) => {
      const { count } = await f(supabase.from(table).select('*', { count: 'exact', head: true })); return count ?? 0
    }
    const sum = async (table: string, col: string, f: (q: any) => any) => {
      const { data } = await f(supabase.from(table).select(col))
      return ((data ?? []) as any[]).reduce((s, r) => s + Number(r[col] ?? 0), 0)
    }
    ;(async () => {
      const [items, openPo, openPoVal, spend, prApproved, producing] = await Promise.all([
        can('stock') ? count('v_stock_balances', (q) => q.gt('on_hand', 0)) : 0,
        can('purchasing') ? count('purchase_orders_v', (q) => q.in('status', ['approved', 'sent', 'partial'])) : 0,
        can('purchasing') ? sum('purchase_orders_v', 'total', (q) => q.in('status', ['approved', 'sent', 'partial'])) : 0,
        can('purchasing') ? sum('purchase_orders_v', 'total', (q) => q.gte('created_at', since)) : 0,
        can('pr') ? count('purchase_requests', (q) => q.eq('status', 'approved')) : 0,
        can('production') ? count('projects', (q) => q.eq('status', 'producing')) : 0,
      ])
      setKpis([
        { tone: 'blue', value: fmtMoney(0), label: 'Giá trị tồn kho', sub: `${fmtNum(items)} mặt hàng`, to: '/warehouse/stock' },
        { tone: 'green', value: fmtNum(items), label: 'Mặt hàng còn tồn', to: '/warehouse/stock' },
        { tone: 'violet', value: fmtMoney(spend), label: `Chi mua (${range} ngày qua)`, sub: 'chưa thuế', to: '/purchasing/po' },
        { tone: 'amber', value: fmtNum(openPo), label: 'PO đang mở', sub: `giá trị ${fmtMoney(openPoVal)}`, to: '/purchasing/po' },
        { tone: 'blue', value: fmtNum(prApproved), label: 'PR đã duyệt chưa mua', to: '/purchasing' },
        { tone: 'green', value: fmtNum(producing), label: 'Dự án đang sản xuất', to: '/orders' },
      ])

      // Việc cần xử lý
      const t: { label: string; to: string }[] = []
      if (can('pr', 'approve')) { const n = await count('purchase_requests', (q) => q.eq('status', 'pending')); if (n) t.push({ label: `${n} PR chờ duyệt`, to: '/purchasing' }) }
      if (can('sales', 'approve')) { const n = await count('sales_contracts', (q) => q.eq('status', 'pending')); if (n) t.push({ label: `${n} hợp đồng chờ duyệt`, to: '/sales' }) }
      if (can('stock')) { const n = await count('v_stock_balances', (q) => q.eq('stock_status', 'low')); if (n) t.push({ label: `${n} vật tư dưới mức tối thiểu`, to: '/warehouse/stock' }) }
      const mine = await count('tasks', (q) => q.eq('assignee_id', profile?.id ?? '').in('status', ['open', 'in_progress']))
      if (mine) t.push({ label: `${mine} việc đang giao cho bạn`, to: '/inbox' })
      setTodo(t)

      // Chi mua 12 tháng
      if (can('purchasing')) {
        const yStart = new Date(); yStart.setMonth(0, 1)
        const { data } = await supabase.from('purchase_orders_v').select('total, created_at').gte('created_at', yStart.toISOString().slice(0, 10))
        const buckets = Array(12).fill(0)
        for (const r of (data ?? []) as any[]) buckets[new Date(r.created_at).getMonth()] += Number(r.total ?? 0)
        setMonths(buckets)
        // Nhà cung cấp chi nhiều nhất
        const { data: po } = await supabase.from('purchase_orders_v').select('total, supplier_name').gte('created_at', since)
        const agg = new Map<string, number>()
        for (const r of (po ?? []) as any[]) { const n = r.supplier_name ?? '—'; agg.set(n, (agg.get(n) ?? 0) + Number(r.total ?? 0)) }
        setTopSup([...agg.entries()].map(([name, total]) => ({ name, total })).sort((a, b) => b.total - a.total).slice(0, 5))
      }

      // Dự án của tôi
      if (can('production')) {
        const { data } = await supabase.from('projects').select('id, code, name, status').eq('owner_id', profile?.id ?? '')
          .not('status', 'in', '(done,cancelled)').order('due_date', { ascending: true, nullsFirst: false }).limit(5)
        setMyProjects((data ?? []) as any[])
      }

      // Hoạt động gần đây
      if (can('audit')) {
        const { data } = await supabase.from('audit_log').select('at, table_name, op, user:profiles(full_name)').gte('at', since).order('at', { ascending: false }).limit(10)
        setActivity(((data ?? []) as any[]).map((a) => ({ at: a.at, text: `${a.user?.full_name ?? 'Hệ thống'} ${({ INSERT: 'thêm', UPDATE: 'sửa', DELETE: 'xoá' } as Record<string, string>)[a.op]} ${a.table_name}` })))
      }
    })()
  }, [range, can, profile])

  const maxMonth = Math.max(1, ...months)

  return (
    <div className="page">
      <PageHeader crumb={['Tổng quan']} />
      <div className="muted small mb">Số liệu theo quyền của bạn · giờ Việt Nam</div>

      <div className="grid-dash">
        <section className="panel pad">
          <div className="row between mb">
            <h3>Số liệu chính</h3>
            <div className="range-pick">
              <select value={range} onChange={(e) => setRange(Number(e.target.value))}>
                <option value={7}>7 ngày qua</option><option value={30}>30 ngày qua</option><option value={90}>90 ngày qua</option>
              </select>
            </div>
          </div>
          <div className="kpi-grid">
            {kpis.map((k) => (
              <Link key={k.label} to={k.to} className="kpi-card">
                <span className={`kdot tone-${k.tone}`} />
                <div className="kbody">
                  <div className="kval">{k.value}</div>
                  <div className="klabel">{k.label}</div>
                  {k.sub && <div className="ksub">{k.sub}</div>}
                </div>
              </Link>
            ))}
          </div>
        </section>

        <section className="panel pad">
          <h3>Việc cần xử lý</h3>
          {todo.length === 0 ? <div className="ok-line">✔ Không có việc tồn đọng</div>
            : todo.map((t) => <Link key={t.label} className="todo-line" to={t.to}>→ {t.label}</Link>)}
        </section>
      </div>

      <div className="grid-2 mt">
        <section className="panel pad">
          <h3>Chi mua 12 tháng (chưa thuế)</h3>
          <div className="colchart">
            {months.map((v, i) => (
              <div key={i} className="colbar" title={`Tháng ${i + 1}/${new Date().getFullYear()}: ${fmtMoney(v)}`}>
                <div className="colbar-track"><span style={{ height: `${(v / maxMonth) * 100}%` }} /></div>
                <div className="colbar-lbl">{MONTHS[i]}</div>
              </div>
            ))}
          </div>
        </section>
        <section className="panel pad">
          <h3>Giá trị tồn kho 90 ngày</h3>
          <div className="muted" style={{ padding: '24px 0' }}>Chưa đủ dữ liệu ảnh chụp tồn kho hằng ngày để vẽ xu hướng</div>
        </section>
      </div>

      <div className="grid-3 mt">
        <section className="panel pad">
          <h3>Dự án của tôi</h3>
          {myProjects.length === 0 ? <div className="muted">Chưa có dự án</div>
            : myProjects.map((p) => <Link key={p.id} className="todo-line" to="/orders">{p.code} · {p.name}</Link>)}
        </section>
        <section className="panel pad">
          <h3>Hoạt động gần đây</h3>
          {activity.length === 0 ? <div className="muted">Chưa có hoạt động</div>
            : activity.map((a, i) => <div key={i} className="activity"><span className="muted small">{fmtDateTime(a.at)}</span> {a.text}</div>)}
        </section>
        <section className="panel pad">
          <h3>Nhà cung cấp chi nhiều nhất ({range} ngày qua)</h3>
          {topSup.length === 0 ? <div className="muted">Chưa có dữ liệu</div>
            : <div className="bars">{topSup.map((s) => (
                <div key={s.name} className="bar-row"><span className="bar-label">{s.name}</span>
                  <span className="bar"><span style={{ width: `${(s.total / Math.max(1, topSup[0].total)) * 100}%` }} /></span>
                  <span className="bar-val">{fmtMoney(s.total)}</span></div>
              ))}</div>}
        </section>
      </div>
    </div>
  )
}
