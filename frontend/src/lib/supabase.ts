import { createClient } from '@supabase/supabase-js'

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined
const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined

if (!url || !key) {
  // Hiện rõ lỗi cấu hình thay vì màn hình trắng
  document.body.innerHTML =
    '<div style="font-family:sans-serif;padding:40px">Thiếu cấu hình Supabase. ' +
    'Tạo file <b>.env.local</b> từ <b>.env.example</b> và điền VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY.</div>'
  throw new Error('Missing Supabase env')
}

export const supabase = createClient(url, key, {
  auth: { persistSession: true, autoRefreshToken: true },
})

/** Gọi Supabase, ném lỗi tiếng Việt dễ hiểu nếu thất bại */
export async function must<T>(p: PromiseLike<{ data: T | null; error: { message: string } | null }>): Promise<T> {
  const { data, error } = await p
  if (error) throw new Error(translateError(error.message))
  return data as T
}

export function translateError(msg: string): string {
  if (msg.includes('QUOTE_DUPLICATE')) return 'Đã có báo giá cùng số này của nhà cung cấp. Mở báo giá đó để sửa thay vì nhập lại.'
  if (msg.includes('Quotation has linked purchase orders')) return 'Báo giá đã được dùng để tạo PO, không thể hủy.'
  if (msg.includes('Document changed in another session')) return 'Chứng từ đã thay đổi ở phiên khác. Vui lòng tải lại trước khi lưu.'
  if (msg.includes('Approval step changed')) return 'Cấp duyệt đã thay đổi. Vui lòng tải lại trước khi quyết định.'
  if (msg.includes('Not the current approval step')) return 'Chưa đến cấp duyệt của bạn.'
  if (msg.includes('Purchase quantity exceeds')) return 'Số lượng đặt mua vượt số lượng PR đã duyệt.'
  if (msg.includes('Rejection reason required')) return 'Vui lòng nhập lý do từ chối.'
  if (msg.includes('Cancellation reason required')) return 'Vui lòng nhập lý do hủy.'
  if (msg.includes('Document is not editable')) return 'Chứng từ không còn ở trạng thái được phép sửa.'
  if (msg.includes('Choose an active supplier')) return 'Vui lòng chọn nhà cung cấp đang hoạt động.'
  if (msg.includes('Receiving warehouse required')) return 'Vui lòng chọn kho nhận.'
  if (msg.includes('Linked PR is not open')) return 'PR liên kết không còn ở trạng thái đang mở.'
  if (msg.includes('denied')) return 'Bạn không có quyền thực hiện thao tác này.'
  if (msg.includes('PR changed in another session')) return 'PR đã thay đổi ở phiên khác. Vui lòng tải lại trước khi lưu.'
  if (msg.includes('PR is not an editable draft')) return 'PR không còn ở trạng thái nháp hoặc bạn không có quyền sửa.'
  if (msg.includes('Project allocations exceed')) return 'Số lượng phân bổ dự án vượt số lượng cần mua.'
  if (msg.includes('Price editing denied')) return 'Bạn không có quyền sửa giá.'
  if (msg.includes('Use PR workflow')) return 'Vui lòng dùng chức năng gửi duyệt hoặc duyệt PR để chuyển trạng thái.'
  if (msg.includes('row-level security')) return 'Bạn không có quyền thực hiện thao tác này.'
  if (msg.includes('duplicate key')) return 'Mã đã tồn tại, vui lòng dùng mã khác.'
  if (msg.includes('violates foreign key')) return 'Dữ liệu đang được dùng ở nơi khác, không thể xoá/sửa.'
  if (msg.includes('Invalid login credentials')) return 'Sai email hoặc mật khẩu.'
  return msg
}

/** Làm sạch chữ người dùng gõ trước khi đưa vào bộ lọc PostgREST (.or / .ilike) */
export const clean = (s: string) => s.replace(/[,()"\\%*]/g, ' ').trim()
