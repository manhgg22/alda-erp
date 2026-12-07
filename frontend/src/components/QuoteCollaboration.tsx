import { useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase, translateError } from '../lib/supabase'
import { fmtDate } from '../lib/format'
import { ErrorBox, Field, Modal } from './ui'
import { Icon } from '../config/icons'
import type { Row } from './ListPage'

export function QuoteCollaboration({ id, kind = 'quote' }: { id: string; kind?: 'quote' | 'pr' | 'stocktake' }) {
  const nav = useNavigate()
  const [dialog, setDialog] = useState<'share' | 'task' | null>(null), [error, setError] = useState<string | null>(null), [busy, setBusy] = useState(false)
  const [users, setUsers] = useState<Row[]>([]), [channels, setChannels] = useState<Row[]>([]), [search, setSearch] = useState('')
  const [title, setTitle] = useState(''), [assignee, setAssignee] = useState(''), [due, setDue] = useState(''), [note, setNote] = useState(''), [success, setSuccess] = useState('')
  const [peopleOpen, setPeopleOpen] = useState(false)
  const saving = useRef(false), date = useRef<HTMLInputElement>(null)
  async function open(next: 'share' | 'task') {
    setBusy(true); setError(null); setSuccess('')
    try {
      const [u, c] = await Promise.all([supabase.from('profiles').select('id,full_name').eq('active', true).order('full_name'), supabase.from('chat_channels').select('id,name')])
      if (u.error) throw u.error
      if (c.error && next === 'share') throw c.error
      setUsers(u.data ?? []); setChannels(c.data ?? []); setSearch(''); setTitle(''); setAssignee(''); setDue(''); setNote(''); setPeopleOpen(false); setDialog(next)
    } catch (e) { setError(translateError((e as Error).message)) }
    finally { setBusy(false) }
  }
  async function act(action: string, payload: Row = {}) {
    if (saving.current) return
    saving.current = true; setBusy(true); setError(null); setSuccess('')
    try {
      const { data, error: e } = await supabase.rpc(`${kind}_collaborate`, { p_id: id, p_action: action, p_payload: payload })
      if (e) throw e
      setDialog(null)
      if (action === 'thread') nav(`/chat?c=${data}`)
      else setSuccess(action === 'share' ? 'Đã gửi vào cuộc trò chuyện' : 'Đã giao việc')
    } catch (e) { setError(translateError((e as Error).message)) }
    finally { saving.current = false; setBusy(false) }
  }
  const matching = users.filter(u => (u.full_name || '').toLocaleLowerCase('vi').includes(search.toLocaleLowerCase('vi')))
  return <section className="panel quote-section"><h3>Trao đổi</h3><ErrorBox error={error} />{success && <p role="status" className="quote-valid">{success}</p>}<div className="row gap-s quote-collab-actions"><button className="btn" disabled={busy} onClick={() => act('thread')}><Icon name="forum_outlined" size={18} />Thảo luận</button><button className="btn" disabled={busy} onClick={() => open('share')}><Icon name="send_outlined" size={18} />Gửi vào chat</button><button className="btn" disabled={busy} onClick={() => open('task')}><Icon name="assignment_outlined" size={18} />Giao việc</button></div>
    {dialog === 'share' && <div className="quote-share-dialog"><Modal title="Gửi vào cuộc trò chuyện" onClose={() => !busy && setDialog(null)}><ErrorBox error={error} /><div className="purchase-combo-input"><Icon name="search_baseline" size={18} /><input autoFocus aria-label="Tìm người hoặc nhóm" placeholder="Tìm người hoặc nhóm…" value={search} onChange={e => setSearch(e.target.value)} /></div><div className="purchase-pr-options">{channels.filter(c => !search || c.name?.toLocaleLowerCase('vi').includes(search.toLocaleLowerCase('vi'))).map(c => <button key={c.id} disabled={busy} onClick={() => act('share', { channel_id: c.id })}>{c.name || 'Trò chuyện riêng'}</button>)}{search ? matching.map(u => <button key={u.id} disabled={busy} onClick={() => act('share', { user_id: u.id })}>{u.full_name}</button>) : <p>Gõ tên người để nhắn riêng</p>}</div></Modal></div>}
    {dialog === 'task' && <div className="quote-task-dialog"><Modal title="Giao việc" onClose={() => !busy && setDialog(null)} footer={<><button className="link-btn" disabled={busy} onClick={() => setDialog(null)}>Hủy</button><button className="btn primary" disabled={busy || !title.trim() || !assignee} onClick={() => act('task', { title, assignee_id: assignee, due_date: due, description: note })}>Giao việc</button></>}><ErrorBox error={error} /><Field label="Việc cần làm" required><input autoFocus value={title} onChange={e => setTitle(e.target.value)} /></Field><Field label="Giao cho" required><div className="combo"><div className="purchase-combo-input"><input aria-label="Giao cho" placeholder="Bấm để chọn hoặc gõ để tìm" value={search} onFocus={() => setPeopleOpen(true)} onChange={e => { setSearch(e.target.value); setAssignee(''); setPeopleOpen(true) }} /><button className="icon-btn" title="Chọn người nhận" onClick={() => setPeopleOpen(v => !v)}><Icon name="expand_more_baseline" size={18} /></button></div>{peopleOpen && <div className="combo-list">{matching.map(u => <button key={u.id} onClick={() => { setAssignee(u.id); setSearch(u.full_name); setPeopleOpen(false) }}>{u.full_name}</button>)}</div>}</div></Field><div className="row between quote-task-date"><span>{due ? fmtDate(due) : 'Chưa đặt hạn'}</span><label className="link-btn"><Icon name="calendar_today_outlined" size={16} />Chọn hạn<input ref={date} aria-label="Hạn công việc" type="date" value={due} onChange={e => setDue(e.target.value)} /></label></div><Field label="Ghi chú (không bắt buộc)"><input value={note} onChange={e => setNote(e.target.value)} /></Field></Modal></div>}
  </section>
}
