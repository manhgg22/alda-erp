// Kiểm thử mô phỏng: hiệu chỉnh theo bảng bấm giờ + các bất biến.
// Chạy: npm run verify
import layoutJson from "../data/layout.json" with { type: "json" };
import procJson from "../data/process.json" with { type: "json" };
import { simulate, routeOf, SCENARIOS, type Layout, type Process, type Scenario } from "../src/sim.ts";

const layout = layoutJson as unknown as Layout;
const proc = procJson as unknown as Process;
let fail = 0;
const ok = (cond: boolean, msg: string) => { if (!cond) { fail++; console.log("  ✗ " + msg); } };
const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) <= eps;

console.log("1) Tổng giờ từng loại bình so với cột 'Tổng số giờ công' của bảng");
for (const p of proc.products) {
  const sum = p.stages.reduce((s, x) => s + x[1], 0);
  const tag = near(sum, p.table_total_h) ? "khớp" : `LỆCH ${(sum - p.table_total_h).toFixed(1)} h`;
  console.log(`   ${p.name.padEnd(24)} ${String(sum).padStart(6)} h / bảng ${p.table_total_h} h  → ${tag}${p.flag ? "  (đã ghi chú)" : ""}`);
  if (!near(sum, p.table_total_h)) ok(!!p.flag, `${p.id} lệch tổng nhưng chưa có ghi chú flag`);
}

console.log("2) Hiệu chỉnh: 1 bình chạy một mình, không dao động → thời gian = giờ gia công + vận chuyển");
const solo = (product: string): Scenario => ({ name: "solo", seed: 1, horizonDays: 1, ordersPerDay: 0, variability: 0, cranes: { A: 1, B: 1, C: 1 }, capacity: {}, carts: 1, urgent: null, fixedOrders: [{ product, atH: 0 }] });
for (const p of proc.products) {
  const r = simulate(layout, proc, solo(p.id));
  const o = r.orders[0];
  ok(isFinite(o.tDone), `${p.id}: không hoàn thành`);
  const transportH = r.trips.reduce((s, t) => s + (t.t4 - t.t0), 0) + o.segs.filter((s) => s.k === "move" && s.by === "Xe goòng").reduce((s, x) => s + (x.t1 - x.t0), 0);
  ok(near(o.tDone - o.tArrive, o.touchH + transportH, 1e-6), `${p.id}: lead ${o.tDone - o.tArrive} ≠ gia công ${o.touchH} + vận chuyển ${transportH}`);
  const tableSum = p.stages.reduce((s, x) => s + x[1], 0);
  const testIn = r.trips.filter((t) => r.slotPos.thu_ap.some((q) => q.x === t.q.x && q.y === t.q.y));
  const credited = tableSum - o.touchH;
  ok(credited >= 0 && credited <= 3, `${p.id}: phần cẩu trừ vào thử áp bất thường (${credited.toFixed(2)} h)`);
  ok(testIn.length === 1, `${p.id}: phải có đúng 1 lượt cẩu vào thử áp`);
  const visits = routeOf(proc, p).map((v) => v.station);
  const worked = o.segs.filter((s) => s.k === "work").map((s) => (s as { station: string }).station);
  ok(JSON.stringify(visits) === JSON.stringify(worked), `${p.id}: thứ tự trạm sai ${worked} ≠ ${visits}`);
  console.log(`   ${p.name.padEnd(24)} ${(o.tDone / proc.meta.hours_per_day).toFixed(1)} ngày (gia công ${o.touchH.toFixed(1)} h + vận chuyển ${transportH.toFixed(1)} h)`);
}

console.log("3) Bất biến cho các kịch bản (seed cố định)");
const results: Record<string, ReturnType<typeof simulate>> = {};
for (const [key, s] of Object.entries(SCENARIOS)) {
  const sc = { ...s, seed: 20261208 } as Scenario;
  const r = simulate(layout, proc, sc);
  results[key] = r;
  const r2 = simulate(layout, proc, sc);
  ok(JSON.stringify(r.kpi) === JSON.stringify(r2.kpi), `${key}: cùng seed nhưng kết quả khác`);
  ok(r.kpi.done === r.kpi.arrived, `${key}: còn ${r.kpi.arrived - r.kpi.done} đơn chưa xong`);
  for (const res of r.resources) {
    const mx = Math.max(...res.changes.map((c) => c[1]));
    ok(mx <= res.cap, `${key}/${res.id}: dùng ${mx} > công suất ${res.cap}`);
    ok(res.changes.every((c) => c[1] >= 0), `${key}/${res.id}: số đang dùng âm`);
  }
  for (const [id, u] of Object.entries({ ...r.kpi.craneUtil, ...r.kpi.stationUtil })) ok(u >= 0 && u <= 1 + 1e-9, `${key}/${id}: hiệu suất ${u} ngoài [0,1]`);
  // mỗi cẩu không chạy 2 chuyến chồng nhau
  const byUnit = new Map<string, [number, number][]>();
  for (const t of r.trips) { const k = t.bay + t.unit; if (!byUnit.has(k)) byUnit.set(k, []); byUnit.get(k)!.push([t.t0, t.t4]); }
  for (const [k, iv] of byUnit) { iv.sort((a, b) => a[0] - b[0]); for (let i = 1; i < iv.length; i++) ok(iv[i][0] >= iv[i - 1][1] - 1e-9, `${key}: cẩu ${k} chạy chồng chuyến`); }
  // mỗi đơn: đúng lộ trình, các đoạn work không chồng nhau
  for (const o of r.orders) {
    const p = proc.products.find((x) => x.id === o.product)!;
    const visits = routeOf(proc, p).map((v) => v.station);
    const works = o.segs.filter((s) => s.k === "work") as { t0: number; t1: number; station: string }[];
    ok(JSON.stringify(works.map((w) => w.station)) === JSON.stringify(visits), `${key}/${o.id}: lộ trình sai`);
    for (let i = 1; i < works.length; i++) ok(works[i].t0 >= works[i - 1].t1 - 1e-9, `${key}/${o.id}: công đoạn chồng thời gian`);
    ok(o.tDone >= o.tArrive, `${key}/${o.id}: xong trước khi vào`);
  }
}

console.log("\nKết quả kịch bản (48 ngày làm việc, seed 20261208):");
const pct = (x: number) => `${Math.round(x * 100)}%`;
for (const [key, r] of Object.entries(results)) {
  const k = r.kpi;
  console.log(`- ${r.scenario.name} [${key}]: ${k.done} bình; ${k.perWeek.toFixed(1)} bình/tuần; lead TB ${k.leadMeanD.toFixed(1)} ngày, P90 ${k.leadP90D.toFixed(1)}, max ${k.leadMaxD.toFixed(1)}; nút cổ chai ${k.bottleneck} ${pct(k.stationUtil[k.bottleneck])}; cẩu A/B/C ${pct(k.craneUtil.cau_A)}/${pct(k.craneUtil.cau_B)}/${pct(k.craneUtil.cau_C)}, chờ cẩu B TB ${(k.craneWaitH.cau_B * 60).toFixed(0)} phút${k.urgentLeadD != null ? `; đơn gấp ${k.urgentLeadD.toFixed(1)} ngày` : ""}`);
  console.log(`    trạm: ${Object.entries(k.stationUtil).map(([s, u]) => `${s} ${pct(u)} (chờ ${k.stationWaitH[s].toFixed(1)}h)`).join(", ")}`);
}

console.log("\nĐộ nhạy theo thời gian móc + hạ mỗi lượt cẩu (bảng có dòng 'cẩu + chuẩn bị hàn tự động 20000L = 1 h'):");
for (const hookH of [0.3, 1.0]) {
  for (const key of ["base", "cau2", "tai_cao"]) {
    const r = simulate(layout, proc, { ...SCENARIOS[key], seed: 20261208, hookH } as Scenario);
    const k = r.kpi;
    for (const res of r.resources) ok(Math.max(...res.changes.map((c) => c[1])) <= res.cap, `hook ${hookH}/${key}: vượt công suất`);
    console.log(`   móc+hạ ${hookH} h · ${r.scenario.name.padEnd(22)} lead TB ${k.leadMeanD.toFixed(1)} ngày, P90 ${k.leadP90D.toFixed(1)}; ${k.perWeek.toFixed(1)} bình/tuần; cẩu B bận ${pct(k.craneUtil.cau_B)}, chờ cẩu B TB ${(k.craneWaitH.cau_B * 60).toFixed(0)} phút`);
  }
}

console.log(fail ? `\n✗ ${fail} kiểm tra thất bại` : "\n✓ Tất cả kiểm tra đều đạt");
process.exit(fail ? 1 : 0);
