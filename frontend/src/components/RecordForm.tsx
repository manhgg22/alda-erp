import { useEffect, useState } from 'react'
import { supabase, translateError } from '../lib/supabase'
import { ErrorBox, Field, Modal } from './ui'

export type FieldType = 'text' | 'number' | 'date' | 'textarea' | 'select' | 'ref' | 'bool'

export interface FormField {
  key: string
  label: string
  type?: FieldType
  required?: boolean
  options?: { value: string; label: string }[]
  /** Tham chiếu bảng khác: lấy danh sách để chọn */
  ref?: { table: string; label: string; value?: string; filter?: [string, string] }
  /** Bỏ qua khi sửa (vd mã tự sinh) */
  createOnly?: boolean
}

interface Props {
  title: string
  table: string
  fields: FormField[]
  row?: Record<string, unknown> | null
  defaults?: Record<string, unknown>
  onClose: () => void
  onSaved: () => void
}

export function RecordForm({ title, table, fields, row, defaults, onClose, onSaved }: Props) {
  const [values, setValues] = useState<Record<string, unknown>>(() => ({ ...defaults, ...(row ?? {}) }))
  const [refs, setRefs] = useState<Record<string, { value: string; label: string }[]>>({})
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    fields.filter((f) => f.type === 'ref' && f.ref).forEach(async (f) => {
      const r = f.ref!
      let q = supabase.from(r.table).select(`${r.value ?? 'id'}, ${r.label}`).order(r.label).limit(1000)
      if (r.filter) q = q.eq(r.filter[0], r.filter[1])
      const { data } = await q
      setRefs((s) => ({
        ...s,
        [f.key]: ((data ?? []) as unknown as Record<string, string>[]).map((d) => ({ value: d[r.value ?? 'id'], label: d[r.label] })),
      }))
    })
  }, [fields])

  const set = (k: string, v: unknown) => setValues((s) => ({ ...s, [k]: v }))

  async function save() {
    setError(null)
    for (const f of fields) {
      if (f.required && (values[f.key] === undefined || values[f.key] === '' || values[f.key] === null)) {
        setError(`Vui lòng nhập "${f.label}".`); return
      }
    }
    const payload: Record<string, unknown> = {}
    for (const f of fields) {
      if (row && f.createOnly) continue
      // Khi sửa: chỉ gửi trường đã thay đổi (tránh ghi đè trường bị ẩn theo quyền, vd SĐT đối tác)
      if (row && values[f.key] === row[f.key]) continue
      let v = values[f.key]
      if (v === '') v = null
      if (f.type === 'number' && v != null) v = Number(v)
      payload[f.key] = v
    }
    if (row?.id && Object.keys(payload).length === 0) { onSaved(); return }
    setSaving(true)
    const res = row?.id
      ? await supabase.from(table).update(payload).eq('id', row.id as string)
      : await supabase.from(table).insert({ ...defaults, ...payload })
    setSaving(false)
    if (res.error) { setError(translateError(res.error.message)); return }
    onSaved()
  }

  return (
    <Modal
      title={title}
      onClose={onClose}
      footer={<>
        <button className="btn" onClick={onClose}>Huỷ</button>
        <button className="btn primary" onClick={save} disabled={saving}>{saving ? 'Đang lưu…' : 'Lưu'}</button>
      </>}
    >
      <ErrorBox error={error} />
      <div className="form-grid">
        {fields.filter((f) => !(row && f.createOnly)).map((f) => {
          const v = values[f.key]
          const common = { id: `f-${f.key}`, value: v == null ? '' : String(v) }
          let input
          switch (f.type) {
            case 'textarea':
              input = <textarea {...common} rows={3} onChange={(e) => set(f.key, e.target.value)} />; break
            case 'select':
              input = <select {...common} onChange={(e) => set(f.key, e.target.value)}>
                <option value="">— Chọn —</option>
                {f.options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>; break
            case 'ref':
              input = <select {...common} onChange={(e) => set(f.key, e.target.value)}>
                <option value="">— Chọn —</option>
                {(refs[f.key] ?? []).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>; break
            case 'bool':
              input = <input type="checkbox" checked={!!v} onChange={(e) => set(f.key, e.target.checked)} />; break
            default:
              input = <input {...common} type={f.type === 'number' ? 'number' : f.type === 'date' ? 'date' : 'text'}
                onChange={(e) => set(f.key, e.target.value)} />
          }
          return <Field key={f.key} label={f.label} required={f.required}>{input}</Field>
        })}
      </div>
    </Modal>
  )
}
