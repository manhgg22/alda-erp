// ERPNext 16 nhúng thẳng trong web ALDA (không mở trang khác).
// Luồng tự đăng nhập: xin "vé" từ bridge (đã kiểm quyền erp theo phiên ALDA) → iframe nạp URL
// đăng nhập của ERPNext (đặt cookie phiên first-party) → tự chuyển sang trang desk cần xem.
// Dùng cùng host (127.0.0.1) cho cả đăng nhập lẫn trang desk để cookie áp đúng.
import { useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'

const BRIDGE = ((import.meta.env.VITE_BRIDGE_URL as string | undefined) || 'http://127.0.0.1:8099').replace(/\/$/, '')

// Lối tắt hay dùng cho Quản trị / Kế toán
const SHORTCUTS: { label: string; path: string }[] = [
  { label: 'Trang chủ', path: '/app/home' },
  { label: 'Sổ tồn kho', path: '/app/query-report/Stock Ledger' },
  { label: 'Tồn kho hiện tại', path: '/app/query-report/Stock Balance' },
  { label: 'Đơn mua (PO)', path: '/app/purchase-order' },
  { label: 'Hoá đơn mua', path: '/app/purchase-invoice' },
  { label: 'Hoá đơn bán', path: '/app/sales-invoice' },
  { label: 'Phiếu thu/chi', path: '/app/payment-entry' },
  { label: 'BOM', path: '/app/bom' },
  { label: 'Lệnh sản xuất', path: '/app/work-order' },
  { label: 'Kế toán', path: '/app/accounting' },
]

export function ErpFrame() {
  const [params] = useSearchParams()
  const target = params.get('p') || '/app/home'
  const ref = useRef<HTMLIFrameElement>(null)
  const phase = useRef<'idle' | 'login' | 'target'>('idle')
  const erpBase = useRef<string>('')
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [msg, setMsg] = useState('')

  useEffect(() => {
    let cancel = false
    phase.current = 'idle'
    setState('loading')
    ;(async () => {
      try {
        const { data } = await supabase.auth.getSession()
        const token = data.session?.access_token
        if (!token) throw new Error('Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại.')
        const res = await fetch(`${BRIDGE}/erp/ticket`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } })
        if (!res.ok) {
          const j = await res.json().catch(() => ({} as { error?: string }))
          throw new Error(j.error || 'Không mở được ERPNext (mã ' + res.status + ').')
        }
        const { loginUrl, erpUrl } = (await res.json()) as { loginUrl: string; erpUrl: string }
        if (cancel || !ref.current) return
        // Quan trọng: iframe phải CÙNG HOST với trang app (vd. localhost ≠ 127.0.0.1 là khác site),
        // nếu không cookie phiên ERPNext (SameSite=Lax) bị chặn trong iframe → hiện lại màn đăng nhập.
        const port = new URL(erpUrl).port || '8080'
        const origin = `${window.location.protocol}//${window.location.hostname}:${port}`
        erpBase.current = origin
        const loginPath = loginUrl.replace(/^https?:\/\/[^/]+/, '')
        phase.current = 'login'
        ref.current.src = origin + loginPath
      } catch (e) {
        if (!cancel) { setMsg((e as Error).message); setState('error') }
      }
    })()
    return () => { cancel = true }
  }, [target])

  function onLoad() {
    if (!ref.current) return
    if (phase.current === 'login') {
      phase.current = 'target'
      ref.current.src = erpBase.current + target
    } else if (phase.current === 'target') {
      setState('ready')
    }
  }

  const cur = (p: string) => (p === target ? 'btn primary' : 'btn')

  return (
    <div className="erp-embed" style={{ display: 'flex', flexDirection: 'column', height: 'calc(100vh - 96px)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
        <strong style={{ marginRight: 4 }}>ERPNext</strong>
        {SHORTCUTS.map((s) => (
          <Link key={s.path} className={cur(s.path)} to={`/erp?p=${encodeURIComponent(s.path)}`} style={{ padding: '4px 10px', fontSize: 13 }}>
            {s.label}
          </Link>
        ))}
        {erpBase.current && (
          <a className="btn" href={erpBase.current + target} target="_blank" rel="noreferrer" style={{ marginLeft: 'auto', padding: '4px 10px', fontSize: 13 }}>
            Mở tab mới ↗
          </a>
        )}
      </div>

      {state === 'error' && (
        <div className="error-box">
          {msg}
          {msg.includes('quyền') && <div className="small">Chỉ vai trò Quản trị và Kế toán được mở ERPNext nhúng. Các vai khác dùng trang ALDA tương ứng.</div>}
        </div>
      )}

      <div style={{ position: 'relative', flex: 1, border: '1px solid var(--border, #e2e8f0)', borderRadius: 8, overflow: 'hidden' }}>
        {state === 'loading' && (
          <div style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', background: 'var(--bg, #fff)', zIndex: 2 }}>
            <div className="small">Đang mở ERPNext…</div>
          </div>
        )}
        <iframe
          ref={ref}
          onLoad={onLoad}
          title="ERPNext"
          style={{ width: '100%', height: '100%', border: 0, display: state === 'error' ? 'none' : 'block' }}
        />
      </div>
    </div>
  )
}
