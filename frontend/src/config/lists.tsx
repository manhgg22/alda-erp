import { supabase, translateError } from '../lib/supabase'
import { daysAgoVN, fmtDate, fmtMoney } from '../lib/format'
import { Badge } from '../components/ui'
import type { Column, ListConfig, Row } from '../components/ListPage'
import {
  DIRECTION_LABEL, Erp, FinBadge, INVOICE_DOCTYPE, INVOICE_STATUS, KIND_LABEL, METHOD_LABEL, PAYMENT_STATUS,
  loadInvoices, loadPayments, statusLabel, statusOptions, sum, type Kind,
} from '../lib/finance'
import { labelOptions, NCR_DISPOSITION, NCR_STATUS, QC_KIND, QC_RESULT, QC_STATUS, QC_TABS, QC_TARGET, QcBadge, QcErpLink } from '../lib/qc'
import { SALES_STATUS, salesColumns, statusOptions as salesStatusOptions } from '../lib/sales'
import { SALES_TABS, SalesBadge } from '../components/SalesUi'

/* ===================== BÁN HÀNG ===================== */
// Đọc qua view *_v (DB che giá theo sales.prices). Ghi chỉ qua RPC ở các trang chi tiết nên danh sách là readOnly.
// canPrice = false → không yêu cầu cột tiền và không dựng cột tiền (kể cả trong "Cột" và xuất Excel).
const salesStatus = (...values: string[]) => ({
  columns: { key: 'status', label: 'Trạng thái', value: (r: Row) => SALES_STATUS[r.status]?.[0] ?? r.status, render: (r: Row) => <SalesBadge value={r.status} /> },
  filters: [{ key: 'status', label: 'Mọi trạng thái', options: salesStatusOptions(...values) }],
})
const money = (canPrice: boolean, key: string, label: string): Column[] => (canPrice ? [{ key, label, type: 'money', align: 'right' }] : [])
const projectCode: Column = { key: 'project_code', label: 'Mã đơn', type: 'code' }

export function salesQuotes(canPrice: boolean): ListConfig {
  const status = salesStatus('draft', 'pending', 'approved', 'rejected', 'sent', 'won', 'lost', 'superseded', 'cancelled')
  return {
    crumb: ['Bán hàng', 'Báo giá'], module: 'sales', source: 'sales_quotes_v', select: salesColumns(canPrice).quote,
    tabs: SALES_TABS, readOnly: true, ownerKey: 'owner_id', searchKeys: ['code', 'title', 'customer_name', 'lead_code', 'project_code'],
    order: { col: 'created_at' }, dateField: 'quote_date', initialFrom: daysAgoVN(365), filters: status.filters,
    kpis: [
      { label: 'Chờ duyệt', icon: '⏳', tone: 'amber', count: (r) => r.filter((x) => x.status === 'pending').length },
      { label: 'Đã gửi khách', icon: '✉', tone: 'blue', count: (r) => r.filter((x) => x.status === 'sent').length },
      { label: 'Thắng', icon: '✓', tone: 'green', count: (r) => r.filter((x) => x.status === 'won').length },
      { label: 'Hết hiệu lực', icon: '⌛', tone: 'red', count: (r) => r.filter((x) => x.expired).length },
    ],
    columns: [
      { key: 'code', label: 'Số báo giá', type: 'code' }, { key: 'title', label: 'Tiêu đề' }, { key: 'customer_name', label: 'Khách hàng' },
      { key: 'lead_code', label: 'Yêu cầu', type: 'code' }, projectCode,
      { key: 'quote_date', label: 'Ngày', type: 'date' }, { key: 'valid_until', label: 'Hiệu lực đến', type: 'date' },
      ...money(canPrice, 'total', 'Tổng (gồm VAT)'), status.columns, { key: 'owner_name', label: 'Phụ trách' },
    ],
    createPath: canPrice ? '/sales/quotes/new' : undefined, createLabel: 'Tạo báo giá', rowPath: (r) => `/sales/quotes/${r.id}`,
    emptyText: 'Chưa có báo giá',
  }
}

export function salesContracts(canPrice: boolean): ListConfig {
  const status = salesStatus('draft', 'pending', 'active', 'rejected', 'expired', 'closed', 'cancelled')
  return {
    crumb: ['Bán hàng', 'Hợp đồng'], module: 'sales', source: 'sales_contracts_v', select: salesColumns(canPrice).contract,
    tabs: SALES_TABS, readOnly: true, ownerKey: 'owner_id', searchKeys: ['code', 'title', 'customer_name', 'project_code'],
    order: { col: 'created_at' }, filters: status.filters,
    kpis: [
      { label: 'Chờ duyệt', icon: '⏳', tone: 'amber', count: (r) => r.filter((x) => x.status === 'pending').length },
      { label: 'Đang hiệu lực', icon: '✓', tone: 'blue', count: (r) => r.filter((x) => x.status === 'active').length },
      { label: 'Sắp hết hạn (30 ngày)', icon: '⌛', tone: 'violet', count: (r) => r.filter((x) => x.expiring_soon).length },
      { label: 'Bị từ chối', icon: '⊘', tone: 'red', count: (r) => r.filter((x) => x.status === 'rejected').length },
    ],
    columns: [
      { key: 'code', label: 'Số HĐ', type: 'code' }, { key: 'title', label: 'Tên hợp đồng' }, { key: 'customer_name', label: 'Khách hàng' },
      projectCode, { key: 'kind', label: 'Loại' }, ...money(canPrice, 'value', 'Giá trị HĐ'), ...money(canPrice, 'ordered_value', 'Đã đặt hàng'),
      { key: 'delivery_date', label: 'Hạn giao', type: 'date' }, status.columns, { key: 'owner_name', label: 'Phụ trách' },
    ],
    rowPath: (r) => `/sales/contracts/${r.id}`, emptyText: 'Chưa có hợp đồng — lập từ báo giá đã duyệt',
  }
}

export function salesOrders(canPrice: boolean): ListConfig {
  const status = salesStatus('draft', 'confirmed', 'producing', 'delivered', 'closed', 'cancelled')
  return {
    crumb: ['Bán hàng', 'Đơn bán'], module: 'sales', source: 'sales_orders_v', select: salesColumns(canPrice).order,
    tabs: SALES_TABS, readOnly: true, ownerScopes: false, searchKeys: ['code', 'customer_name', 'project_code', 'contract_code'],
    dateField: 'order_date', initialFrom: daysAgoVN(365), order: { col: 'order_date' }, filters: status.filters,
    columns: [
      { key: 'code', label: 'Số đơn bán', type: 'code' }, projectCode, { key: 'customer_name', label: 'Khách hàng' },
      { key: 'contract_code', label: 'Hợp đồng', type: 'code' }, { key: 'order_date', label: 'Ngày đặt', type: 'date' },
      { key: 'due_date', label: 'Hạn giao', type: 'date' }, { key: 'delivered_total', label: 'Đã giao', type: 'num', align: 'right' },
      { key: 'qty_total', label: 'Tổng SL', type: 'num', align: 'right' }, ...money(canPrice, 'total', 'Giá trị (gồm VAT)'), status.columns,
    ],
    rowPath: (r) => `/sales/orders/${r.id}`, emptyText: 'Chưa có đơn bán — tự tạo khi hợp đồng được duyệt',
  }
}

export const salesCustomers: ListConfig = {
  // module = materials.partners để nút Thêm/Sửa đúng với RLS của bảng partners
  crumb: ['Bán hàng', 'Khách hàng'], module: 'materials.partners', source: 'partners_v', table: 'partners',
  tabs: SALES_TABS, readOnly: true, searchKeys: ['code', 'name', 'phone', 'contact_name'], order: { col: 'name', asc: true }, ownerKey: 'owner_id',
  loadRows: async () => {
    const { data, error } = await supabase.from('partners_v').select('*').in('kind', ['customer', 'both']).order('name').limit(5000)
    if (error) throw new Error(translateError(error.message))
    return data ?? []
  },
  columns: [
    { key: 'code', label: 'Mã', type: 'code' }, { key: 'name', label: 'Tên khách hàng' },
    { key: 'contact_name', label: 'Người liên hệ', render: sens('contact_name') }, { key: 'phone', label: 'Điện thoại', render: sens('phone') },
    { key: 'email', label: 'Email', render: sens('email') }, { key: 'province', label: 'Tỉnh/thành', render: sens('province') },
    { key: 'active', label: 'Trạng thái', type: 'status' },
  ],
  form: partnerForm(), formDefaults: { kind: 'customer', active: true }, createLabel: 'Thêm khách hàng',
  rowPath: (r) => `/sales/customers/${r.id}`,
}

/* ===================== MUA HÀNG ===================== */
const purTabs = [
  { label: 'PR', to: '/purchasing' }, { label: 'Báo giá', to: '/purchasing?tab=quotes' }, { label: 'PO', to: '/purchasing?tab=po' },
]

export const purchaseRequests: ListConfig = {
  crumb: ['Mua hàng', 'Đề nghị mua (PR)'], module: 'pr', source: 'purchase_requests_v', table: 'purchase_requests',
  tabs: purTabs, searchKeys: ['code', 'title', 'requested_by_name'], dateField: 'created_at',
  kpis: [
    { label: 'Chờ tôi duyệt', iconName: 'how_to_reg_outlined', tone: 'amber', count: (r) => r.filter((x) => x.my_turn).length },
    { label: 'Đã duyệt chưa mua', iconName: 'shopping_cart_outlined', tone: 'blue', count: (r) => r.filter((x) => x.status === 'approved').length },
    { label: 'Quá hạn cần hàng', iconName: 'event_busy_outlined', tone: 'red', count: (r) => r.filter((x) => x.overdue).length },
  ],
  columns: [
    { key: 'code', label: 'Mã', type: 'code', width: 128, render: r => <><span className="pr-code">{r.code}</span><div className="muted small">{fmtDate(r.created_at)}</div></> },
    { key: 'title', label: 'Tiêu đề', width: 200, value: r => r.title, render: r => <span className="pr-title">{r.priority === 'urgent' && <Badge value="urgent" />}<b>{r.title}</b></span> },
    { key: 'requested_by_name', label: 'Người yêu cầu' }, { key: 'need_date', label: 'Ngày cần', type: 'date' },
    { key: 'priority', label: 'Ưu tiên', width: 90, value: r => r.priority, render: r => r.priority === 'urgent' ? <span className="danger-text">! Gấp</span> : <span className="muted">Thường</span> },
    { key: 'estimated_total', label: 'Tổng ước tính', type: 'money', align: 'right', width: 140, permission: 'prices' },
    { key: 'status', label: 'Trạng thái', type: 'status', width: 140 },
    { key: 'progress_pct', label: 'Tiến độ mua', width: 120, value: r => r.progress_pct, render: (r) => ['draft', 'pending', 'rejected', 'cancelled'].includes(r.status) ? '—' : <Progress pct={r.progress_pct} /> },
  ],
  createPath: '/purchasing/pr/new', createLabel: 'Tạo PR', rowPath: (r) => `/purchasing/pr/${r.id}`,
  emptyText: 'Chưa có PR trong khoảng ngày này',
  filters: [{ key: 'status', label: 'Mọi trạng thái' }, { key: 'requested_by', label: 'Mọi người tạo' }, { key: 'warehouse_id', label: 'Mọi kho nhận' }],
}

export const quotations: ListConfig = {
  crumb: ['Mua hàng', 'Báo giá'], module: 'purchasing', source: 'quotations_v', tabs: purTabs,
  searchKeys: ['code', 'supplier_name', 'supplier_quote_no', 'pr_code'], dateField: 'quote_date',
  order: { col: 'quote_date' },
  kpis: [
    { label: 'Đang chờ phản hồi', iconName: 'hourglass_empty_baseline', tone: 'amber', count: r => r.filter(x => x.status === 'requested').length },
    { label: 'Sắp hết hiệu lực', iconName: 'event_busy_outlined', tone: 'red', count: r => r.filter(x => x.valid_until && new Date(x.valid_until).getTime() >= Date.now() - 86400000 && new Date(x.valid_until).getTime() <= Date.now() + 7 * 86400000).length },
  ],
  columns: [
    { key: 'code', label: 'Mã', type: 'code' }, { key: 'supplier_name', label: 'Nhà cung cấp' },
    { key: 'supplier_quote_no', label: 'Số BG của NCC' }, { key: 'quote_date', label: 'Ngày BG', type: 'date' },
    { key: 'pr_code', label: 'PR liên kết' }, { key: 'line_count', label: 'Dòng', type: 'num', align: 'right' },
    { key: 'valid_until', label: 'Hiệu lực đến', type: 'date' }, { key: 'total', label: 'Tổng', type: 'money', align: 'right', permission: 'prices' },
    { key: 'lead_time_days', label: 'Thời gian giao', type: 'num' }, { key: 'attachment_count', label: 'Tệp', type: 'num' },
    { key: 'status', label: 'Trạng thái', type: 'status' },
  ],
  createLabel: 'Khai báo báo giá', createPath: '/purchasing?tab=quotes&document=new', createPermission: 'prices',
  rowPath: r => `/purchasing/quotes/${r.id}`,
  emptyText: 'Chưa có báo giá. Bấm "Khai báo báo giá" để nhập báo giá NCC gửi (email, Zalo, giấy…), rồi gắn vào PR.',
}

export const purchaseOrders: ListConfig = {
  crumb: ['Mua hàng', 'Đơn mua (PO)'], module: 'purchasing', source: 'purchase_orders_v', tabs: purTabs,
  searchKeys: ['code', 'supplier_name', 'note'], dateField: 'order_date',
  order: { col: 'order_date' },
  kpis: [
    { label: 'Chờ duyệt', iconName: 'how_to_reg_outlined', tone: 'amber', count: r => r.filter(x => x.status === 'pending').length },
    { label: 'Đang chờ giao', iconName: 'local_shipping_outlined', tone: 'blue', count: r => r.filter(x => ['approved', 'sent', 'partial'].includes(x.status)).length },
    { label: 'Giao trễ', iconName: 'event_busy_outlined', tone: 'red', count: r => r.filter(x => ['approved', 'sent', 'partial'].includes(x.status) && x.expected_date && new Date(x.expected_date).getTime() < Date.now()).length },
  ],
  columns: [
    { key: 'code', label: 'Mã', type: 'code' }, { key: 'supplier_name', label: 'Nhà cung cấp' },
    { key: 'warehouse_name', label: 'Kho nhận' },
    { key: 'order_date', label: 'Ngày đặt', type: 'date' }, { key: 'expected_date', label: 'Giao dự kiến', type: 'date' },
    { key: 'total', label: 'Tổng tiền', type: 'money', align: 'right', permission: 'prices' },
    { key: 'progress_pct', label: 'Tiến độ nhận', value: r => r.progress_pct, render: r => <Progress pct={r.progress_pct} /> },
    { key: 'status', label: 'Trạng thái', type: 'status' },
  ],
  createLabel: 'Tạo PO', createPath: '/purchasing?tab=po&document=new', createPermission: 'prices',
  rowPath: r => `/purchasing/po/${r.id}`,
  emptyText: 'Chưa có PO. Chọn các PR đã duyệt ở tab PR rồi bấm "Tạo PO"',
}

/* ===================== KHO ===================== */
const stockDocColumns = (withType: boolean) => [
  { key: 'doc_date', label: 'Ngày', type: 'date' as const },
  { key: 'doc_no', label: 'Số phiếu', type: 'code' as const },
  ...(withType ? [{ key: 'doc_type', label: 'Loại', render: (r: Row) => (r.doc_type === 'issue' ? 'Xuất kho' : 'Điều chuyển') }] : []),
  { key: 'from', label: 'Bên giao', render: (r: Row) => r.from_wh?.name ?? r.partner?.name ?? '—' },
  { key: 'to', label: 'Bên nhận', render: (r: Row) => r.to_wh?.name ?? r.partner?.name ?? '—' },
  { key: 'reason', label: 'Lý do' }, { key: 'giver_name', label: 'Người giao' }, { key: 'receiver_name', label: 'Người nhận' },
  { key: 'total_qty', label: 'Tổng SL', align: 'right' as const, render: (r: Row) => (r.lines ?? []).reduce((s: number, l: Row) => s + Number(l.qty), 0) },
  { key: 'creator', label: 'Người lập', render: (r: Row) => r.creator?.full_name ?? '—' },
  { key: 'status', label: 'Trạng thái', type: 'status' as const },
]
const stockDocSelect = '*, from_wh:warehouses!stock_docs_from_warehouse_id_fkey(name), to_wh:warehouses!stock_docs_to_warehouse_id_fkey(name), partner:partners_v(name), creator:profiles!stock_docs_created_by_fkey(full_name), lines:stock_doc_lines(qty)'

export const receipts: ListConfig = {
  crumb: ['Kho', 'Nhập kho'], module: 'warehouse.in', source: 'stock_docs', where: [['doc_type', 'receipt']],
  select: stockDocSelect, searchKeys: ['doc_no', 'reason', 'giver_name', 'receiver_name'], dateField: 'doc_date',
  order: { col: 'doc_date' }, columns: stockDocColumns(false),
  createPath: '/warehouse/docs/new?type=receipt', createLabel: 'Tạo phiếu nhập', rowPath: (r) => `/warehouse/docs/${r.id}`,
  emptyText: 'Chưa có phiếu trong khoảng ngày này',
}

export const issues: ListConfig = {
  crumb: ['Kho', 'Xuất & điều chuyển', 'Phiếu xuất'], module: 'warehouse.out', source: 'stock_docs',
  select: stockDocSelect, searchKeys: ['doc_no', 'reason', 'giver_name', 'receiver_name'], dateField: 'doc_date',
  order: { col: 'doc_date' }, columns: stockDocColumns(true),
  kpis: [
    { label: 'Xuất kho', icon: '📦', tone: 'amber', count: (r) => r.filter((x) => x.doc_type === 'issue').length },
    { label: 'Điều chuyển', icon: '⇄', tone: 'violet', count: (r) => r.filter((x) => x.doc_type === 'transfer').length },
    { label: 'Đang vận chuyển', icon: '🚚', tone: 'blue', count: (r) => r.filter((x) => x.status === 'in_transit').length },
  ],
  createPath: '/warehouse/docs/new?type=issue', createLabel: 'Tạo phiếu xuất', rowPath: (r) => `/warehouse/docs/${r.id}`,
  emptyText: 'Chưa có phiếu trong khoảng ngày này',
}

export const stocktakes: ListConfig = {
  crumb: ['Kho', 'Kiểm kê'], module: 'stocktake', source: 'stocktakes',
  select: '*, warehouse:warehouses(name), creator:profiles!stocktakes_created_by_fkey(full_name), lines:stocktake_lines(id)',
  searchKeys: ['doc_no', 'note', 'counter_name'], dateField: 'doc_date', order: { col: 'doc_date' },
  columns: [
    { key: 'doc_date', label: 'Ngày', type: 'date' }, { key: 'doc_no', label: 'Số phiếu', type: 'code' },
    { key: 'warehouse', label: 'Kho kiểm', render: (r) => r.warehouse?.name ?? '—' }, { key: 'note', label: 'Ghi chú' },
    { key: 'counter_name', label: 'Người kiểm' },
    { key: 'lines', label: 'Số dòng', align: 'right', render: (r) => `${r.lines?.length ?? 0} dòng` },
    { key: 'creator', label: 'Người lập', render: (r) => r.creator?.full_name ?? '—' },
    { key: 'status', label: 'Trạng thái', type: 'status' },
  ],
  form: [
    { key: 'warehouse_id', label: 'Kho kiểm', type: 'ref', required: true, ref: { table: 'warehouses', label: 'name' } },
    { key: 'counter_name', label: 'Người kiểm' },
    { key: 'note', label: 'Ghi chú', type: 'textarea' },
  ],
  createLabel: 'Tạo phiếu kiểm kê', rowPath: (r) => `/warehouse/docs/${r.id}`,
}

/* ===================== DANH MỤC ===================== */
export const products: ListConfig = {
  crumb: ['Danh mục', 'Thành phẩm'], module: 'materials.products', source: 'products',
  select: '*, type:product_types(name), bom(id), orders:projects(id)', searchKeys: ['code', 'name', 'spec'], order: { col: 'code', asc: true },
  columns: [
    { key: 'code', label: 'Mã', type: 'code' }, { key: 'name', label: 'Tên sản phẩm' },
    { key: 'type', label: 'Loại', render: (r) => r.type?.name ?? '—' }, { key: 'spec', label: 'Thông số' },
    { key: 'ref_price', label: 'Giá tham khảo', type: 'money', align: 'right' },
    { key: 'bom', label: 'Dòng BOM', align: 'right', value: (r) => r.bom?.length ?? 0, render: (r) => r.bom?.length ?? 0 },
    { key: 'stock_qty', label: 'Tồn kho', align: 'right', value: (r) => Number(r.stock_qty ?? 0), render: (r) => <span>{Number(r.stock_qty ?? 0).toLocaleString('vi-VN')}</span> },
    { key: 'orders', label: 'Đơn hàng', align: 'right', value: (r) => r.orders?.length ?? 0, render: (r) => r.orders?.length ?? 0 },
    { key: 'active', label: 'Trạng thái', type: 'status' },
  ],
  form: [
    { key: 'code', label: 'Mã', required: true }, { key: 'name', label: 'Tên sản phẩm', required: true },
    { key: 'type_id', label: 'Loại', type: 'ref', ref: { table: 'product_types', label: 'name' } },
    { key: 'spec', label: 'Thông số', type: 'textarea' }, { key: 'ref_price', label: 'Giá tham khảo (₫)', type: 'number' },
    { key: 'unit_id', label: 'Đơn vị', type: 'ref', ref: { table: 'units', label: 'code' } },
    { key: 'active', label: 'Đang dùng', type: 'bool' },
  ],
  formDefaults: { active: true }, createLabel: 'Thêm sản phẩm', emptyText: 'Chưa có sản phẩm nào',
}

export const materials: ListConfig = {
  rowPath: r => `/materials/${r.id}`,
  crumb: ['Danh mục', 'Vật tư'], module: 'materials.items', source: 'materials',
  leftTree: { source: 'material_categories', parentKey: 'parent_id', labelKey: 'name', filterKey: 'category_id', rootLabel: 'Tất cả vật tư', title: 'Danh mục' },
  select: '*, category:material_categories(name), unit:units(code), supplier:partners_v!materials_main_supplier_id_fkey(name)',
  searchKeys: ['code', 'name', 'spec'], order: { col: 'code', asc: true },
  columns: [
    { key: 'code', label: 'Mã', type: 'code' },
    { key: 'name', label: 'Tên vật tư', render: (r) => <><b>{r.name}</b>{r.spec && <div className="muted small">{r.spec}</div>}</> },
    { key: 'category', label: 'Danh mục', render: (r) => r.category?.name ?? '—' },
    { key: 'kind', label: 'Phân loại', render: (r) => ({ material: 'Vật tư', consumable: 'Tiêu hao', tool: 'Công cụ', other: 'Khác' } as Record<string, string>)[r.kind] ?? r.kind },
    { key: 'unit', label: 'Đơn vị', render: (r) => r.unit?.code ?? '—' },
    { key: 'supplier', label: 'NCC chính', render: (r) => r.supplier?.name ?? '—' },
    { key: 'active', label: 'Trạng thái', type: 'status' },
  ],
  form: [
    { key: 'code', label: 'Mã (VT-00001)', required: true }, { key: 'name', label: 'Tên vật tư', required: true },
    { key: 'spec', label: 'Quy cách / mô tả' },
    { key: 'category_id', label: 'Danh mục', type: 'ref', ref: { table: 'material_categories', label: 'name' } },
    { key: 'kind', label: 'Phân loại', type: 'select', options: [
      { value: 'material', label: 'Vật tư' }, { value: 'consumable', label: 'Tiêu hao' }, { value: 'tool', label: 'Công cụ' }, { value: 'other', label: 'Khác' }] },
    { key: 'unit_id', label: 'Đơn vị', type: 'ref', ref: { table: 'units', label: 'code' } },
    { key: 'main_supplier_id', label: 'NCC chính', type: 'ref', ref: { table: 'partners_v', label: 'name' } },
    { key: 'min_stock', label: 'Tồn tối thiểu', type: 'number' },
    { key: 'track_lot', label: 'Quản lý theo lô/serial/heat', type: 'bool' },
    { key: 'active', label: 'Đang dùng', type: 'bool' },
  ],
  formDefaults: { active: true, kind: 'material', min_stock: 0 }, createLabel: 'Thêm vật tư',
}

export const partners: ListConfig = {
  crumb: ['Danh mục', 'Đối tác'], module: 'materials.partners', source: 'partners_v', table: 'partners',
  select: '*, owner:profiles(full_name)', searchKeys: ['code', 'name'], order: { col: 'code', asc: false },
  kpis: [
    { label: 'Nhà cung cấp', icon: '🚚', tone: 'blue', count: (r) => r.filter((x) => x.kind !== 'customer').length },
    { label: 'Khách hàng', icon: '🏢', tone: 'violet', count: (r) => r.filter((x) => x.kind !== 'supplier').length },
  ],
  columns: [
    { key: 'code', label: 'Mã', type: 'code' }, { key: 'name', label: 'Tên đối tác', render: (r) => <><b>{r.name}</b>{r.address && <div className="muted small">{r.address}</div>}</> }, { key: 'kind', label: 'Loại', type: 'status' },
    { key: 'owner', label: 'Người phụ trách', render: (r) => r.owner?.full_name ?? '—' },
    { key: 'tax_code', label: 'Mã số thuế', render: sens('tax_code') }, { key: 'contact_name', label: 'Người liên hệ', render: sens('contact_name') },
    { key: 'phone', label: 'Điện thoại', render: sens('phone') }, { key: 'email', label: 'Email', render: sens('email') },
    { key: 'city', label: 'Thành phố', render: sens('city') }, { key: 'province', label: 'Tỉnh/thành', render: sens('province') },
    { key: 'active', label: 'Trạng thái', render: (r) => <span className={`badge badge-${r.active ? 'green' : 'gray'}`}>● {r.active ? 'Hoạt động' : 'Ngừng'}</span> },
  ],
  form: partnerForm(), formDefaults: { kind: 'supplier', active: true }, createLabel: 'Thêm đối tác',
}

export const employees: ListConfig = {
  crumb: ['Danh mục', 'Nhân sự'], module: 'hr', source: 'employees',
  select: '*, department:departments(name)', searchKeys: ['code', 'full_name', 'title', 'phone'], order: { col: 'code', asc: true },
  columns: [
    { key: 'code', label: 'Mã', type: 'code' }, { key: 'full_name', label: 'Họ tên', render: (r) => <b>{r.full_name}</b> },
    { key: 'department', label: 'Tổ / bộ phận', render: (r) => r.department?.name ?? '—' },
    { key: 'title', label: 'Chức danh' }, { key: 'phone', label: 'Điện thoại' },
    { key: 'status', label: 'Trạng thái', type: 'status' },
  ],
  form: [
    { key: 'code', label: 'Mã (NV-0001)', required: true }, { key: 'full_name', label: 'Họ tên', required: true },
    { key: 'department_id', label: 'Tổ / bộ phận', type: 'ref', ref: { table: 'departments', label: 'name' } },
    { key: 'title', label: 'Chức danh' }, { key: 'phone', label: 'Điện thoại' },
    { key: 'user_id', label: 'Tài khoản đăng nhập', type: 'ref', ref: { table: 'profiles', label: 'email' } },
    { key: 'status', label: 'Trạng thái', type: 'select', options: opt('working', 'leave', 'quit') },
  ],
  formDefaults: { status: 'working' }, createLabel: 'Thêm nhân sự',
}

/* ===================== NỘI BỘ & QUẢN TRỊ ===================== */
export const announcements: ListConfig = {
  crumb: ['Nội bộ', 'Thông báo'], module: 'comms', source: 'announcements', select: '*, author:profiles(full_name)',
  searchKeys: ['title', 'body'], order: { col: 'created_at' },
  columns: [
    { key: 'pinned', label: '', render: (r) => (r.pinned ? '📌' : '') }, { key: 'title', label: 'Tiêu đề', render: (r) => <b>{r.title}</b> },
    { key: 'body', label: 'Nội dung' }, { key: 'author', label: 'Người đăng', render: (r) => r.author?.full_name ?? '—' },
    { key: 'created_at', label: 'Ngày', type: 'date' },
  ],
  form: [
    { key: 'title', label: 'Tiêu đề', required: true }, { key: 'body', label: 'Nội dung', type: 'textarea' },
    { key: 'pinned', label: 'Ghim lên đầu', type: 'bool' },
  ],
  createLabel: 'Đăng thông báo',
}

export const rewards: ListConfig = {
  crumb: ['Nội bộ', 'Khen thưởng'], module: 'rewards', source: 'rewards',
  select: '*, employee:employees(full_name, code), giver:profiles(full_name)', searchKeys: ['reason'], dateField: 'given_at',
  order: { col: 'given_at' },
  columns: [
    { key: 'given_at', label: 'Ngày', type: 'date' }, { key: 'employee', label: 'Nhân viên', render: (r) => r.employee ? `${r.employee.code} · ${r.employee.full_name}` : '—' },
    { key: 'reason', label: 'Lý do' }, { key: 'points', label: 'Điểm', type: 'num', align: 'right' },
    { key: 'amount', label: 'Tiền thưởng', type: 'money', align: 'right' }, { key: 'giver', label: 'Người trao', render: (r) => r.giver?.full_name ?? '—' },
  ],
  form: [
    { key: 'employee_id', label: 'Nhân viên', type: 'ref', required: true, ref: { table: 'employees', label: 'full_name' } },
    { key: 'reason', label: 'Lý do', required: true, type: 'textarea' }, { key: 'points', label: 'Điểm', type: 'number' },
    { key: 'amount', label: 'Tiền thưởng (₫)', type: 'number' },
  ],
  createLabel: 'Ghi khen thưởng',
}

export const auditLog: ListConfig = {
  crumb: ['Quản trị', 'Nhật ký kiểm toán'], module: 'audit', source: 'audit_log', select: '*, user:profiles(full_name)',
  searchKeys: ['table_name', 'op', 'row_id'], dateField: 'at', order: { col: 'at' },
  columns: [
    { key: 'at', label: 'Thời điểm', render: (r) => new Date(r.at).toLocaleString('vi-VN') },
    { key: 'user', label: 'Người thao tác', render: (r) => r.user?.full_name ?? '—' },
    { key: 'table_name', label: 'Bảng' },
    { key: 'op', label: 'Thao tác', render: (r) => ({ INSERT: 'Thêm', UPDATE: 'Sửa', DELETE: 'Xoá' } as Record<string, string>)[r.op] ?? r.op },
    { key: 'row_id', label: 'Bản ghi', type: 'code' },
    { key: 'new_data', label: 'Chi tiết', render: (r) => <details><summary>Xem</summary><pre className="json">{JSON.stringify(r.new_data ?? r.old_data, null, 1)}</pre></details> },
  ],
}

/* ===================== helpers ===================== */
function opt(...values: string[]) {
  const L: Record<string, string> = {
    draft: 'Nháp', pending: 'Chờ duyệt', approved: 'Đã duyệt', confirmed: 'Đã xác nhận', producing: 'Đang sản xuất',
    delivered: 'Đã giao', closed: 'Đã đóng', cancelled: 'Đã huỷ', received: 'Đã nhận', selected: 'Được chọn', rejected: 'Từ chối',
    sent: 'Đã gửi NCC', partial: 'Nhận một phần', working: 'Đang làm', leave: 'Nghỉ phép', quit: 'Đã nghỉ',
  }
  return values.map((v) => ({ value: v, label: L[v] ?? v }))
}

/** Ô dữ liệu nhạy cảm: hiện 🔒 khi người dùng không có quyền view_sensitive */
function sens(key: string) {
  const Cell = (r: Row) => (r.sensitive_visible ? (r[key] ?? <span className="muted">—</span>) : <span className="muted" title="Không có quyền xem">🔒</span>)
  return Cell
}

function partnerForm() {
  return [
    { key: 'code', label: 'Mã (DT-0001)' }, { key: 'name', label: 'Tên đối tác', required: true },
    { key: 'kind', label: 'Loại', type: 'select' as const, options: [
      { value: 'supplier', label: 'Nhà cung cấp' }, { value: 'customer', label: 'Khách hàng' }, { value: 'both', label: 'Cả hai' }] },
    { key: 'owner_id', label: 'Người phụ trách', type: 'ref' as const, ref: { table: 'profiles', label: 'full_name' } },
    { key: 'tax_code', label: 'Mã số thuế' }, { key: 'contact_name', label: 'Người liên hệ' },
    { key: 'phone', label: 'Điện thoại' }, { key: 'email', label: 'Email' },
    { key: 'city', label: 'Thành phố' }, { key: 'province', label: 'Tỉnh/thành' },
    { key: 'address', label: 'Địa chỉ', type: 'textarea' as const }, { key: 'active', label: 'Hoạt động', type: 'bool' as const },
  ]
}

function Progress({ pct }: { pct: number }) {
  return <span className="progress"><span style={{ width: `${Math.min(100, pct ?? 0)}%` }} /><em>{pct ?? 0}%</em></span>
}

/* ===================== TÀI CHÍNH ===================== */
const finInvoiceTabs = [
  { label: 'Tất cả', to: '/finance/invoices' },
  { label: 'Bán ra (AR)', to: '/finance/invoices?kind=sales' },
  { label: 'Mua vào (AP)', to: '/finance/invoices?kind=purchase' },
]
export const finPaymentTabs = [
  { label: 'Phiếu thu/chi', to: '/finance/payments' },
  { label: 'Lịch thu theo đợt', to: '/finance/schedule' },
]

// Còn nợ của hoá đơn đã huỷ / đang chờ ERPNext không được cộng (RPC trả 0 hoặc null)
const owed = (rows: Row[], kind: Kind) => fmtMoney(sum(rows.filter((r) => r.kind === kind), 'outstanding'))

function finInvoices(kinds: Kind[]): ListConfig {
  return {
    crumb: ['Tài chính', 'Hoá đơn'], module: 'finance', source: 'fin_invoices', readOnly: true,
    ownerScopes: false, selectable: false, filteredKpis: true, tabs: finInvoiceTabs,
    searchKeys: ['code', 'erp_name', 'party_name', 'project_code', 'bill_no'], order: { col: 'posting_date' },
    loadRows: async () => (await Promise.all(kinds.map(loadInvoices))).flat(),
    rowPath: (r) => `/finance/invoices/${r.kind}/${encodeURIComponent(r.id)}`,
    emptyText: 'Chưa có hoá đơn',
    filters: [
      { key: 'status', label: 'Mọi trạng thái', options: statusOptions(INVOICE_STATUS, ['unpaid', 'partial', 'overdue', 'paid', 'posting', 'failed', 'cancelling', 'cancelled']) },
      { key: 'debt', label: 'Mọi công nợ', options: [{ value: 'open', label: 'Còn nợ' }, { value: 'none', label: 'Không còn nợ' }] },
    ],
    kpis: [
      ...(kinds.includes('sales') ? [{ label: 'Còn phải thu', icon: '↓', tone: 'green', count: (r: Row[]) => owed(r, 'sales') }] : []),
      ...(kinds.includes('purchase') ? [{ label: 'Còn phải trả', icon: '↑', tone: 'amber', count: (r: Row[]) => owed(r, 'purchase') }] : []),
      { label: 'Hoá đơn quá hạn', icon: '⏰', tone: 'red', count: (r) => r.filter((x) => x.status === 'overdue').length },
      { label: 'ERPNext từ chối', icon: '⊘', tone: 'red', count: (r) => r.filter((x) => x.status === 'failed').length },
    ],
    columns: [
      { key: 'code', label: 'Số trên web', type: 'code', width: 130 },
      { key: 'erp_name', label: 'Chứng từ ERPNext', width: 180, render: (r) => <Erp doctype={INVOICE_DOCTYPE[r.kind as Kind]} name={r.erp_name} /> },
      ...(kinds.length > 1 ? [{ key: 'kind', label: 'Loại', width: 120, value: (r: Row) => KIND_LABEL[r.kind as Kind] }] : []),
      { key: 'party_name', label: 'Đối tác', width: 220 },
      { key: 'project_code', label: 'Mã đơn', width: 110 },
      { key: 'posting_date', label: 'Ngày', type: 'date', width: 110 },
      { key: 'due_date', label: 'Hạn', type: 'date', width: 110 },
      { key: 'grand_total', label: 'Tổng tiền', type: 'money', align: 'right' },
      { key: 'outstanding', label: 'Còn nợ', type: 'money', align: 'right' },
      { key: 'status', label: 'Trạng thái', width: 180, value: (r) => statusLabel(INVOICE_STATUS, r.status), render: (r) => <FinBadge map={INVOICE_STATUS} value={r.status} /> },
      { key: 'bill_no', label: 'Số HĐ GTGT', width: 120 },
    ],
  }
}
export const finInvoicesAll = finInvoices(['sales', 'purchase'])
export const finInvoicesSales = finInvoices(['sales'])
export const finInvoicesPurchase = finInvoices(['purchase'])

const posted = (rows: Row[], direction: string) => fmtMoney(sum(rows.filter((r) => r.direction === direction && r.status === 'posted'), 'amount'))

export const finPayments: ListConfig = {
  crumb: ['Tài chính', 'Thanh toán'], module: 'finance', source: 'fin_payments', readOnly: true,
  ownerScopes: false, selectable: false, filteredKpis: true, tabs: finPaymentTabs,
  searchKeys: ['code', 'erp_name', 'party_name', 'project_code', 'reference_no'], order: { col: 'paid_date' },
  loadRows: loadPayments,
  rowPath: (r) => `/finance/payments/${encodeURIComponent(r.id)}`,
  createPath: '/finance/payments/new', createLabel: 'Lập phiếu',
  emptyText: 'Chưa có phiếu thu/chi',
  filters: [
    { key: 'direction', label: 'Thu và chi', options: [{ value: 'receive', label: 'Phiếu thu' }, { value: 'pay', label: 'Phiếu chi' }] },
    { key: 'status', label: 'Mọi trạng thái', options: statusOptions(PAYMENT_STATUS) },
  ],
  kpis: [
    { label: 'Đã thu', icon: '↓', tone: 'green', count: (r) => posted(r, 'receive') },
    { label: 'Đã chi', icon: '↑', tone: 'amber', count: (r) => posted(r, 'pay') },
    { label: 'Chờ ghi sổ', icon: '⏳', tone: 'violet', count: (r) => r.filter((x) => x.status === 'posting').length },
    { label: 'ERPNext từ chối', icon: '⊘', tone: 'red', count: (r) => r.filter((x) => x.status === 'failed').length },
  ],
  columns: [
    { key: 'code', label: 'Số phiếu', type: 'code', width: 130 },
    { key: 'erp_name', label: 'Chứng từ ERPNext', width: 180, render: (r) => <Erp doctype="Payment Entry" name={r.erp_name} /> },
    { key: 'direction', label: 'Loại', width: 110, value: (r) => DIRECTION_LABEL[r.direction] },
    { key: 'party_name', label: 'Đối tác', width: 220 },
    { key: 'project_code', label: 'Mã đơn', width: 110 },
    { key: 'paid_date', label: 'Ngày', type: 'date', width: 110 },
    { key: 'amount', label: 'Số tiền', type: 'money', align: 'right' },
    { key: 'unallocated', label: 'Chưa cấn trừ', type: 'money', align: 'right' },
    { key: 'method', label: 'Hình thức', width: 120, value: (r) => METHOD_LABEL[r.method] ?? r.method },
    { key: 'reference_no', label: 'Số GD / UNC', width: 140 },
    { key: 'status', label: 'Trạng thái', width: 180, value: (r) => statusLabel(PAYMENT_STATUS, r.status), render: (r) => <FinBadge map={PAYMENT_STATUS} value={r.status} /> },
  ],
}

/* ===================== CHẤT LƯỢNG (QC) ===================== */
// Chỉ đọc: mọi thao tác ghi đi qua RPC ở pages/Qc*.tsx
const qcTarget = (r: Row) => r.target_type === 'weld' ? `Mối hàn ${r.weld_code ?? ''}`
  : r.target_type === 'job_card' ? `${r.wo_code ?? ''} · ${r.job_operation ?? ''}`
    : r.target_type === 'work_order' ? `Lệnh ${r.wo_code ?? ''}`
      : `${r.stock_doc_no ?? ''} · ${r.material_code ?? ''}`

export const qcInspections: ListConfig = {
  crumb: ['Chất lượng', 'Phiếu kiểm'], module: 'qc', source: 'qc_inspections_v', tabs: QC_TABS,
  readOnly: true, selectable: false, ownerScopes: false, dateField: 'created_at', order: { col: 'created_at' },
  searchKeys: ['code', 'template_name', 'project_code', 'wo_code', 'heat_no', 'material_code', 'material_name', 'weld_code', 'stock_doc_no', 'ncr_code'],
  createPath: '/qc?new=1', createLabel: 'Lập phiếu kiểm', rowPath: (r) => `/qc/${r.id}`,
  emptyText: 'Chưa có phiếu kiểm trong khoảng ngày này',
  filters: [
    { key: 'status', label: 'Mọi trạng thái', options: labelOptions(QC_STATUS) },
    { key: 'result', label: 'Mọi kết quả', options: labelOptions(QC_RESULT) },
    { key: 'kind', label: 'Mọi loại kiểm', options: labelOptions(QC_KIND) },
    { key: 'target_type', label: 'Mọi đối tượng kiểm', options: labelOptions(QC_TARGET) },
  ],
  kpis: [
    { label: 'Đang soạn (nháp)', icon: '✎', tone: 'amber', count: (r) => r.filter((x) => x.status === 'draft').length },
    { label: 'Đã chốt đạt', icon: '✓', tone: 'green', count: (r) => r.filter((x) => x.status === 'final' && x.result === 'pass' && !x.superseded_by).length },
    { label: 'Đã chốt không đạt', icon: '⊘', tone: 'red', count: (r) => r.filter((x) => x.status === 'final' && x.result === 'fail' && !x.superseded_by).length },
    { label: 'Lỗi đồng bộ ERPNext', icon: '⚠', tone: 'violet', count: (r) => r.filter((x) => x.erp_error).length },
  ],
  columns: [
    { key: 'code', label: 'Số phiếu', type: 'code' },
    { key: 'template_name', label: 'Mẫu kiểm', width: 220 },
    { key: 'kind', label: 'Loại', value: (r) => QC_KIND[r.kind], render: (r) => QC_KIND[r.kind] },
    { key: 'target_type', label: 'Đối tượng kiểm', width: 230, value: qcTarget, render: qcTarget },
    { key: 'project_code', label: 'Mã đơn' },
    { key: 'qty', label: 'SL', type: 'num', align: 'right', width: 80 },
    { key: 'status', label: 'Trạng thái', value: (r) => QC_STATUS[r.status]?.[0], render: (r) => <><QcBadge map={QC_STATUS} value={r.status} />{r.superseded_by && <span className="muted small"> đã thay thế</span>}</> },
    { key: 'result', label: 'Kết quả', value: (r) => QC_RESULT[r.result]?.[0], render: (r) => <QcBadge map={QC_RESULT} value={r.result} /> },
    { key: 'ncr_code', label: 'NCR', type: 'code' },
    { key: 'inspector_name', label: 'Người kiểm' },
    { key: 'created_at', label: 'Ngày lập', type: 'date' },
    {
      key: 'erp_name', label: 'ERPNext', width: 170, value: (r) => r.erp_name ?? (r.erp_error ? 'Lỗi' : ''),
      render: (r) => r.erp_name ? <span onClick={(e) => e.stopPropagation()}><QcErpLink doctype="Quality Inspection" name={r.erp_name} /></span>
        : r.erp_error ? <span className="badge badge-red" title={r.erp_error}>● Lỗi</span> : <span className="muted">—</span>,
    },
  ],
}

export const qcNcrs: ListConfig = {
  crumb: ['Chất lượng', 'Không phù hợp (NCR)'], module: 'qc', source: 'qc_ncrs_v', tabs: QC_TABS,
  readOnly: true, selectable: false, ownerScopes: false, order: { col: 'created_at' },
  searchKeys: ['code', 'title', 'description', 'project_code', 'wo_code', 'inspection_code', 'assignee_name'],
  createPath: '/qc?tab=ncr&ncr=new', createLabel: 'Mở NCR', rowPath: (r) => `/qc?tab=ncr&ncr=${r.id}`,
  emptyText: 'Chưa có sự không phù hợp',
  filters: [
    { key: 'status', label: 'Mọi trạng thái', options: labelOptions(NCR_STATUS) },
    { key: 'disposition', label: 'Mọi hướng xử lý', options: labelOptions(NCR_DISPOSITION) },
  ],
  kpis: [
    { label: 'Đang mở', icon: '!', tone: 'amber', count: (r) => r.filter((x) => x.status === 'open').length },
    { label: 'Đang xử lý', icon: '⚙', tone: 'violet', count: (r) => r.filter((x) => x.status === 'in_progress').length },
    { label: 'Chờ duyệt nhân nhượng', icon: '⏳', tone: 'red', count: (r) => r.filter((x) => x.status === 'pending_approval').length },
    { label: 'Đã đóng', icon: '✓', tone: 'blue', count: (r) => r.filter((x) => x.status === 'closed').length },
  ],
  columns: [
    { key: 'code', label: 'Số NCR', type: 'code' },
    { key: 'title', label: 'Nội dung', width: 260 },
    { key: 'status', label: 'Trạng thái', width: 190, value: (r) => NCR_STATUS[r.status]?.[0], render: (r) => <QcBadge map={NCR_STATUS} value={r.status} /> },
    { key: 'disposition', label: 'Hướng xử lý', value: (r) => NCR_DISPOSITION[r.disposition] ?? '', render: (r) => NCR_DISPOSITION[r.disposition] ?? '—' },
    { key: 'project_code', label: 'Mã đơn' },
    { key: 'wo_code', label: 'Lệnh SX' },
    { key: 'inspection_code', label: 'Phiếu không đạt', type: 'code' },
    { key: 'assignee_name', label: 'Người xử lý' },
    { key: 'created_at', label: 'Ngày mở', type: 'date' },
  ],
}
