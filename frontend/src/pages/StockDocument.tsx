import { useEffect, useState } from 'react'
import { useParams } from 'react-router-dom'
import { ErrorBox } from '../components/ui'
import { supabase, translateError } from '../lib/supabase'
import { StockDocForm, StocktakeDetail as StocktakeEditor } from './Warehouse'
import { StocktakeDetail } from './StocktakeDetail'

export function StockDocument({ count = false }: { count?: boolean }) {
  const { id = '' } = useParams(), [kind, setKind] = useState(''), [error, setError] = useState<string | null>(null), [editing, setEditing] = useState(false)
  useEffect(() => {
    let live = true
    setKind(''); setEditing(false); setError(null)
    if (count) { setKind('count'); return }
    void (async () => {
      const r = await supabase.from('stock_docs').select('id').eq('id', id).maybeSingle()
      if (r.error) throw r.error
      if (!live) return
      if (r.data) { setKind('stock'); return }
      const c = await supabase.from('stocktakes').select('id').eq('id', id).maybeSingle()
      if (c.error) throw c.error
      if (!c.data) throw new Error('Không tìm thấy phiếu hoặc bạn không có quyền xem.')
      if (live) setKind('count')
    })().catch(e => { if (live) setError(translateError(e.message)) })
    return () => { live = false }
  }, [id, count])
  if (error) return <div className="page"><ErrorBox error={error} /></div>
  if (!kind) return <div className="loading">Đang tải…</div>
  return kind === 'count' ? editing ? <StocktakeEditor /> : <StocktakeDetail onEdit={() => setEditing(true)} /> : <StockDocForm />
}
