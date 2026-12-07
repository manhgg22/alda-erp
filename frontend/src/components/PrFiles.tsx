import { useCallback, useEffect, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { Icon } from '../config/icons'
import { ErrorBox } from './ui'
import type { Row } from './ListPage'

export function PrFiles({ id, category = 'general', lineId = null }: { id: string; category?: 'general' | 'comparison'; lineId?: string | null }) {
  const { can, profile } = useAuth(), input = useRef<HTMLInputElement>(null)
  const [files, setFiles] = useState<Row[]>([]), [error, setError] = useState<string | null>(null), [busy, setBusy] = useState(false)
  const load = useCallback(async () => {
    let q = supabase.from('pr_files').select('*').eq('pr_id', id).eq('category', category).order('created_at')
    q = lineId ? q.eq('line_id', lineId) : q.is('line_id', null)
    const { data, error: e } = await q; if (e) setError(e.message); else setFiles(data ?? [])
  }, [id, category, lineId])
  useEffect(() => { void load() }, [load])
  async function upload(selected: FileList | null) {
    if (!selected || !profile || busy) return
    setBusy(true); setError(null)
    try {
      for (const file of Array.from(selected)) {
        const path = `${profile.id}/${id}/${crypto.randomUUID()}`
        const r = await supabase.storage.from('pr-files').upload(path, file); if (r.error) throw r.error
        const saved = await supabase.from('pr_files').insert({ pr_id: id, line_id: lineId, category, path, name: file.name, size: file.size })
        if (saved.error) { await supabase.storage.from('pr-files').remove([path]); throw saved.error }
      }
      await load()
    } catch (e) { setError((e as Error).message) }
    finally { setBusy(false); if (input.current) input.current.value = '' }
  }
  async function download(file: Row) {
    const r = await supabase.storage.from('pr-files').download(file.path)
    if (r.error) { setError(r.error.message); return }
    const url = URL.createObjectURL(r.data), a = document.createElement('a'); a.href = url; a.download = file.name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  return <div className={lineId ? 'pr-line-files' : 'pr-files'}><ErrorBox error={error} /><div className="row between">{!lineId && <h3>{category === 'comparison' ? 'Bảng so sánh giá' : `Tệp đính kèm (${files.length})`}</h3>}{can('purchasing', 'edit') && <button className={lineId ? 'link-btn' : category === 'comparison' ? 'btn' : 'link-btn'} disabled={busy} onClick={() => input.current?.click()}><Icon name={lineId ? 'add_photo_alternate_outlined' : category === 'comparison' ? 'upload_file_outlined' : 'add_baseline'} size={16} />{lineId ? 'Thêm ảnh' : category === 'comparison' ? 'Tải bảng so sánh (Excel/PDF/ảnh)' : 'Thêm'}</button>}</div>{files.map(f => <button className="link-btn" key={f.id} onClick={() => download(f)}><Icon name="attach_file_baseline" size={16} />{f.name}</button>)}{!lineId && !files.length && <p className="muted small">{category === 'comparison' ? 'Chưa có. Tải bảng so sánh giá để người duyệt xem trước khi duyệt mua hàng.' : 'Chưa có tệp đính kèm'}</p>}<input hidden type="file" multiple ref={input} onChange={e => upload(e.target.files)} /></div>
}
