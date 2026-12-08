// Mô phỏng sự kiện rời rạc (DES) cho xưởng ALDA.
// Thuần TypeScript, không phụ thuộc trình duyệt — chạy được trong node để kiểm thử.
// Thời gian tính bằng GIỜ LÀM VIỆC (8 h = 1 ngày), bỏ qua đêm / ngày nghỉ.

export type Pt = { x: number; y: number };

export interface LayoutEl { id: string; name: string; kind: string; x: number; y: number; w: number; d: number; h: number; source: string; confidence: string; note?: string }
export interface Layout {
  building: { w: number; d: number; eave_h: number };
  bays: { id: string; name: string; x0: number; x1: number; crane: boolean }[];
  elements: LayoutEl[];
  [k: string]: unknown;
}
export interface StationDef { id: string; name: string; elements: string[]; slotsAt?: number[]; capacity: number; bay: string; craneIncluded?: boolean }
export interface ProductDef { id: string; name: string; family: string; diameter_m: number; length_m: number; orientation: string; table_total_h: number; stages: [string, number, string?][]; flag?: string }
export interface Process {
  meta: { hours_per_day: number };
  stations: StationDef[];
  start: { element: string; bay: string };
  finish: { element: string; bay: string };
  transport: { crane_hook_h: number; crane_speed_m_per_h: number; cross_bay_cart_h: number; storage_bay_uses: string };
  stage_map: Record<string, string>;
  products: ProductDef[];
  default_mix: Record<string, number>;
}

export interface Scenario {
  name: string;
  seed: number;
  horizonDays: number;
  ordersPerDay: number;
  variability: number; // ±tỉ lệ dao động giờ công (tam giác)
  cranes: Record<string, number>; // số cẩu mỗi nhịp
  capacity: Record<string, number>; // ghi đè số vị trí của trạm
  carts: number;
  hookH?: number; // ghi đè thời gian móc + hạ mỗi lượt cẩu (giờ)
  urgent: null | { product: string; atDay: number };
  mix?: Record<string, number>;
  fixedOrders?: { product: string; atH: number; prio?: number }[]; // dùng cho kiểm thử
}

export type Seg =
  | { k: "wait"; t0: number; t1: number; at: Pt; next: string }
  | { k: "move"; t0: number; t1: number; from: Pt; to: Pt; by: string }
  | { k: "work"; t0: number; t1: number; at: Pt; station: string; slot: number; stages: string[] };

export interface OrderRec {
  id: string; product: string; prio: number; tArrive: number; tDone: number;
  touchH: number; // tổng giờ gia công thực tế (sau dao động)
  segs: Seg[];
}
export interface CraneTrip { bay: string; unit: number; order: string; t0: number; t1: number; t2: number; t3: number; t4: number; c0: Pt; p: Pt; q: Pt }
export interface ResLog { id: string; name: string; cap: number; changes: [number, number][]; waits: number[] }

export interface SimResult {
  scenario: Scenario;
  orders: OrderRec[];
  trips: CraneTrip[];
  resources: ResLog[];
  slotPos: Record<string, Pt[]>;
  cranePark: Record<string, Pt[]>;
  endH: number;
  kpi: Kpi;
}
export interface Kpi {
  arrived: number; done: number; doneInHorizon: number; perWeek: number;
  leadMeanD: number; leadP90D: number; leadMaxD: number; flowEff: number;
  stationUtil: Record<string, number>; stationWaitH: Record<string, number>;
  craneUtil: Record<string, number>; craneWaitH: Record<string, number>;
  bottleneck: string; urgentLeadD: number | null;
}

// ---------- tiện ích ----------
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function tri(r: number, lo: number, mode: number, hi: number) {
  const f = (mode - lo) / (hi - lo);
  return r < f ? lo + Math.sqrt(r * (hi - lo) * (mode - lo)) : hi - Math.sqrt((1 - r) * (hi - lo) * (hi - mode));
}
const dist = (a: Pt, b: Pt) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
export const center = (e: LayoutEl): Pt => ({ x: e.x + e.w / 2, y: e.y + e.d / 2 });

class Heap<T> {
  private a: { k: number; s: number; v: T }[] = [];
  private seq = 0;
  get size() { return this.a.length; }
  push(k: number, v: T) {
    const a = this.a; a.push({ k, s: this.seq++, v });
    let i = a.length - 1;
    while (i > 0) { const p = (i - 1) >> 1; if (this.lt(a[i], a[p])) { [a[i], a[p]] = [a[p], a[i]]; i = p; } else break; }
  }
  pop(): { k: number; v: T } | undefined {
    const a = this.a; if (!a.length) return;
    const top = a[0]; const last = a.pop()!;
    if (a.length) {
      a[0] = last; let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1; let m = i;
        if (l < a.length && this.lt(a[l], a[m])) m = l;
        if (r < a.length && this.lt(a[r], a[m])) m = r;
        if (m === i) break; [a[i], a[m]] = [a[m], a[i]]; i = m;
      }
    }
    return top;
  }
  private lt(x: { k: number; s: number }, y: { k: number; s: number }) { return x.k < y.k || (x.k === y.k && x.s < y.s); }
}

// Tài nguyên có số vị trí (slot) đánh số — trạm, cẩu, xe goòng.
class Res {
  free: number[];
  busy = 0;
  q: { prio: number; seq: number; t: number; cb: (slot: number) => void }[] = [];
  log: ResLog;
  private seq = 0;
  constructor(public id: string, name: string, public cap: number, private sim: Engine) {
    this.free = Array.from({ length: cap }, (_, i) => i);
    this.log = { id, name, cap, changes: [[0, 0]], waits: [] };
  }
  request(prio: number, cb: (slot: number) => void) {
    if (this.busy < this.cap && this.q.length === 0) { this.grant(this.sim.now, cb); return; }
    this.q.push({ prio, seq: this.seq++, t: this.sim.now, cb });
    this.q.sort((a, b) => a.prio - b.prio || a.seq - b.seq);
  }
  // Giữ chỗ ngay (đồng bộ) để không ai chen; gọi callback qua hàng sự kiện.
  private grant(tReq: number, cb: (slot: number) => void, defer = false) {
    this.busy++;
    if (this.busy > this.cap) throw new Error(`${this.id}: vượt công suất`);
    this.log.changes.push([this.sim.now, this.busy]);
    this.log.waits.push(this.sim.now - tReq);
    const slot = this.free.shift()!;
    if (defer) this.sim.at(this.sim.now, () => cb(slot));
    else cb(slot);
  }
  release(slot: number) {
    this.busy--;
    this.free.push(slot); this.free.sort((a, b) => a - b);
    this.log.changes.push([this.sim.now, this.busy]);
    if (this.q.length) {
      const w = this.q.shift()!;
      this.grant(w.t, w.cb, true);
    }
  }
}

class Engine {
  now = 0;
  private h = new Heap<() => void>();
  at(t: number, fn: () => void) { this.h.push(t, fn); }
  run(maxT: number) {
    let e;
    while ((e = this.h.pop())) {
      if (e.k > maxT) break;
      this.now = e.k; e.v();
    }
  }
}

// ---------- hình học trạm ----------
export function stationSlots(layout: Layout, st: StationDef, cap: number): Pt[] {
  const els = st.elements.map((id) => {
    const e = layout.elements.find((x) => x.id === id);
    if (!e) throw new Error(`Trạm ${st.id}: không thấy phần tử ${id}`);
    return e;
  });
  const along = (e: LayoutEl, f: number): Pt => (e.d >= e.w ? { x: e.x + e.w / 2, y: e.y + e.d * f } : { x: e.x + e.w * f, y: e.y + e.d / 2 });
  const out: Pt[] = [];
  for (let i = 0; i < cap; i++) {
    if (st.slotsAt) {
      const f = i < st.slotsAt.length ? st.slotsAt[i] : (i + 0.5) / cap;
      out.push(along(els[0], f));
    } else if (i < els.length) {
      out.push(center(els[i]));
    } else {
      const c = center(els[i % els.length]);
      out.push({ x: c.x - 2.5 * Math.ceil((i + 1 - els.length) / els.length), y: c.y });
    }
  }
  return out;
}

export function bayOf(layout: Layout, p: Pt): string {
  for (const b of layout.bays) if (p.x >= b.x0 && p.x < b.x1) return b.id;
  return layout.bays[layout.bays.length - 1].id;
}

// Gộp các công đoạn liên tiếp cùng trạm thành 1 lượt ghé.
export function routeOf(proc: Process, p: ProductDef) {
  const visits: { station: string; hours: number; stages: string[] }[] = [];
  for (const [stage, h, note] of p.stages) {
    const st = proc.stage_map[stage];
    if (!st) throw new Error(`${p.id}: công đoạn "${stage}" chưa ánh xạ trạm`);
    const label = `${note ?? stage} (${h} h)`;
    const last = visits[visits.length - 1];
    if (last && last.station === st) { last.hours += h; last.stages.push(label); }
    else visits.push({ station: st, hours: h, stages: [label] });
  }
  return visits;
}

// ---------- chạy mô phỏng ----------
export function simulate(layout: Layout, proc: Process, sc: Scenario): SimResult {
  const E = new Engine();
  const rnd = mulberry32(sc.seed);
  const H = proc.meta.hours_per_day;
  const T = proc.transport;
  const elById = (id: string) => layout.elements.find((e) => e.id === id)!;

  const stations = new Map<string, Res>();
  const slotPos: Record<string, Pt[]> = {};
  for (const st of proc.stations) {
    const cap = sc.capacity[st.id] ?? st.capacity;
    stations.set(st.id, new Res(st.id, st.name, cap, E));
    slotPos[st.id] = stationSlots(layout, st, cap);
  }
  const cranes = new Map<string, Res>();
  const cranePos: Record<string, Pt[]> = {};
  const cranePark: Record<string, Pt[]> = {};
  for (const b of layout.bays.filter((b) => b.crane)) {
    const n = Math.max(1, sc.cranes[b.id] ?? 1);
    cranes.set(b.id, new Res(`cau_${b.id}`, `Cẩu nhịp ${b.id}`, n, E));
    const xm = (b.x0 + b.x1) / 2;
    cranePark[b.id] = Array.from({ length: n }, (_, i) => ({ x: xm, y: (layout.building.d * (i + 0.5)) / n }));
    cranePos[b.id] = cranePark[b.id].map((p) => ({ ...p }));
  }
  const cart = new Res("xe_goong", "Xe goòng chuyển nhịp", Math.max(1, sc.carts), E);
  const hook = sc.hookH ?? T.crane_hook_h;
  const craneBay = (bay: string) => (bay === "S" ? T.storage_bay_uses : bay);

  const trips: CraneTrip[] = [];
  const orders: OrderRec[] = [];
  const startEl = elById(proc.start.element);
  const finishEl = elById(proc.finish.element);
  const finishPos = (i: number): Pt => ({ x: finishEl.x + 1.5 + (i % 4) * 2.4, y: finishEl.y + 1.5 + (Math.floor(i / 4) % 4) * 2.4 });
  const storagePos = (i: number): Pt => ({ x: startEl.x + 2 + (i % 3) * 2.7, y: startEl.y + 2 + (Math.floor(i / 3) % 8) * 2.9 });
  let doneCount = 0;

  // Cẩu 1 lượt trong một nhịp: chạy không tải tới P, móc, chở tới Q, hạ.
  function craneTrip(bay: string, o: OrderRec, prio: number, p: Pt, q: Pt, done: () => void) {
    const cr = cranes.get(bay)!;
    cr.request(prio, (unit) => {
      const c0 = cranePos[bay][unit];
      const t0 = E.now;
      const t1 = t0 + dist(c0, p) / T.crane_speed_m_per_h;
      const t2 = t1 + hook / 2;
      const t3 = t2 + dist(p, q) / T.crane_speed_m_per_h;
      const t4 = t3 + hook / 2;
      trips.push({ bay, unit, order: o.id, t0, t1, t2, t3, t4, c0: { ...c0 }, p, q });
      o.segs.push({ k: "move", t0: t2, t1: t3, from: p, to: q, by: `Cẩu ${bay}${unit + 1}` });
      E.at(t4, () => { cranePos[bay][unit] = { ...q }; cr.release(unit); done(); });
    });
  }

  // Chuyển P → Q; khác nhịp thì: cẩu nhịp đi → xe goòng → cẩu nhịp đến.
  function transfer(o: OrderRec, prio: number, p: Pt, q: Pt, done: () => void) {
    const b1 = craneBay(bayOf(layout, p)), b2 = craneBay(bayOf(layout, q));
    if (b1 === b2) return craneTrip(b1, o, prio, p, q, done);
    const bay1 = layout.bays.find((b) => b.id === b1)!, bay2 = layout.bays.find((b) => b.id === b2)!;
    const right = bay2.x0 >= bay1.x1;
    const e1 = { x: right ? bay1.x1 - 1 : bay1.x0 + 1, y: p.y };
    const e2 = { x: right ? bay2.x0 + 1 : bay2.x1 - 1, y: p.y };
    craneTrip(b1, o, prio, p, e1, () => {
      cart.request(prio, (slot) => {
        const t0 = E.now, t1 = t0 + T.cross_bay_cart_h;
        o.segs.push({ k: "move", t0, t1, from: e1, to: e2, by: "Xe goòng" });
        E.at(t1, () => { cart.release(slot); craneTrip(b2, o, prio, e2, q, done); });
      });
    });
  }

  function launch(product: ProductDef, atH: number, prio: number, idx: number) {
    const id = `B${String(idx + 1).padStart(2, "0")}${prio === 0 ? "★" : ""}`;
    const o: OrderRec = { id, product: product.id, prio, tArrive: atH, tDone: NaN, touchH: 0, segs: [] };
    orders.push(o);
    const visits = routeOf(proc, product);
    let pos = storagePos(idx);
    let waitFrom = atH;
    const step = (i: number) => {
      const nextName = i < visits.length ? visits[i].station : "thanh_pham";
      if (i === visits.length) {
        const q = finishPos(doneCount++);
        o.segs.push({ k: "wait", t0: waitFrom, t1: E.now, at: pos, next: nextName });
        transfer(o, prio, pos, q, () => {
          o.tDone = E.now;
          o.segs.push({ k: "wait", t0: E.now, t1: Infinity, at: q, next: "" });
        });
        return;
      }
      const v = visits[i];
      const res = stations.get(v.station)!;
      res.request(prio, (slot) => {
        const q = slotPos[v.station][slot];
        o.segs.push({ k: "wait", t0: waitFrom, t1: E.now, at: pos, next: nextName });
        const nTrips = trips.length, nSegs = o.segs.length;
        transfer(o, prio, pos, q, () => {
          const st = proc.stations.find((s) => s.id === v.station)!;
          const mult = sc.variability > 0 ? tri(rnd(), 1 - sc.variability, 1, 1 + sc.variability) : 1;
          let work = v.hours * mult;
          if (st.craneIncluded) {
            // chỉ trừ thời gian cẩu/xe thực sự chạy cho lượt này, không trừ thời gian xếp hàng chờ cẩu
            const active = trips.slice(nTrips).filter((t) => t.order === o.id).reduce((s, t) => s + (t.t4 - t.t0), 0)
              + o.segs.slice(nSegs).filter((x) => x.k === "move" && x.by === "Xe goòng").reduce((s, x) => s + (x.t1 - x.t0), 0);
            work = Math.max(work * 0.5, work - active);
          }
          o.touchH += work;
          const t0 = E.now, t1 = t0 + work;
          o.segs.push({ k: "work", t0, t1, at: q, station: v.station, slot, stages: v.stages });
          E.at(t1, () => {
            res.release(slot);
            pos = { x: q.x + 1.2, y: q.y + 1.2 }; // ra bãi chờ cạnh trạm
            waitFrom = E.now;
            step(i + 1);
          });
        });
      });
    };
    E.at(atH, () => step(0));
  }

  // Sinh đơn: Poisson theo ordersPerDay, chọn loại bình theo cơ cấu.
  const mix = sc.mix ?? proc.default_mix;
  const mixKeys = Object.keys(mix).filter((k) => mix[k] > 0);
  const mixSum = mixKeys.reduce((s, k) => s + mix[k], 0);
  const pick = () => {
    let r = rnd() * mixSum;
    for (const k of mixKeys) { r -= mix[k]; if (r <= 0) return k; }
    return mixKeys[mixKeys.length - 1];
  };
  const prod = (id: string) => {
    const p = proc.products.find((x) => x.id === id);
    if (!p) throw new Error(`Không có loại bình ${id}`);
    return p;
  };
  const horizonH = sc.horizonDays * H;
  const arrivals: { p: string; t: number; prio: number }[] = [];
  if (sc.fixedOrders) {
    for (const f of sc.fixedOrders) arrivals.push({ p: f.product, t: f.atH, prio: f.prio ?? 1 });
  } else {
    let t = 0;
    for (;;) {
      t += (-Math.log(1 - rnd()) * H) / sc.ordersPerDay;
      if (t >= horizonH) break;
      arrivals.push({ p: pick(), t, prio: 1 });
    }
    if (sc.urgent) arrivals.push({ p: sc.urgent.product, t: sc.urgent.atDay * H, prio: 0 });
  }
  arrivals.sort((a, b) => a.t - b.t);
  arrivals.forEach((a, i) => launch(prod(a.p), a.t, a.prio, i));

  E.run(horizonH * 6 + 2000);

  const resources = [...stations.values(), ...cranes.values(), cart].map((r) => r.log);
  const endH = Math.max(0, ...orders.map((o) => (isFinite(o.tDone) ? o.tDone : 0)));
  return { scenario: sc, orders, trips, resources, slotPos, cranePark, endH, kpi: kpis(orders, resources, horizonH, endH, H) };
}

function busyIntegral(changes: [number, number][], t0: number, t1: number) {
  let s = 0;
  for (let i = 0; i < changes.length; i++) {
    const [ta, b] = changes[i];
    const tb = i + 1 < changes.length ? changes[i + 1][0] : t1;
    const a = Math.max(ta, t0), z = Math.min(tb, t1);
    if (z > a) s += b * (z - a);
  }
  return s;
}

function kpis(orders: OrderRec[], res: ResLog[], horizonH: number, endH: number, H: number): Kpi {
  const done = orders.filter((o) => isFinite(o.tDone));
  const lead = done.map((o) => (o.tDone - o.tArrive) / H).sort((a, b) => a - b);
  const win = Math.min(horizonH, endH || horizonH);
  const stationUtil: Record<string, number> = {}, stationWaitH: Record<string, number> = {};
  const craneUtil: Record<string, number> = {}, craneWaitH: Record<string, number> = {};
  for (const r of res) {
    const u = win > 0 ? busyIntegral(r.changes, 0, win) / (r.cap * win) : 0;
    const w = r.waits.length ? r.waits.reduce((a, b) => a + b, 0) / r.waits.length : 0;
    if (r.id.startsWith("cau_") || r.id === "xe_goong") { craneUtil[r.id] = u; craneWaitH[r.id] = w; }
    else { stationUtil[r.id] = u; stationWaitH[r.id] = w; }
  }
  const bottleneck = Object.entries(stationUtil).sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
  const urgent = done.find((o) => o.prio === 0);
  const touch = done.reduce((s, o) => s + o.touchH, 0), span = done.reduce((s, o) => s + (o.tDone - o.tArrive), 0);
  return {
    arrived: orders.length,
    done: done.length,
    doneInHorizon: done.filter((o) => o.tDone <= horizonH).length,
    perWeek: (done.filter((o) => o.tDone <= horizonH).length / (horizonH / H)) * 6,
    leadMeanD: lead.length ? lead.reduce((a, b) => a + b, 0) / lead.length : 0,
    leadP90D: lead.length ? lead[Math.min(lead.length - 1, Math.floor(lead.length * 0.9))] : 0,
    leadMaxD: lead.length ? lead[lead.length - 1] : 0,
    flowEff: span > 0 ? touch / span : 0,
    stationUtil, stationWaitH, craneUtil, craneWaitH, bottleneck,
    urgentLeadD: urgent ? (urgent.tDone - urgent.tArrive) / H : null,
  };
}

// ---------- tra vị trí theo thời gian (cho hoạt cảnh) ----------
export function orderPosAt(o: OrderRec, t: number): { p: Pt; state: string; label: string } | null {
  if (t < o.tArrive) return null;
  for (const s of o.segs) {
    if (t >= s.t0 && t < s.t1) {
      if (s.k === "move") {
        const f = s.t1 > s.t0 ? (t - s.t0) / (s.t1 - s.t0) : 1;
        return { p: { x: s.from.x + (s.to.x - s.from.x) * f, y: s.from.y + (s.to.y - s.from.y) * f }, state: "move", label: s.by };
      }
      if (s.k === "work") return { p: s.at, state: "work", label: s.stages.join(" + ") };
      return { p: s.at, state: s.next ? "wait" : "done", label: s.next ? `chờ ${s.next}` : "thành phẩm" };
    }
  }
  // giữa các đoạn (đang chờ cẩu móc): lấy điểm cuối đoạn trước
  let last: Pt | null = null;
  for (const s of o.segs) { if (s.t0 <= t) last = s.k === "move" ? (t >= s.t1 ? s.to : s.from) : s.at; }
  return last ? { p: last, state: "wait", label: "chờ cẩu" } : null;
}

export function cranePosAt(trips: CraneTrip[], park: Pt, bay: string, unit: number, t: number): { p: Pt; loaded: boolean } {
  let cur = park, loaded = false;
  for (const tr of trips) {
    if (tr.bay !== bay || tr.unit !== unit || tr.t0 > t) continue;
    if (t >= tr.t4) { cur = tr.q; continue; }
    const lerp = (a: Pt, b: Pt, f: number) => ({ x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f });
    if (t < tr.t1) cur = lerp(tr.c0, tr.p, (t - tr.t0) / Math.max(1e-9, tr.t1 - tr.t0));
    else if (t < tr.t2) cur = tr.p;
    else if (t < tr.t3) { cur = lerp(tr.p, tr.q, (t - tr.t2) / Math.max(1e-9, tr.t3 - tr.t2)); loaded = true; }
    else { cur = tr.q; loaded = true; }
    return { p: cur, loaded };
  }
  return { p: cur, loaded };
}

export const SCENARIOS: Record<string, Omit<Scenario, "seed">> = {
  base: { name: "Hiện trạng (giả định)", horizonDays: 48, ordersPerDay: 0.9, variability: 0.15, cranes: { A: 1, B: 1, C: 1 }, capacity: {}, carts: 1, urgent: null },
  cau2: { name: "Thêm 1 cẩu nhịp B", horizonDays: 48, ordersPerDay: 0.9, variability: 0.15, cranes: { A: 1, B: 2, C: 1 }, capacity: {}, carts: 1, urgent: null },
  gap: { name: "Chen đơn gấp BKN 20000L (ngày 10)", horizonDays: 48, ordersPerDay: 0.9, variability: 0.15, cranes: { A: 1, B: 1, C: 1 }, capacity: {}, carts: 1, urgent: { product: "bkn_20000", atDay: 10 } },
  thuap3: { name: "Thêm 1 vị trí thử áp", horizonDays: 48, ordersPerDay: 0.9, variability: 0.15, cranes: { A: 1, B: 1, C: 1 }, capacity: { thu_ap: 3 }, carts: 1, urgent: null },
  tai_cao: { name: "Tăng tải 1.2 đơn/ngày", horizonDays: 48, ordersPerDay: 1.2, variability: 0.15, cranes: { A: 1, B: 1, C: 1 }, capacity: {}, carts: 1, urgent: null },
};
