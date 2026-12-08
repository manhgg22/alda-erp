// Trạng thái ghi sổ ERPNext của một chứng từ kho (phương án C · Hướng 2: ERPNext giữ sổ kho).
import { Link } from 'react-router-dom'
const ERP_URL = (import.meta.env.VITE_ERPNEXT_URL as string | undefined)?.replace(/\/$/, '')
const slug = (doctype: string) => doctype.toLowerCase().replace(/ /g, '-')

/** Link mở ERPNext ở tab mới (giữ lại cho trường hợp cần) */
export function erpDocUrl(doctype?: string | null, name?: string | null) {
  return ERP_URL && doctype && name ? `${ERP_URL}/app/${slug(doctype)}/${encodeURIComponent(name)}` : null
}

/** Mở chứng từ ERPNext NGAY TRONG web ALDA (iframe nhúng): /erp?p=/app/<doctype>/<name> */
export function erpInApp(doctype?: string | null, name?: string | null): string | null {
  if (!doctype) return null
  const path = name ? `/app/${slug(doctype)}/${encodeURIComponent(name)}` : `/app/${slug(doctype)}`
  return `/erp?p=${encodeURIComponent(path)}`
}

/** Liên kết ERPNext hiển thị trong app (mở iframe nhúng, không rời web ALDA) */
export function ErpLink({ doctype, name, children }: { doctype?: string | null; name?: string | null; children?: React.ReactNode }) {
  const href = erpInApp(doctype, name)
  if (!href) return <>{name}</>
  return <Link to={href}>{children ?? name}</Link>
}

export function ErpStatus({ status, doctype, name, error }: { status?: string; doctype?: string | null; name?: string | null; error?: string | null }) {
  if (status === 'posting') return <div className="info-box">Đang gửi sang ERPNext để ghi sổ… (tồn kho & giá vốn do ERPNext tính). Tải lại sau vài giây.</div>
  if (error) return <div className="error-box">ERPNext từ chối ghi sổ: {error}. Phiếu đã quay về Nháp, sửa rồi ghi sổ lại.</div>
  if (!name) return null
  const names = name.split(', ')
  return <div className="info-box">Đã ghi sổ ERPNext: {doctype}{' '}
    {names.map((n, i) => <span key={n}>{i > 0 && ', '}<ErpLink doctype={doctype} name={n}>{n}</ErpLink></span>)}
  </div>
}
