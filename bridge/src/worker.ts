// alda-bridge worker:
//   1. lấy việc trong integration_outbox (danh mục, phiếu kho, kiểm kê, BOM nháp) → tạo chứng từ ERPNext
//   2. chép Stock Ledger Entry + BOM đã duyệt từ ERPNext về Supabase
// Chạy: npm start  (vòng lặp)   |   npm run once  (một lượt rồi thoát — dùng cho test/demo)
import pg from "pg";
import { call, pool } from "./db.js";
import { config } from "./config.js";
import { ErpError } from "./erp.js";
import { HANDLERS, loadCtx, type Ctx } from "./handlers.js";
import { mirrorBoms, mirrorStockLedger } from "./mirror.js";
import { mirrorJobCards, mirrorWorkOrders } from "./mfg.js";
import { startHttp } from "./http.js";

type Job = { id: number; entity: string; entity_id: string; attempts: number };
const MAX_ATTEMPTS = 8;
const log = (...a: unknown[]) => console.log(new Date().toLocaleTimeString("vi-VN"), ...a);

async function processOutbox(ctx: Ctx): Promise<number> {
  let n = 0;
  for (;;) {
    const jobs = await call<Job[]>("bridge_claim", 20);
    if (!jobs.length) return n;
    for (const j of jobs) {
      try {
        const handler = HANDLERS[j.entity];
        if (!handler) throw new ErpError(`Bridge chưa hỗ trợ loại ${j.entity} — cập nhật bridge rồi chạy npm run retry`, 501, true);
        await handler(ctx, j.entity_id, j.id);
        if (!["stock_doc", "stocktake", "job_log", "wo_completion"].includes(j.entity)) await call("bridge_done", j.id);
        log(`✓ ${j.entity} ${j.entity_id}`);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        const business = e instanceof ErpError && e.business;
        if (business || j.attempts >= MAX_ATTEMPTS) {
          await call("bridge_failed", j.id, msg);
          log(`✗ ${j.entity} ${j.entity_id}: ${msg}`);
        } else {
          await call("bridge_retry", j.id, msg);
          log(`↻ ${j.entity} ${j.entity_id} (lần ${j.attempts}): ${msg}`);
        }
      }
      n++;
    }
  }
}

export async function runOnce(ctx: Ctx) {
  const jobs = await processOutbox(ctx);
  const sle = await mirrorStockLedger();
  const boms = await mirrorBoms();
  const wos = await mirrorWorkOrders();
  const jcs = await mirrorJobCards();
  await call("bridge_set_state", "heartbeat", new Date().toISOString());
  if (jobs || sle.inserted || sle.updated || boms || wos || jcs) log(`lượt: ${jobs} việc outbox · SLE +${sle.inserted}/~${sle.updated} (bỏ ${sle.skipped}) · BOM ${boms} · LSX ${wos} · Job Card ${jcs}`);
  return { jobs, sle, boms, wos, jcs };
}

async function main() {
  const once = process.argv.includes("--once");
  const ctx = await loadCtx();
  log(`ERPNext ${config.erp.url} · company "${ctx.company}" · kho cha "${ctx.whParent}"`);
  if (once) { await runOnce(ctx); await pool.end(); return; }

  startHttp(); // cấp vé đăng nhập ERPNext cho web ALDA (nhúng iframe)

  // LISTEN erp_outbox để phản hồi ngay khi người dùng bấm Ghi sổ; vẫn quét định kỳ để chép ngược từ ERPNext
  let wake: (() => void) | null = null;
  const listener = new pg.Client(config.db);
  await listener.connect();
  await listener.query("listen erp_outbox");
  listener.on("notification", () => wake?.());
  for (;;) {
    try { await runOnce(ctx); } catch (e) { log("lỗi vòng lặp:", (e as Error).message); }
    await new Promise<void>((r) => { wake = r; setTimeout(r, config.pollMs); });
    wake = null;
  }
}

if (process.argv[1]?.replace(/\\/g, "/").endsWith("src/worker.ts")) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
