// Thông số sinh bản vẽ OmniCAD: dựng p_params cho RPC drawing_generate và kiểm tra trước khi gửi.
// Ràng buộc bám theo công thức hình học của OmniCAD (chặt hơn RPC) để không sinh ra phiên bản 'failed'.

export type FlangeForm = {
  diameter: string; thickness: string; boss_diameter: string; boss_height: string; bore: string
  edge_chamfer: string; count: string; pcd: string; bolt_diameter: string
}
/** fillet = bán kính góc lượn ở vai giữa đoạn này và đoạn kế tiếp */
export type LandForm = { diameter: string; length: string; fillet: string }
export type ShaftForm = { lands: LandForm[]; chamfer_left: string; chamfer_right: string; material: string }
export type Built = { errors: string[]; params: Record<string, unknown> }

export const MAX_LANDS = 12

export const defaultFlange = (): FlangeForm => ({
  diameter: '160', thickness: '18', boss_diameter: '80', boss_height: '12', bore: '50',
  edge_chamfer: '2', count: '6', pcd: '120', bolt_diameter: '12',
})
export const defaultShaft = (): ShaftForm => ({
  lands: [{ diameter: '25', length: '40', fillet: '1' }, { diameter: '35', length: '90', fillet: '1' }, { diameter: '20', length: '50', fillet: '' }],
  chamfer_left: '2', chamfer_right: '2', material: '',
})

const num = (s: string) => (s.trim() === '' ? NaN : Number(s))
const positive = (v: number) => Number.isFinite(v) && v > 0

function required(errors: string[], label: string, s: string) {
  const v = num(s)
  if (!positive(v)) errors.push(`${label}: nhập số lớn hơn 0`)
  return v
}
/** Ô tuỳ chọn: để trống hoặc 0 = không dùng */
function optional(errors: string[], label: string, s: string) {
  if (s.trim() === '') return 0
  const v = Number(s)
  if (!Number.isFinite(v) || v < 0) { errors.push(`${label}: nhập số không âm hoặc để trống`); return 0 }
  return v
}

export function buildFlange(f: FlangeForm): Built {
  const errors: string[] = []
  const diameter = required(errors, 'Đường kính ngoài', f.diameter)
  const thickness = required(errors, 'Chiều dày đế', f.thickness)
  const boss = required(errors, 'Đường kính cổ', f.boss_diameter)
  const bossHeight = required(errors, 'Chiều cao cổ', f.boss_height)
  const bore = required(errors, 'Lỗ trong', f.bore)
  const pcd = required(errors, 'PCD', f.pcd)
  const hole = required(errors, 'Đường kính lỗ bulông', f.bolt_diameter)
  const chamfer = optional(errors, 'Vát mép', f.edge_chamfer)
  const count = num(f.count)
  if (!Number.isInteger(count) || count < 2 || count > 24 || count % 2) errors.push('Số lỗ bulông phải là số chẵn từ 2 đến 24')

  if (!errors.length) {
    if (!(diameter > boss && boss > bore)) errors.push('Phải có Đường kính ngoài > Đường kính cổ > Lỗ trong > 0')
    if (!(pcd - hole > boss)) errors.push('Lỗ bulông chạm cổ: PCD − đường kính lỗ phải lớn hơn đường kính cổ')
    if (!(pcd + hole < diameter - 2 * chamfer)) errors.push('Lỗ bulông chạm mép: PCD + đường kính lỗ phải nhỏ hơn đường kính ngoài − 2 × vát mép')
    if (!(2 * chamfer < thickness)) errors.push('Vát mép phải nhỏ hơn một nửa chiều dày đế')
    if (!(pcd * Math.sin(Math.PI / count) > hole)) errors.push('Các lỗ bulông chồng lên nhau: giảm số lỗ, giảm đường kính lỗ hoặc tăng PCD')
  }
  return {
    errors,
    params: {
      kind: 'boss_flange', diameter, thickness, boss_diameter: boss, boss_height: bossHeight, bore,
      bolts: { count, pcd, diameter: hole },
      ...(chamfer > 0 ? { edge_chamfer: chamfer } : {}),
    },
  }
}

export function buildShaft(f: ShaftForm): Built {
  const errors: string[] = []
  const n = f.lands.length
  if (n < 2 || n > MAX_LANDS) errors.push(`Trục bậc cần từ 2 đến ${MAX_LANDS} đoạn`)
  const lands = f.lands.map((l, i) => ({
    diameter: required(errors, `Đoạn ${i + 1} · đường kính`, l.diameter),
    length: required(errors, `Đoạn ${i + 1} · chiều dài`, l.length),
  }))
  // góc lượn của đoạn cuối không có vai kế tiếp → bỏ qua
  const fillets = f.lands.slice(0, -1)
    .map((l, i) => ({ after: i + 1, radius: optional(errors, `Vai ${i + 1}-${i + 2} · góc lượn`, l.fillet) }))
    .filter((x) => x.radius > 0)
  const left = optional(errors, 'Vát đầu trái', f.chamfer_left)
  const right = optional(errors, 'Vát đầu phải', f.chamfer_right)

  if (!errors.length) {
    for (let i = 1; i < n; i++) {
      if (Math.abs(lands[i].diameter - lands[i - 1].diameter) < 0.022) errors.push(`Đoạn ${i} và ${i + 1} phải khác đường kính`)
    }
    // phần thẳng còn lại của từng đoạn sau khi trừ góc lượn và vát đầu
    const free = lands.map((l) => l.length)
    for (const { after, radius } of fillets) {
      const a = lands[after - 1].diameter, b = lands[after].diameter
      if (!(radius < Math.abs(a - b) / 2)) errors.push(`Góc lượn vai ${after}-${after + 1} phải nhỏ hơn chiều cao vai (${Math.abs(a - b) / 2})`)
      free[a < b ? after - 1 : after] -= radius
    }
    free[0] -= left
    free[n - 1] -= right
    free.forEach((v, i) => { if (v <= 0.01) errors.push(`Đoạn ${i + 1} quá ngắn so với góc lượn / vát mép`) })
    if (lands[0].diameter / 2 - left <= 0.01) errors.push('Vát đầu trái lớn hơn bán kính đoạn đầu')
    if (lands[n - 1].diameter / 2 - right <= 0.01) errors.push('Vát đầu phải lớn hơn bán kính đoạn cuối')
  }
  const chamfers = { ...(left > 0 ? { left } : {}), ...(right > 0 ? { right } : {}) }
  const material = f.material.trim()
  return {
    errors,
    params: {
      kind: 'stepped_shaft', lands,
      ...(fillets.length ? { fillets } : {}),
      ...(left > 0 || right > 0 ? { chamfers } : {}),
      ...(material ? { material } : {}),
    },
  }
}

// ---------- điền lại form từ thông số của phiên bản trước ----------
type Saved = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
const str = (v: unknown) => (v == null ? '' : String(v))

export function flangeFrom(p: Saved): FlangeForm {
  return {
    diameter: str(p.diameter), thickness: str(p.thickness), boss_diameter: str(p.boss_diameter), boss_height: str(p.boss_height),
    bore: str(p.bore), edge_chamfer: str(p.edge_chamfer), count: str(p.bolts?.count), pcd: str(p.bolts?.pcd), bolt_diameter: str(p.bolts?.diameter),
  }
}
export function shaftFrom(p: Saved): ShaftForm {
  return {
    lands: (p.lands ?? []).map((l: Saved, i: number) => ({
      diameter: str(l.diameter), length: str(l.length), fillet: str(p.fillets?.find((x: Saved) => x.after === i + 1)?.radius),
    })),
    chamfer_left: str(p.chamfers?.left), chamfer_right: str(p.chamfers?.right), material: str(p.material),
  }
}
