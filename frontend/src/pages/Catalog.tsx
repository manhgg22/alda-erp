import { useCallback, useEffect, useState } from 'react'
import { supabase, translateError } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { fmtNum } from '../lib/format'
import { Empty, ErrorBox, PageHeader, Tabs } from '../components/ui'
import { BomProducts } from './Engineering'

type Any = any // eslint-disable-line @typescript-eslint/no-explicit-any

/** Định mức BOM: "BOM thành phẩm" và "Mẫu BOM theo loại" */
export function BomPage() {
  const { can } = useAuth()
  const [tab, setTab] = useState<'product' | 'template'>('product')
  const [q, setQ] = useState('')
  const [owners, setOwners] = useState<Any[]>([])          // sản phẩm hoặc mẫu
  const [sel, setSel] = useState<Any | null>(null)
  const [items, setItems] = useState<Any[]>([])
  const [mats, setMats] = useState<Any[]>([])
  const [types, setTypes] = useState<Any[]>([])
  const [error, setError] = useState<string | null>(null)

  const loadOwners = useCallback(async () => {
    if (tab === 'product') {
      const { data } = await supabase.from('products').select('id, code, name, bom(id, version, is_active)').order('code'); setOwners(data ?? [])
    } else {
      const { data } = await supabase.from('bom_templates').select('id, name, type:product_types(name)').order('name'); setOwners(data ?? [])
      const { data: t } = await supabase.from('product_types').select('id, name').order('name'); setTypes(t ?? [])
    }
    setSel(null); setItems([])
  }, [tab])
  useEffect(() => { loadOwners() }, [loadOwners])
  useEffect(() => { supabase.from('materials').select('id, code, name, unit:units(code)').eq('active', true).order('code').then(({ data }) => setMats(data ?? [])) }, [])

  async function open(o: Any) {
    setSel(o); setError(null)
    let bomId: string | null = null
    if (tab === 'product') {
      bomId = o.bom?.find((b: Any) => b.is_active)?.id ?? null
      if (!bomId) { setItems([]); return }
    }
    const { data } = await supabase.from('bom_items').select('*, material:materials(code, name, unit:units(code))')
      .eq(tab === 'product' ? 'bom_id' : 'template_id', tab === 'product' ? bomId! : o.id)
    setItems(data ?? [])
  }

  async function ensureBom(): Promise<string | null> {
    const existing = sel.bom?.find((b: Any) => b.is_active)?.id
    if (existing) return existing
    const { data, error } = await supabase.from('bom').insert({ product_id: sel.id, version: 'v1' }).select('id, version, is_active').single()
    if (error || !data) { setError(translateError(error?.message ?? '')); return null }
    setSel({ ...sel, bom: [data] }); return data.id
  }

  async function addItem(materialId: string) {
    if (!materialId) return
    const key = tab === 'product' ? { bom_id: await ensureBom() } : { template_id: sel.id }
    if (tab === 'product' && !key.bom_id) return
    const { error } = await supabase.from('bom_items').insert({ ...key, material_id: materialId, qty: 1 })
    if (error) setError(translateError(error.message)); else open({ ...sel, bom: sel.bom })
  }
  async function setQty(it: Any, v: string) {
    const n = Number(v); if (!(n > 0)) return
    await supabase.from('bom_items').update({ qty: n }).eq('id', it.id)
  }
  async function remove(it: Any) { await supabase.from('bom_items').delete().eq('id', it.id); setItems((s) => s.filter((x) => x.id !== it.id)) }

  /** Áp một mẫu BOM theo loại vào thành phẩm đang chọn */
  async function applyTemplate(templateId: string) {
    const bomId = await ensureBom(); if (!bomId || !templateId) return
    const { data } = await supabase.from('bom_items').select('material_id, qty').eq('template_id', templateId)
    if (data?.length) await supabase.from('bom_items').insert(data.map((d) => ({ ...d, bom_id: bomId })))
    open({ ...sel })
  }
  const [tplList, setTplList] = useState<Any[]>([])
  useEffect(() => { supabase.from('bom_templates').select('id, name').then(({ data }) => setTplList(data ?? [])) }, [])

  const f = owners.filter((o) => !q || `${o.code ?? ''} ${o.name}`.toLowerCase().includes(q.toLowerCase()))
  const editable = can('catalog', 'edit')
  return (
    <div className="page">
      <PageHeader crumb={['Danh mục', 'Định mức BOM', tab === 'product' ? 'BOM thành phẩm' : 'Mẫu BOM theo loại']} />
      <Tabs items={[{ label: 'BOM thành phẩm', active: tab === 'product', onClick: () => setTab('product') }, { label: 'Mẫu BOM theo loại', active: tab === 'template', onClick: () => setTab('template') }]} />
      <ErrorBox error={error} />
      {tab === 'product' ? <BomProducts /> : <div className="split">
        <div className="panel">
          <div className="toolbar"><input className="search" placeholder={(tab as string) === 'product' ? '🔍 Tìm mã, tên thành phẩm…' : '🔍 Tìm mẫu…'} value={q} onChange={(e) => setQ(e.target.value)} />
            {tab === 'template' && can('catalog', 'create') && <button className="btn sm" onClick={async () => {
              const name = window.prompt('Tên mẫu BOM'); if (!name) return
              const typeName = window.prompt(`Loại thành phẩm (${types.map((t) => t.name).join(', ') || 'nhập tên loại mới'})`) ?? ''
              let type = types.find((t) => t.name === typeName)
              if (!type && typeName) { const r = await supabase.from('product_types').insert({ name: typeName }).select().single(); type = r.data }
              await supabase.from('bom_templates').insert({ name, type_id: type?.id ?? null }); loadOwners()
            }}>+ Mẫu</button>}</div>
          <div className="list">{f.map((o) => <button key={o.id} className={sel?.id === o.id ? 'active' : ''} onClick={() => open(o)}>
            {o.code && <span className="code">{o.code}</span>} {o.name} {tab === 'template' && <span className="muted small">{o.type?.name}</span>}</button>)}
            {f.length === 0 && <Empty text={(tab as string) === 'product' ? 'Chưa có thành phẩm' : 'Chưa có mẫu BOM'} />}</div>
        </div>
        <div className="panel">
          {!sel ? <Empty text="Chọn một mục bên trái để xem định mức" /> : <>
            <div className="toolbar"><b>{sel.code} {sel.name}</b><span className="spacer" />
              {editable && (tab as string) === 'product' && tplList.length > 0 && <select value="" onChange={(e) => applyTemplate(e.target.value)}><option value="">Áp mẫu BOM…</option>{tplList.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>}
              {editable && <select value="" onChange={(e) => addItem(e.target.value)}><option value="">+ Thêm vật tư…</option>{mats.map((m) => <option key={m.id} value={m.id}>{m.code} · {m.name}</option>)}</select>}</div>
            <table><thead><tr><th>Mã</th><th>Vật tư</th><th>ĐVT</th><th className="right">Định mức / 1 SP</th>{editable && <th />}</tr></thead>
              <tbody>{items.map((it) => <tr key={it.id}><td className="code">{it.material.code}</td><td>{it.material.name}</td><td>{it.material.unit?.code}</td>
                <td className="right">{editable ? <input className="num" type="number" defaultValue={it.qty} onBlur={(e) => setQty(it, e.target.value)} /> : fmtNum(it.qty)}</td>
                {editable && <td><button className="icon-btn" onClick={() => remove(it)}>🗑</button></td>}</tr>)}</tbody></table>
            {items.length === 0 && <Empty text="Chưa có dòng định mức" />}
          </>}
        </div>
      </div>}
    </div>
  )
}
