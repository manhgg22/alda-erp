import { config } from "./config.js";

/** Lỗi ERPNext đã dịch: business=true nghĩa là ERPNext từ chối nghiệp vụ (không nên thử lại). */
export class ErpError extends Error {
  constructor(message: string, readonly status: number, readonly business: boolean, readonly excType?: string) {
    super(message);
  }
}

const strip = (s: string) => s.replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();

function parseError(status: number, body: any, raw: string): ErpError {
  let msg = "";
  try {
    const sm = body?._server_messages ? JSON.parse(body._server_messages) : [];
    msg = sm.map((m: string) => { try { return strip(JSON.parse(m).message ?? m); } catch { return strip(m); } }).filter(Boolean).join(" | ");
  } catch { /* ignore */ }
  if (!msg && body?.exception) msg = strip(String(body.exception).split("\n").pop() || body.exception);
  if (!msg && body?.message && typeof body.message === "string") msg = strip(body.message);
  if (!msg) msg = strip(raw).slice(0, 400) || `HTTP ${status}`;
  // 4xx = ERPNext từ chối (ValidationError 417, Duplicate 409, Permission 403, NotFound 404…); 5xx/mạng = tạm thời
  return new ErpError(msg, status, status >= 400 && status < 500, body?.exc_type);
}

async function req<T>(method: string, path: string, body?: unknown, query?: Record<string, unknown>): Promise<T> {
  const url = new URL(config.erp.url + path);
  for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined) url.searchParams.set(k, typeof v === "string" ? v : JSON.stringify(v));
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers: {
        Authorization: `token ${config.erp.key}:${config.erp.secret}`,
        "Content-Type": "application/json",
        Accept: "application/json",
        // nginx của frappe_docker luôn trỏ về site ERP_SITE (FRAPPE_SITE_NAME_HEADER), không cần Host header
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
  } catch (e) {
    throw new ErpError(`Không kết nối được ERPNext (${(e as Error).message})`, 0, false);
  }
  const raw = await res.text();
  let json: any = null;
  try { json = raw ? JSON.parse(raw) : null; } catch { /* html */ }
  if (!res.ok) throw parseError(res.status, json, raw);
  return (json?.data ?? json?.message ?? json) as T;
}

const enc = encodeURIComponent;
export type Doc = Record<string, any>;

export const erp = {
  get: <T = Doc>(doctype: string, name: string) => req<T>("GET", `/api/resource/${enc(doctype)}/${enc(name)}`),
  async tryGet<T = Doc>(doctype: string, name: string): Promise<T | null> {
    try { return await erp.get<T>(doctype, name); } catch (e) { if (e instanceof ErpError && e.status === 404) return null; throw e; }
  },
  list: <T = Doc>(doctype: string, opts: { fields?: string[]; filters?: unknown[]; order_by?: string; limit?: number } = {}) =>
    req<T[]>("GET", `/api/resource/${enc(doctype)}`, undefined, {
      fields: opts.fields ?? ["name"], filters: opts.filters ?? [], order_by: opts.order_by, limit_page_length: String(opts.limit ?? 0),
    }),
  insert: <T = Doc>(doctype: string, doc: Doc) => req<T>("POST", `/api/resource/${enc(doctype)}`, doc),
  update: <T = Doc>(doctype: string, name: string, doc: Doc) => req<T>("PUT", `/api/resource/${enc(doctype)}/${enc(name)}`, doc),
  method: <T = unknown>(name: string, args: Doc = {}) => req<T>("POST", `/api/method/${name}`, args),
  async findBySupabaseId(doctype: string, id: string, extra: unknown[] = []): Promise<Doc | null> {
    const rows = await erp.list(doctype, { filters: [["custom_supabase_id", "=", id], ...extra], fields: ["name", "docstatus"], limit: 1 });
    return rows[0] ?? null;
  },
};
