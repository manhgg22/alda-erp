import { useCallback, useEffect, useMemo, useState } from 'react'
import { supabase, translateError } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { ACTIONS, MODULES } from '../config/menu'
import { Badge, Empty, ErrorBox, Field, Modal, PageHeader, Tabs } from '../components/ui'

type Any = any // eslint-disable-line @typescript-eslint/no-explicit-any

/* ======================= NGƯỜI DÙNG ======================= */
export function UsersAdmin() {
  const [users, setUsers] = useState<Any[]>([])
  const [roles, setRoles] = useState<Any[]>([])
  const [depts, setDepts] = useState<Any[]>([])
  const [q, setQ] = useState('')
  const [inviting, setInviting] = useState(false)
  const [inv, setInv] = useState({ email: '', full_name: '', role_id: 'base', password: '' })
  const [overrideFor, setOverrideFor] = useState<Any | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [info, setInfo] = useState<string | null>(null)

  const load = useCallback(async () => {
    const { data } = await supabase.from('profiles').select('*, department:departments(name)').order('full_name'); setUsers(data ?? [])
    const { data: r } = await supabase.from('roles').select('*').order('sort', { ascending: false }); setRoles(r ?? [])
    const { data: d } = await supabase.from('departments').select('id,name').order('name'); setDepts(d ?? [])
  }, [])
  useEffect(() => { load() }, [load])

  async function update(u: Any, patch: Any) {
    const { error } = await supabase.from('profiles').update(patch).eq('id', u.id)
    if (error) setError(translateError(error.message)); else load()
  }

  /** Tạo tài khoản qua Edge Function (cần service role, không làm được từ trình duyệt) */
  async function invite() {
    setError(null)
    const { data, error } = await supabase.functions.invoke('admin-create-user', { body: inv })
    if (error || (data as Any)?.error) { setError(translateError((data as Any)?.error ?? error!.message)); return }
    setInfo(`Đã tạo tài khoản ${inv.email}. Người dùng sẽ được yêu cầu đổi mật khẩu ở lần đăng nhập đầu.`)
    setInviting(false); setInv({ email: '', full_name: '', role_id: 'base', password: '' }); load()
  }

  const f = users.filter((u) => !q || `${u.full_name} ${u.email} ${u.code ?? ''}`.toLowerCase().includes(q.toLowerCase()))
  return (
    <div className="page">
      <PageHeader crumb={['Quản trị', 'Người dùng']} actions={<button className="btn primary" onClick={() => setInviting(true)}>+ Tạo tài khoản</button>} />
      <ErrorBox error={error} />{info && <div className="info-box">{info}</div>}
      <div className="panel">
        <div className="toolbar"><input className="search" placeholder="Tìm tên, email…" value={q} onChange={(e) => setQ(e.target.value)} /><span className="spacer" /><span className="muted small">{f.length} người dùng</span></div>
        <table><thead><tr><th>Mã</th><th>Họ tên</th><th>Email</th><th>Bộ phận</th><th>Vai trò</th><th>Trạng thái</th><th /></tr></thead>
          <tbody>{f.map((u) => <tr key={u.id}>
            <td className="code">{u.code ?? '—'}</td><td><b>{u.full_name}</b></td><td>{u.email}</td>
            <td><select value={u.department_id ?? ''} onChange={(e) => update(u, { department_id: e.target.value || null })}><option value="">—</option>{depts.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></td>
            <td><select value={u.role_id} onChange={(e) => update(u, { role_id: e.target.value })}>{roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></td>
            <td><button className="link-btn" onClick={() => update(u, { active: !u.active })}><Badge value={u.active ? 'active' : 'cancelled'} /></button></td>
            <td><button className="btn sm" onClick={() => setOverrideFor(u)}>Quyền riêng</button></td></tr>)}</tbody></table>
      </div>
      {inviting && <Modal title="Tạo tài khoản" onClose={() => setInviting(false)} footer={<button className="btn primary" onClick={invite}>Tạo</button>}>
        <div className="form-grid">
          <Field label="Email" required><input type="email" value={inv.email} onChange={(e) => setInv({ ...inv, email: e.target.value })} /></Field>
          <Field label="Họ tên" required><input value={inv.full_name} onChange={(e) => setInv({ ...inv, full_name: e.target.value })} /></Field>
          <Field label="Vai trò"><select value={inv.role_id} onChange={(e) => setInv({ ...inv, role_id: e.target.value })}>{roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></Field>
          <Field label="Mật khẩu tạm (≥ 8 ký tự, mỗi người một mật khẩu)" required><input type="text" value={inv.password} onChange={(e) => setInv({ ...inv, password: e.target.value })} /></Field>
        </div>
      </Modal>}
      {overrideFor && <OverridesModal user={overrideFor} onClose={() => setOverrideFor(null)} />}
    </div>
  )
}

function OverridesModal({ user, onClose }: { user: Any; onClose: () => void }) {
  const [rows, setRows] = useState<Any[]>([])
  const load = useCallback(async () => { const { data } = await supabase.from('user_perm_overrides').select('*').eq('user_id', user.id); setRows(data ?? []) }, [user.id])
  useEffect(() => { load() }, [load])
  const get = (m: string, a: string) => rows.find((r) => r.module === m && r.action === a)?.allowed
  async function cycle(m: string, a: string) {
    const cur = get(m, a)
    if (cur === undefined) await supabase.from('user_perm_overrides').insert({ user_id: user.id, module: m, action: a, allowed: true })
    else if (cur === true) await supabase.from('user_perm_overrides').update({ allowed: false }).match({ user_id: user.id, module: m, action: a })
    else await supabase.from('user_perm_overrides').delete().match({ user_id: user.id, module: m, action: a })
    load()
  }
  return (
    <Modal title={`Quyền riêng — ${user.full_name}`} wide onClose={onClose}>
      <p className="muted small">Bấm để đổi: <b>(theo vai trò)</b> → <span className="ok-text">✔ cho phép</span> → <span className="danger-text">✕ chặn</span>. Quyền riêng ưu tiên hơn quyền vai trò.</p>
      <div className="table-wrap"><table className="matrix"><thead><tr><th>Module</th>{ACTIONS.map((a) => <th key={a.id} className="center">{a.name}</th>)}</tr></thead>
        <tbody>{MODULES.map((m) => <tr key={m.id}><td>{m.name}</td>{ACTIONS.map((a) => {
          const v = get(m.id, a.id)
          return <td key={a.id} className="center"><button className={`cell ${v === true ? 'yes' : v === false ? 'no' : ''}`} onClick={() => cycle(m.id, a.id)}>{v === true ? '✔' : v === false ? '✕' : '·'}</button></td>
        })}</tr>)}</tbody></table></div>
    </Modal>
  )
}

/* ======================= VAI TRÒ & PHÂN QUYỀN ======================= */
export function RolesAdmin() {
  const { refreshPerms } = useAuth()
  const [roles, setRoles] = useState<Any[]>([])
  const [perms, setPerms] = useState<Any[]>([])
  const [roleId, setRoleId] = useState('')
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    const { data: r } = await supabase.from('roles').select('*').order('sort', { ascending: false }); setRoles(r ?? [])
    const { data: p } = await supabase.from('role_permissions').select('*'); setPerms(p ?? [])
    if (!roleId && r?.length) setRoleId(r.find((x) => x.id !== 'admin')?.id ?? r[0].id)
  }, [roleId])
  useEffect(() => { load() }, [load])

  const role = roles.find((r) => r.id === roleId)
  const has = useMemo(() => {
    const s = new Set(perms.filter((p) => p.role_id === roleId && p.allowed).map((p) => `${p.module}:${p.action}`)); return s
  }, [perms, roleId])
  const inherited = useMemo(() => {
    const s = new Set<string>(); let base = role?.base_role
    while (base) { perms.filter((p) => p.role_id === base && p.allowed).forEach((p) => s.add(`${p.module}:${p.action}`)); base = roles.find((r) => r.id === base)?.base_role }
    return s
  }, [perms, role, roles])

  async function toggle(m: string, a: string) {
    if (roleId === 'admin') return
    const on = has.has(`${m}:${a}`)
    const { error } = await supabase.from('role_permissions').upsert({ role_id: roleId, module: m, action: a, allowed: !on })
    if (error) setError(translateError(error.message)); else { load(); refreshPerms() }
  }
  async function addRole() {
    const id = window.prompt('Mã vai trò (không dấu, vd: ke_toan_truong)')?.trim(); if (!id) return
    const name = window.prompt('Tên hiển thị')?.trim(); if (!name) return
    const { error } = await supabase.from('roles').insert({ id, name, base_role: 'base', sort: 20 })
    if (error) setError(translateError(error.message)); else { setRoleId(id); load() }
  }

  return (
    <div className="page">
      <PageHeader crumb={['Quản trị', 'Vai trò & phân quyền']} actions={<button className="btn primary" onClick={addRole}>+ Vai trò</button>} />
      <ErrorBox error={error} />
      <Tabs items={roles.map((r) => ({ label: r.name, active: r.id === roleId, onClick: () => setRoleId(r.id) }))} />
      {role && <div className="panel">
        <div className="toolbar"><span className="muted small">Mã: <span className="code">{role.id}</span>{role.base_role && <> · kế thừa từ <b>{roles.find((r) => r.id === role.base_role)?.name}</b></>}</span><span className="spacer" />
          <label className="row gap-s small"><input type="checkbox" checked={role.active} disabled={role.id === 'admin'} onChange={async (e) => { await supabase.from('roles').update({ active: e.target.checked }).eq('id', role.id); load() }} /> Đang dùng</label></div>
        {roleId === 'admin' ? <div className="info-box">Vai trò Quản trị luôn có toàn quyền.</div> : (
          <div className="table-wrap"><table className="matrix"><thead><tr><th>Module</th>{ACTIONS.map((a) => <th key={a.id} className="center">{a.name}</th>)}</tr></thead>
            <tbody>{MODULES.map((m) => <tr key={m.id}><td>{m.name}</td>{ACTIONS.map((a) => {
              const k = `${m.id}:${a.id}`; const on = has.has(k); const inh = !on && inherited.has(k)
              return <td key={a.id} className="center"><button className={`cell ${on ? 'yes' : inh ? 'inh' : ''}`} title={inh ? 'Kế thừa từ vai trò gốc' : ''} onClick={() => toggle(m.id, a.id)}>{on ? '✔' : inh ? '◦' : '·'}</button></td>
            })}</tr>)}</tbody></table></div>
        )}
        <p className="muted small pad">✔ cấp riêng cho vai trò · ◦ kế thừa từ vai trò gốc · Thay đổi có hiệu lực ngay với người dùng ở lần tải trang tiếp theo.</p>
      </div>}
      {roles.length === 0 && <Empty text="Chưa có vai trò" />}
    </div>
  )
}

/* ======================= CÀI ĐẶT & TÀI KHOẢN ======================= */
export function SettingsAdmin() {
  const [brand, setBrand] = useState<Any>({ name: 'ALDA', tagline: '', logo_url: '' })
  const [msg, setMsg] = useState<string | null>(null)
  useEffect(() => { supabase.rpc('branding_get').then(({ data }) => data && setBrand(data)) }, [])
  async function save() {
    const { error } = await supabase.from('settings').upsert({ key: 'branding', value: brand, updated_at: new Date().toISOString() })
    setMsg(error ? translateError(error.message) : 'Đã lưu. Tải lại trang để thấy thay đổi.')
  }
  return (
    <div className="page">
      <PageHeader crumb={['Quản trị', 'Cài đặt']} />
      <div className="panel pad narrow">
        <h3>Thương hiệu</h3>
        <Field label="Tên hệ thống"><input value={brand.name ?? ''} onChange={(e) => setBrand({ ...brand, name: e.target.value })} /></Field>
        <Field label="Khẩu hiệu"><input value={brand.tagline ?? ''} onChange={(e) => setBrand({ ...brand, tagline: e.target.value })} /></Field>
        <Field label="URL logo"><input value={brand.logo_url ?? ''} onChange={(e) => setBrand({ ...brand, logo_url: e.target.value })} /></Field>
        {msg && <div className="info-box">{msg}</div>}
        <button className="btn primary" onClick={save}>Lưu</button>
        <h3 className="mt">Sao lưu</h3>
        <p className="muted small">Supabase tự sao lưu hằng ngày (gói Pro: khôi phục theo thời điểm). Xuất dữ liệu thủ công: dùng nút "Xuất" ở từng danh sách, hoặc <code>supabase db dump</code>.</p>
      </div>
    </div>
  )
}

export function Account() {
  const { profile } = useAuth()
  const [name, setName] = useState(profile?.full_name ?? '')
  const [pw, setPw] = useState('')
  const [msg, setMsg] = useState<string | null>(null)
  async function save() {
    if (name !== profile?.full_name) await supabase.from('profiles').update({ full_name: name }).eq('id', profile!.id)
    if (pw) {
      if (pw.length < 8) { setMsg('Mật khẩu tối thiểu 8 ký tự.'); return }
      const { error } = await supabase.auth.updateUser({ password: pw }); if (error) { setMsg(error.message); return }
    }
    setMsg('Đã lưu.'); setPw('')
  }
  return (
    <div className="page">
      <PageHeader crumb={['Tài khoản']} />
      <div className="panel pad narrow">
        <Field label="Email"><input value={profile?.email ?? ''} disabled /></Field>
        <Field label="Họ tên"><input value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Mật khẩu mới (để trống nếu không đổi)"><input type="password" value={pw} onChange={(e) => setPw(e.target.value)} /></Field>
        {msg && <div className="info-box">{msg}</div>}
        <button className="btn primary" onClick={save}>Lưu</button>
      </div>
    </div>
  )
}

/* ======================= BÌNH CHỌN ======================= */
export function PollPage() {
  const { can, profile } = useAuth()
  const [polls, setPolls] = useState<Any[]>([])
  const [creating, setCreating] = useState(false)
  const [form, setForm] = useState({ question: '', options: 'Có\nKhông', multi: false })
  const load = useCallback(async () => {
    const { data } = await supabase.from('polls').select('*, options:poll_options(*), votes:poll_votes(*)').order('created_at', { ascending: false }); setPolls(data ?? [])
  }, [])
  useEffect(() => { load() }, [load])
  async function vote(p: Any, o: Any) {
    const mine = p.votes.filter((v: Any) => v.user_id === profile?.id)
    if (mine.some((v: Any) => v.option_id === o.id)) await supabase.from('poll_votes').delete().match({ poll_id: p.id, option_id: o.id, user_id: profile!.id })
    else { if (!p.multi && mine.length) await supabase.from('poll_votes').delete().match({ poll_id: p.id, user_id: profile!.id }); await supabase.from('poll_votes').insert({ poll_id: p.id, option_id: o.id }) }
    load()
  }
  async function create() {
    const { data } = await supabase.from('polls').insert({ question: form.question, multi: form.multi }).select('id').single()
    if (data) await supabase.from('poll_options').insert(form.options.split('\n').map((s) => s.trim()).filter(Boolean).map((label) => ({ poll_id: data.id, label })))
    setCreating(false); load()
  }
  return (
    <div className="page">
      <PageHeader crumb={['Nội bộ', 'Bình chọn']} actions={can('comms', 'create') && <button className="btn primary" onClick={() => setCreating(true)}>+ Tạo bình chọn</button>} />
      <div className="cards">{polls.map((p) => {
        const closed = p.closes_at && new Date(p.closes_at) < new Date()
        return <div key={p.id} className="panel pad card"><b>{p.question}</b><div className="muted small">{p.multi ? 'Chọn nhiều' : 'Chọn một'}{closed && ' · Đã đóng'}</div>
          {p.options.map((o: Any) => {
            const n = p.votes.filter((v: Any) => v.option_id === o.id).length; const total = p.votes.length || 1
            const mine = p.votes.some((v: Any) => v.option_id === o.id && v.user_id === profile?.id)
            return <button key={o.id} disabled={!!closed} className={mine ? 'poll-opt mine' : 'poll-opt'} onClick={() => vote(p, o)}>
              <span className="poll-fill" style={{ width: `${(n / total) * 100}%` }} /><span>{mine ? '✔ ' : ''}{o.label}</span><span>{n}</span></button>
          })}</div>
      })}</div>
      {polls.length === 0 && <Empty text="Chưa có cuộc bình chọn" />}
      {creating && <Modal title="Tạo bình chọn" onClose={() => setCreating(false)} footer={<button className="btn primary" onClick={create}>Tạo</button>}>
        <Field label="Câu hỏi" required><input value={form.question} onChange={(e) => setForm({ ...form, question: e.target.value })} /></Field>
        <Field label="Các lựa chọn (mỗi dòng một lựa chọn)"><textarea rows={4} value={form.options} onChange={(e) => setForm({ ...form, options: e.target.value })} /></Field>
        <label className="row gap-s"><input type="checkbox" checked={form.multi} onChange={(e) => setForm({ ...form, multi: e.target.checked })} /> Cho phép chọn nhiều</label>
      </Modal>}
    </div>
  )
}
