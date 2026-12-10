// HTTP nhỏ cho việc nhúng ERPNext vào web ALDA.
//   POST /erp/ticket  (Authorization: Bearer <supabase access token>)
//     → xác thực phiên ALDA + kiểm quyền erp (RPC chạy dưới chính người dùng)
//     → lấy email + vai trò web của CHÍNH người đó → ERPNext alda_cim.embed.issue_login
//     → trả đường dẫn đăng nhập MỘT LẦN (hết hạn 60 giây) vào tài khoản ERPNext riêng của người đó.
// Không còn đăng nhập chung bằng Administrator, không có mật khẩu nào đi qua trình duyệt.
import { createServer } from "node:http";
import { config } from "./config.js";
import { erp } from "./erp.js";

type WebUser = { email: string; full_name: string | null; role_id: string };

const log = (...a: unknown[]) => console.log(new Date().toLocaleTimeString("vi-VN"), "[http]", ...a);

async function webUser(token: string): Promise<WebUser | null> {
  const { supabaseUrl, supabaseAnonKey } = config.embed;
  const h = { apikey: supabaseAnonKey, Authorization: `Bearer ${token}` };
  // 1) token hợp lệ?
  const u = await fetch(`${supabaseUrl}/auth/v1/user`, { headers: h });
  if (!u.ok) return null;
  const { id } = (await u.json()) as { id: string };
  // 2) có quyền mở ERPNext? (RPC security-definer chạy dưới auth.uid() của token này)
  const r = await fetch(`${supabaseUrl}/rest/v1/rpc/erp_embed_allowed`, {
    method: "POST",
    headers: { ...h, "Content-Type": "application/json" },
    body: "{}",
  });
  if (!r.ok || (await r.json()) !== true) return null;
  // 3) email + vai trò của chính người đó (đọc bằng token của họ → RLS)
  const p = await fetch(`${supabaseUrl}/rest/v1/profiles?select=email,full_name,role_id,active&id=eq.${encodeURIComponent(id)}`, { headers: h });
  if (!p.ok) return null;
  const [row] = (await p.json()) as (WebUser & { active: boolean })[];
  return row && row.active && row.email ? row : null;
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
  if (!config.embed.supabaseAnonKey) {
    log("bỏ qua HTTP nhúng ERPNext (thiếu SUPABASE_ANON_KEY)");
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
        const user = token ? await webUser(token) : null;
        if (!user) {
          res.writeHead(403, { ...headers, "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: "Không có quyền mở ERPNext" })); return;
        }
        let issued: { path: string; user: string };
        try {
          issued = await erp.method<{ path: string; user: string }>("alda_cim.embed.issue_login",
            { email: user.email, web_role: user.role_id, full_name: user.full_name });
        } catch (e) {
          res.writeHead(403, { ...headers, "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: (e as Error).message })); return;
        }
        log(`mở ERPNext cho ${issued.user} (vai trò web ${user.role_id})`);
        res.writeHead(200, { ...headers, "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, loginUrl: config.erp.url + issued.path, erpUrl: config.erp.url, erpUser: issued.user }));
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
