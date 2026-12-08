import { StockPage } from './pages/Stock'
import type { ReactNode } from 'react'
import { BrowserRouter, Navigate, Route, Routes, useSearchParams } from 'react-router-dom'
import { AuthProvider, useAuth, type Action } from './lib/auth'
import { Layout } from './components/Layout'
import { ListPage } from './components/ListPage'
import { Forbidden, NotFound } from './components/ui'
import * as L from './config/lists'
import { Login, Recover } from './pages/Login'
import { Dashboard } from './pages/Dashboard'
import { MyWork } from './pages/MyWork'
import { Chat } from './pages/Chat'
import { PrForm } from './pages/PrForm'
import { PrDetail } from './pages/PrDetail'
import { PurchaseForm } from './pages/PurchaseForm'
import { PurchaseDetail } from './pages/PurchaseDetail'
import { QuoteDetail } from './pages/QuoteDetail'
import { Icon } from './config/icons'
import { StockDocForm, TracePage, WarehouseSettings } from './pages/Warehouse'
import { StockDocument } from './pages/StockDocument'
import { StockDetail } from './pages/StockDetail'
import { MaterialDetail } from './pages/MaterialDetail'
import { StockLocations } from './pages/StockLocations'
import { CuttingPage, ProjectsPage, WeldingPage } from './pages/Production'
import { BomPage } from './pages/Catalog'
import { RoutingPage } from './pages/Engineering'
import { DrawingsPage } from './pages/Drawings'
import { ShopFloorPage, WorkOrdersPage } from './pages/Mfg'
import { QcPage } from './pages/Qc'
import { QcInspectionPage } from './pages/QcInspection'
import { BiPage } from './pages/Bi'
import { CrmPage, LeadDetailPage } from './pages/Crm'
import { QuoteDetailPage, QuoteFormPage } from './pages/SalesQuote'
import { ContractDetailPage, CustomerDetailPage, CustomerList, OrderDetailPage, SalesHome, SalesList } from './pages/Sales'
import { ErpFrame } from './pages/Erp'
import { AgingPage, InvoiceDetailPage, InvoicesPage, PaymentDetailPage, PaymentFormPage, PaymentsPage, SchedulePage } from './pages/Finance'
import { ReportsPage } from './pages/Reports'
import { CeoDashboardPage } from './pages/CeoDashboard'
import { B2bPortalPage } from './pages/B2bPortal'
import { Account, PollPage, RolesAdmin, SettingsAdmin, UsersAdmin } from './pages/Admin'

/** Chặn trang khi thiếu quyền → trang 403 (giống hệ thống gốc) */
function Need({ module, action = 'view', children }: { module: string; action?: Action; children: ReactNode }) {
  const { can } = useAuth()
  return can(module, action) ? <>{children}</> : <Forbidden />
}

function PurchasingPage() {
  const { can } = useAuth()
  const [params] = useSearchParams()
  const tab = params.get('tab')
  const document = params.get('document')
  if (tab === 'quotes' && !can('prices')) return <div className="purchase-restricted"><Icon name="lock_outline_baseline" size={22} /><span>Báo giá chỉ dành cho bộ phận Mua hàng</span></div>
  if (document && (tab === 'quotes' || tab === 'po')) return <Need module="purchasing"><PurchaseForm key={`${tab}:${document}`} kind={tab === 'quotes' ? 'quote' : 'po'} document={document} /></Need>
  const cfg = tab === 'po' ? L.purchaseOrders : tab === 'quotes' ? L.quotations : L.purchaseRequests
  return <Need module={cfg.module}><ListPage cfg={cfg} active={tab === 'po' ? 'PO' : tab === 'quotes' ? 'Báo giá' : 'PR'} /></Need>
}

function Protected() {
  const { session, loading } = useAuth()
  if (loading) return <div className="boot">ALDA đang tải…</div>
  if (!session) return <Navigate to="/login" replace />
  // tài khoản do admin tạo: buộc đổi mật khẩu tạm ở lần đăng nhập đầu
  if (session.user.user_metadata?.must_change_password) return <Navigate to="/recover" replace />
  return <Layout />
}

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/login" element={<Login />} />
          <Route path="/recover" element={<Recover />} />
          <Route element={<Protected />}>
            <Route index element={<Need module="dashboard"><Dashboard /></Need>} />
            <Route path="inbox" element={<Need module="my_work"><MyWork /></Need>} />
            <Route path="viec" element={<Navigate to="/inbox" replace />} />
            <Route path="chat" element={<Need module="chat"><Chat /></Need>} />
            <Route path="account" element={<Account />} />

            {/* Bán hàng & CRM — giá bán theo quyền sales.prices (khớp sales_can_price() trong DB) */}
            <Route path="sales" element={<Need module="sales"><SalesHome /></Need>} />
            <Route path="sales/crm" element={<Need module="sales"><CrmPage /></Need>} />
            <Route path="sales/crm/:id" element={<Need module="sales"><LeadDetailPage /></Need>} />
            <Route path="sales/quotes" element={<Need module="sales"><SalesList kind="quotes" /></Need>} />
            <Route path="sales/quotes/new" element={<Need module="sales" action="create"><Need module="sales.prices"><QuoteFormPage /></Need></Need>} />
            <Route path="sales/quotes/:id" element={<Need module="sales"><QuoteDetailPage /></Need>} />
            <Route path="sales/quotes/:id/edit" element={<Need module="sales" action="edit"><Need module="sales.prices"><QuoteFormPage /></Need></Need>} />
            <Route path="sales/contracts" element={<Need module="sales"><SalesList kind="contracts" /></Need>} />
            <Route path="sales/contracts/:id" element={<Need module="sales"><ContractDetailPage /></Need>} />
            <Route path="sales/orders" element={<Need module="sales"><SalesList kind="orders" /></Need>} />
            <Route path="sales/orders/:id" element={<Need module="sales"><OrderDetailPage /></Need>} />
            <Route path="sales/customers" element={<Need module="sales"><CustomerList /></Need>} />
            <Route path="sales/customers/:id" element={<Need module="sales"><CustomerDetailPage /></Need>} />

            {/* Ban giám đốc & Cổng khách B2B (phía ALDA) */}
            <Route path="ceo" element={<Need module="ceo_dashboard"><CeoDashboardPage /></Need>} />
            <Route path="b2b" element={<Need module="portal"><B2bPortalPage /></Need>} />

            {/* Mua hàng */}
            <Route path="purchasing" element={<PurchasingPage />} />
            <Route path="purchasing/pr/new" element={<Need module="pr" action="create"><PrForm /></Need>} />
            <Route path="purchasing/pr/:id" element={<Need module="pr"><PrDetail /></Need>} />
            <Route path="purchasing/quotes" element={<Navigate to="/purchasing?tab=quotes" replace />} />
            <Route path="purchasing/quotes/:id" element={<Need module="purchasing"><QuoteDetail /></Need>} />
            <Route path="purchasing/po" element={<Navigate to="/purchasing?tab=po" replace />} />
            <Route path="purchasing/po/:id" element={<Need module="purchasing"><PurchaseDetail /></Need>} />

            {/* Tài chính */}
            <Route path="finance" element={<Navigate to="/finance/invoices" replace />} />
            <Route path="finance/invoices" element={<Need module="finance"><InvoicesPage /></Need>} />
            <Route path="finance/invoices/:kind/:key" element={<Need module="finance"><InvoiceDetailPage /></Need>} />
            <Route path="finance/payments" element={<Need module="finance"><PaymentsPage /></Need>} />
            <Route path="finance/payments/new" element={<Need module="finance" action="create"><PaymentFormPage /></Need>} />
            <Route path="finance/payments/:key" element={<Need module="finance"><PaymentDetailPage /></Need>} />
            <Route path="finance/schedule" element={<Need module="finance"><SchedulePage /></Need>} />
            <Route path="finance/aging" element={<Need module="finance"><AgingPage /></Need>} />

            {/* Sản xuất */}
            <Route path="orders" element={<Need module="production"><ProjectsPage /></Need>} />
            <Route path="projects" element={<Navigate to="/orders" replace />} />
            <Route path="cutting" element={<Need module="cutting"><CuttingPage /></Need>} />
            <Route path="welding" element={<Need module="welding"><WeldingPage /></Need>} />
            <Route path="production/welding" element={<Navigate to="/welding" replace />} />
            <Route path="mfg" element={<Need module="mfg"><WorkOrdersPage /></Need>} />
            <Route path="xuong" element={<Need module="mfg"><ShopFloorPage /></Need>} />

            {/* Chất lượng */}
            <Route path="qc" element={<Need module="qc"><QcPage /></Need>} />
            <Route path="qc/:id" element={<Need module="qc"><QcInspectionPage /></Need>} />

            {/* Kỹ thuật */}
            <Route path="engineering/bom" element={<Need module="engineering"><BomPage /></Need>} />
            <Route path="engineering/routing" element={<Need module="engineering"><RoutingPage /></Need>} />
            <Route path="engineering/drawings" element={<Need module="drawings"><DrawingsPage /></Need>} />

            {/* Kho */}
            <Route path="warehouse/receipts" element={<Need module="warehouse.in"><ListPage cfg={L.receipts} /></Need>} />
            <Route path="warehouse/issue" element={<Need module="warehouse.out"><ListPage cfg={L.issues} /></Need>} />
            <Route path="warehouse/docs/new" element={<Need module="warehouse" action="create"><StockDocForm /></Need>} />
            <Route path="warehouse/docs/:id" element={<Need module="warehouse"><StockDocument /></Need>} />
            <Route path="warehouse/counts" element={<Need module="stocktake"><ListPage cfg={L.stocktakes} /></Need>} />
            <Route path="warehouse/counts/:id" element={<Need module="stocktake"><StockDocument count /></Need>} />
            <Route path="warehouse/stock" element={<Need module="stock"><StockPage /></Need>} />
            <Route path="warehouse/stock/:id" element={<Need module="stock"><StockDetail /></Need>} />
            <Route path="warehouse/trace" element={<Need module="trace"><TracePage /></Need>} />
            <Route path="warehouse/settings" element={<Need module="warehouse_settings"><WarehouseSettings /></Need>} />
            <Route path="warehouse/locations" element={<Need module="warehouse"><StockLocations /></Need>} />

            {/* Danh mục */}
            <Route path="products" element={<Need module="materials.products"><ListPage cfg={L.products} /></Need>} />
            <Route path="bom" element={<Need module="materials.bom"><BomPage /></Need>} />
            <Route path="materials" element={<Need module="materials.items"><ListPage cfg={L.materials} /></Need>} />
            <Route path="materials/:id" element={<Need module="materials.items"><MaterialDetail /></Need>} />
            <Route path="partners" element={<Need module="materials.partners"><ListPage cfg={L.partners} /></Need>} />
            <Route path="employees" element={<Need module="hr"><ListPage cfg={L.employees} /></Need>} />

            {/* BI & nội bộ */}
            <Route path="reports" element={<Need module="reports"><ReportsPage /></Need>} />
            <Route path="bi" element={<Need module="bi"><BiPage /></Need>} />
            <Route path="erp" element={<Need module="erp"><ErpFrame /></Need>} />
            <Route path="announcements" element={<Need module="comms"><ListPage cfg={L.announcements} /></Need>} />
            <Route path="poll" element={<Need module="comms"><PollPage /></Need>} />
            <Route path="binhchon" element={<Navigate to="/poll" replace />} />
            <Route path="thuong" element={<Need module="rewards"><ListPage cfg={L.rewards} /></Need>} />

            {/* Quản trị */}
            <Route path="admin/users" element={<Need module="admin"><UsersAdmin /></Need>} />
            <Route path="admin/roles" element={<Need module="admin"><RolesAdmin /></Need>} />
            <Route path="admin/audit-log" element={<Need module="audit"><ListPage cfg={L.auditLog} /></Need>} />
            <Route path="admin/settings" element={<Need module="admin"><SettingsAdmin /></Need>} />

            <Route path="403" element={<Forbidden />} />
            <Route path="*" element={<NotFound />} />
          </Route>
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  )
}
