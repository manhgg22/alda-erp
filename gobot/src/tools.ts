// Các "công cụ" của GoBot: gọi hàm gobot_* trong DB và định dạng câu trả lời.
// Hàm get* trả JSON thô (sau này bọc thành MCP tool cho Hermes/OpenClaw được);
// hàm format* chuyển thành văn bản thuần cho Zalo (Zalo không hiển thị markdown).
import { callJson } from "./db.js";

type Step = {
  seq: number; name: string; progress: number;
  plan_end: string | null; actual_start: string | null; actual_end: string | null;
  late: boolean; days_late: number | null;
};
export type OrderStatus = {
  code: string; name: string; customer: string | null; product: string | null;
  qty: number; delivered_qty: number; due_date: string | null; days_to_due: number | null;
  overdue: boolean; status: string; status_label: string; situation: string | null;
  owner: string | null; progress_pct: number;
  current_step: Step | null; next_step: Step | null; steps: Step[];
  open_issues: { title: string; kind: string; severity: string }[];
  as_of: string;
};
type LateOrder = {
  code: string; name: string; customer: string | null; due_date: string | null; status_label: string;
  delivery_overdue_days: number | null;
  late_steps: { name: string; plan_end: string; days_late: number; progress: number }[];
  max_days_late: number;
};
type ActiveOrder = {
  code: string; name: string; due_date: string | null; progress_pct: number;
  overdue: boolean; current_step: string | null;
};
type WeeklySummary = {
  week_from: string; week_to: string; as_of: string; active_orders: number;
  new_orders: { code: string; name: string }[];
  steps_done: { code: string; step: string; date: string }[];
  completed_orders: { code: string; name: string }[];
  late_orders: LateOrder[];
  due_next_7d: { code: string; name: string; due_date: string }[];
  open_issues: number;
};

export const getOrderStatus = (code: string) => callJson<OrderStatus | null>("gobot_order_status", [code]);
export const getLateOrders = () => callJson<LateOrder[]>("gobot_late_orders");
export const getWeeklySummary = () => callJson<WeeklySummary>("gobot_weekly_summary");
export const getActiveOrders = () => callJson<ActiveOrder[]>("gobot_active_orders");

// ---------- định dạng ----------
const d = (iso: string | null | undefined) => {
  if (!iso) return "—";
  const [y, m, day] = iso.slice(0, 10).split("-");
  return `${day}/${m}/${y}`;
};
const dm = (iso: string | null | undefined) => (iso ? d(iso).slice(0, 5) : "—");
const pct = (n: number) => `${Math.round(Number(n))}%`;
const short = (stepName: string) => stepName.split(" · ")[0]; // "T8 · Gia công" → "T8"

export function formatOrderStatus(o: OrderStatus): string {
  const lines: string[] = [];
  lines.push(`📦 ${o.code} — ${o.name}`);
  if (o.customer) lines.push(`Khách: ${o.customer}`);
  lines.push(`Trạng thái: ${o.status_label} · tiến độ chung ${pct(o.progress_pct)}`);

  if (o.status === "done") {
    lines.push(`✅ Đã hoàn thành${o.delivered_qty ? `, đã giao ${o.delivered_qty}/${o.qty}` : ""}.`);
  } else if (o.current_step) {
    const c = o.current_step;
    let s = `▶ Đang ở: ${c.name} (${pct(c.progress)}) — hạn mốc ${dm(c.plan_end)}`;
    if (c.late) s += ` ⚠ trễ ${c.days_late} ngày`;
    lines.push(s);
    if (o.next_step) lines.push(`Tiếp theo: ${o.next_step.name} — hạn ${dm(o.next_step.plan_end)}`);
  }

  if (o.due_date && o.status !== "done") {
    const n = o.days_to_due ?? 0;
    lines.push(`Hạn giao: ${d(o.due_date)} ${n < 0 ? `⚠ QUÁ HẠN ${-n} ngày` : n === 0 ? "(hôm nay)" : `(còn ${n} ngày)`}`);
  }
  if (o.situation) lines.push(`Tình hình: ${o.situation}`);
  if (o.owner) lines.push(`Phụ trách: ${o.owner}`);
  if (o.open_issues.length) {
    lines.push(`Phát sinh đang mở (${o.open_issues.length}):`);
    for (const i of o.open_issues.slice(0, 3)) lines.push(`  • ${i.title}`);
  }
  if (o.steps.length) {
    const track = o.steps
      .map((s) => `${short(s.name)}${s.progress >= 100 ? "✓" : s.progress > 0 ? (s.late ? "⚠" : "▶") : "·"}`)
      .join(" ");
    lines.push(`Mốc: ${track}`);
  }
  lines.push(`(Số liệu ERP đến ${d(o.as_of)})`);
  return lines.join("\n");
}

export function formatLateOrders(list: LateOrder[], title = "⏰ Đơn đang trễ hôm nay"): string {
  if (!list.length) return "✅ Hôm nay không có đơn nào trễ hạn giao hay trễ mốc.";
  const lines = [`${title}: ${list.length} đơn`];
  for (const o of list) {
    lines.push("");
    lines.push(`• ${o.code} — ${o.name}`);
    if (o.delivery_overdue_days) lines.push(`  Quá hạn giao ${o.delivery_overdue_days} ngày (hạn ${dm(o.due_date)})`);
    for (const s of o.late_steps)
      lines.push(`  Trễ mốc ${s.name}: ${s.days_late} ngày (hạn ${dm(s.plan_end)}, đang ${pct(s.progress)})`);
  }
  lines.push("", "Gõ mã đơn (vd DA-2026-0002) để xem chi tiết.");
  return lines.join("\n");
}

export function formatWeeklySummary(w: WeeklySummary): string {
  const lines = [`📊 Tóm tắt tuần ${dm(w.week_from)}–${dm(w.week_to)} (đến ${dm(w.as_of)})`];
  lines.push(`Đơn đang chạy: ${w.active_orders} · Phát sinh đang mở: ${w.open_issues}`);
  lines.push(`Đơn mới trong tuần: ${w.new_orders.length ? w.new_orders.map((o) => o.code).join(", ") : "không có"}`);
  lines.push(`Đơn hoàn thành/giao trong tuần: ${w.completed_orders.length ? w.completed_orders.map((o) => o.code).join(", ") : "không có"}`);
  if (w.steps_done.length) {
    lines.push(`Mốc đã xong trong tuần (${w.steps_done.length}):`);
    for (const s of w.steps_done.slice(0, 8)) lines.push(`  • ${s.code}: ${s.step} (${dm(s.date)})`);
  }
  lines.push(`Đơn trễ: ${w.late_orders.length}${w.late_orders.length ? " — " + w.late_orders.map((o) => `${o.code} (${o.max_days_late} ngày)`).join(", ") : ""}`);
  lines.push(`Sắp tới hạn giao 7 ngày: ${w.due_next_7d.length ? w.due_next_7d.map((o) => `${o.code} (${dm(o.due_date)})`).join(", ") : "không có"}`);
  return lines.join("\n");
}

export function formatActiveOrders(list: ActiveOrder[]): string {
  if (!list.length) return "Hiện không có đơn nào đang chạy.";
  const lines = [`📋 Đơn đang chạy: ${list.length}`];
  for (const o of list)
    lines.push(`• ${o.code} — ${o.current_step ?? "?"} · ${pct(o.progress_pct)} · giao ${dm(o.due_date)}${o.overdue ? " ⚠ quá hạn" : ""}`);
  return lines.join("\n");
}
