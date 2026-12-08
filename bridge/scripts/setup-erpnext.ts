// Cấu hình ERPNext 16 (stack erpnext/compose.yml) cho ALDA rồi ghi API key vào bridge/.env.
//   npm run setup:erpnext            (lần đầu)
//   npm run setup:erpnext -- --regen-key   (sinh lại API key)
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import path from "node:path";
import { ROOT, config } from "../src/config.js";
import { setEnv } from "../src/env.js";

const container = config.erp.container;
const docker = (args: string[], env: Record<string, string> = {}) =>
  execFileSync("docker", args, { encoding: "utf8", env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "inherit"] });

// Chờ ERPNext sẵn sàng
for (let i = 0; ; i++) {
  try {
    const r = await fetch(`${config.erp.url}/api/method/ping`, { signal: AbortSignal.timeout(5000) });
    if (r.ok) break;
  } catch { /* chưa lên */ }
  if (i > 120) throw new Error(`ERPNext ${config.erp.url} chưa trả lời sau 10 phút`);
  if (i % 6 === 0) console.log("… chờ ERPNext khởi động");
  await new Promise((r) => setTimeout(r, 5000));
}

let adminPw = process.env.ERP_ADMIN_PASSWORD || "";
if (!adminPw) {
  adminPw = crypto.randomBytes(12).toString("base64url");
  setEnv("ERP_ADMIN_PASSWORD", adminPw);
  console.log("• Đặt mật khẩu Administrator ERPNext mới (lưu trong bridge/.env: ERP_ADMIN_PASSWORD)");
}

docker(["cp", path.join(ROOT, "scripts", "erp_setup.py"), `${container}:/tmp/erp_setup.py`]);
const out = docker(["exec", "-e", `ERP_SITE=${config.erp.site}`, "-e", `ERP_ADMIN_PASSWORD=${adminPw}`, "-w", "/home/frappe/frappe-bench/sites", container,
  "/home/frappe/frappe-bench/env/bin/python", "/tmp/erp_setup.py", ...process.argv.slice(2)]);
process.stdout.write(out.split("\n").filter((l) => !l.startsWith("JSON:")).join("\n"));
const json = JSON.parse(out.split("\n").find((l) => l.startsWith("JSON:"))!.slice(5));
setEnv("ERP_COMPANY", json.company);
if (json.api_key) {
  setEnv("ERP_API_KEY", json.api_key);
  setEnv("ERP_API_SECRET", json.api_secret);
  console.log("• Đã ghi ERP_API_KEY / ERP_API_SECRET vào bridge/.env");
}
console.log(`\nERPNext: ${config.erp.url}  ·  đăng nhập Administrator / (ERP_ADMIN_PASSWORD trong bridge/.env)`);
