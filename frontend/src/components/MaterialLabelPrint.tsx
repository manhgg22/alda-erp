import { useEffect, useRef, useState } from 'react'
import { ErrorBox, Field, Modal } from './ui'
import { Icon } from '../config/icons'
import { defaultLabelOptions, labelGrid, makeMaterialLabels, type LabelOptions } from '../lib/materialLabels'
import '../pages/purchase.css'

export function MaterialLabelPrint({ material, onClose }: { material: { code: string; name: string; unit?: string }; onClose: () => void }) {
  const [options, setOptions] = useState(defaultLabelOptions), [error, setError] = useState<string | null>(null), [busy, setBusy] = useState(true)
  const [url, setUrl] = useState(''), [pages, setPages] = useState<string[]>([]), frame = useRef<HTMLIFrameElement>(null)
  let grid: ReturnType<typeof labelGrid> | null = null
  try { grid = labelGrid(options) } catch { /* Invalid layout is reported by PDF generation. */ }
  useEffect(() => {
    let active = true, objectUrl = ''
    setBusy(true); setError(null); setUrl('')
    void (async () => {
      const blob = await makeMaterialLabels(material, options)
      if (!active) return
      objectUrl = URL.createObjectURL(blob); setUrl(objectUrl)
      const pdfjs = await import('pdfjs-dist'), worker = await import('pdfjs-dist/build/pdf.worker.min.mjs?url')
      pdfjs.GlobalWorkerOptions.workerSrc = worker.default
      const task = pdfjs.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) })
      try {
        const doc = await task.promise, images: string[] = []
        for (let i = 1; i <= doc.numPages; i++) {
          if (!active) return
          const page = await doc.getPage(i), viewport = page.getViewport({ scale: 1.3 }), canvas = document.createElement('canvas')
          canvas.width = viewport.width; canvas.height = viewport.height
          await page.render({ canvas, viewport }).promise; images.push(canvas.toDataURL('image/png'))
        }
        if (active) setPages(images)
      } finally { await task.destroy() }
    })().catch(e => { if (active) setError(e.message) }).finally(() => { if (active) setBusy(false) })
    return () => { active = false; if (objectUrl) URL.revokeObjectURL(objectUrl) }
  }, [material, options])
  const number = (key: 'margin' | 'gap' | 'skip' | 'copies' | 'rows' | 'columns', label: string, min = 0) => <Field label={label}><div className="quote-print-copies"><button title={`Giảm ${label}`} disabled={options[key] <= min} onClick={() => setOptions(o => ({ ...o, [key]: Math.max(min, o[key] - 1) }))}>−</button><input aria-label={label} type="number" min={min} max={1000} value={options[key]} onChange={e => setOptions(o => ({ ...o, [key]: Math.min(1000, Math.max(min, Math.floor(Number(e.target.value)))) }))} /><button title={`Tăng ${label}`} onClick={() => setOptions(o => ({ ...o, [key]: Math.min(1000, o[key] + 1) }))}>+</button></div></Field>
  return <div className="quote-print"><Modal title="In tem QR (1 mã)" onClose={onClose} footer={<><button className="link-btn" onClick={onClose}>Đóng</button><button className="btn" disabled={busy || !!error || !url} onClick={() => { const a = document.createElement('a'); a.href = url; a.download = `Tem-${material.code.replace(/[^\w-]/g, '_')}.pdf`; a.click() }}><Icon name="download_outlined" size={18} />Lưu PDF</button><button className="btn" disabled={busy || !!error || !url} onClick={() => frame.current?.contentWindow?.print()}><Icon name="print_outlined" size={18} />In</button></>}>
    <div className="quote-print-controls"><div className="quote-print-template"><b>Mẫu: Tem vật tư</b><div>Tem 60 × 30 mm · QR bên trái</div></div><Field label="Khổ giấy"><select value={options.format} onChange={e => setOptions(o => ({ ...o, format: e.target.value as LabelOptions['format'] }))}><option value="a4">A4 (210 × 297 mm)</option><option value="a5">A5 (148 × 210 mm)</option><option value="a6">A6 (105 × 148 mm)</option><option value="letter">Letter (216 × 279 mm)</option></select></Field>
      <div>Chiều giấy<div className="quote-print-segments">{(['portrait', 'landscape'] as const).map((orientation, i) => <button key={orientation} className={options.orientation === orientation ? 'active' : ''} onClick={() => setOptions(o => ({ ...o, orientation }))}>{options.orientation === orientation && <Icon name="check_baseline" size={16} />}{i ? 'Ngang' : 'Dọc'}</button>)}</div></div>
      <div>Cách xếp tem<div className="quote-print-segments">{[false, true].map(manual => <button key={String(manual)} className={options.manual === manual ? 'active' : ''} onClick={() => setOptions(o => ({ ...o, manual }))}>{options.manual === manual && <Icon name="check_baseline" size={16} />}{manual ? 'Hàng × cột' : 'Tự xếp'}</button>)}</div></div>
      {options.manual && <div className="form-row">{number('rows', 'Hàng', 1)}{number('columns', 'Cột', 1)}</div>}<div className="form-row">{number('margin', 'Lề giấy (mm)')}{number('gap', 'Cách nhau (mm)')}</div>{number('skip', 'Bỏ qua ô đầu tờ (tờ tem đã dùng dở)')}{number('copies', 'Số tem mỗi mã', 1)}
      {grid && <div className="material-label-info">{options.copies} tem · {grid.columns} cột × {grid.rows} hàng = {grid.columns * grid.rows} tem/trang · {grid.pages} trang</div>}<ErrorBox error={error} />
    </div><div className="quote-print-preview">{busy ? <div className="loading">Đang tạo bản in…</div> : !error && pages.map((src, i) => <img key={i} src={src} alt={`Trang tem ${i + 1}`} />)}{url && <iframe hidden ref={frame} title="Bản in tem vật tư" src={url} />}</div>
  </Modal></div>
}
