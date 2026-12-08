// Hiểu câu hỏi bằng luật (không dùng LLM): đủ cho demo, không gửi dữ liệu ra dịch vụ AI ngoài.
import {
  formatActiveOrders, formatLateOrders, formatOrderStatus, formatWeeklySummary,
  getActiveOrders, getLateOrders, getOrderStatus, getWeeklySummary,
} from "./tools.js";

/** bỏ dấu tiếng Việt + chữ thường để so khớp từ khoá */
export function norm(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D")
    .toLowerCase().replace(/\s+/g, " ").trim();
}

const ORDER_RE = /\bDA[\s._-]*(\d{4})[\s._-]*(\d{1,4})\b/gi;

export function extractOrderCodes(text: string): string[] {
  const codes = new Set<string>();
  for (const m of text.matchAll(ORDER_RE)) codes.add(`DA-${m[1]}-${m[2].padStart(4, "0")}`);
  return [...codes].slice(0, 3);
}

export const HELP = [
  "🤖 GoBot ALDA — hỏi nhanh tiến độ đơn hàng:",
  "• Gõ mã đơn: \"DA-2026-0001 đến đâu rồi?\"",
  "• \"Hôm nay đơn nào trễ?\"",
  "• \"Tóm tắt tuần\"",
  "• \"Danh sách đơn đang chạy\"",
].join("\n");

export type Intent = "order" | "late" | "week" | "list" | "help";

export function detectIntent(text: string): Intent {
  const t = norm(text);
  if (extractOrderCodes(text).length) return "order";
  if (/\b(tre|qua han|cham|delay)\b/.test(t)) return "late";
  if (/\b(tuan|tom tat|bao cao)\b/.test(t)) return "week";
  if (/(danh sach|dang chay|cac don|bao nhieu don|nhung don|list)/.test(t)) return "list";
  return "help";
}

export async function answer(text: string): Promise<string> {
  switch (detectIntent(text)) {
    case "order": {
      const parts: string[] = [];
      for (const code of extractOrderCodes(text)) {
        const o = await getOrderStatus(code);
        parts.push(o ? formatOrderStatus(o) : `Không tìm thấy đơn ${code} trong ERP. Kiểm tra lại mã giúp em nhé.`);
      }
      return parts.join("\n\n");
    }
    case "late": return formatLateOrders(await getLateOrders());
    case "week": return formatWeeklySummary(await getWeeklySummary());
    case "list": return formatActiveOrders(await getActiveOrders());
    default: return HELP;
  }
}
