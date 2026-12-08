// Chi tiết phiếu kiểm: nhập kết quả từng hạng mục (nháp) → chốt (không sửa nữa) → kiểm lại / lập phiếu thay thế.
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { fmtDateTime, fmtNum } from '../lib/format'
import { Empty, ErrorBox, Field } from '../components/ui'
import { NCR_STATUS, QC_KIND, QC_METHOD, QC_RESULT, QC_STATUS, QcBadge, QcErpLink, qcError, qcRpc } from '../lib/qc'

type Any = any // eslint-disable-line @typescript-eslint/no-explicit-any
type Line = { value_num: string; value_bool: string; value_text: string; note: string; min_value: string; max_value: string }

const str = (v: unknown) => (v == null ? '' : String(v))
const toLines = (results: Any[]): Record<number, Line> => Object.fromEntries(results.map((r) => [r.seq, {
  value_num: str(r.value_num), value_bool: str(r.value_bool), value_text: str(r.value_text), note: str(r.note),
  min_value: str(r.min_value), max_value: str(r.max_value),
}]))

export function QcInspectionPage() {
  const { id = '' } = useParams()
  return <Detail key={id} id={id} />
}

function Detail({ id }: { id: string }) {
  const { can, session } = useAuth()
  const nav = useNavigate()
  const [d, setD] = useState<Any | null>(null)
  const [head, setHead] = useState({ qty: '', heat_no: '', note: '' })
  const [lines, setLines] = useState<Record<number, Line>>({})
  const [dirty, setDirty] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const apply = useCallback((data: Any) => {
    setD(data); setHead({ qty: str(data.qty), heat_no: str(data.heat_no), note: str(data.note) }); setLines(toLines(data.results)); setDirty(false)
  }, [])
  const load = useCallback(async () => apply(await qcRpc('qc_inspection_get', { p_id: id })), [id, apply])
  useEffect(() => { load().catch((e) => setError(qcError(e))) }, [load])

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true); setError(null)
    try { await fn() } catch (e) { setError(qcError(e)) } finally { setBusy(false) }
  }

  if (!d) return <div className="page"><ErrorBox error={error} />{!error && <Empty text="Đang tải…" />}<Link className="btn" to="/qc">← Danh sách phiếu</Link></div>

  const draft = d.status === 'draft'
  const restricted = d.kind !== 'in_process'   // đầu vào / cuối cùng cần thêm quyền qc.final
  const editable = draft && can('qc', 'edit') && (!restricted || can('qc.final', 'edit'))
  const mayCreate = can('qc', 'create') && (!restricted || can('qc.final', 'create'))

  const setLine = (seq: number, k: keyof Line, v: string) => { setLines((s) => ({ ...s, [seq]: { ...s[seq], [k]: v } })); setDirty(true) }
  const setHeadField = (k: keyof typeof head, v: string) => { setHead((s) => ({ ...s, [k]: v })); setDirty(true) }
  const persist = async () => apply(await qcRpc('qc_inspection_save', {
    p_id: id, p_head: head, p_results: Object.entries(lines).map(([seq, l]) => ({ seq: Number(seq), ...l })),
  }))
  const finalize = () => run(async () => {
    if (!window.confirm('Chốt phiếu kiểm? Sau khi chốt không sửa được; phiếu không đạt sẽ tự mở NCR.')) return
    if (editable && dirty) await persist()
    apply(await qcRpc('qc_inspection_finalize', { p_id: id }))
  })
  const remove = () => run(async () => {
    if (!window.confirm(`Xoá phiếu nháp ${d.code}?`)) return
    await qcRpc('qc_inspection_delete_draft', { p_id: id })
    // dọn tệp trên storage (policy chỉ cho xoá khi dòng qc_files đã mất, và chỉ tệp của chính mình)
    if (d.files.length) await supabase.storage.from('qc-files').remove(d.files.map((f: Any) => f.path))
    nav('/qc')
  })
  const replace = () => run(async () => {
    if (!window.confirm(`Lập phiếu thay thế cho ${d.code}? Phiếu cũ chỉ bị thay khi phiếu mới được chốt.`)) return
    nav(`/qc/${await qcRpc<string>('qc_inspection_replace', { p_id: id })}`)
  })
  const retrySync = () => run(async () => { await qcRpc('qc_sync_retry', { p_id: id }); await load() })

  // Tệp đính kèm: chỉ thay danh sách tệp, giữ nguyên kết quả đang gõ dở
  const reloadFiles = async () => { const next = await qcRpc<Any>('qc_inspection_get', { p_id: id }); setD((s: Any) => ({ ...s, files: next.files })) }
  const upload = (file: File) => run(async () => {
    const safe = file.name.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').replace(/[^A-Za-z0-9._-]+/g, '_')
    const path = `${session!.user.id}/${id}/${Date.now()}-${safe}`
    const up = await supabase.storage.from('qc-files').upload(path, file, { contentType: file.type || 'application/octet-stream' })
    if (up.error) throw up.error
    try { await qcRpc('qc_file_add', { p_inspection: id, p_name: file.name, p_path: path, p_size: file.size }) }
    catch (e) { await supabase.storage.from('qc-files').remove([path]); throw e }
    await reloadFiles()
  })
  const download = (f: Any) => run(async () => {
    const { data, error: e } = await supabase.storage.from('qc-files').download(f.path)
    if (e) throw e
    const url = URL.createObjectURL(data)
    const a = document.createElement('a'); a.href = url; a.download = f.name; a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  })
  const removeFile = (f: Any) => run(async () => {
    if (!window.confirm(`Gỡ tệp ${f.name}?`)) return
    await qcRpc('qc_file_remove', { p_id: f.id })
    await supabase.storage.from('qc-files').remove([f.path])   // chỉ xoá được tệp do chính mình tải lên
    await reloadFiles()
  })

  const facts: [string, ReactNode][] = [
    ['Mẫu kiểm', <>{d.template.code} · {d.template.name}{d.template.method && <span className="muted"> · {QC_METHOD[d.template.method] ?? d.template.method}</span>}</>],
    ['Loại kiểm', <>{QC_KIND[d.kind]}{d.template.gate && <span className="muted"> · mở cổng nhập kho thành phẩm</span>}</>],
    ['Mã đơn', d.project ? `${d.project.code} · ${d.project.name}` : '—'],
    ...(d.stock_line ? [['Dòng phiếu nhập', can('warehouse') ? <Link to={`/warehouse/docs/${d.stock_line.doc_id}`}>{d.stock_line.doc_no}</Link> : d.stock_line.doc_no] as [string, ReactNode]] : []),
    ...(d.material ? [['Vật tư', `${d.material.code} · ${d.material.name}`] as [string, ReactNode]] : []),
    ...(d.work_order ? [['Lệnh sản xuất', <>{can('mfg') ? <Link to={`/mfg?id=${d.work_order.id}`}>{d.work_order.code}</Link> : d.work_order.code} · {d.work_order.product_code} {d.work_order.product_name}
      <span className="muted"> · đạt cổng {fmtNum(d.work_order.gate_passed)}/{fmtNum(d.work_order.qty)}</span></>] as [string, ReactNode]] : []),
    ...(d.job_card ? [['Công đoạn', `${d.job_card.operation} · ${d.job_card.workstation ?? ''}`] as [string, ReactNode]] : []),
    ...(d.weld ? [['Mối hàn', `${d.weld.code} · thợ ${d.weld.welder ?? '—'} · WPS ${d.weld.wps ?? '—'}`] as [string, ReactNode]] : []),
    ['Người kiểm', d.inspector?.name ?? '—'],
    ['Ngày lập', fmtDateTime(d.created_at)],
    ...(d.finalized_at ? [['Chốt', `${d.finalized_by?.name ?? '—'} · ${fmtDateTime(d.finalized_at)}`] as [string, ReactNode]] : []),
    ...(d.retest_of ? [['Kiểm lại của', <Link to={`/qc/${d.retest_of.id}`}>{d.retest_of.code}</Link>] as [string, ReactNode]] : []),
    ...(d.replaces ? [['Thay thế phiếu', <Link to={`/qc/${d.replaces.id}`}>{d.replaces.code}</Link>] as [string, ReactNode]] : []),
    ...(d.ncr ? [['NCR', <><Link to={`/qc?tab=ncr&ncr=${d.ncr.id}`}>{d.ncr.code}</Link> <QcBadge map={NCR_STATUS} value={d.ncr.status} /></>] as [string, ReactNode]] : []),
  ]

  return <div className="page">
    <div className="page-head">
      <div className="row gap wrap"><Link className="btn sm" to="/qc">← Danh sách</Link><h1>{d.code}</h1>
        <QcBadge map={QC_STATUS} value={d.status} /><QcBadge map={QC_RESULT} value={d.result} /></div>
      <div className="row gap wrap">
        {editable && <button className="btn danger" disabled={busy} onClick={remove}>Xoá nháp</button>}
        {editable && <button className="btn" disabled={busy || !dirty} onClick={() => run(persist)}>Lưu nháp</button>}
        {draft && can('qc', 'approve') && <button className="btn primary" disabled={busy} onClick={finalize}>Chốt phiếu</button>}
        {!draft && !d.superseded_by && mayCreate && <button className="btn" disabled={busy} onClick={replace}>Lập phiếu thay thế</button>}
        {!draft && d.result === 'fail' && !d.superseded_by && mayCreate && <button className="btn primary" disabled={busy}
          onClick={() => nav(`/qc?new=1&retest=${id}`)}>Lập phiếu kiểm lại</button>}
      </div>
    </div>
    <ErrorBox error={error} />
    {d.superseded_by && <div className="info-box">Phiếu đã bị thay thế bởi <Link to={`/qc/${d.superseded_by.id}`}>{d.superseded_by.code}</Link>.</div>}
    {draft && !can('qc', 'approve') && <div className="info-box">Phiếu nháp: người có quyền duyệt QC sẽ chốt phiếu.</div>}
    {!draft && (d.erp.name ? <div className="info-box">ERPNext: Quality Inspection <QcErpLink doctype="Quality Inspection" name={d.erp.name} />{d.erp.status && ` · ${d.erp.status}`}</div>
      : d.erp.error ? <div className="error-box row gap between wrap"><span>Đồng bộ ERPNext lỗi: {d.erp.error}</span>
        {can('qc', 'edit') && <button className="btn sm" disabled={busy} onClick={retrySync}>Gửi lại ERPNext</button>}</div>
        : <div className="info-box row gap between wrap"><span>Chờ đồng bộ sang ERPNext.</span><button className="btn sm" disabled={busy} onClick={() => run(load)}>Tải lại</button></div>)}

    <div className="panel pad mb">
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: 10 }}>
        {facts.map(([k, v]) => <div key={k}><div className="muted small">{k}</div><div>{v}</div></div>)}
      </div>
      <div className="form-row mt">
        <Field label="Số lượng"><input type="number" min={0} step="any" disabled={!editable} value={head.qty} onChange={(e) => setHeadField('qty', e.target.value)} /></Field>
        <Field label="Heat No. / Lô"><input disabled={!editable} value={head.heat_no} onChange={(e) => setHeadField('heat_no', e.target.value)} /></Field>
        <Field label="Ghi chú phiếu"><input disabled={!editable} value={head.note} onChange={(e) => setHeadField('note', e.target.value)} /></Field>
      </div>
    </div>

    <div className="panel mb" style={{ overflowX: 'auto' }}>
      <div className="toolbar"><b>Hạng mục kiểm ({d.results.length})</b>{editable && dirty && <span className="muted small">Có thay đổi chưa lưu — cột Đánh giá cập nhật sau khi lưu.</span>}</div>
      <table style={{ minWidth: 760 }}>
        <thead><tr><th>#</th><th>Hạng mục</th><th>Yêu cầu</th><th>Kết quả</th><th>Đánh giá</th><th>Ghi chú</th></tr></thead>
        <tbody>{d.results.map((r: Any) => {
          const l = lines[r.seq]
          const limit = (k: 'min_value' | 'max_value', placeholder: string) => <input type="number" step="any" style={{ width: 90 }} aria-label={`${placeholder} · ${r.name}`}
            placeholder={placeholder} disabled={!editable} value={l[k]} onChange={(e) => setLine(r.seq, k, e.target.value)} />
          return <tr key={r.seq}>
            <td>{r.seq}</td>
            <td>{r.name}{r.required && ' *'}{r.hint && <div className="muted small">{r.hint}</div>}</td>
            <td>{r.kind !== 'numeric' ? '—'
              : r.limits_editable && editable ? <div className="row gap-s">{limit('min_value', 'Dưới')}{limit('max_value', 'Trên')}<span className="muted small">{r.unit}</span></div>
                : r.min_value == null && r.max_value == null ? '—'
                  : <>{r.min_value != null && r.max_value != null ? `${fmtNum(r.min_value)} – ${fmtNum(r.max_value)}` : r.min_value != null ? `≥ ${fmtNum(r.min_value)}` : `≤ ${fmtNum(r.max_value)}`} {r.unit}</>}</td>
            <td>{r.kind === 'numeric' ? <div className="row gap-s"><input type="number" step="any" style={{ width: 110 }} aria-label={r.name} disabled={!editable} value={l.value_num} onChange={(e) => setLine(r.seq, 'value_num', e.target.value)} /><span className="muted small">{r.unit}</span></div>
              : r.kind === 'pass_fail' ? <select aria-label={r.name} disabled={!editable} value={l.value_bool} onChange={(e) => setLine(r.seq, 'value_bool', e.target.value)}>
                <option value="">— Chưa kiểm —</option><option value="true">Đạt</option><option value="false">Không đạt</option></select>
                : <input aria-label={r.name} disabled={!editable} value={l.value_text} onChange={(e) => setLine(r.seq, 'value_text', e.target.value)} />}</td>
            <td>{r.passed == null ? <span className="muted">—</span> : <QcBadge map={QC_RESULT} value={r.passed ? 'pass' : 'fail'} />}</td>
            <td><input aria-label={`Ghi chú · ${r.name}`} disabled={!editable} value={l.note} onChange={(e) => setLine(r.seq, 'note', e.target.value)} /></td>
          </tr>
        })}</tbody>
      </table>
    </div>

    <div className="panel pad">
      <div className="row gap between wrap"><b>Ảnh / tệp đính kèm ({d.files.length})</b>
        {editable && <input type="file" aria-label="Thêm tệp đính kèm" disabled={busy} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) upload(f) }} />}</div>
      {d.files.length === 0 ? <p className="muted small">Chưa có tệp.</p> : <ul>{d.files.map((f: Any) => <li key={f.id}>
        <button className="link-btn" onClick={() => download(f)}>{f.name}</button>
        <span className="muted small"> · {fmtNum(Math.ceil(f.size / 1024))} KB · {fmtDateTime(f.created_at)}</span>
        {editable && <button className="btn sm danger" style={{ marginLeft: 8 }} disabled={busy} onClick={() => removeFile(f)}>Gỡ</button>}
      </li>)}</ul>}
    </div>
  </div>
}
