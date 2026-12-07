import { useEffect, useMemo, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { ErrorBox, Tabs } from '../components/ui'
import { MaterialLabelPrint } from '../components/MaterialLabelPrint'
import { Icon } from '../config/icons'
import { useAuth } from '../lib/auth'
import { useDocumentCode } from '../lib/documentCode'
import { fmtDateTime, fmtMoney, fmtNum } from '../lib/format'
import { supabase, translateError } from '../lib/supabase'
import type { Row } from '../components/ListPage'
import './stock.css'
import './material.css'

export function MaterialDetail() {
  const { id } = useParams(), { can } = useAuth()
  const [data, setData] = useState<Row | null>(null), [error, setError] = useState<string | null>(null), [tab, setTab] = useState(0), [printing, setPrinting] = useState(false), [reload, setReload] = useState(0)
  const [files, setFiles] = useState<Row[]>([]), [units, setUnits] = useState<Row[]>([])
  useDocumentCode(data?.material.code)
  useEffect(() => {
    let live = true
    setData(null); setFiles([]); setError(null)
    void (async () => {
      const [detail, units] = await Promise.all([supabase.rpc('material_detail', { p_material: id }), supabase.from('units').select('id,code')])
      if (detail.error || units.error) throw detail.error || units.error
      if (!live) return
      setData(detail.data); setUnits(units.data || [])
      if (detail.data.files.length) {
        const signed = await supabase.storage.from('material-files').createSignedUrls(detail.data.files.map((f: Row) => f.path), 3600)
        if (signed.error) throw signed.error
        const failure = signed.data?.find(f => f.error)
        if (failure) throw new Error(failure.error || 'Không tải được tệp.')
        if (live) setFiles(detail.data.files.map((f: Row) => ({ ...f, url: signed.data?.find(s => s.path === f.path)?.signedUrl })))
      }
    })().catch(e => { if (live) setError(translateError(e.message)) })
    return () => { live = false }
  }, [id, reload])
  const labelMaterial = useMemo(() => data && { code: data.material.code, name: data.material.name, unit: data.material.unit }, [data])
  if (!data) return <div className="page">{error ? <><ErrorBox error={error} /><button className="btn" onClick={() => setReload(n => n + 1)}>Thử lại</button></> : <div className="loading">Đang tải…</div>}</div>
  const m = data.material, images = files.filter(f => f.is_image), documents = files.filter(f => !f.is_image)
  const field = (label: string, value: string) => <div><dt>{label}</dt><dd>{value || '—'}</dd></div>
  return <div className="page material-detail">
    <ErrorBox error={error} />
    <section className="panel material-head"><Link className="icon-btn" to="/materials" aria-label="Quay lại"><Icon name="arrow_back_baseline" size={20} /></Link><div>
      <div className="row gap"><span className="muted">{m.code}</span><span className={`badge badge-${m.active ? 'green' : 'gray'}`}>● {m.active ? 'Hoạt động' : 'Ngừng sử dụng'}</span><span className="spacer" /><button className="btn sm" onClick={() => setPrinting(true)}><Icon name="qr_code_2_baseline" size={16} />In tem mã QR</button></div>
      <div className="material-title">{images[0] ? <img src={images[0].url} alt={m.name} /> : <span><Icon name="image_outlined" size={24} /></span>}<h1>{m.name}</h1></div>
    </div></section>
    <section className="panel material-body"><Tabs items={['Thông số', 'Hình ảnh', 'Nhà cung cấp', 'Lịch sử giao dịch'].map((label, i) => ({ label, active: tab === i, onClick: () => setTab(i) }))} />
      <div className="material-content">
        {tab === 0 && <>
          <section className="panel"><h3>Thông tin chung</h3><dl className="stock-metrics single">{field('Mã vật tư', m.code)}{field('Tên vật tư', m.name)}{field('Danh mục', m.category)}{field('Đơn vị tính', m.unit)}{field('NCC chính', m.supplier)}</dl><label className="material-description">Mô tả<textarea readOnly value={m.spec || ''} /></label></section>
          <section className="panel"><h3>Mức tồn</h3><div className="material-two">{[['min_stock', 'Tồn tối thiểu'], ['max_stock', 'Tồn tối đa']].map(([key, label]) => <label key={key}>{label}<div className="material-number"><input aria-label={label} readOnly value={m[key] == null ? '' : fmtNum(m[key])} /><span>{m.unit}</span></div></label>)}</div></section>
          <section className="panel"><h3>Phân loại</h3><select disabled value={m.kind}><option value="material">Vật tư chính</option><option value="consumable">Vật tư phụ</option><option value="tool">Công cụ</option><option value="other">Khác</option></select></section>
          <section className="panel"><h3>Quản lý lô / serial / truy vết</h3><select disabled value={m.tracking}><option value="none">Không theo dõi</option><option value="lot">Theo số lô</option><option value="serial">Theo serial</option><option value="heat">Theo mã truy vết / heat</option></select></section>
          <section className="panel"><h3>Đang dùng trong dự án</h3>{data.projects.length ? data.projects.map((p: Row) => <div className="stock-project" key={p.id}><span>{p.code} · {p.name}</span><span>{fmtNum(p.qty)} {m.unit}</span></div>) : <p className="muted">Chưa có dự án nào đang giữ vật tư này</p>}</section>
          <section className="panel"><h3>Phân loại theo 3 cách</h3><dl className="stock-metrics single">{field('Loại vật tư', m.class1)}{field('Nhóm vật tư', m.class2)}{field('Nhóm mua', m.class3)}</dl></section>
          <section className="panel"><h3>Đơn vị quy đổi (tối đa 2, cùng đơn vị gốc là 3)</h3>{m.unit_conversions?.length ? m.unit_conversions.map((u: Row, i: number) => <p key={i}>1 {units.find(x => x.id === u.unit_id)?.code || u.unit_id} = {fmtNum(u.factor)} {m.unit}</p>) : <p className="muted">Chưa có</p>}</section>
          <section className="panel"><h3>Thông số kỹ thuật</h3>{Object.keys(m.specifications || {}).length ? <dl className="stock-metrics single">{Object.entries(m.specifications).map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{String(value)}</dd></div>)}</dl> : <p className="muted">Chưa có</p>}</section>
        </>}
        {tab === 1 && <><section className="panel"><h3>Hình ảnh</h3>{images.length ? <div className="material-images">{images.map(f => <a key={f.id} href={f.url} target="_blank" rel="noreferrer"><img src={f.url} alt={f.name} /></a>)}</div> : <p className="muted">Chưa có hình ảnh</p>}</section><section className="panel"><h3>Tệp đính kèm (bản vẽ, tài liệu)</h3>{documents.length ? documents.map(f => <p key={f.id}><a href={f.url} target="_blank" rel="noreferrer">{f.name}</a></p>) : <p className="muted">Chưa có tệp đính kèm</p>}</section></>}
        {tab === 2 && <section className="panel"><h3>Nhà cung cấp của vật tư này</h3>{!data.suppliers.length ? <p className="muted">Chưa có nhà cung cấp cho vật tư này</p> : <table><thead><tr><th>Nhà cung cấp</th><th>Ưu tiên</th><th>Thời gian giao (ngày)</th>{can('prices') && <th>Giá gần nhất</th>}</tr></thead><tbody>{data.suppliers.map((s: Row) => <tr key={s.id}><td>{s.name}</td><td>{s.is_preferred ? <Icon name="check_baseline" size={18} /> : '—'}</td><td>{s.lead_time_days ?? '—'}</td>{can('prices') && <td>{s.last_price == null ? '—' : fmtMoney(s.last_price)}</td>}</tr>)}</tbody></table>}</section>}
        {tab === 3 && <div className="material-history">{data.transactions.map((t: Row) => <div key={t.id}><span>{fmtDateTime(t.at)}</span><Link to={`/warehouse/docs/${t.doc_id}`}>{t.doc_no}</Link><span>{t.warehouse}</span><b className={t.qty > 0 ? 'ok-text' : 'danger-text'}>{t.qty > 0 ? '+' : ''}{fmtNum(t.qty)} {m.unit}</b><span>{[t.lot_no, t.serial_no, t.heat_no].filter(Boolean).join(' · ')}</span></div>)}</div>}
      </div>
    </section>
    {printing && labelMaterial && <MaterialLabelPrint material={labelMaterial} onClose={() => setPrinting(false)} />}
  </div>
}
