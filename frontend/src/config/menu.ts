/** Cây menu — giống thứ tự & nhóm của hệ thống gốc. `module` dùng để ẩn/hiện theo quyền "view". */
export interface MenuItem {
  label: string
  icon: string
  path?: string
  module?: string
  children?: { label: string; path: string; module: string }[]
}

export const MENU: MenuItem[] = [
  { label: 'Tổng quan', icon: 'dashboard', path: '/', module: 'dashboard' },
  { label: 'Ban giám đốc', icon: 'chart', path: '/ceo', module: 'ceo_dashboard' },
  { label: 'Việc của tôi', icon: 'tasks', path: '/inbox', module: 'my_work' },
  { label: 'Chat nội bộ', icon: 'chat', path: '/chat', module: 'chat' },
  {
    label: 'Bán hàng', icon: 'sales', children: [
      { label: 'CRM – Yêu cầu khách', path: '/sales/crm', module: 'sales' },
      { label: 'Báo giá bán', path: '/sales/quotes', module: 'sales' },
      { label: 'Hợp đồng', path: '/sales/contracts', module: 'sales' },
      { label: 'Đơn bán', path: '/sales/orders', module: 'sales' },
      { label: 'Khách hàng', path: '/sales/customers', module: 'sales' },
    ],
  },
  { label: 'Cổng khách B2B', icon: 'comms', path: '/b2b', module: 'portal' },
  {
    label: 'Sản xuất', icon: 'factory', children: [
      { label: 'Quản lý dự án', path: '/orders', module: 'production' },
      { label: 'Sổ cắt vật liệu', path: '/cutting', module: 'cutting' },
      { label: 'Hàn & kiểm tra', path: '/welding', module: 'welding' },
      { label: 'Lệnh sản xuất', path: '/mfg', module: 'mfg' },
      { label: 'Báo công đoạn (xưởng)', path: '/xuong', module: 'mfg' },
    ],
  },
  { label: 'Chất lượng (QC)', icon: 'tasks', path: '/qc', module: 'qc' },
  {
    label: 'Kỹ thuật', icon: 'engineering', children: [
      { label: 'Định mức BOM', path: '/engineering/bom', module: 'engineering' },
      { label: 'Quy trình & trạm', path: '/engineering/routing', module: 'engineering' },
      { label: 'Bản vẽ kỹ thuật', path: '/engineering/drawings', module: 'drawings' },
    ],
  },
  { label: 'Mua hàng', icon: 'cart', path: '/purchasing', module: 'pr' },
  {
    label: 'Kho', icon: 'warehouse', children: [
      { label: 'Xuất & điều chuyển', path: '/warehouse/issue', module: 'warehouse.out' },
      { label: 'Nhập kho', path: '/warehouse/receipts', module: 'warehouse.in' },
      { label: 'Kiểm kê', path: '/warehouse/counts', module: 'stocktake' },
      { label: 'Tồn kho', path: '/warehouse/stock', module: 'stock' },
      { label: 'Truy xuất nguồn gốc', path: '/warehouse/trace', module: 'trace' },
      { label: 'Cài đặt kho', path: '/warehouse/settings', module: 'warehouse_settings' },
    ],
  },
  {
    label: 'Tài chính', icon: 'chart', children: [
      { label: 'Hoá đơn', path: '/finance/invoices', module: 'finance' },
      { label: 'Thanh toán', path: '/finance/payments', module: 'finance' },
      { label: 'Lịch thu theo đợt', path: '/finance/schedule', module: 'finance' },
      { label: 'Công nợ & tuổi nợ', path: '/finance/aging', module: 'finance' },
    ],
  },
  {
    label: 'Danh mục', icon: 'catalog', children: [
      { label: 'Thành phẩm', path: '/products', module: 'materials.products' },
      { label: 'Định mức BOM', path: '/bom', module: 'materials.bom' },
      { label: 'Vật tư', path: '/materials', module: 'materials.items' },
      { label: 'Đối tác', path: '/partners', module: 'materials.partners' },
      { label: 'Nhân sự', path: '/employees', module: 'hr' },
    ],
  },
  {
    label: 'Báo cáo & BI', icon: 'chart', children: [
      { label: 'Báo cáo', path: '/reports', module: 'reports' },
      { label: 'Phân tích BI', path: '/bi', module: 'bi' },
    ],
  },
  { label: 'BOM ERPNext', icon: 'chart', path: '/erp', module: 'erp' },
  {
    label: 'Nội bộ', icon: 'comms', children: [
      { label: 'Thông báo', path: '/announcements', module: 'comms' },
      { label: 'Bình chọn', path: '/poll', module: 'comms' },
      { label: 'Khen thưởng', path: '/thuong', module: 'rewards' },
    ],
  },
  {
    label: 'Quản trị', icon: 'shield', children: [
      { label: 'Người dùng', path: '/admin/users', module: 'admin' },
      { label: 'Vai trò & phân quyền', path: '/admin/roles', module: 'admin' },
      { label: 'Nhật ký kiểm toán', path: '/admin/audit-log', module: 'audit' },
      { label: 'Cài đặt', path: '/admin/settings', module: 'admin' },
    ],
  },
]

/** Danh sách module + tên hiển thị (dùng cho màn hình phân quyền) */
export const MODULES: { id: string; name: string }[] = [
  { id: 'dashboard', name: 'Tổng quan' }, { id: 'my_work', name: 'Việc của tôi' }, { id: 'chat', name: 'Chat nội bộ' },
  { id: 'comms', name: 'Thông báo & bình chọn' }, { id: 'sales', name: 'Bán hàng' }, { id: 'pr', name: 'Đề nghị mua (PR)' },
  { id: 'purchasing', name: 'Báo giá & PO' }, { id: 'production', name: 'Dự án sản xuất' }, { id: 'cutting', name: 'Sổ cắt vật liệu' },
  { id: 'welding', name: 'Hàn & kiểm tra' }, { id: 'warehouse', name: 'Phiếu kho' }, { id: 'stocktake', name: 'Kiểm kê' },
  { id: 'stock', name: 'Tồn kho' }, { id: 'trace', name: 'Truy xuất' }, { id: 'warehouse_settings', name: 'Cài đặt kho' },
  { id: 'catalog', name: 'Danh mục' }, { id: 'hr', name: 'Nhân sự' }, { id: 'bi', name: 'Báo cáo & BI' },
  { id: 'rewards', name: 'Khen thưởng' }, { id: 'audit', name: 'Nhật ký kiểm toán' },
  { id: 'engineering', name: 'Kỹ thuật (BOM, quy trình)' }, { id: 'drawings', name: 'Bản vẽ kỹ thuật' }, { id: 'mfg', name: 'Lệnh sản xuất' }, { id: 'mfg.report', name: 'Báo công đoạn tại xưởng' },
  { id: 'erp', name: 'ERPNext (nhúng — sổ gốc)' }, { id: 'finance', name: 'Tài chính – Kế toán' },
  { id: 'qc', name: 'Chất lượng (QC)' }, { id: 'qc.final', name: 'QC: kiểm đầu vào / cuối cùng' }, { id: 'qc.cost', name: 'QC: chi phí NCR' },
  { id: 'ceo_dashboard', name: 'Dashboard Ban giám đốc' }, { id: 'portal', name: 'Cổng khách B2B' },
]

export const ACTIONS: { id: string; name: string }[] = [
  { id: 'view', name: 'Xem' }, { id: 'create', name: 'Thêm' }, { id: 'edit', name: 'Sửa' },
  { id: 'delete', name: 'Xoá' }, { id: 'approve', name: 'Duyệt' }, { id: 'export', name: 'Xuất' },
  { id: 'view_sensitive', name: 'Xem dữ liệu nhạy cảm' },
]
