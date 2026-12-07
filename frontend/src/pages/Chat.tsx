import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { ErrorBox, Field, Modal, PageHeader } from '../components/ui'

interface Channel { id: string; name: string | null; is_direct: boolean }
interface Msg { id: number; channel_id: string; user_id: string; body: string; created_at: string; user?: { full_name: string } }

export function Chat() {
  const [params] = useSearchParams()
  const { profile, can } = useAuth()
  const [channels, setChannels] = useState<Channel[]>([])
  const [active, setActive] = useState<string | null>(params.get('c'))
  const [msgs, setMsgs] = useState<Msg[]>([])
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null), [sending, setSending] = useState(false)
  const [creating, setCreating] = useState(false)
  const [users, setUsers] = useState<{ id: string; full_name: string }[]>([])
  const [newName, setNewName] = useState('')
  const [members, setMembers] = useState<string[]>([])
  const [q, setQ] = useState('')
  const endRef = useRef<HTMLDivElement>(null)

  const loadChannels = async () => {
    const { data, error } = await supabase.from('chat_channels').select('*').order('created_at')
    if (error) { setError(error.message); return }
    setChannels((data ?? []) as Channel[])
    if (!active && data?.length) setActive(data[0].id)
  }
  useEffect(() => { loadChannels(); supabase.from('profiles').select('id, full_name').eq('active', true).then(({ data }) => setUsers((data ?? []) as never)) }, []) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!active) return
    supabase.from('chat_messages').select('*, user:profiles(full_name)').eq('channel_id', active).order('created_at').limit(300)
      .then(({ data, error }) => { if (error) setError(error.message); else setMsgs((data ?? []) as Msg[]) })
    const ch = supabase.channel(`chat-${active}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'chat_messages', filter: `channel_id=eq.${active}` },
        async (p) => {
          const m = p.new as Msg
          const { data } = await supabase.from('profiles').select('full_name').eq('id', m.user_id).single()
          setMsgs((s) => (s.some((x) => x.id === m.id) ? s : [...s, { ...m, user: data ?? undefined }]))
        })
      .subscribe()
    return () => { supabase.removeChannel(ch) }
  }, [active])

  useEffect(() => { endRef.current?.scrollIntoView({ behavior: 'smooth' }) }, [msgs])

  async function send() {
    if (!text.trim() || !active || sending) return
    setSending(true); setError(null)
    const { data, error } = await supabase.from('chat_messages').insert({ channel_id: active, body: text.trim() }).select('*, user:profiles(full_name)').single()
    if (error) setError(error.message)
    else { setMsgs(s => s.some(m => m.id === data.id) ? s : [...s, data as Msg]); setText('') }
    setSending(false)
  }

  async function createChannel() {
    const { data, error } = await supabase.rpc('create_chat_channel', { p_name: newName, p_members: members })
    if (error || !data) { alert(error?.message); return }
    setCreating(false); setNewName(''); setMembers([]); setActive(data as string); loadChannels()
  }

  return (
    <div className="page">
      <ErrorBox error={error} />
      <PageHeader crumb={['Chat nội bộ']} />
      <div className="chat panel">
        <div className="chat-list">
          <div className="chat-list-head">
            <span className="chat-list-title">Chat nội bộ <span className="chat-star" title="Đánh dấu">☆</span></span>
            {can('chat', 'create') && <button className="btn primary sm" onClick={() => setCreating(true)}>✎ Tin nhắn mới</button>}
          </div>
          <div className="chat-search"><input placeholder="🔍 Tìm người, nhóm…" value={q} onChange={(e) => setQ(e.target.value)} /></div>
          {channels.filter((c) => !q || (c.name ?? 'Trò chuyện riêng').toLowerCase().includes(q.toLowerCase())).map((c) => <button key={c.id} className={c.id === active ? 'active' : ''} onClick={() => setActive(c.id)}>{c.is_direct ? '👤 ' : '# '}{c.name ?? 'Trò chuyện riêng'}</button>)}
          {channels.length === 0 && <div className="empty"><div className="empty-ic">💬</div><div>Chưa có cuộc trò chuyện nào</div>{can('chat', 'create') && <button className="btn primary" onClick={() => setCreating(true)}>Tin nhắn mới</button>}</div>}
        </div>
        <div className="chat-main">
          {!active ? (
            <div className="chat-empty"><div className="empty-ic">💬</div><div className="muted">Chọn một cuộc trò chuyện ở bên trái, hoặc bấm "Tin nhắn mới"</div></div>
          ) : (<>
          <div className="chat-msgs">
            {msgs.map((m) => (
              <div key={m.id} className={m.user_id === profile?.id ? 'msg mine' : 'msg'}>
                <div className="muted small">{m.user?.full_name} · {new Date(m.created_at).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}</div>
                <div className="bubble">{m.body}</div>
              </div>))}
            <div ref={endRef} />
          </div>
          <div className="chat-input"><input value={text} placeholder="Nhập tin nhắn…" onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && send()} /><button className="btn primary" onClick={send}>Gửi</button></div>
          </>)}
        </div>
      </div>
      {creating && (
        <Modal title="Tin nhắn mới" onClose={() => setCreating(false)} footer={<button className="btn primary" onClick={createChannel}>Tạo</button>}>
          <Field label="Tên nhóm (bỏ trống nếu nhắn riêng 1 người)"><input value={newName} onChange={(e) => setNewName(e.target.value)} /></Field>
          <div className="checklist">{users.filter((u) => u.id !== profile?.id).map((u) => (
            <label key={u.id}><input type="checkbox" checked={members.includes(u.id)} onChange={(e) => setMembers((s) => e.target.checked ? [...s, u.id] : s.filter((x) => x !== u.id))} /> {u.full_name}</label>))}
          </div>
        </Modal>
      )}
    </div>
  )
}
