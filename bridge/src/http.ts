// HTTP nhỏ cho việc nhúng ERPNext vào web ALDA.
//   POST /erp/ticket  (Authorization: Bearer <supabase access token>)
//     → xác thực phiên ALDA + kiểm quyền erp (RPC chạy dưới chính người dùng) → trả vé đăng nhập desk.
// Vé là URL /api/method/login của ERPNext: iframe nạp URL này (first-party với :8080) để đặt cookie
// phiên, rồi tự chuyển sang trang desk cần xem. Mật khẩu desk KHÔNG nằm trong mã FE — chỉ phát cho
// người dùng đã đăng nhập ALDA và có quyền, ngay lúc gọi.
import { createServer } from "node:http";
import { config } from "./config.js";

const log = (...a: unknown[]) => console.log(new Date().toLocaleTimeString("vi-VN"), "[http]", ...a);

async function userAllowed(token: string): Promise<boolean> {
  const { supabaseUrl, supabaseAnonKey } = config.embed;
  const h = { apikey: supabaseAnonKey, Authorization: `Bearer ${token}` };
  // 1) token hợp lệ?
  const u = await fetch(`${supabaseUrl}/auth/v1/user`, { headers: h });
  if (!u.ok) return false;
  // 2) có quyền mở ERPNext? (RPC security-definer chạy dưới auth.uid() của token này)
  const r = await fetch(`${supabaseUrl}/rest/v1/rpc/erp_embed_allowed`, {
    method: "POST",
    headers: { ...h, "Content-Type": "application/json" },
    body: "{}",
  });
  if (!r.ok) return false;
  return (await r.json()) === true;
}

function cors(origin: string | undefined): Record<string, string> {
  const ok = origin && config.embed.origins.includes(origin);
  return {
    "Access-Control-Allow-Origin": ok ? origin! : config.embed.origins[0],
    "Access-Control-Allow-Headers": "authorization, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    Vary: "Origin",
  };
}

export function startHttp() {
  if (!config.embed.supabaseAnonKey || !config.embed.erpPassword) {
    log("bỏ qua HTTP nhúng ERPNext (thiếu SUPABASE_ANON_KEY hoặc mật khẩu desk)");
    return;
  }
  const server = createServer(async (req, res) => {
    const headers = cors(req.headers.origin);
    if (req.method === "OPTIONS") { res.writeHead(204, headers); res.end(); return; }
    if (req.method === "GET" && req.url === "/erp/ping") {
      res.writeHead(200, { ...headers, "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true })); return;
    }
    if (req.method === "POST" && req.url === "/erp/ticket") {
      try {
        const auth = req.headers.authorization || "";
        const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
        if (!token || !(await userAllowed(token))) {
          res.writeHead(403, { ...headers, "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: "Không có quyền mở ERPNext" })); return;
        }
        const { erpUser, erpPassword } = config.embed;
        const loginUrl = `${config.erp.url}/api/method/login?usr=${encodeURIComponent(erpUser)}&pwd=${encodeURIComponent(erpPassword)}`;
        res.writeHead(200, { ...headers, "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, loginUrl, erpUrl: config.erp.url }));
      } catch (e) {
        res.writeHead(500, { ...headers, "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: (e as Error).message }));
      }
      return;
    }
    res.writeHead(404, headers); res.end();
  });
  server.listen(config.embed.httpPort, "127.0.0.1", () =>
    log(`cấp vé ERPNext tại http://127.0.0.1:${config.embed.httpPort}/erp/ticket`));
  return server;
}
