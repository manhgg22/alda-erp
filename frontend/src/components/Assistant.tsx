import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../lib/auth'
import { supabase } from '../lib/supabase'
import { MENU } from '../config/menu'
import { Icon } from '../config/icons'

/** Trợ lý ALDA: hỏi bằng lời → mở trang, tra cứu, soạn thao tác (chỉ ghi khi bấm Xác nhận).
 *  Chạy ở dịch vụ agents (/assist) bằng chính phiên đăng nhập của người dùng, nên không vượt quyền. */
const AGENTS_URL = (import.meta.env.VITE_AGENTS_URL as string | undefined) ?? 'http://127.0.0.1:8098'

type Hit = { entity: string; title: string; to: string; status?: string; due_date?: string }
type Action =
  | { type: 'navigate'; path: string; label: string }
  | { type: 'confirm'; kind: 'create_task'; id: string; summary: string; values: { title: string; due_date?: string | null; description?: string | null; assignee_id: string } }
type Msg = { role: 'user' | 'assistant'; content: string; results?: Hit[]; confirms?: Action[]; mode?: string }

export function Assistant() {
  const { can, profile } = useAuth()
  const nav = useNavigate()
  const [open, setOpen] = useState(false)
  const [msgs, setMsgs] = useState<Msg[]>([])
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState<Record<string, string>>({})
  const listRef = useRef<HTMLDivElement>(null)

  // Chỉ gửi các trang người dùng được phép (menu đã lọc theo quyền)
  const pages = useMemo(() => MENU.flatMap((m) => m.children
    ? m.children.filter((c) => can(c.module)).map((c) => ({ label: c.label, path: c.path, group: m.label }))
    : can(m.module ?? '') && m.path ? [{ label: m.label, path: m.path, group: '' }] : []), [can])

  useEffect(() => { listRef.current?.scrollTo(0, listRef.current.scrollHeight) }, [msgs, busy])

  async function send(q?: string) {
    const message = (q ?? text).trim()
    if (!message || busy) return
    setText('')
    const history = msgs.map((m) => ({ role: m.role, content: m.content }))
    setMsgs((v) => [...v, { role: 'user', content: message }])
    setBusy(true)
    try {
      const { data } = await supabase.auth.getSession()
      const r = await fetch(`${AGENTS_URL}/assist`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${data.session?.access_token ?? ''}` },
        body: JSON.stringify({ message, pages, history }),
      })
      const body = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(body.detail ?? `Trợ lý lỗi (${r.status})`)
      const actions = (body.actions ?? []) as Action[]
      const go = actions.find((a) => a.type === 'navigate') as Extract<Action, { type: 'navigate' }> | undefined
      if (go) nav(go.path)
      setMsgs((v) => [...v, { role: 'assistant', content: body.reply, results: body.results, mode: body.mode,
        confirms: actions.filter((a) => a.type === 'confirm') }])
    } catch (e) {
      const msg = e instanceof TypeError ? 'Không kết nối được dịch vụ trợ lý (agents API cổng 8098).' : (e as Error).message
      setMsgs((v) => [...v, { role: 'assistant', content: msg }])
    } finally {
      setBusy(false)
    }
  }

  async function confirm(a: Extract<Action, { type: 'confirm' }>) {
    if (a.kind !== 'create_task') return
    // Ghi bằng phiên của chính người dùng → RLS bảng tasks quyết định
    const { error } = await supabase.from('tasks').insert({ ...a.values, assignee_id: profile?.id ?? a.values.assignee_id })
    setDone((d) => ({ ...d, [a.id]: error ? `Lỗi: ${error.message}` : 'Đã tạo việc ✓' }))
  }

  if (!profile) return null
  return (
    <>
      {!open && <button className="assist-fab" title="Trợ lý ALDA" onClick={() => setOpen(true)}><Icon name="chat_bubble_outline_rounded" size={24} /></button>}
      {open && (
        <div className="assist-panel" role="dialog" aria-label="Trợ lý ALDA">
          <div className="assist-head">
            <b>Trợ lý ALDA</b><span className="muted small">làm theo quyền của bạn</span>
            <button className="icon-btn" title="Đóng" onClick={() => setOpen(false)}><Icon name="close_baseline" size={20} /></button>
          </div>
          <div className="assist-list" ref={listRef}>
            {msgs.length === 0 && (
              <div className="assist-empty">
                <p className="muted small">Thử hỏi:</p>
                {['mở tồn kho', 'tìm thép SA516', 'việc của tôi', 'nhắc tôi kiểm tra bản vẽ ngày mai'].map((s) => (
                  <button key={s} className="assist-chip" onClick={() => send(s)}>{s}</button>
                ))}
              </div>
            )}
            {msgs.map((m, i) => (
              <div key={i} className={`assist-msg ${m.role}`}>
                <div className="bubble">{m.content}</div>
                {m.results && m.results.length > 0 && (
                  <div className="assist-hits">
                    {m.results.map((h, j) => (
                      <button key={j} onClick={() => nav(h.to)}>
                        <span>{h.title}</span><span className="muted small">{h.entity}{h.status ? ` · ${h.status}` : ''}</span>
                      </button>
                    ))}
                  </div>
                )}
                {m.confirms?.map((a) => a.type === 'confirm' && (
                  <div key={a.id} className="assist-confirm">
                    <span>{a.summary}</span>
                    {done[a.id] ? <span className="small">{done[a.id]}</span> : <button className="btn sm" onClick={() => confirm(a)}>Xác nhận</button>}
                  </div>
                ))}
              </div>
            ))}
            {busy && <div className="assist-msg assistant"><div className="bubble muted">Đang xử lý…</div></div>}
          </div>
          <form className="assist-input" onSubmit={(e) => { e.preventDefault(); void send() }}>
            <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Gõ yêu cầu… (VD: mở định mức BOM)" autoFocus />
            <button className="icon-btn" title="Gửi" disabled={busy || !text.trim()}><Icon name="send_baseline" size={20} /></button>
          </form>
        </div>
      )}
    </>
  )
}
