import { useEffect, useRef, useState } from 'react'
import { Icon } from '../config/icons'
import { ErrorBox, Field, Modal } from './ui'
import type { PurchaseLine } from '../lib/purchase'
import type { QuotePrintOptions } from '../lib/quotePdf'
import type { Row } from './ListPage'

export function QuotePrint({ head, lines, onClose, kind = 'quote' }: { head: Record<string, unknown>; lines: Row[]; onClose: () => void; kind?: 'quote' | 'pr' | 'stocktake' }) {
  const title = kind === 'stocktake' ? 'Biên bản kiểm kê' : kind === 'pr' ? 'Phiếu đề nghị mua hàng (PR)' : 'Báo giá nhà cung cấp'
  const [options, setOptions] = useState<QuotePrintOptions>({ format: 'a4', orientation: 'portrait', copies: 1, perSheet: 1 })
  const [url, setUrl] = useState(''), [error, setError] = useState<string | null>(null), [busy, setBusy] = useState(true)
  const [pages, setPages] = useState<{ image: string; width: number; height: number }[]>([])
  const frame = useRef<HTMLIFrameElement>(null)
  useEffect(() => {
    let active = true, objectUrl = ''
    setBusy(true); setError(null); setUrl(''); setPages([])
    const generate = kind === 'stocktake' ? import('../lib/stocktakePdf').then(({ makeStocktakePdf }) => makeStocktakePdf(head, lines, options)) : kind === 'pr' ? import('../lib/prPdf').then(({ makePrPdf }) => makePrPdf(head, lines, options)) : import('../lib/quotePdf').then(({ makeQuotePdf }) => makeQuotePdf(head, lines as PurchaseLine[], options))
    void generate.then(async blob => {
      if (!active) return
      objectUrl = URL.createObjectURL(blob); setUrl(objectUrl)
      const pdfjs = await import('pdfjs-dist')
      const worker = await import('pdfjs-dist/build/pdf.worker.min.mjs?url')
      pdfjs.GlobalWorkerOptions.workerSrc = worker.default
      const task = pdfjs.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) })
      const pdf = await task.promise
      try {
        const rendered = []
        for (let i = 1; i <= pdf.numPages; i++) {
          if (!active) return
          const page = await pdf.getPage(i), viewport = page.getViewport({ scale: 1.5 })
          const canvas = document.createElement('canvas'); canvas.width = viewport.width; canvas.height = viewport.height
          await page.render({ canvas, viewport }).promise
          rendered.push({ image: canvas.toDataURL('image/png'), width: viewport.width / 1.5, height: viewport.height / 1.5 })
        }
        if (active) { setPages(rendered); setBusy(false) }
      } finally { await task.destroy() }
    }).catch(e => { if (active) { setError((e as Error).message); setBusy(false) } })
    return () => { active = false; if (objectUrl) URL.revokeObjectURL(objectUrl) }
  }, [head, lines, options, kind])
  const save = () => { const a = document.createElement('a'); a.href = url; a.download = `${String(head.code).replace(/[^\w-]/g, '_')}.pdf`; a.click() }
  return <div className="quote-print"><Modal title={`In ${title} · ${head.code}`} onClose={onClose} footer={<><button className="link-btn" onClick={onClose}>Đóng</button><button className="btn" disabled={busy || !url} onClick={save}><Icon name="download_outlined" size={18} />Lưu PDF</button><button className="btn" disabled={busy || !url} onClick={() => frame.current?.contentWindow?.print()}><Icon name="print_outlined" size={18} />In</button></>}><div className="quote-print-controls"><div className="quote-print-template"><b>Mẫu: {title}</b><div>{options.format.toUpperCase()} · lề 10 mm · chữ 100%</div></div><Field label="Khổ giấy"><select value={options.format} onChange={e => setOptions(o => ({ ...o, format: e.target.value as QuotePrintOptions['format'] }))}><option value="a4">A4 (210 × 297 mm)</option><option value="a5">A5 (148 × 210 mm)</option><option value="a6">A6 (105 × 148 mm)</option><option value="letter">Letter (216 × 279 mm)</option></select></Field><div><span>Chiều giấy</span><div className="quote-print-segments">{[['portrait', 'Dọc'], ['landscape', 'Ngang']].map(([key, label]) => <button key={key} className={options.orientation === key ? 'active' : ''} onClick={() => setOptions(o => ({ ...o, orientation: key as QuotePrintOptions['orientation'] }))}>{options.orientation === key && <Icon name="check_baseline" size={16} />}{label}</button>)}</div></div><div><span>Số bản</span><div className="quote-print-copies"><button title="Giảm" disabled={options.copies <= 1} onClick={() => setOptions(o => ({ ...o, copies: o.copies - 1 }))}>−</button><input aria-label="Số bản" type="number" min={1} max={100} value={options.copies} onChange={e => setOptions(o => ({ ...o, copies: Math.max(1, Math.min(100, Number(e.target.value) || 1)) }))} /><button title="Tăng" disabled={options.copies >= 100} onClick={() => setOptions(o => ({ ...o, copies: o.copies + 1 }))}>+</button></div></div><div><span>Số trang phiếu trên một tờ</span><div className="quote-print-segments">{([1, 2, 4] as const).map(n => <button key={n} className={options.perSheet === n ? 'active' : ''} onClick={() => setOptions(o => ({ ...o, perSheet: n }))}>{options.perSheet === n && <Icon name="check_baseline" size={16} />}{n}</button>)}</div></div><ErrorBox error={error} /></div><div className="quote-print-preview">{busy ? <div className="loading">Đang tạo bản in…</div> : url && <>{pages.map((page, i) => <img key={i} alt={`Trang ${i + 1}`} src={page.image} style={{ width: page.width * 1.03 }} />)}<iframe hidden ref={frame} title={`Bản in ${title}`} src={url} /></>}</div></Modal></div>
}
