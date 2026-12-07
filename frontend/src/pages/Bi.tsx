import { useCallback, useEffect, useState } from 'react'
import { supabase, translateError } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { fmtDate, fmtNum } from '../lib/format'
import { Empty, ErrorBox, Field, Modal, PageHeader, Tabs } from '../components/ui'

type Any = any // eslint-disable-line @typescript-eslint/no-explicit-any

/** Nguồn dữ liệu cho phép phân tích (RLS vẫn áp dụng theo người xem) */
export const BI_SOURCES: Record<string, { label: string; dims: [string, string][]; metrics: [string, string][] }> = {
  v_stock_balances: { label: 'Tồn kho', dims: [['warehouse', 'Kho'], ['stock_status', 'Trạng thái tồn'], ['kind', 'Phân loại']], metrics: [['count', 'Số dòng'], ['sum:on_hand', 'Tổng tồn']] },
  purchase_requests_v: { label: 'Đề nghị mua', dims: [['status', 'Trạng thái'], ['priority', 'Ưu tiên'], ['warehouse_name', 'Kho nhận'], ['requested_by_name', 'Người yêu cầu']], metrics: [['count', 'Số PR']] },
  sales_contracts_v: { label: 'Hợp đồng bán', dims: [['status', 'Trạng thái'], ['customer_name', 'Khách hàng'], ['kind', 'Loại']], metrics: [['count', 'Số HĐ'], ['sum:value', 'Tổng giá trị']] },
  projects_v: { label: 'Dự án', dims: [['status', 'Trạng thái'], ['customer_name', 'Khách hàng'], ['owner_name', 'Phụ trách'], ['kind', 'Loại']], metrics: [['count', 'Số dự án'], ['sum:qty', 'Tổng SL']] },
  purchase_orders: { label: 'Đơn mua', dims: [['status', 'Trạng thái']], metrics: [['count', 'Số PO'], ['sum:total', 'Tổng tiền']] },
  project_issues: { label: 'Lỗi & phát sinh', dims: [['kind', 'Loại'], ['severity', 'Mức độ'], ['status', 'Trạng thái']], metrics: [['count', 'Số lỗi'], ['sum:cost', 'Chi phí PS']] },
}

interface QConfig { dim: string; metric: string; chart: 'bar' | 'table' }

async function runQuestion(source: string, cfg: QConfig): Promise<{ key: string; value: number }[]> {
  const col = cfg.metric.startsWith('sum:') ? cfg.metric.slice(4) : null
  const { data, error } = await supabase.from(source).select(col ? `${cfg.dim}, ${col}` : cfg.dim).limit(10000)
  if (error) throw new Error(translateError(error.message))
  const m = new Map<string, number>()
  for (const r of (data ?? []) as Any[]) {
    const k = String(r[cfg.dim] ?? '(trống)')
    m.set(k, (m.get(k) ?? 0) + (col ? Number(r[col] ?? 0) : 1))
  }
  return [...m.entries()].map(([key, value]) => ({ key, value })).sort((a, b) => b.value - a.value)
}

function Chart({ rows, kind }: { rows: { key: string; value: number }[]; kind: 'bar' | 'table' }) {
  if (!rows.length) return <div className="muted small pad">Không có dữ liệu</div>
  if (kind === 'table') return <table><tbody>{rows.map((r) => <tr key={r.key}><td>{r.key}</td><td className="right">{fmtNum(r.value)}</td></tr>)}</tbody></table>
  const max = Math.max(...rows.map((r) => r.value), 1)
  return <div className="bars">{rows.slice(0, 12).map((r) => (
    <div key={r.key} className="bar-row"><span className="bar-label" title={r.key}>{r.key}</span>
      <span className="bar"><span style={{ width: `${(r.value / max) * 100}%` }} /></span><span className="bar-val">{fmtNum(r.value)}</span></div>))}</div>
}

function QuestionCard({ q }: { q: Any }) {
  const [rows, setRows] = useState<{ key: string; value: number }[] | null>(null)
  const [err, setErr] = useState<string | null>(null)
  useEffect(() => { runQuestion(q.source, q.config).then(setRows).catch((e) => setErr(e.message)) }, [q])
  return <div className="panel pad card"><b>{q.name}</b><div className="muted small">{BI_SOURCES[q.source]?.label}</div>
    {err ? <div className="error-box">{err}</div> : rows ? <Chart rows={rows} kind={q.config.chart} /> : <div className="loading">…</div>}</div>
}

export function BiPage() {
  const { can } = useAuth()
  const [tab, setTab] = useState<'dash' | 'questions' | 'library'>('dash')
  const [dashes, setDashes] = useState<Any[]>([])
  const [questions, setQuestions] = useState<Any[]>([])
  const [openDash, setOpenDash] = useState<Any | null>(null)
  const [builder, setBuilder] = useState<Any | null>(null)
  const [preview, setPreview] = useState<{ key: string; value: number }[]>([])
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    const { data: d } = await supabase.from('bi_dashboards').select('*, cards:bi_dashboard_cards(id, question:bi_questions(*)), author:profiles(full_name)').order('created_at')
    setDashes(d ?? [])
    const { data: q } = await supabase.from('bi_questions').select('*').order('created_at', { ascending: false })
    setQuestions(q ?? [])
  }, [])
  useEffect(() => { load() }, [load])

  useEffect(() => {
    if (!builder?.source || !builder.config?.dim) return
    runQuestion(builder.source, builder.config).then(setPreview).catch((e) => setError(e.message))
  }, [builder])

  async function saveQuestion() {
    const { error } = builder.id
      ? await supabase.from('bi_questions').update({ name: builder.name, source: builder.source, config: builder.config, is_template: builder.is_template }).eq('id', builder.id)
      : await supabase.from('bi_questions').insert({ name: builder.name, source: builder.source, config: builder.config, is_template: !!builder.is_template })
    if (error) { setError(translateError(error.message)); return }
    setBuilder(null); load()
  }
  async function addToDash(dashId: string, qid: string) {
    await supabase.from('bi_dashboard_cards').insert({ dashboard_id: dashId, question_id: qid }); load()
  }

  const newQ = () => { setError(null); setPreview([]); setBuilder({ name: '', source: 'v_stock_balances', config: { dim: 'warehouse', metric: 'count', chart: 'bar' } }) }
  const src = builder ? BI_SOURCES[builder.source] : null

  return (
    <div className="page">
      <PageHeader crumb={['Báo cáo & BI', 'Phân tích BI', tab === 'dash' ? 'Dashboard' : tab === 'questions' ? 'Câu hỏi' : 'Thư viện mẫu']}
        actions={can('bi', 'create') && <>
          <button className="btn" onClick={async () => { const n = window.prompt('Tên dashboard'); if (n) { await supabase.from('bi_dashboards').insert({ name: n }); load() } }}>Dashboard mới</button>
          <button className="btn primary" onClick={newQ}>Câu hỏi mới</button></>} />
      <Tabs items={[
        { label: `Dashboard (${dashes.length})`, active: tab === 'dash', onClick: () => { setTab('dash'); setOpenDash(null) } },
        { label: `Câu hỏi (${questions.filter((q) => !q.is_template).length})`, active: tab === 'questions', onClick: () => setTab('questions') },
        { label: 'Thư viện mẫu', active: tab === 'library', onClick: () => setTab('library') },
      ]} />
      <ErrorBox error={error} />
      {tab === 'dash' && !openDash && <div className="cards">{dashes.map((d) => (
        <button key={d.id} className="panel pad card dash-card" onClick={() => setOpenDash(d)}>
          <b>▦ {d.name}</b><div className="muted small">{d.description}</div>
          <div className="muted small">● {d.cards?.length ?? 0} thẻ · {d.author?.full_name ?? ''} · {fmtDate(d.created_at)}</div></button>))}
        {dashes.length === 0 && <Empty text="Chưa có dashboard" />}</div>}
      {tab === 'dash' && openDash && <>
        <div className="row between mb"><h2>{openDash.name}</h2>
          {can('bi', 'edit') && <select value="" onChange={(e) => e.target.value && addToDash(openDash.id, e.target.value).then(() => setOpenDash(null))}>
            <option value="">+ Thêm thẻ từ câu hỏi…</option>{questions.map((q) => <option key={q.id} value={q.id}>{q.name}</option>)}</select>}</div>
        <div className="cards">{(dashes.find((d) => d.id === openDash.id)?.cards ?? []).map((c: Any) => c.question && <QuestionCard key={c.id} q={c.question} />)}</div>
        {!openDash.cards?.length && <Empty text="Dashboard chưa có thẻ. Tạo câu hỏi rồi thêm vào đây." />}
      </>}
      {(tab === 'questions' || tab === 'library') && <div className="cards">
        {questions.filter((q) => (tab === 'library' ? q.is_template : !q.is_template)).map((q) => (
          <div key={q.id} className="clickable" onClick={() => can('bi', 'edit') && setBuilder(q)}><QuestionCard q={q} /></div>))}
        {questions.filter((q) => (tab === 'library' ? q.is_template : !q.is_template)).length === 0 && <Empty text={tab === 'library' ? 'Chưa có mẫu' : 'Chưa có câu hỏi'} />}
      </div>}
      {builder && src && (
        <Modal title={builder.id ? 'Sửa câu hỏi' : 'Câu hỏi mới'} wide onClose={() => setBuilder(null)}
          footer={<><button className="btn" onClick={() => setBuilder(null)}>Huỷ</button><button className="btn primary" disabled={!builder.name} onClick={saveQuestion}>Lưu</button></>}>
          <div className="form-grid">
            <Field label="Tên câu hỏi" required><input value={builder.name} onChange={(e) => setBuilder({ ...builder, name: e.target.value })} /></Field>
            <Field label="Nguồn dữ liệu"><select value={builder.source} onChange={(e) => {
              const s = BI_SOURCES[e.target.value]; setBuilder({ ...builder, source: e.target.value, config: { ...builder.config, dim: s.dims[0][0], metric: s.metrics[0][0] } })
            }}>{Object.entries(BI_SOURCES).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select></Field>
            <Field label="Nhóm theo"><select value={builder.config.dim} onChange={(e) => setBuilder({ ...builder, config: { ...builder.config, dim: e.target.value } })}>
              {src.dims.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
            <Field label="Chỉ số"><select value={builder.config.metric} onChange={(e) => setBuilder({ ...builder, config: { ...builder.config, metric: e.target.value } })}>
              {src.metrics.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
            <Field label="Hiển thị"><select value={builder.config.chart} onChange={(e) => setBuilder({ ...builder, config: { ...builder.config, chart: e.target.value } })}>
              <option value="bar">Biểu đồ cột</option><option value="table">Bảng</option></select></Field>
            <Field label="Lưu vào thư viện mẫu"><input type="checkbox" checked={!!builder.is_template} onChange={(e) => setBuilder({ ...builder, is_template: e.target.checked })} /></Field>
          </div>
          <div className="panel pad mt"><div className="muted small mb">Xem trước</div><Chart rows={preview} kind={builder.config.chart} /></div>
        </Modal>
      )}
    </div>
  )
}
