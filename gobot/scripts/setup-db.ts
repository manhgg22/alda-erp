// Tạo / cập nhật role đăng nhập `gobot` trên Postgres LOCAL và cấp quyền tối thiểu.
// Mật khẩu lấy từ gobot/.env (tự sinh nếu trống). Không đưa vào migration vì chứa mật khẩu.
//   npm run setup:db
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import pg from "pg";
import { ENV_FILE, ROOT, config } from "../src/config.js";

const FUNCS = [
  "gobot_order_status(text)",
  "gobot_late_orders(date)",
  "gobot_weekly_summary(date)",
  "gobot_active_orders()",
];

function ensureEnvPassword(): string {
  if (!fs.existsSync(ENV_FILE)) fs.copyFileSync(path.join(ROOT, ".env.example"), ENV_FILE);
  let env = fs.readFileSync(ENV_FILE, "utf8");
  const m = env.match(/^GOBOT_DB_PASSWORD=(.*)$/m);
  if (m && m[1].trim()) return m[1].trim();
  const pw = crypto.randomBytes(18).toString("base64url");
  env = m ? env.replace(/^GOBOT_DB_PASSWORD=.*$/m, `GOBOT_DB_PASSWORD=${pw}`) : `${env}\nGOBOT_DB_PASSWORD=${pw}\n`;
  fs.writeFileSync(ENV_FILE, env);
  console.log("• Đã sinh mật khẩu DB cho role gobot và ghi vào gobot/.env");
  return pw;
}

const pw = ensureEnvPassword();
const admin = new pg.Client({ connectionString: config.adminDbUrl });
await admin.connect();
try {
  const exists = (await admin.query("select 1 from pg_roles where rolname = 'gobot'")).rowCount;
  const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;
  await admin.query(
    `${exists ? "alter" : "create"} role gobot with login password ${lit(pw)} ` +
      "nosuperuser nocreatedb nocreaterole noinherit noreplication nobypassrls connection limit 5",
  );
  await admin.query("grant connect on database postgres to gobot");
  await admin.query("grant usage on schema public to gobot");
  for (const f of FUNCS) await admin.query(`grant execute on function public.${f} to gobot`);
  await admin.query("alter role gobot set search_path = public");
  await admin.query("alter role gobot set statement_timeout = '10s'");
  console.log(`• Role gobot ${exists ? "đã cập nhật" : "đã tạo"}; chỉ được EXECUTE: ${FUNCS.join(", ")}`);
} finally {
  await admin.end();
}

// Kiểm tra lại bằng chính role gobot
const bot = new pg.Client({ ...config.db, password: pw });
await bot.connect();
try {
  const r = await bot.query("select session_user, (select count(*) from jsonb_array_elements(gobot_active_orders())) as active");
  console.log(`• Đăng nhập thử bằng ${r.rows[0].session_user}: OK, thấy ${r.rows[0].active} đơn đang chạy.`);
  try {
    await bot.query("select count(*) from projects");
    console.log("⚠ CẢNH BÁO: role gobot đọc trực tiếp được bảng projects — kiểm tra lại quyền!");
    process.exitCode = 1;
  } catch {
    console.log("• Đúng thiết kế: role gobot KHÔNG đọc trực tiếp được bảng (projects bị từ chối).");
  }
} finally {
  await bot.end();
}
