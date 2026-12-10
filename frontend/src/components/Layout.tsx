import { useEffect, useMemo, useState } from 'react'
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { useAuth } from '../lib/auth'
import { supabase, clean } from '../lib/supabase'
import { MENU } from '../config/menu'
import { Icon, ICONS } from '../config/icons'
import { PurchasingHelp } from './PurchasingHelp'
import { Appearance, COLOR_SETS, type Theme } from './Appearance'
import { REPORTS } from '../config/reports'
import { Assistant } from './Assistant'

function applyTheme(t: Theme) {
  const root = document.documentElement
  root.setAttribute('data-theme', t === 'system' ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : t)
}

export function Layout() {
  const { profile, can, signOut, session } = useAuth()
  const loc = useLocation()
  const nav = useNavigate()
  const [collapsed, setCollapsed] = useState(false)
  const [documentCode, setDocumentCode] = useState('')
  const [open, setOpen] = useState<Record<string, boolean>>(() => {
    try { return JSON.parse(localStorage.getItem('alda-menu-groups') || '{}') } catch { return {} }
  })
  const [palette, setPalette] = useState(false)
  const [help, setHelp] = useState(false)
  const [themeMenu, setThemeMenu] = useState(false)
  const [appearance, setAppearance] = useState(false)
  const [color, setColor] = useState('company')
  const [appearanceError, setAppearanceError] = useState<string | null>(null)
  const [mobileMenu, setMobileMenu] = useState(false)
  const [unread, setUnread] = useState(0)
  const [brand, setBrand] = useState<{ name: string; logo_url?: string }>({ name: 'ALDA' })
  const [theme, setTheme] = useState<Theme>(() => (localStorage.getItem('alda-theme') as Theme) || 'system')

  useEffect(() => {
    if (!profile?.id || profile.id === 'mock') return
    let live = true
    supabase.from('user_preferences').select('theme,color_set').eq('user_id', profile.id).maybeSingle().then(({ data, error }) => {
      if (!live) return
      if (error) { setAppearanceError(error.message); return }
      setTheme(data?.theme ?? 'system'); setColor(data?.color_set ?? 'company')
    })
    return () => { live = false }
  }, [profile?.id])

  const changeAppearance = async (nextTheme: Theme, nextColor: string) => {
    setTheme(nextTheme); setColor(nextColor); setAppearanceError(null)
    if (!profile?.id || profile.id === 'mock') return
    const { error } = await supabase.from('user_preferences').upsert({ user_id: profile.id, theme: nextTheme, color_set: nextColor, updated_at: new Date().toISOString() })
    if (error) setAppearanceError(error.message)
  }

  useEffect(() => {
    const selected = COLOR_SETS.find(c => c.id === color) ?? COLOR_SETS[0]
    document.documentElement.style.setProperty('--blue', selected.primary)
    document.documentElement.style.setProperty('--data-color', selected.data)
  }, [color])

  const menu = useMemo(() => MENU.map((m) => ({
    ...m, children: m.children?.filter((c) => can(c.module)),
  })).filter((m) => (m.children ? m.children.length > 0 : can(m.module ?? ''))), [can])

  useEffect(() => {
    applyTheme(theme); localStorage.setItem('alda-theme', theme)
    const media = matchMedia('(prefers-color-scheme: dark)')
    const update = () => { if (theme === 'system') applyTheme(theme) }
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [theme])
  useEffect(() => { localStorage.setItem('alda-menu-groups', JSON.stringify(open)) }, [open])
  const themeLabel = theme === 'system' ? 'Theo hệ thống' : theme === 'light' ? 'Sáng' : 'Tối'

  // Breadcrumb/tiêu đề trang theo menu
  const crumb = useMemo(() => {
    if (loc.pathname === '/warehouse/locations') return ['Kho', 'Cài đặt kho', 'Vị trí trong kho']
    if (loc.pathname.startsWith('/warehouse/docs/') && documentCode.startsWith('PK-')) return ['Kho', 'Kiểm kê', documentCode]
    if (loc.pathname === '/reports') {
      const report = REPORTS.find(r => r.id === new URLSearchParams(loc.search).get('r'))
      return ['Báo cáo & BI', 'Báo cáo', ...(report ? [report.name] : [])]
    }
    if (loc.pathname.startsWith('/purchasing')) {
      const tab = loc.pathname === '/purchasing' ? new URLSearchParams(loc.search).get('tab') : null
      return ['Mua hàng', loc.pathname.includes('/quotes') || tab === 'quotes' ? 'Báo giá' : loc.pathname.includes('/po') || tab === 'po' ? 'Đơn mua (PO)' : 'Đề nghị mua (PR)', ...(documentCode ? [documentCode] : [])]
    }
    for (const m of MENU) {
      if (m.path && (m.path === '/' ? loc.pathname === '/' : loc.pathname.startsWith(m.path)) && !m.children) return [m.label]
      const c = m.children?.find((x) => loc.pathname.startsWith(x.path))
      if (c) return [m.label, c.label, ...(documentCode ? [documentCode] : [])]
    }
    return ['Tổng quan']
  }, [loc.pathname, loc.search, documentCode])

  useEffect(() => { supabase.rpc('branding_get').then(({ data }) => data && setBrand(data)) }, [])

  useEffect(() => {
    if (!session) return
    const load = () => supabase.from('notifications').select('id', { count: 'exact', head: true }).is('read_at', null)
      .then(({ count }) => setUnread(count ?? 0))
    load()
    const ch = supabase.channel('notif').on('postgres_changes',
      { event: 'INSERT', schema: 'public', table: 'notifications', filter: `user_id=eq.${session.user.id}` }, load).subscribe()
    return () => { supabase.removeChannel(ch) }
  }, [session])

  // Ctrl+K: tìm nhanh màn hình
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setPalette(true) }
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [])

  // mở sẵn nhóm chứa trang hiện tại
  useEffect(() => {
    const g = menu.find((m) => m.children?.some((c) => loc.pathname.startsWith(c.path)))
    if (g) setOpen((s) => ({ ...s, [g.label]: true }))
  }, [loc.pathname, menu])

  const initials = (profile?.full_name ?? profile?.email ?? '?').split(' ').map((s) => s[0]).slice(-2).join('').toUpperCase()
  const prForm = loc.pathname.startsWith('/purchasing/pr/')
  const purchasingList = loc.pathname === '/purchasing' || loc.pathname === '/purchasing/quotes' || loc.pathname === '/purchasing/po'
  const purchaseTab = new URLSearchParams(loc.search).get('tab') ?? 'pr'

  return (
    <div className={`${collapsed ? 'shell collapsed' : 'shell'}${prForm ? ' mobile-form' : ''}${purchasingList ? ' mobile-purchasing' : ''}`}>
      <aside className="side">
        <div className="brand">{brand.logo_url ? <img src={brand.logo_url} alt="ALDA" /> : <img src="/brand/alda_logo.png" alt="ALDA" />}</div>
        <nav>
          {menu.map((m) =>
            m.children ? (
              <div key={m.label} className={open[m.label] ? 'group open' : 'group'}>
                <button className="nav-item" onClick={() => setOpen((s) => ({ ...s, [m.label]: !s[m.label] }))}>
                  <span className="ic">{ICONS[m.icon]}</span><span className="lbl">{m.label}</span><span className="chev"><Icon name="expand_more_baseline" size={16} /></span>
                </button>
                <div className="children">
                  {m.children.map((c) => (
                    <NavLink key={c.path} to={c.path} className={({ isActive }) => (isActive || c.path === '/warehouse/settings' && loc.pathname === '/warehouse/locations' ? 'nav-child active' : 'nav-child')}>
                      {c.label}
                    </NavLink>
                  ))}
                </div>
              </div>
            ) : (
              <NavLink key={m.path} to={m.path!} end={m.path === '/'} className={({ isActive }) => (isActive ? 'nav-item active' : 'nav-item')}>
                <span className="ic">{ICONS[m.icon]}</span><span className="lbl">{m.label}</span>
              </NavLink>
            ),
          )}
        </nav>
        <button className="nav-item collapse" onClick={() => setCollapsed((v) => !v)}>
          <span className="ic"><Icon name={collapsed ? 'keyboard_double_arrow_right_baseline' : 'keyboard_double_arrow_left_baseline'} size={18} /></span><span className="lbl">Thu gọn menu</span>
        </button>
      </aside>

      <header className="top">
        {prForm && <button className="icon-btn mobile-back" title="Quay lại" onClick={() => nav('/purchasing')}><Icon name="arrow_back_baseline" size={22} /></button>}
        {purchasingList && <div className="mobile-purchase-tabs"><Link to="/purchasing" className={purchaseTab === 'pr' ? 'active' : ''}>PR</Link><Link to="/purchasing?tab=quotes" className={purchaseTab === 'quotes' ? 'active' : ''}>Báo giá</Link><Link to="/purchasing?tab=po" className={purchaseTab === 'po' ? 'active' : ''}>PO</Link></div>}
        {prForm && <span className="mobile-form-title">Yêu cầu mua (PR) · {loc.pathname.endsWith('/new') ? 'Tạo mới' : 'Chi tiết'}</span>}
        <div className="top-crumb">
          {crumb.map((c, i) => (
            <span key={i} className={i === crumb.length - 1 ? 'cur' : ''}>{i > 0 && <span className="sep">›</span>}{c}</span>
          ))}
        </div>
        <button className="search-trigger" onClick={() => setPalette(true)}>
          <Icon name="search_baseline" size={18} /><span className="st">Tìm chứng từ, vật tư…</span><kbd>Ctrl+K</kbd>
        </button>
        <button className={`top-help icon-btn${help ? ' active' : ''}`} onClick={() => setHelp(v => !v)} title="Hướng dẫn" disabled={!loc.pathname.startsWith('/purchasing')}><Icon name={help ? 'expand_less_baseline' : 'help_outline_baseline'} size={18} /> {help ? 'Ẩn hướng dẫn' : 'Hướng dẫn'}</button>
        <button className="icon-btn" title={`Giao diện: ${themeLabel}`} aria-expanded={themeMenu} onClick={() => setThemeMenu(v => !v)}><Icon name={theme === 'dark' ? 'dark_mode_outlined' : theme === 'light' ? 'light_mode_outlined' : 'brightness_auto_outlined'} /></button>
        <button className="icon-btn" title="Thông báo" onClick={() => nav('/inbox?tab=notifications')}>
          <Icon name="notifications_none_baseline" />{unread > 0 && <span className="dot-count">{unread}</span>}
        </button>
        <div className="user-menu">
          <button className="avatar" title={profile?.full_name ?? ''}>{initials}</button>
          <div className="dropdown">
            <div className="muted small">{profile?.full_name}<br />{profile?.email}</div>
            <button onClick={() => nav('/account')}>Tài khoản</button>
            <button onClick={signOut}>Đăng xuất</button>
          </div>
        </div>
      </header>

      <main className={`main${help && loc.pathname.startsWith('/purchasing') ? ' with-help' : ''}`}>
        {appearanceError && <div className="error-box">{appearanceError}</div>}
        {help && loc.pathname.startsWith('/purchasing') && <PurchasingHelp onClose={() => setHelp(false)} />}
        <Outlet context={{ setDocumentCode }} />
      </main>
      <nav className="mobile-bottom" aria-label="Điều hướng điện thoại">
        {[
          { label: 'Tổng qu...', title: 'Tổng quan', to: '/', module: 'dashboard', icon: 'dashboard' },
          { label: 'Việc', title: 'Việc của tôi', to: '/inbox', module: 'my_work', icon: 'tasks' },
          { label: 'Dự án', title: 'Quản lý dự án', to: '/orders', module: 'production', icon: 'factory' },
          { label: 'Mua hàng', title: 'Mua hàng', to: '/purchasing', module: 'pr', icon: 'cart' },
          { label: 'Chat', title: 'Chat nội bộ', to: '/chat', module: 'chat', icon: 'chat' },
        ].filter(item => can(item.module)).map(item => <NavLink key={item.to} to={item.to} end={item.to === '/'} title={item.title}>{ICONS[item.icon]}<span>{item.label}</span></NavLink>)}
        <button title="Tất cả chức năng" onClick={() => setMobileMenu(true)}><Icon name="apps_baseline" size={22} /><span>Khác</span></button>
      </nav>
      {mobileMenu && <div className="mobile-menu modal-bg" onClick={e => { if (e.target === e.currentTarget) setMobileMenu(false) }}><div className="mobile-menu-sheet"><div className="row between"><h3>Tất cả chức năng</h3><button className="icon-btn" title="Đóng" onClick={() => setMobileMenu(false)}><Icon name="close_baseline" /></button></div>{menu.map(m => <div key={m.label}>{m.children ? <><b>{m.label}</b>{m.children.map(c => <button key={c.path} onClick={() => { nav(c.path); setMobileMenu(false) }}>{c.label}</button>)}</> : <button onClick={() => { nav(m.path!); setMobileMenu(false) }}>{m.label}</button>}</div>)}</div></div>}
      {themeMenu && <><div className="popover-dismiss" onClick={() => setThemeMenu(false)} /><div className="theme-menu" role="menu" onKeyDown={e => { if (e.key === 'Escape') setThemeMenu(false) }}>
        {(['light','dark','system'] as Theme[]).map(t => <button key={t} role="menuitemradio" aria-checked={theme === t} onClick={() => { void changeAppearance(t, color); setThemeMenu(false) }}><span>{theme === t && <Icon name="check_baseline" size={20} />}</span>{t === 'light' ? 'Sáng' : t === 'dark' ? 'Tối' : 'Theo hệ thống'}</button>)}
        <button className="color-settings-trigger" onClick={() => { setAppearance(true); setThemeMenu(false) }}><Icon name="palette_outlined" size={18} />Bộ màu...</button>
      </div></>}
      {appearance && <Appearance theme={theme} color={color} onChange={changeAppearance} onClose={() => setAppearance(false)} />}
      {palette && <CommandPalette onClose={() => setPalette(false)} />}
      <Assistant />
    </div>
  )
}

/** Ctrl+K — tìm màn hình + chứng từ (PR, phiếu kho, vật tư) */
function CommandPalette({ onClose }: { onClose: () => void }) {
  const { can } = useAuth()
  const nav = useNavigate()
  const [q, setQ] = useState('')
  const [hits, setHits] = useState<{ label: string; sub: string; to: string }[]>([])

  const screens = useMemo(() => MENU.flatMap((m) => m.children
    ? m.children.filter((c) => can(c.module)).map((c) => ({ label: c.label, sub: m.label, to: c.path }))
    : can(m.module ?? '') ? [{ label: m.label, sub: 'Màn hình', to: m.path! }] : []), [can])

  useEffect(() => {
    const s = q.trim()
    const base = screens.filter((x) => x.label.toLowerCase().includes(s.toLowerCase()))
    if (s.length < 2) { setHits(base); return }
    const t = setTimeout(async () => {
      const like = `%${clean(s)}%`
      const [m, pr, d] = await Promise.all([
        supabase.from('materials').select('id,code,name').or(`code.ilike.${like},name.ilike.${like}`).limit(5),
        can('pr') ? supabase.from('purchase_requests').select('id,code,title').or(`code.ilike.${like},title.ilike.${like}`).limit(5) : null,
        can('warehouse') ? supabase.from('stock_docs').select('id,doc_no,reason').ilike('doc_no', like).limit(5) : null,
      ])
      setHits([
        ...base,
        ...((m?.data ?? []) as { code: string; name: string }[]).map((x) => ({ label: `${x.code} · ${x.name}`, sub: 'Vật tư', to: `/warehouse/trace?q=${encodeURIComponent(x.code)}` })),
        ...((pr?.data ?? []) as { id: string; code: string; title: string }[]).map((x) => ({ label: `${x.code} · ${x.title}`, sub: 'PR', to: `/purchasing/pr/${x.id}` })),
        ...((d?.data ?? []) as { id: string; doc_no: string; reason: string }[]).map((x) => ({ label: x.doc_no, sub: x.reason ?? 'Phiếu kho', to: `/warehouse/docs/${x.id}` })),
      ])
    }, 250)
    return () => clearTimeout(t)
  }, [q, screens, can])

  return (
    <div className="modal-bg" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="palette">
        <input autoFocus placeholder="Gõ tên màn hình, mã vật tư, mã PR, số phiếu…" value={q} onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Escape') onClose(); if (e.key === 'Enter' && hits[0]) { nav(hits[0].to); onClose() } }} />
        <div className="palette-list">
          {hits.map((h) => (
            <button key={h.to + h.label} onClick={() => { nav(h.to); onClose() }}>
              <span>{h.label}</span><span className="muted small">{h.sub}</span>
            </button>
          ))}
          {hits.length === 0 && <div className="muted pad">Không tìm thấy</div>}
        </div>
      </div>
    </div>
  )
}
