import { useCallback, useEffect, useState } from 'react'
import { useNavigate, useSearchParams, Link } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { fmtDate, fmtDateTime } from '../lib/format'
import { Badge, Empty, Field, Modal, PageHeader, Tabs } from '../components/ui'

/* eslint-disable @typescript-eslint/no-explicit-any */
interface InboxRow { kind: string; id: string; code: string; title: string; who: string; date: string | null; status: string; to: string }
interface Notif { id: number; title: string; body: string | null; link: string | null; read_at: string | null; created_at: string }

export function MyWork() {
  const { profile, can } = useAuth()
  const nav = useNavigate()
  const [sp, setSp] = useSearchParams()
  const tab = sp.get('tab') ?? 'approve'
  const [approve, setApprove] = useState<InboxRow[]>([])
  const [todo, setTodo] = useState<InboxRow[]>([])
  const [sent, setSent] = useState<InboxRow[]>([])
  const [notifs, setNotifs] = useState<Notif[]>([])
  const [users, setUsers] = useState<{ id: string; full_name: string }[]>([])
  const [delegate, setDelegate] = useState<{ open: boolean; to: string; until: string }>({ open: false, to: '', until: '' })

  const load = useCallback(async () => {
    const uid = profile?.id ?? ''
    // Chờ tôi duyệt — tổng hợp PR / PO / Hợp đồng đang chờ duyệt mà tôi là người duyệt
    const approveRows: InboxRow[] = []
    if (can('pr', 'approve') || can('pr')) {
      const { data } = await supabase.from('purchase_requests_v').select('id, code, title, requested_by_name, need_date, status, my_turn').eq('my_turn', true)
      for (const r of (data ?? []) as any[]) approveRows.push({ kind: 'PR', id: r.id, code: r.code, title: r.title, who: r.requested_by_name ?? '—', date: r.need_date, status: r.status, to: `/purchasing/pr/${r.id}` })
    }
    if (can('purchasing', 'approve')) {
      const { data } = await supabase.from('purchase_orders').select('id, code, status, order_date, supplier:partners_v(name)').eq('status', 'pending')
      for (const r of (data ?? []) as any[]) approveRows.push({ kind: 'PO', id: r.id, code: r.code, title: r.supplier?.name ?? '—', who: r.supplier?.name ?? '—', date: r.order_date, status: r.status, to: `/purchasing/po/${r.id}` })
    }
    if (can('sales', 'approve')) {
      const { data } = await supabase.from('sales_contracts').select('id, code, title, status, created_at').eq('status', 'pending')
      for (const r of (data ?? []) as any[]) approveRows.push({ kind: 'HĐ', id: r.id, code: r.code, title: r.title ?? '—', who: '—', date: r.created_at, status: r.status, to: `/sales` })
    }
    setApprove(approveRows)

    // Cần xử lý — PR đã duyệt chưa mua (tôi mua) + việc giao cho tôi
    const todoRows: InboxRow[] = []
    if (can('purchasing')) {
      const { data } = await supabase.from('purchase_requests_v').select('id, code, title, requested_by_name, need_date, status').eq('status', 'approved')
      for (const r of (data ?? []) as any[]) todoRows.push({ kind: 'PR', id: r.id, code: r.code, title: r.title, who: r.requested_by_name ?? '—', date: r.need_date, status: r.status, to: `/purchasing/pr/${r.id}` })
    }
    const { data: tasks } = await supabase.from('tasks').select('id, title, due_date, status').eq('assignee_id', uid).in('status', ['open', 'in_progress'])
    for (const t of (tasks ?? []) as any[]) todoRows.push({ kind: 'Việc', id: t.id, code: '', title: t.title, who: '', date: t.due_date, status: t.status, to: '/inbox?tab=todo' })
    setTodo(todoRows)

    // Tôi đã gửi
    const { data: mine } = await supabase.from('purchase_requests_v').select('id, code, title, need_date, status').eq('requested_by', uid)
    setSent(((mine ?? []) as any[]).map((r) => ({ kind: 'PR', id: r.id, code: r.code, title: r.title, who: profile?.full_name ?? '', date: r.need_date, status: r.status, to: `/purchasing/pr/${r.id}` })))

    const { data: n } = await supabase.from('notifications').select('*').order('created_at', { ascending: false }).limit(100)
    setNotifs((n ?? []) as Notif[])
  }, [profile?.id, can])
  useEffect(() => { load() }, [load])

  async function openDelegate() {
    const { data } = await supabase.from('profiles').select('id, full_name').eq('active', true).neq('id', profile?.id ?? '').order('full_name')
    setUsers((data ?? []) as any[])
    let v: any = {}
    try { v = JSON.parse(localStorage.getItem(`alda-delegate:${profile?.id}`) || '{}') } catch { /* ignore */ }
    setDelegate({ open: true, to: v.to ?? '', until: v.until ?? '' })
  }
  function saveDelegate() {
    try { localStorage.setItem(`alda-delegate:${profile?.id}`, JSON.stringify(delegate.to ? { to: delegate.to, until: delegate.until || null } : {})) } catch { /* ignore */ }
    setDelegate({ ...delegate, open: false })
  }
  async function markRead(n: Notif) { await supabase.from('notifications').update({ read_at: new Date().toISOString() }).eq('id', n.id); load() }

  const rows = tab === 'approve' ? approve : tab === 'todo' ? todo : sent
  const emptyText = tab === 'approve' ? 'Không có chứng từ nào chờ bạn duyệt' : tab === 'todo' ? 'Không có việc cần xử lý' : 'Bạn chưa gửi chứng từ nào'

  return (
    <div className="page">
      <PageHeader crumb={['Việc của tôi']} actions={<button className="btn" onClick={openDelegate}>⇄ Ủy quyền duyệt</button>} />
      <Tabs items={[
        { label: `Chờ tôi duyệt${approve.length ? ` (${approve.length})` : ''}`, active: tab === 'approve', onClick: () => setSp({}) },
        { label: `Cần xử lý${todo.length ? ` (${todo.length})` : ''}`, active: tab === 'todo', onClick: () => setSp({ tab: 'todo' }) },
        { label: 'Tôi đã gửi', active: tab === 'sent', onClick: () => setSp({ tab: 'sent' }) },
        { label: `Thông báo${notifs.filter((n) => !n.read_at).length ? ` (${notifs.filter((n) => !n.read_at).length})` : ''}`, active: tab === 'notifications', onClick: () => setSp({ tab: 'notifications' }) },
      ]} />

      {tab !== 'notifications' ? (
        <div className="panel">
          <table><thead><tr><th>Loại</th><th>Mã</th><th>Nội dung</th><th>Người gửi</th><th>Ngày</th><th>Trạng thái</th><th /></tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.kind + r.id} className="clickable" onClick={() => nav(r.to)}>
                <td><span className="badge badge-gray">{r.kind}</span></td>
                <td className="code">{r.code || '—'}</td><td><b>{r.title}</b></td>
                <td>{r.who || '—'}</td><td>{fmtDate(r.date)}</td><td><Badge value={r.status} /></td>
                <td className="row-actions"><button className="btn sm" onClick={(e) => { e.stopPropagation(); nav(r.to) }}>Mở</button></td>
              </tr>))}
            </tbody></table>
          {rows.length === 0 && <Empty text={emptyText} />}
        </div>
      ) : (
        <div className="panel">
          {notifs.map((n) => (
            <div key={n.id} className={n.read_at ? 'notif read' : 'notif'}>
              <div><b>{n.title}</b><div className="muted small">{n.body}</div><div className="muted small">{fmtDateTime(n.created_at)}</div></div>
              <div className="row gap-s">{n.link && <Link className="btn sm" to={n.link} onClick={() => markRead(n)}>Mở</Link>}
                {!n.read_at && <button className="btn sm" onClick={() => markRead(n)}>Đã đọc</button>}</div>
            </div>))}
          {notifs.length === 0 && <Empty text="Chưa có thông báo" />}
        </div>
      )}

      {delegate.open && (
        <Modal title="Ủy quyền duyệt" onClose={() => setDelegate({ ...delegate, open: false })}
          footer={<><button className="btn" onClick={() => setDelegate({ ...delegate, open: false })}>Huỷ</button><button className="btn primary" onClick={saveDelegate}>Lưu</button></>}>
          <p className="muted small">Chọn người thay bạn duyệt khi bạn vắng mặt. Để trống để hủy ủy quyền.</p>
          <div className="form-grid">
            <Field label="Người được ủy quyền"><select value={delegate.to} onChange={(e) => setDelegate({ ...delegate, to: e.target.value })}>
              <option value="">— Không ủy quyền —</option>{users.map((u) => <option key={u.id} value={u.id}>{u.full_name}</option>)}</select></Field>
            <Field label="Đến ngày"><input type="date" value={delegate.until} onChange={(e) => setDelegate({ ...delegate, until: e.target.value })} /></Field>
          </div>
        </Modal>
      )}
    </div>
  )
}
