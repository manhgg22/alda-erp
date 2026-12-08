import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { CSS2DRenderer, CSS2DObject } from "three/examples/jsm/renderers/CSS2DRenderer.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import scanList from "virtual:scans";
import layoutJson from "../data/layout.json";
import procJson from "../data/process.json";
import { simulate, orderPosAt, cranePosAt, SCENARIOS, type Layout, type Process, type Scenario, type SimResult, type LayoutEl, type CraneTrip } from "./sim";

const layout = layoutJson as unknown as Layout & { questions: string[]; columns: { x: number[]; y_step: number }; doors: { name: string; x: number; y: number; w: number; side: string }[]; meta: { confidence_levels: Record<string, string>; sources: Record<string, string> } };
const proc = procJson as unknown as Process & { meta: { notes: string[] }; transport: { note: string }; excluded: { name: string; reason: string }[] };
const H = proc.meta.hours_per_day;
const BW = layout.building.w, BD = layout.building.d;
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const css = (v: string) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
const stationName = (id: string) => proc.stations.find((s) => s.id === id)?.name ?? id;

// ---------- cảnh 3D ----------
const host = $("canvas-host");
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
host.appendChild(renderer.domElement);
const labelR = new CSS2DRenderer();
labelR.domElement.style.position = "absolute";
labelR.domElement.style.inset = "0";
labelR.domElement.style.pointerEvents = "none";
host.appendChild(labelR.domElement);

const scene = new THREE.Scene();
const persp = new THREE.PerspectiveCamera(45, 1, 0.5, 800);
persp.position.set(BW / 2 + 28, 92, BD + 38);
const ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 500);
ortho.position.set(BW / 2, 200, BD / 2);
ortho.up.set(0, 0, -1);
ortho.lookAt(BW / 2, 0, BD / 2);
let cam: THREE.Camera = persp;
const controls = new OrbitControls(persp, renderer.domElement);
controls.target.set(BW / 2, 0, BD / 2 + 4);
controls.maxPolarAngle = Math.PI / 2.05;
controls.update();

scene.add(new THREE.HemisphereLight(0xffffff, 0x888877, 1.6));
const sun = new THREE.DirectionalLight(0xffffff, 1.4);
sun.position.set(-40, 90, 30);
scene.add(sun);

const pickables: THREE.Mesh[] = [];
const labels: CSS2DObject[] = [];
function label(text: string, x: number, y: number, z: number, cls = "") {
  const div = document.createElement("div");
  div.className = "lbl " + cls;
  div.textContent = text;
  const o = new CSS2DObject(div);
  o.position.set(x, y, z);
  scene.add(o);
  labels.push(o);
  return o;
}

const colors = {
  machine: 0x5b6b7c, zone: 0x6aa0d8, storage: 0xb08a5a, utility: 0x8d8d8d, office: 0x9aa58c,
};
const zoneTint: Record<string, number> = {
  khu_son: 0x4dabf7, khu_thu_ap: 0x69db7c, bao_on: 0xffd43b, thanh_pham: 0x20c997, khu_han: 0xff922b,
  khu_han_inox: 0xff922b, phun_cat: 0xadb5bd, gong: 0xfa5252,
};

function outline(x: number, y: number, w: number, d: number, color: string, dashed: boolean, yLift = 0.05) {
  const pts = [new THREE.Vector3(x, yLift, y), new THREE.Vector3(x + w, yLift, y), new THREE.Vector3(x + w, yLift, y + d), new THREE.Vector3(x, yLift, y + d), new THREE.Vector3(x, yLift, y)];
  const g = new THREE.BufferGeometry().setFromPoints(pts);
  const m = dashed ? new THREE.LineDashedMaterial({ color, dashSize: 0.8, gapSize: 0.5 }) : new THREE.LineBasicMaterial({ color });
  const l = new THREE.Line(g, m);
  if (dashed) l.computeLineDistances();
  scene.add(l);
  return l;
}

let staticGroup: THREE.Object3D[] = [];
function buildStatic() {
  for (const o of staticGroup) scene.remove(o);
  staticGroup = [];
  for (let i = pickables.length - 1; i >= 0; i--) if (pickables[i].userData.el) pickables.splice(i, 1);
  const before = new Set(scene.children);
  scene.background = new THREE.Color(css("--scene"));

  const floor = new THREE.Mesh(new THREE.PlaneGeometry(BW, BD), new THREE.MeshStandardMaterial({ color: css("--floor"), roughness: 1 }));
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(BW / 2, 0, BD / 2);
  scene.add(floor);
  const grid = new THREE.GridHelper(110, 22, css("--grid"), css("--grid"));
  grid.position.set(BW / 2, 0.01, BD / 2);
  (grid.material as THREE.Material).opacity = 0.7;
  scene.add(grid);

  // tường (trong suốt nhẹ) + cột
  const wallMat = new THREE.MeshStandardMaterial({ color: 0x9aa4ae, transparent: true, opacity: 0.12, side: THREE.DoubleSide, depthWrite: false });
  const eh = layout.building.eave_h;
  for (const [x, y, w, d] of [[0, 0, BW, 0], [0, BD, BW, 0], [0, 0, 0, BD], [BW, 0, 0, BD]] as const) {
    const wall = new THREE.Mesh(new THREE.PlaneGeometry(Math.max(w, d), eh), wallMat);
    wall.position.set(x + w / 2, eh / 2, y + d / 2);
    if (d > 0) wall.rotation.y = Math.PI / 2;
    scene.add(wall);
  }
  outline(0, 0, BW, BD, css("--cad"), false, 0.06);
  const colMat = new THREE.MeshStandardMaterial({ color: 0x6c757d });
  const colGeo = new THREE.BoxGeometry(0.4, eh, 0.4);
  for (const cx of layout.columns.x) for (let cy = 0; cy <= BD + 0.01; cy += layout.columns.y_step) {
    const c = new THREE.Mesh(colGeo, colMat);
    c.position.set(Math.min(Math.max(cx, 0.2), BW - 0.2), eh / 2, Math.min(cy, BD - 0.2));
    scene.add(c);
  }
  // ray cẩu trục mỗi nhịp
  const railMat = new THREE.MeshStandardMaterial({ color: 0x495057 });
  for (const b of layout.bays.filter((b) => b.crane)) {
    for (const rx of [b.x0 + 0.3, b.x1 - 0.3]) {
      const r = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.4, BD), railMat);
      r.position.set(rx, eh - 1.2, BD / 2);
      scene.add(r);
    }
    label(b.name, (b.x0 + b.x1) / 2, eh + 0.6, -3, "zone");
  }
  const sLane = layout.bays.find((b) => b.id === "S");
  if (sLane) label(sLane.name, (sLane.x0 + sLane.x1) / 2, 3, -3, "zone");
  for (const dr of layout.doors) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(dr.w, 0.15, 0.6), new THREE.MeshStandardMaterial({ color: 0x2b8a3e }));
    m.position.set(dr.x, 0.08, dr.y);
    scene.add(m);
    label(dr.name, dr.x, 1.2, dr.side === "N" ? -1.5 : dr.y + 1.5);
  }

  for (const e of layout.elements) addElement(e);
  staticGroup = scene.children.filter((c) => !before.has(c));
}

function addElement(e: LayoutEl) {
  const fromSketch = e.source === "sketch";
  if (e.kind === "unmeasured") {
    outline(e.x, e.y, e.w, e.d, css("--muted"), true);
    label("Chưa đo: " + e.name, e.x + e.w / 2, 0.5, e.y + e.d / 2, "sketch");
    const plane = new THREE.Mesh(new THREE.PlaneGeometry(e.w, e.d), new THREE.MeshBasicMaterial({ color: 0x999999, transparent: true, opacity: 0.06 }));
    plane.rotation.x = -Math.PI / 2;
    plane.position.set(e.x + e.w / 2, 0.02, e.y + e.d / 2);
    plane.userData.el = e;
    scene.add(plane);
    pickables.push(plane);
    return;
  }
  const isZone = e.kind === "zone" || e.kind === "storage";
  const h = Math.max(0.15, e.h);
  const color = zoneTint[e.id] ?? (colors as Record<string, number>)[e.kind] ?? 0x888888;
  const mat = new THREE.MeshStandardMaterial({ color, transparent: isZone, opacity: isZone ? 0.35 : 1, roughness: 0.8, depthWrite: !isZone });
  const box = new THREE.Mesh(new THREE.BoxGeometry(e.w, isZone ? 0.12 : h, e.d), mat);
  box.position.set(e.x + e.w / 2, isZone ? 0.06 + (e.id === "bao_on" ? 0.04 : 0) : h / 2, e.y + e.d / 2);
  box.userData.el = e;
  scene.add(box);
  pickables.push(box);
  outline(e.x, e.y, e.w, e.d, fromSketch ? css("--sketch") : css("--cad"), fromSketch, isZone ? 0.14 : 0.05);
  const big = isZone || e.w * e.d > 20;
  label(e.name, e.x + e.w / 2, isZone ? 0.6 : h + 0.6, e.y + e.d / 2, (isZone ? "zone " : "") + (fromSketch ? "sketch" : "") + (big ? "" : " small"));
}

// ---------- bình & cẩu (động) ----------
let sim: SimResult;
let vessels: { mesh: THREE.Mesh; lbl: CSS2DObject; idx: number; h: number }[] = [];
let craneObjs: { bay: string; unit: number; bridge: THREE.Mesh; trolley: THREE.Mesh; rope: THREE.Mesh; trips: CraneTrip[]; park: { x: number; y: number } }[] = [];
const stateMat = {
  work: new THREE.MeshStandardMaterial({ color: css("--work") || 0xe8590c, metalness: 0.3, roughness: 0.5 }),
  wait: new THREE.MeshStandardMaterial({ color: css("--wait") || 0x8a94a0, metalness: 0.3, roughness: 0.6 }),
  move: new THREE.MeshStandardMaterial({ color: css("--move") || 0xf2b705, metalness: 0.3, roughness: 0.5 }),
  done: new THREE.MeshStandardMaterial({ color: 0x2f9e44, metalness: 0.3, roughness: 0.6 }),
};

function buildDynamic() {
  for (const v of vessels) { scene.remove(v.mesh); scene.remove(v.lbl); v.lbl.element.remove(); }
  for (const c of craneObjs) { scene.remove(c.bridge); scene.remove(c.trolley); scene.remove(c.rope); }
  vessels = [];
  craneObjs = [];
  for (let i = pickables.length - 1; i >= 0; i--) if (pickables[i].userData.order) pickables.splice(i, 1);
  sim.orders.forEach((o, idx) => {
    const p = proc.products.find((x) => x.id === o.product)!;
    const r = p.diameter_m / 2;
    const len = p.length_m;
    const geo = new THREE.CylinderGeometry(r, r, len, 20);
    if (p.orientation === "nam") geo.rotateZ(Math.PI / 2);
    const mesh = new THREE.Mesh(geo, stateMat.wait);
    mesh.userData.order = o;
    scene.add(mesh);
    pickables.push(mesh);
    const div = document.createElement("div");
    div.className = "lbl vessel";
    div.textContent = o.id;
    const lbl = new CSS2DObject(div);
    scene.add(lbl);
    vessels.push({ mesh, lbl, idx, h: p.orientation === "nam" ? p.diameter_m : len });
  });
  const eh = layout.building.eave_h;
  for (const b of layout.bays.filter((b) => b.crane)) {
    const n = Math.max(1, sim.scenario.cranes[b.id] ?? 1);
    for (let u = 0; u < n; u++) {
      const w = b.x1 - b.x0;
      const bridge = new THREE.Mesh(new THREE.BoxGeometry(w - 0.4, 0.7, 0.9), new THREE.MeshStandardMaterial({ color: 0xf2b705 }));
      const trolley = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.6, 1.4), new THREE.MeshStandardMaterial({ color: 0x343a40 }));
      const rope = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 1, 6), new THREE.MeshStandardMaterial({ color: 0x212529 }));
      bridge.position.set((b.x0 + b.x1) / 2, eh - 0.6, 0);
      trolley.position.y = eh - 1.1;
      scene.add(bridge, trolley, rope);
      craneObjs.push({ bay: b.id, unit: u, bridge, trolley, rope, trips: sim.trips.filter((t) => t.bay === b.id && t.unit === u), park: sim.cranePark[b.id][u] });
    }
  }
}

let t = 0;
function updateDynamic() {
  const eh = layout.building.eave_h;
  const occ: Record<string, number> = {};
  for (const v of vessels) {
    const o = sim.orders[v.idx];
    const st = orderPosAt(o, t);
    if (!st) { v.mesh.visible = false; v.lbl.visible = false; continue; }
    v.mesh.visible = true; v.lbl.visible = true;
    const lifted = st.state === "move" && !st.label.startsWith("Xe");
    const yb = lifted ? 2.5 : 0;
    v.mesh.position.set(st.p.x, yb + v.h / 2, st.p.y);
    v.mesh.material = stateMat[st.state as keyof typeof stateMat] ?? stateMat.wait;
    v.lbl.position.set(st.p.x, yb + v.h + 0.5, st.p.y);
    if (st.state === "work") {
      const seg = o.segs.find((s) => s.k === "work" && t >= s.t0 && t < s.t1) as { station: string } | undefined;
      if (seg) occ[seg.station] = (occ[seg.station] ?? 0) + 1;
    }
  }
  for (const c of craneObjs) {
    const { p, loaded } = cranePosAt(c.trips, c.park, c.bay, c.unit, t);
    c.bridge.position.z = p.y;
    c.trolley.position.set(p.x, eh - 1.1, p.y);
    const bottom = loaded ? 2.5 + 2.5 : 3.5;
    const len = eh - 1.4 - bottom;
    c.rope.scale.y = Math.max(0.1, len);
    c.rope.position.set(p.x, bottom + len / 2, p.y);
  }
  // đồng hồ + chấm chiếm chỗ
  const day = Math.floor(t / H) + 1;
  const hm = t % H;
  $("clock").textContent = `Ngày ${day} · giờ làm ${Math.floor(hm)}:${String(Math.floor((hm % 1) * 60)).padStart(2, "0")}  —  ${sim.orders.filter((o) => o.tDone <= t).length}/${sim.orders.length} bình đã xong`;
  for (const s of proc.stations) {
    const el = document.querySelector(`[data-occ="${s.id}"]`);
    if (el) el.textContent = "●".repeat(occ[s.id] ?? 0) + "○".repeat(Math.max(0, (sim.scenario.capacity[s.id] ?? s.capacity) - (occ[s.id] ?? 0)));
  }
  ($("time") as HTMLInputElement).value = String(t);
}

// ---------- panel ----------
const pct = (x: number) => `${Math.round(x * 100)}%`;
function renderPanel() {
  const k = sim.kpi;
  $("horizon").textContent = `(${sim.scenario.horizonDays} ngày làm việc, ${sim.orders.length} bình vào)`;
  $("kpis").innerHTML = [
    [`${k.perWeek.toFixed(1)}`, "bình xong / tuần (6 ngày)"],
    [`${k.leadMeanD.toFixed(1)} ngày`, `thời gian 1 bình (TB) · P90 ${k.leadP90D.toFixed(1)}`],
    [`${stationName(k.bottleneck)}`, `nút cổ chai · bận ${pct(k.stationUtil[k.bottleneck])}`, "hot"],
    [`${pct(k.flowEff)}`, "thời gian bình thực sự được làm"],
    [`${pct(k.craneUtil.cau_B ?? 0)}`, `cẩu nhịp B bận · chờ TB ${Math.round((k.craneWaitH.cau_B ?? 0) * 60)} phút`],
    k.urgentLeadD != null ? [`${k.urgentLeadD.toFixed(1)} ngày`, "đơn gấp hoàn thành sau", "hot"] : [`${k.leadMaxD.toFixed(1)} ngày`, "bình lâu nhất"],
  ].map(([b, s, c]) => `<div class="kpi ${c ?? ""}"><b>${b}</b><span>${s}</span></div>`).join("");
  $("util").innerHTML = proc.stations.map((s) => {
    const u = k.stationUtil[s.id] ?? 0;
    return `<div class="ubar ${s.id === k.bottleneck ? "hot" : ""}"><div class="name"><span>${s.name}</span><span class="occ" data-occ="${s.id}"></span></div><div class="pct">${pct(u)}</div><div class="track"><div class="fill" style="width:${Math.min(100, u * 100)}%"></div></div></div>`;
  }).join("") + Object.entries(k.craneUtil).map(([id, u]) => `<div class="ubar"><div class="name"><span>${id === "xe_goong" ? "Xe goòng chuyển nhịp" : "Cẩu nhịp " + id.slice(4)}</span><span class="muted">chờ ${Math.round(k.craneWaitH[id] * 60)}′</span></div><div class="pct">${pct(u)}</div><div class="track"><div class="fill" style="width:${Math.min(100, u * 100)}%"></div></div></div>`).join("");
  const slider = $("time") as HTMLInputElement;
  slider.max = String(Math.ceil(sim.endH));
}

function staticPanel() {
  $("qcount").textContent = String(layout.questions.length);
  $("questions").innerHTML = layout.questions.map((q) => `<li>${q}</li>`).join("");
  const flags = proc.products.filter((p) => p.flag).map((p) => `<b>${p.name}:</b> ${p.flag}`);
  $("assumptions").innerHTML = [
    ...proc.meta.notes,
    proc.transport.note,
    ...proc.stations.filter((s) => (s as { note?: string }).note).map((s) => `${s.name}: ${(s as { note?: string }).note}`),
    "Số vị trí mỗi trạm, số cẩu, dao động ±15% giờ công, đơn đến ngẫu nhiên theo cơ cấu loại bình — đều là giả định có thể chỉnh.",
    ...flags,
    ...proc.excluded.map((e) => `Không đưa vào mô phỏng: ${e.name} — ${e.reason}`),
  ].map((x) => `<li>${x}</li>`).join("");
  const sel = $("scenario") as HTMLSelectElement;
  sel.innerHTML = Object.entries(SCENARIOS).map(([k, s]) => `<option value="${k}">${s.name}</option>`).join("");
}

function fillInputs(sc: Scenario) {
  ($("p-rate") as HTMLInputElement).value = String(sc.ordersPerDay);
  ($("p-seed") as HTMLInputElement).value = String(sc.seed);
  ($("p-craneB") as HTMLInputElement).value = String(sc.cranes.B ?? 1);
  ($("p-test") as HTMLInputElement).value = String(sc.capacity.thu_ap ?? 2);
  ($("p-pk") as HTMLInputElement).value = String(sc.capacity.phu_kien ?? 1);
  ($("p-ga") as HTMLInputElement).value = String(sc.capacity.ga_han ?? 3);
  ($("p-hook") as HTMLInputElement).value = String(sc.hookH ?? proc.transport.crane_hook_h);
}
function readInputs(base: Scenario): Scenario {
  const num = (id: string) => Number(($(id) as HTMLInputElement).value);
  return {
    ...base,
    ordersPerDay: num("p-rate") || base.ordersPerDay,
    seed: num("p-seed") || base.seed,
    cranes: { ...base.cranes, B: Math.max(1, num("p-craneB")) },
    hookH: Math.max(0, num("p-hook")),
    capacity: { ...base.capacity, thu_ap: Math.max(1, num("p-test")), phu_kien: Math.max(1, num("p-pk")), ga_han: Math.max(1, num("p-ga")) },
  };
}

function run(sc: Scenario) {
  sim = simulate(layout, proc, sc);
  buildDynamic();
  renderPanel();
  t = Math.min(t, sim.endH);
  updateDynamic();
}

// ---------- tương tác ----------
let playing = false;
let speed = 2;
$("play").onclick = () => {
  playing = !playing;
  if (playing && t >= sim.endH) t = 0;
  $("play").textContent = playing ? "❚❚ Dừng" : "▶ Chạy";
};
($("speed") as HTMLSelectElement).onchange = (e) => { speed = Number((e.target as HTMLSelectElement).value); };
($("time") as HTMLInputElement).oninput = (e) => { t = Number((e.target as HTMLInputElement).value); updateDynamic(); };
($("scenario") as HTMLSelectElement).onchange = (e) => {
  const key = (e.target as HTMLSelectElement).value;
  const sc = { ...SCENARIOS[key], seed: Number(($("p-seed") as HTMLInputElement).value) || 20261208 } as Scenario;
  fillInputs(sc);
  run(sc);
};
$("rerun").onclick = () => {
  const key = ($("scenario") as HTMLSelectElement).value;
  run(readInputs({ ...SCENARIOS[key], seed: 20261208 } as Scenario));
};
let topView = false;
$("view2d").onclick = () => {
  topView = !topView;
  cam = topView ? ortho : persp;
  controls.enabled = !topView;
  $("view2d").textContent = topView ? "Nhìn 3D" : "Nhìn từ trên";
  resize();
};
let showLabels = true;
$("labels").onclick = () => {
  showLabels = !showLabels;
  host.classList.toggle("hide-labels", !showLabels);
  $("labels").textContent = showLabels ? "Ẩn nhãn" : "Hiện nhãn";
};

const ray = new THREE.Raycaster();
renderer.domElement.addEventListener("click", (ev) => {
  const r = renderer.domElement.getBoundingClientRect();
  const m = new THREE.Vector2(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
  ray.setFromCamera(m, cam);
  const hit = ray.intersectObjects(pickables.filter((p) => p.visible && p.parent === scene), false)[0];
  const info = $("info");
  if (!hit) { info.hidden = true; return; }
  const ud = hit.object.userData;
  let html = "";
  if (ud.order) {
    const o = ud.order as SimResult["orders"][number];
    const p = proc.products.find((x) => x.id === o.product)!;
    const st = orderPosAt(o, t);
    html = `<h3>${o.id} · ${p.name}${o.prio === 0 ? " (đơn gấp)" : ""}</h3>
      <div>Vào xưởng: ngày ${(o.tArrive / H + 1).toFixed(1)} · xong: ngày ${(o.tDone / H + 1).toFixed(1)} (${((o.tDone - o.tArrive) / H).toFixed(1)} ngày)</div>
      <div>Lúc này: ${st ? st.label : "-"}</div>
      <div class="muted">Giờ công theo bảng: ${p.table_total_h} h${p.flag ? " — " + p.flag : ""}</div>`;
  } else if (ud.el) {
    const e = ud.el as LayoutEl;
    html = `<h3>${e.name}</h3>
      <div>${e.kind === "unmeasured" ? "Chưa có kích thước" : `${e.w.toFixed(1)} × ${e.d.toFixed(1)} m · vị trí (${e.x.toFixed(1)}, ${e.y.toFixed(1)})`}</div>
      <div>Nguồn: ${layout.meta.sources[e.source === "cad" ? "cad" : e.source === "sketch" ? "sketch" : "assumption"]}</div>
      <div>Độ tin cậy: ${layout.meta.confidence_levels[e.confidence] ?? e.confidence}</div>
      ${e.note ? `<div class="muted">${e.note}</div>` : ""}`;
  }
  info.innerHTML = `<button class="x" aria-label="Đóng">×</button>` + html;
  info.hidden = false;
  (info.querySelector(".x") as HTMLButtonElement).onclick = () => (info.hidden = true);
});

function resize() {
  const w = host.clientWidth, h = host.clientHeight;
  renderer.setSize(w, h);
  labelR.setSize(w, h);
  persp.aspect = w / h;
  persp.updateProjectionMatrix();
  const pad = 1.08, aspect = w / h;
  let halfH = ((BD + 6) / 2) * pad, halfW = halfH * aspect;
  if (halfW < ((BW + 6) / 2) * pad) { halfW = ((BW + 6) / 2) * pad; halfH = halfW / aspect; }
  Object.assign(ortho, { left: -halfW, right: halfW, top: halfH, bottom: -halfH });
  ortho.position.set(BW / 2, 200, BD / 2 + 6);
  ortho.lookAt(BW / 2, 0, BD / 2 + 6);
  ortho.updateProjectionMatrix();
}
new ResizeObserver(resize).observe(host);

matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { buildStatic(); });

// ---------- bản quét 3D (tuỳ chọn, chỉ có khi build với SCANS_DIR) ----------
const scanRoots: THREE.Object3D[] = [];
const scanMats: THREE.MeshBasicMaterial[] = [];
let cadVisible = true;
function cadObjects() { return staticGroup.filter((o) => o instanceof THREE.Mesh && (o as THREE.Mesh).userData.el && (o as THREE.Mesh).userData.el.kind !== "unmeasured"); }
async function loadScans() {
  if (!scanList.length) return;
  $("scanctl").hidden = false;
  $("scanLegend").hidden = false;
  $("scanLegendText").textContent = "Đang nạp bản quét 3D…";
  const loader = new GLTFLoader();
  for (const s of scanList) {
    const buf = await (await fetch(`data:model/gltf-binary;base64,${s.b64}`)).arrayBuffer();
    const gltf = await loader.parseAsync(buf, "");
    const root = gltf.scene;
    root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      const old = m.material as THREE.MeshStandardMaterial;
      const mat = new THREE.MeshBasicMaterial({ map: old.map ?? null, side: THREE.DoubleSide, transparent: true, opacity: 1 });
      scanMats.push(mat);
      m.material = mat;
    });
    const M = new THREE.Matrix4();
    M.set(...(s.matrix_rowmajor as [number, number, number, number, number, number, number, number, number, number, number, number, number, number, number, number]));
    root.applyMatrix4(M);
    root.userData.scan = s;
    scene.add(root);
    scanRoots.push(root);
    const box = new THREE.Box3().setFromObject(root);
    const c = box.getCenter(new THREE.Vector3());
    label(s.placed ? `${s.name} · sai số mốc ~${s.residual_m?.median ?? "?"} m` : `${s.name} (đặt tạm ngoài xưởng)`, c.x, box.max.y + 1, s.placed ? box.min.z - 2 : c.z, "sketch");
  }
  document.querySelector("#panel .sub")!.textContent = "Dựng từ CAD mặt bằng cũ + sơ đồ vẽ tay + bảng bấm giờ, phủ bản quét 3D Polycam đã khớp toạ độ. Chưa dùng video.";
  $("scanLegendText").textContent = `Bản quét 3D Polycam (${scanList.filter((s) => s.placed).length} đã khớp vào CAD, ${scanList.filter((s) => !s.placed).length} chưa định vị)`;
}
let scansOn = true;
$("scanToggle").onclick = () => {
  scansOn = !scansOn;
  for (const r of scanRoots) r.visible = scansOn;
  $("scanToggle").textContent = scansOn ? "Ẩn bản quét 3D" : "Hiện bản quét 3D";
};
$("cadToggle").onclick = () => {
  cadVisible = !cadVisible;
  for (const o of cadObjects()) o.visible = cadVisible;
  $("cadToggle").textContent = cadVisible ? "Ẩn khối CAD" : "Hiện khối CAD";
};
($("scanOpacity") as HTMLInputElement).oninput = (e) => {
  const v = Number((e.target as HTMLInputElement).value);
  for (const m of scanMats) { m.opacity = v; m.depthWrite = v > 0.95; m.needsUpdate = true; }
};

// ---------- khởi động ----------
staticPanel();
buildStatic();
const first = { ...SCENARIOS.base, seed: 20261208 } as Scenario;
fillInputs(first);
run(first);
t = 12 * H + 2;
updateDynamic();
resize();
let last = performance.now();
renderer.setAnimationLoop((now) => {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  if (playing) {
    t += dt * speed;
    if (t >= sim.endH) { t = sim.endH; playing = false; $("play").textContent = "▶ Chạy"; }
    updateDynamic();
  }
  if (!topView) controls.update();
  renderer.render(scene, cam);
  labelR.render(scene, cam);
});

// Mở trực tiếp trong trình duyệt: chiếm đủ chiều cao cửa sổ (trong khung nhúng giữ 820px).
if (window.self !== window.top) document.body.style.background = "transparent";
if (window.self === window.top) {
  const fit = () => { if (innerWidth > 860) $("app").style.height = `${innerHeight}px`; };
  addEventListener("resize", fit);
  fit();
}

// Bản quét nặng (~25 MB) nạp sau khi cảnh đã vẽ, để mặt bằng + mô phỏng hiện ngay.
loadScans()
  .then(() => { if (scanList.length) { cadVisible = false; for (const o of cadObjects()) o.visible = false; $("cadToggle").textContent = "Hiện khối CAD"; } })
  .catch((err) => { console.error("Không nạp được bản quét:", err); $("scanLegendText").textContent = "Không nạp được bản quét 3D"; });
