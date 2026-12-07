import { useEffect, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { STATUS } from '../lib/format'
import { Icon, type IconName } from '../config/icons'

export function Badge({ value }: { value: string | boolean | null | undefined }) {
  if (value == null) return <span className="muted">—</span>
  const [label, color] = STATUS[String(value)] ?? [String(value), 'gray']
  return <span className={`badge badge-${color}`} data-status={String(value)}>● {label}</span>
}

export function Kpis({ items }: { items: { label: string; value: number | string; icon?: string; iconName?: IconName; tone?: string }[] }) {
  return (
    <div className="kpis">
      {items.map((k) => (
        <div className="kpi" key={k.label}>
          <span className={`kpi-ic tone-${k.tone ?? 'blue'}`}>{k.iconName ? <Icon name={k.iconName} size={18} /> : k.icon ?? '•'}</span>
          <div><div className="kpi-label">{k.label}</div><div className="kpi-value">{k.value}</div></div>
        </div>
      ))}
    </div>
  )
}

export function PageHeader({ title, actions }: { crumb?: string[]; title?: string; actions?: ReactNode }) {
  // Breadcrumb đã hiển thị ở thanh trên (giống bản gốc) → không lặp lại trong nội dung.
  if (!title && !actions) return null
  return (
    <div className="page-head">
      <div>{title && <h1>{title}</h1>}</div>
      <div className="row gap">{actions}</div>
    </div>
  )
}

export function Tabs({ items }: { items: { label: string; to?: string; active: boolean; onClick?: () => void }[] }) {
  return (
    <div className="tabs">
      {items.map((t) =>
        t.to ? (
          <Link key={t.label} to={t.to} className={t.active ? 'tab active' : 'tab'}>{t.label}</Link>
        ) : (
          <button key={t.label} onClick={t.onClick} className={t.active ? 'tab active' : 'tab'}>{t.label}</button>
        ),
      )}
    </div>
  )
}

export function Empty({ icon = '▤', text, action }: { icon?: string; text: string; action?: ReactNode }) {
  return <div className="empty"><div className="empty-ic">{icon}</div><div>{text}</div>{action}</div>
}

export function Modal({ title, onClose, children, footer, wide }: {
  title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean
}) {
  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [onClose])
  return (
    <div className="modal-bg" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={wide ? 'modal wide' : 'modal'} role="dialog" aria-label={title}>
        <div className="modal-head"><h3>{title}</h3><button className="icon-btn" onClick={onClose} aria-label="Đóng"><Icon name="close_baseline" size={20} /></button></div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  )
}

export function Field({ label, required, children }: { label: string; required?: boolean; children: ReactNode }) {
  return <label className="field"><span>{label}{required && ' *'}</span>{children}</label>
}

export function ErrorBox({ error }: { error: string | null }) {
  return error ? <div className="error-box">{error}</div> : null
}

export function Forbidden() {
  return (
    <div className="center-page">
      <div className="empty-ic">🔒</div>
      <div className="big">403</div>
      <h2>Bạn không có quyền truy cập</h2>
      <p className="muted">Tài khoản của bạn chưa được cấp quyền cho nội dung này. Vui lòng liên hệ quản trị viên.</p>
      <Link className="btn primary" to="/">Về tổng quan</Link>
    </div>
  )
}

export function NotFound() {
  return (
    <div className="center-page">
      <div className="empty-ic">🔍</div>
      <div className="big">404</div>
      <h2>Không tìm thấy trang</h2>
      <p className="muted">Đường dẫn không tồn tại hoặc đã bị di chuyển.</p>
      <Link className="btn primary" to="/">Về tổng quan</Link>
    </div>
  )
}
