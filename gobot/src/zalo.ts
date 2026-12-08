// GoBot trên Zalo — CHẾ ĐỘ CHỈ ĐỌC (zca-js, API KHÔNG chính thức, tài khoản cá nhân).
//   npm start   → đăng nhập (phiên đã lưu hoặc quét QR) rồi CHỈ NHẬN tin nhắn.
//
// QUY TẮC (yêu cầu của chủ dự án): KHÔNG gửi tin, KHÔNG tạo nhóm, KHÔNG thao tác gì trên tài khoản.
//   * Đối tượng API được bọc bằng Proxy: chỉ cho phép vài hàm ĐỌC (READ_ONLY_API); gọi bất kỳ hàm nào
//     khác (sendMessage, createGroup, addReaction, sendSeenEvent, ...) sẽ ném lỗi và ghi log.
//   * Tin nhận được lưu cục bộ vào data/inbox.jsonl (đã gitignore) và hiện trên trang localhost.
//   * Tin có mã đơn (DA-YYYY-NNNN) được gắn kèm tình trạng đơn từ ERP — CHỈ hiển thị trên trang localhost,
//     KHÔNG gửi lại cho ai.
//   * Phiên đăng nhập (= toàn quyền tài khoản Zalo) lưu ở .session/ — đã gitignore.
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { Zalo, ThreadType, LoginQRCallbackEventType, type API, type Credentials } from "zca-js";
import { config, ensureDir, LOG_DIR, ROOT, SESSION_DIR } from "./config.js";
import { extractOrderCodes } from "./router.js";
import { getOrderStatus } from "./tools.js";
import { pool } from "./db.js";
import { readOnly } from "./readonly.js";

const DATA_DIR = path.join(ROOT, "data");
ensureDir(SESSION_DIR);
ensureDir(LOG_DIR);
ensureDir(DATA_DIR);
const CREDS_FILE = path.join(SESSION_DIR, "credentials.json");
const QR_FILE = path.join(SESSION_DIR, "qr.png");
const LOG_FILE = path.join(LOG_DIR, "gobot.log");
const INBOX_FILE = path.join(DATA_DIR, "inbox.jsonl");
const MEDIA_DIR = path.join(DATA_DIR, "media");
const MAX_MEDIA_BYTES = 100 * 1024 * 1024;

// ---------- log ----------
function log(...parts: unknown[]) {
  const line = `[${new Date().toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" })}] ${parts.map(String).join(" ")}`;
  console.log(line);
  fs.appendFileSync(LOG_FILE, line + "\n", "utf8");
}

// ---------- hộp thư cục bộ ----------
type InboxItem = {
  at: string; msgId: string; threadId: string; kind: "user" | "group"; groupName?: string;
  fromUid: string; fromName: string; text: string | null; attachment?: string;
  /** Đường dẫn tương đối trong data/media/ của ảnh/tệp đã tải về (nếu tải được). */
  file?: string; fileError?: string;
  orderCodes?: string[]; erpHint?: string[];
};
const recent: InboxItem[] = [];
if (fs.existsSync(INBOX_FILE)) {
  for (const l of fs.readFileSync(INBOX_FILE, "utf8").split("\n").filter(Boolean).slice(-100)) {
    try { recent.push(JSON.parse(l)); } catch { /* bỏ dòng hỏng */ }
  }
}
function saveInbox(item: InboxItem) {
  fs.appendFileSync(INBOX_FILE, JSON.stringify(item) + "\n", "utf8");
  recent.push(item);
  if (recent.length > 100) recent.shift();
}

// ---------- trạng thái cho trang localhost ----------
const state = {
  phase: "starting" as "starting" | "qr" | "scanned" | "online" | "offline",
  account: "",
  qrDataUrl: "",
  note: "",
  received: 0,
};
let webUrl = `http://127.0.0.1:${config.webPort}`;

function startWeb() {
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
  const label: Record<typeof state.phase, string> = {
    starting: "Đang khởi động…", qr: "Chờ quét mã QR", scanned: "Đã quét — xác nhận trên điện thoại",
    online: "Đang chạy (CHỈ ĐỌC)", offline: "Mất kết nối — đang thử lại",
  };
  const mediaUrl = (rel: string) => "/media/" + rel.split("/").map(encodeURIComponent).join("/");
  const fileCell = (m: InboxItem) => {
    if (!m.file) return m.fileError ? `<div class="k">không tải được: ${esc(m.fileError)}</div>` : "";
    const url = mediaUrl(m.file);
    return IMAGE_EXT.test(m.file)
      ? `<div><a href="${url}" target="_blank"><img class="ph" src="${url}" loading="lazy" alt=""></a></div>`
      : `<div><a href="${url}" target="_blank">📎 ${esc(path.basename(m.file))}</a></div>`;
  };
  const server = http.createServer((req, res) => {
    // Phục vụ ảnh/tệp đã tải về (chỉ trong data/media, chỉ trên 127.0.0.1)
    if (req.url?.startsWith("/media/")) {
      const rel = decodeURIComponent(req.url.slice(7).split("?")[0]);
      const abs = path.resolve(MEDIA_DIR, rel);
      if (!abs.startsWith(path.resolve(MEDIA_DIR) + path.sep) || !fs.existsSync(abs)) {
        res.writeHead(404); res.end("not found"); return;
      }
      res.writeHead(200, { "content-type": contentType(abs), "cache-control": "max-age=86400" });
      fs.createReadStream(abs).pipe(res);
      return;
    }
    const rows = [...recent].reverse().slice(0, 50).map((m) => `<tr>
      <td class="k">${esc(new Date(m.at).toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" }))}</td>
      <td>${m.kind === "group" ? `👥 ${esc(m.groupName ?? m.threadId)}<br>` : ""}<b>${esc(m.fromName)}</b></td>
      <td>${m.text ? esc(m.text).replace(/\n/g, "<br>") : `<i class="k">[${esc(m.attachment ?? "tệp/đính kèm")}]</i>`}${fileCell(m)}
      ${m.erpHint?.length ? `<div class="hint">${m.erpHint.map((h) => esc(h)).join("<br>")}</div>` : ""}</td></tr>`).join("");
    const body = `<!doctype html><html lang="vi"><head><meta charset="utf-8">
<meta http-equiv="refresh" content="5"><title>GoBot ALDA</title>
<style>body{font-family:system-ui,sans-serif;max-width:900px;margin:24px auto;padding:0 16px;color:#1b2430}
h1{font-size:20px}.box{border:1px solid #d6dde6;border-radius:10px;padding:14px;margin:12px 0}
img{width:280px;height:280px}img.ph{width:auto;height:auto;max-width:240px;max-height:180px;margin-top:6px;border-radius:6px}.k{color:#5a6878;font-size:13px}
.ro{background:#fff4e5;border-color:#f0c27a}table{border-collapse:collapse;width:100%}
td{border-top:1px solid #e3e8ee;padding:8px;vertical-align:top}.hint{margin-top:6px;padding:6px 8px;background:#eef6ff;border-radius:6px;font-size:13px}</style></head><body>
<h1>GoBot ALDA — Zalo</h1>
<div class="box"><b>Trạng thái:</b> ${label[state.phase]}${state.account ? ` · tài khoản <b>${esc(state.account)}</b>` : ""}
${state.note ? `<div class="k">${esc(state.note)}</div>` : ""}</div>
<div class="box ro"><b>Chế độ CHỈ ĐỌC</b> — bot không gửi tin, không tạo nhóm, không thao tác gì trên tài khoản.
Tin nhận được chỉ lưu trên máy này (<code>gobot/data/inbox.jsonl</code>).</div>
${state.phase === "qr" || state.phase === "scanned"
  ? `<div class="box"><p>Mở Zalo trên điện thoại → biểu tượng QR → quét:</p>
     ${state.qrDataUrl ? `<img src="${state.qrDataUrl}" alt="QR đăng nhập Zalo">` : "<p>Đang tạo mã QR…</p>"}
     <p class="k">Mã tự làm mới khi hết hạn.</p></div>`
  : ""}
<div class="box"><b>Tin nhận được</b> <span class="k">(${state.received} tin từ lần khởi động này · hiện 50 tin gần nhất)</span>
<table>${rows || `<tr><td class="k">Chưa có tin nào.</td></tr>`}</table></div>
</body></html>`;
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    res.end(body);
  });
  let port = config.webPort;
  server.on("error", (e: NodeJS.ErrnoException) => {
    if (e.code === "EADDRINUSE" && port < config.webPort + 10) {
      log(`Cổng ${port} đang bận → thử ${port + 1}`);
      server.listen(++port, "127.0.0.1");
    } else log("Không mở được trang trạng thái:", e.message);
  });
  server.on("listening", () => { webUrl = `http://127.0.0.1:${port}`; log(`Trang trạng thái: ${webUrl}`); });
  server.listen(port, "127.0.0.1");
}

// ---------- đăng nhập ----------
async function login(): Promise<API> {
  const zalo = new Zalo({ selfListen: false, checkUpdate: false, logging: false });

  if (fs.existsSync(CREDS_FILE)) {
    try {
      const creds = JSON.parse(fs.readFileSync(CREDS_FILE, "utf8")) as Credentials;
      const api = await zalo.login(creds);
      log("Đăng nhập bằng phiên đã lưu: OK");
      return api;
    } catch (e) {
      log("Phiên đã lưu không dùng được (", (e as Error).message, ") → chuyển sang quét QR");
    }
  }

  state.phase = "qr";
  const api = await zalo.loginQR({ qrPath: QR_FILE }, async (ev) => {
    switch (ev.type) {
      case LoginQRCallbackEventType.QRCodeGenerated:
        state.qrDataUrl = ev.data.image.startsWith("data:") ? ev.data.image : `data:image/png;base64,${ev.data.image}`;
        await ev.actions.saveToFile(QR_FILE);
        state.phase = "qr";
        state.note = "";
        log(`Mã QR mới: ${QR_FILE}  (hoặc mở ${webUrl})`);
        break;
      case LoginQRCallbackEventType.QRCodeExpired:
        log("Mã QR hết hạn → tạo mã mới");
        ev.actions.retry();
        break;
      case LoginQRCallbackEventType.QRCodeScanned:
        state.phase = "scanned";
        state.account = ev.data.display_name;
        log(`Đã quét bởi "${ev.data.display_name}" — chờ bấm Đăng nhập trên điện thoại`);
        break;
      case LoginQRCallbackEventType.QRCodeDeclined:
        state.note = "Bị từ chối trên điện thoại — đã tạo mã mới";
        log("Đăng nhập bị từ chối → tạo mã mới");
        ev.actions.retry();
        break;
      case LoginQRCallbackEventType.GotLoginInfo:
        fs.writeFileSync(CREDS_FILE, JSON.stringify(
          { imei: ev.data.imei, cookie: ev.data.cookie, userAgent: ev.data.userAgent }, null, 2));
        log(`Đã lưu phiên đăng nhập vào ${CREDS_FILE} (lần sau không cần quét lại)`);
        break;
    }
  });
  state.qrDataUrl = "";
  if (fs.existsSync(QR_FILE)) fs.rmSync(QR_FILE);
  return api;
}

// ---------- tên nhóm (chỉ đọc, có cache) ----------
const groupNames = new Map<string, string>();
async function groupName(api: API, id: string): Promise<string> {
  if (groupNames.has(id)) return groupNames.get(id)!;
  let name = id;
  try {
    const info = await api.getGroupInfo(id) as { gridInfoMap?: Record<string, { name?: string }> };
    name = info?.gridInfoMap?.[id]?.name ?? id;
  } catch { /* không bắt buộc */ }
  groupNames.set(id, name);
  return name;
}

function describeAttachment(content: unknown, msgType?: string): string {
  const c = content as { title?: string; href?: string } | null;
  const kind = msgType?.replace(/^chat\./, "") || "đính kèm";
  return c?.title ? `${kind}: ${c.title}` : kind;
}

// ---------- tải ảnh/tệp đính kèm về máy ----------
// Chỉ tải nội dung từ đường link CDN có sẵn trong tin đã nhận (HTTP GET), KHÔNG gọi hàm nào của API Zalo
// → không thao tác gì trên tài khoản. Lưu ở data/media/<ngày>/ (đã gitignore).
const IMAGE_EXT = /\.(jpe?g|png|gif|webp|heic)$/i;
const MIME: Record<string, string> = {
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".gif": "image/gif", ".webp": "image/webp",
  ".pdf": "application/pdf", ".mp4": "video/mp4", ".aac": "audio/aac", ".m4a": "audio/mp4",
};
function contentType(file: string) {
  return MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream";
}
function safeName(s: string) {
  return s.normalize("NFC").replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").replace(/\s+/g, " ").trim().slice(0, 120) || "file";
}

type Attachment = { title?: string; href?: string; thumb?: string; params?: string };

function attachmentSource(content: unknown, msgType: string): { url: string; name: string } | null {
  if (!content || typeof content !== "object") return null;
  const c = content as Attachment;
  let p: Record<string, unknown> = {};
  try { p = c.params ? JSON.parse(c.params) : {}; } catch { /* params không phải JSON */ }
  const isPhoto = msgType === "chat.photo" || msgType === "photo";
  // Ảnh: ưu tiên bản HD nếu có
  const url = (isPhoto && typeof p.hd === "string" && p.hd) || c.href || (isPhoto ? c.thumb : undefined);
  if (!url || !/^https?:\/\//i.test(url)) return null;
  let name: string;
  if (c.title && !isPhoto) {
    name = c.title;
    const ext = typeof p.fileExt === "string" ? p.fileExt : "";
    if (ext && !name.toLowerCase().endsWith("." + ext.toLowerCase())) name += "." + ext;
  } else {
    const fromUrl = path.extname(new URL(url).pathname).toLowerCase();
    name = (isPhoto ? "photo" : msgType.replace(/^chat\./, "").replace(/\W+/g, "_") || "file") + (fromUrl || (isPhoto ? ".jpg" : ""));
  }
  return { url, name };
}

async function downloadAttachment(content: unknown, msgType: string, msgId: string): Promise<string | null> {
  const src = attachmentSource(content, msgType);
  if (!src) return null;
  const day = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Ho_Chi_Minh" }); // YYYY-MM-DD
  const dir = path.join(MEDIA_DIR, day);
  ensureDir(dir);
  const fileName = `${safeName(msgId)}_${safeName(src.name)}`;
  const res = await fetch(src.url, { signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const len = Number(res.headers.get("content-length") ?? 0);
  if (len > MAX_MEDIA_BYTES) throw new Error(`tệp quá lớn (${Math.round(len / 1048576)} MB)`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_MEDIA_BYTES) throw new Error(`tệp quá lớn (${Math.round(buf.length / 1048576)} MB)`);
  fs.writeFileSync(path.join(dir, fileName), buf);
  return `${day}/${fileName}`;
}

async function main() {
  startWeb();
  log("GoBot khởi động ở chế độ CHỈ ĐỌC — không gửi tin, không tạo nhóm, không thao tác tài khoản.");

  const api = readOnly(await login(), log);
  const ownId = String(api.getOwnId());
  let ownName = state.account;
  try {
    const info = await api.fetchAccountInfo();
    ownName = (info as { profile?: { displayName?: string } })?.profile?.displayName ?? ownName;
  } catch { /* không bắt buộc */ }
  state.account = ownName || ownId;
  log(`Đang dùng tài khoản: ${state.account} (UID ${ownId})`);

  api.listener.on("message", async (m) => {
    try {
      if (m.isSelf) return;
      const isGroup = m.type === ThreadType.Group;
      const text = typeof m.data.content === "string" ? m.data.content : null;
      const item: InboxItem = {
        at: new Date().toISOString(),
        msgId: String(m.data.msgId ?? ""),
        threadId: m.threadId,
        kind: isGroup ? "group" : "user",
        groupName: isGroup ? await groupName(api, m.threadId) : undefined,
        fromUid: String(m.data.uidFrom),
        fromName: m.data.dName || String(m.data.uidFrom),
        text,
        attachment: text ? undefined : describeAttachment(m.data.content, (m.data as { msgType?: string }).msgType),
      };
      if (!text) {
        try {
          const f = await downloadAttachment(m.data.content, String((m.data as { msgType?: string }).msgType ?? ""), item.msgId || String(Date.now()));
          if (f) item.file = f;
        } catch (e) {
          item.fileError = (e as Error).message;
          log("Không tải được tệp đính kèm:", (e as Error).message);
        }
      }
      // Gợi ý từ ERP khi tin nhắc tới mã đơn — chỉ hiển thị trên trang localhost, KHÔNG gửi đi.
      const codes = text ? extractOrderCodes(text) : [];
      if (codes.length) {
        item.orderCodes = codes;
        item.erpHint = [];
        for (const code of codes) {
          const o = await getOrderStatus(code).catch(() => null);
          item.erpHint.push(o
            ? `ERP ${o.code}: ${o.status_label}, ${o.current_step?.name ?? "—"} (${Math.round(Number(o.progress_pct))}%), hạn giao ${o.due_date ?? "—"}${o.overdue ? " ⚠ quá hạn" : ""}`
            : `ERP: không thấy đơn ${code}`);
        }
      }
      saveInbox(item);
      state.received++;
      log(`Nhận tin ${isGroup ? `nhóm "${item.groupName}"` : "riêng"} từ "${item.fromName}"${codes.length ? ` (mã đơn: ${codes.join(", ")})` : ""}`);
    } catch (e) {
      log("Lỗi xử lý tin:", (e as Error).message);
    }
  });

  api.listener.on("connected", () => { state.phase = "online"; state.note = ""; log("Đã kết nối listener Zalo — đang nhận tin (CHỈ ĐỌC)."); });
  api.listener.on("disconnected", (code, reason) => { state.phase = "offline"; log(`Listener rớt kết nối (${code} ${reason}) — thư viện tự nối lại`); });
  api.listener.on("error", (e) => log("Listener lỗi:", (e as Error)?.message ?? e));
  api.listener.on("closed", (code, reason) => {
    state.phase = "offline";
    // 3000 = đăng nhập trùng, 3003 = bị đá: thường do mở Zalo Web/PC bằng chính tài khoản này
    const kicked = code === 3000 || code === 3003;
    const waitMs = kicked ? 120_000 : 15_000;
    state.note = kicked
      ? "Tài khoản đang mở Zalo Web/PC ở nơi khác (mỗi tài khoản chỉ 1 phiên web). Bot thử lại sau 2 phút."
      : "Mất kết nối, thử lại sau 15 giây.";
    log(`Listener đóng (${code} ${reason}). ${state.note}`);
    setTimeout(() => { log("Khởi động lại listener…"); api.listener.start({ retryOnClose: true }); }, waitMs);
  });

  api.listener.start({ retryOnClose: true });

  const shutdown = async () => {
    log("Dừng GoBot…");
    try { api.listener.stop(); } catch { /* bỏ qua */ }
    await pool.end().catch(() => {});
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((e) => {
  log("Lỗi khởi động:", (e as Error).stack ?? e);
  process.exit(1);
});
