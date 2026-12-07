import { useState, type FormEvent } from 'react'
import { Navigate } from 'react-router-dom'
import { useAuth } from '../lib/auth'
import { supabase } from '../lib/supabase'

/** Bản vẽ kỹ thuật bồn áp lực nằm ngang (nền cột trái) — theo bản gốc */
function TankBlueprint() {
  return (
    <svg className="auth-tank" viewBox="0 0 520 230" fill="none" stroke="#1e54a0" strokeWidth="2">
      <path d="M90 60 h340 a60 60 0 0 1 0 120 h-340 a60 60 0 0 1 0 -120 Z" />
      <ellipse cx="90" cy="120" rx="26" ry="60" />
      <path d="M170 60 v-18 h30 v18 M330 60 v-18 h30 v18" />
      <line x1="30" y1="120" x2="150" y2="120" strokeDasharray="6 6" opacity=".6" />
      <line x1="370" y1="120" x2="500" y2="120" strokeDasharray="6 6" opacity=".6" />
      <path d="M150 180 l-18 30 h36 Z M370 180 l-18 30 h36 Z" />
      <line x1="90" y1="222" x2="430" y2="222" />
      <path d="M90 216 l10 6 l-10 6 M430 216 l-10 6 l10 6" />
    </svg>
  )
}

export function Login() {
  const { session, signIn } = useAuth()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [show, setShow] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [info, setInfo] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  if (session) return <Navigate to="/" replace />

  async function submit(e: FormEvent) {
    e.preventDefault(); setError(null); setInfo(null)
    if (!email.trim() || !password) { setError('Vui lòng nhập email và mật khẩu'); return }
    setBusy(true)
    try { await signIn(email.trim(), password) } catch (err) { setError((err as Error).message) }
    setBusy(false)
  }

  async function recover() {
    if (!email) { setError('Nhập email trước rồi bấm "Quên mật khẩu".'); return }
    const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), { redirectTo: `${location.origin}/recover` })
    if (error) setError(error.message); else setInfo('Đã gửi email đặt lại mật khẩu.')
  }

  return (
    <div className="auth">
      <div className="auth-left">
        <img className="brandmark" src="/brand/alda_logo.png" alt="ALDA" />
        <div className="auth-headline">Vận hành sản xuất<br />theo đơn hàng</div>
        <div className="auth-sub">Bình áp lực · Nồi hơi · Bồn bể</div>
        <div className="auth-steps">
          <div className="auth-step"><div className="n">1</div><div><b>Bán hàng</b><br /><span>Khách hàng, hợp đồng, đơn đặt hàng</span></div></div>
          <div className="auth-step"><div className="n">2</div><div><b>Dự án &amp; sản xuất</b><br /><span>BOM, tiến độ, ngân sách từng sản phẩm</span></div></div>
          <div className="auth-step"><div className="n">3</div><div><b>Mua hàng &amp; kho</b><br /><span>Đề nghị mua, báo giá, PO, nhập – xuất – tồn</span></div></div>
        </div>
        <TankBlueprint />
      </div>

      <div className="auth-right">
        <form className="auth-card" onSubmit={submit}>
          <h1>Đăng nhập</h1>
          <p className="tag">Quản lý vận hành doanh nghiệp</p>
          <label className="auth-field"><span>Email</span>
            <input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} /></label>
          <label className="auth-field"><span>Mật khẩu</span>
            <span className="auth-pass">
              <input aria-label="Mật khẩu" type={show ? 'text' : 'password'} autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
              <button type="button" className="auth-eye" onClick={() => setShow(!show)} aria-label={show ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}>{show ? '🙈' : '👁'}</button>
            </span></label>
          <div className="auth-forgot"><button type="button" onClick={recover}>Quên mật khẩu?</button></div>
          {error && <div className="error-box">{error}</div>}
          {info && <div className="info-box">{info}</div>}
          <button className="auth-submit" disabled={busy}>{busy ? 'Đang đăng nhập…' : 'Đăng nhập'}</button>
        </form>
        <div className="auth-apps-note">Có app ALDA cho điện thoại — nhận thông báo, gọi thoại / video</div>
        <div className="auth-apps">
          <a className="store-badge" href="#" onClick={(e) => e.preventDefault()}><span className="ic"></span><span><small>Tải trên</small><b>App Store</b></span></a>
          <a className="store-badge" href="#" onClick={(e) => e.preventDefault()}><span className="ic">▶</span><span><small>Tải trên</small><b>Google Play</b></span></a>
        </div>
        <div className="auth-ver">© 2026 ALDA · v1.0.2 (24)</div>
      </div>
    </div>
  )
}

/** Trang đặt mật khẩu mới (sau khi bấm link trong email khôi phục / lần đầu đăng nhập) */
export function Recover() {
  const [pw, setPw] = useState('')
  const [msg, setMsg] = useState<string | null>(null)
  async function save(e: FormEvent) {
    e.preventDefault()
    if (pw.length < 8) { setMsg('Mật khẩu tối thiểu 8 ký tự.'); return }
    const { error } = await supabase.auth.updateUser({ password: pw, data: { must_change_password: false } })
    setMsg(error ? error.message : 'Đã đổi mật khẩu. Bạn có thể vào hệ thống.')
  }
  return (
    <div className="login-page">
      <form className="login-card" onSubmit={save}>
        <h1>Đặt mật khẩu mới</h1>
        <label className="field"><span>Mật khẩu mới</span><input type="password" value={pw} onChange={(e) => setPw(e.target.value)} /></label>
        {msg && <div className="info-box">{msg}</div>}
        <button className="btn primary block">Lưu mật khẩu</button>
        <a className="link-btn" href="/">Vào hệ thống</a>
      </form>
    </div>
  )
}
