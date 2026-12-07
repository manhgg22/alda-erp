import { Icon } from '../config/icons'
import { Modal } from './ui'

export type Theme = 'system' | 'light' | 'dark'
export const COLOR_SETS = [
  { id: 'company', name: 'Theo công ty', description: 'Dùng bộ màu Quản trị đặt cho cả công ty', primary: '#1e54a0', data: '#0e7490' },
  { id: 'steel', name: 'Thép xanh', description: 'Mặc định · xanh thép đậm, dữ liệu màu xanh lơ', primary: '#1e54a0', data: '#0e7490' },
  { id: 'jade', name: 'Xanh ngọc', description: 'Xanh ngọc, dữ liệu màu xanh dương', primary: '#0f766e', data: '#2563a8' },
  { id: 'violet', name: 'Tím than', description: 'Tím đậm, dữ liệu màu xanh lơ', primary: '#5b3fd0', data: '#0e7490' },
  { id: 'ocean', name: 'Biển sâu', description: 'Xanh lơ đậm, dữ liệu màu chàm', primary: '#0b6e8c', data: '#4f46e5' },
  { id: 'plum', name: 'Mận chín', description: 'Hồng mận, dữ liệu màu xanh dương', primary: '#9d2b6b', data: '#2563a8' },
  { id: 'graphite', name: 'Than chì', description: 'Xám than trung tính, dữ liệu màu xanh dương', primary: '#344054', data: '#2563a8' },
  { id: 'red', name: 'Đỏ ALDA', description: 'Đỏ theo logo · gần màu báo lỗi', primary: '#c8382f', data: '#2563a8' },
] as const

export function Appearance({ theme, color, onChange, onClose }: {
  theme: Theme; color: string; onChange: (theme: Theme, color: string) => void; onClose: () => void
}) {
  return <Modal title="Giao diện" onClose={onClose} footer={<button className="btn primary" onClick={onClose}>Xong</button>}>
    <div className="appearance-options">
      <p className="muted appearance-intro">Chỉ áp dụng cho tài khoản của bạn, trên mọi thiết bị.</p>
      <div>Chế độ</div>
      <div className="appearance-modes row gap">
        {(['light','dark','system'] as Theme[]).map(t => <button key={t} className={`btn${t === theme ? ' selected' : ''}`} onClick={() => onChange(t, color)}><Icon name={t === 'light' ? 'light_mode_outlined' : t === 'dark' ? 'dark_mode_outlined' : 'brightness_auto_outlined'} size={18} />{t === 'light' ? 'Sáng' : t === 'dark' ? 'Tối' : 'Theo hệ thống'}</button>)}
      </div>
      <div>Bộ màu</div>
      <p className="muted">Màu nút chính / mục đang chọn và màu dữ liệu (tiến độ, biểu đồ). Màu trạng thái (xanh lá = xong, cam = cần chú ý, đỏ = lỗi / trễ) giữ nguyên ở mọi bộ.</p>
      <div className="color-grid">
        {COLOR_SETS.map(c => <button key={c.id} className={`color-option${color === c.id ? ' selected' : ''}`} onClick={() => onChange(theme, c.id)}>
          <span className="color-demo"><b style={{ backgroundColor: c.primary }}>Nút</b><span><i style={{ backgroundColor: c.data }} /></span></span>
          <span className="row between">{c.name}{color === c.id && <Icon name="check_circle_baseline" size={16} />}</span>
          <span className="muted">{c.description}</span>
          <span className="color-dots">{[c.primary,c.data,'#15803d','#b45309','#dc2626'].map((v,i) => <i key={i} style={{ backgroundColor: v }} />)}</span>
        </button>)}
      </div>
    </div>
  </Modal>
}
