import { Icon } from '../config/icons'

export function PurchasingHelp({ onClose }: { onClose: () => void }) {
  return <section className="screen-help" aria-label="Hướng dẫn mua hàng">
    <div className="row gap"><Icon name="lightbulb_outline_baseline" size={18} /><b>Mua hàng làm theo 5 bước: đề nghị → báo giá → đơn mua → duyệt → nhận hàng</b><span className="spacer" /><button className="icon-btn" title="Ẩn hướng dẫn" onClick={onClose}><Icon name="close_baseline" size={18} /></button></div>
    <div className="help-columns">
      <ol>
        <li>Cần mua gì: bấm "Tạo PR", ghi vật tư, số lượng, ngày cần. Mua cho dự án thì chọn dự án.</li>
        <li>Hỏi giá nhà cung cấp rồi bấm "Khai báo báo giá" để ghi lại (dán bảng Excel được). Nên có 2–3 báo giá để so sánh.</li>
        <li>Mở PR → "Gửi duyệt". Người duyệt thấy việc ở mục "Việc của tôi".</li>
        <li>PR đã duyệt: chọn báo giá rẻ/tốt nhất → "Tạo PO" → gửi duyệt PO → "Đánh dấu đã gửi NCC".</li>
        <li>Hàng về: thủ kho lập phiếu nhập kho theo PO. Nhận đủ thì PO tự chuyển "Đã nhận".</li>
        <li>Bảng: bấm tên cột để sắp xếp, lọc, xem tổng; nút "Lọc" chứa các bộ lọc; nút "Cột" để chọn cột.</li>
      </ol>
      <div><p><b>PR:</b> Đề nghị mua hàng (nội bộ)</p><p><b>PO:</b> Đơn đặt mua gửi nhà cung cấp</p><p><b>NCC:</b> Nhà cung cấp</p><p><b>Báo giá:</b> Giá nhà cung cấp gửi, dùng để so sánh trước khi mua</p></div>
    </div>
  </section>
}
