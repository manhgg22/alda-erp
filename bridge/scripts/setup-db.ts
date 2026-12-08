// Tạo / cập nhật role đăng nhập `alda_bridge` trên Postgres LOCAL, chỉ cấp EXECUTE các hàm bridge_*.
// Mật khẩu ở bridge/.env (tự sinh nếu trống). Không đưa vào migration vì chứa mật khẩu.
//   npm run setup:db
import crypto from "node:crypto";
import pg from "pg";
import { config } from "../src/config.js";
import { setEnv } from "../src/env.js";

const FUNCS = [
  "bridge_drawing_payload(uuid)", "bridge_drawing_generated(bigint,uuid,text,jsonb)", "bridge_on_failed_drawing_gen(uuid,text)",
  "bridge_claim(int)", "bridge_payload(text,uuid)", "bridge_link(text,uuid,text,text)", "bridge_links(text)",
  "bridge_done(bigint)", "bridge_retry(bigint,text)", "bridge_failed(bigint,text)",
  "bridge_stock_posted(bigint,text,uuid,text,text,jsonb)", "bridge_apply_sle(jsonb)", "bridge_apply_bom(jsonb)",
  "bridge_get_state(text)", "bridge_set_state(text,text)", "bridge_balances()", "bridge_enqueue_all()",
  "bridge_po_synced(uuid,text,jsonb)", "bridge_requeue_failed(text)",
  "bridge_mfg_payload(text,uuid)", "bridge_bom_synced(uuid,text)", "bridge_apply_wo(jsonb)", "bridge_apply_job_cards(jsonb)",
  "bridge_mfg_posted(text,uuid,text,bigint)", "bridge_stock_doc_wo(uuid)",
  "bridge_qc_payload(text,uuid)", "bridge_qc_synced(text,uuid,text,text)",
  // tài chính
  "bridge_finance_payload(text,uuid)", "bridge_fin_synced(text,uuid,text,text)", "bridge_on_failed_fin_invoice(uuid,text)",
  "bridge_on_failed_fin_payment(uuid,text)", "bridge_fin_apply_invoices(jsonb)", "bridge_fin_apply_payments(jsonb)",
  "bridge_fin_apply_billables(jsonb)", "bridge_fin_open()", "bridge_fin_check_due()",
];

function ensurePassword(): string {
  if (config.db.password) return config.db.password;
  const pw = crypto.randomBytes(18).toString("base64url");
  setEnv("BRIDGE_DB_PASSWORD", pw);
  console.log("• Đã sinh mật khẩu DB cho role alda_bridge và ghi vào bridge/.env");
  return pw;
}

const pw = ensurePassword();
const admin = new pg.Client({ connectionString: config.adminDbUrl });
await admin.connect();
try {
  const exists = (await admin.query("select 1 from pg_roles where rolname = 'alda_bridge'")).rowCount;
  const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;
  // Supabase: user postgres không phải superuser → ALTER chỉ đổi mật khẩu/giới hạn, không đụng thuộc tính SUPERUSER
  await admin.query(exists
    ? `alter role alda_bridge with login password ${lit(pw)} connection limit 6`
    : `create role alda_bridge with login password ${lit(pw)} nosuperuser nocreatedb nocreaterole noinherit noreplication nobypassrls connection limit 6`);
  await admin.query("grant connect on database postgres to alda_bridge");
  await admin.query("grant usage on schema public to alda_bridge");
  for (const f of FUNCS) await admin.query(`grant execute on function public.${f} to alda_bridge`);
  await admin.query("alter role alda_bridge set search_path = public");
  await admin.query("alter role alda_bridge set statement_timeout = '60s'");
  console.log(`• Role alda_bridge ${exists ? "đã cập nhật" : "đã tạo"}; chỉ được EXECUTE ${FUNCS.length} hàm bridge_*`);
} finally {
  await admin.end();
}

const bot = new pg.Client({ ...config.db, password: pw });
await bot.connect();
try {
  const r = await bot.query("select session_user, bridge_get_state('heartbeat') hb");
  console.log(`• Đăng nhập thử bằng ${r.rows[0].session_user}: OK`);
  try {
    await bot.query("select count(*) from stock_ledger");
    console.log("⚠ CẢNH BÁO: alda_bridge đọc trực tiếp được bảng stock_ledger — kiểm tra lại quyền!");
    process.exitCode = 1;
  } catch {
    console.log("• Đúng thiết kế: alda_bridge KHÔNG đọc/ghi trực tiếp được bảng nào.");
  }
} finally {
  await bot.end();
}
