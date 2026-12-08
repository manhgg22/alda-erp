export const fmtDate = (v?: string | null) =>
  v ? new Date(v).toLocaleDateString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', day: '2-digit', month: '2-digit', year: 'numeric' }) : '—'

export const fmtDateTime = (v?: string | null) =>
  v ? new Date(v).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' }) : '—'

export const fmtNum = (v?: number | null) => (v == null ? '—' : Number(v).toLocaleString('vi-VN'))

export const fmtMoney = (v?: number | null) => (v == null ? '—' : Number(v).toLocaleString('vi-VN') + ' ₫')

export const todayVN = () =>
  new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' }) // YYYY-MM-DD

export const daysAgoVN = (n: number) => {
  const d = new Date(Date.now() - n * 86400000)
  return d.toLocaleDateString('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' })
}

/** Nhãn & màu trạng thái dùng chung toàn hệ thống */
export const STATUS: Record<string, [string, 'gray' | 'amber' | 'green' | 'blue' | 'red' | 'violet']> = {
  draft: ['Nháp', 'gray'], pending: ['Chờ duyệt', 'amber'], approved: ['Đã duyệt', 'green'],
  rejected: ['Từ chối', 'red'], active: ['Đang hiệu lực', 'green'], expired: ['Hết hạn', 'gray'],
  closed: ['Đã đóng', 'blue'], cancelled: ['Đã huỷ', 'gray'], posted: ['Đã ghi sổ', 'green'], posting: ['Đang ghi sổ ERPNext', 'violet'],
  in_transit: ['Đang vận chuyển', 'violet'], counting: ['Đang kiểm', 'amber'],
  ordering: ['Đang mua', 'violet'], done: ['Hoàn thành', 'blue'], confirmed: ['Đã xác nhận', 'green'],
  producing: ['Đang sản xuất', 'green'], delivered: ['Đã giao', 'blue'], planning: ['Lên kế hoạch', 'gray'],
  waiting_tech: ['Chờ chuyển kỹ thuật', 'amber'], blocked: ['Vướng', 'red'], paused: ['Tạm dừng', 'gray'],
  sent: ['Đã gửi NCC', 'violet'], partial: ['Nhận một phần', 'amber'], received: ['Đã nhận', 'blue'],
  selected: ['Được chọn', 'green'], open: ['Đang mở', 'amber'], in_progress: ['Đang xử lý', 'violet'],
  requested: ['Chờ phản hồi', 'amber'], not_selected: ['Không chọn', 'gray'],
  resolved: ['Đã xử lý', 'green'], pass: ['Đạt', 'green'], fail: ['Không đạt', 'red'], repair: ['Sửa lại', 'amber'],
  cut: ['Đã cắt', 'green'], ok: ['Đủ hàng', 'green'], low: ['Dưới tối thiểu', 'amber'], out: ['Hết hàng', 'red'],
  working: ['Đang làm', 'green'], leave: ['Nghỉ phép', 'amber'], quit: ['Đã nghỉ', 'gray'],
  normal: ['Thường', 'gray'], urgent: ['Gấp', 'red'],
  supplier: ['NCC', 'green'], customer: ['Khách hàng', 'blue'], both: ['NCC & KH', 'violet'],
  true: ['Đang dùng', 'green'], false: ['Ngừng sử dụng', 'gray'],
  // Kỹ thuật & sản xuất
  obsolete: ['Hết hiệu lực', 'gray'], releasing: ['Đang gửi ERPNext', 'violet'], released: ['Đã phát hành', 'blue'],
  in_process: ['Đang sản xuất', 'green'], completed: ['Hoàn thành', 'blue'], stopped: ['Tạm dừng', 'amber'], cancelling: ['Đang huỷ', 'violet'],
  Open: ['Chưa làm', 'gray'], 'Work In Progress': ['Đang làm', 'green'], 'Material Transferred': ['Đã nhận vật tư', 'blue'],
  Completed: ['Xong', 'blue'], Cancelled: ['Huỷ', 'gray'], failed: ['Lỗi', 'red'],
}
