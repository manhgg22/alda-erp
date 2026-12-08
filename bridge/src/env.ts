import fs from "node:fs";
import path from "node:path";
import { ENV_FILE, ROOT } from "./config.js";

/** Ghi/sửa một dòng KEY=value trong bridge/.env (tạo từ .env.example nếu chưa có). */
export function setEnv(key: string, value: string) {
  if (!fs.existsSync(ENV_FILE)) fs.copyFileSync(path.join(ROOT, ".env.example"), ENV_FILE);
  let env = fs.readFileSync(ENV_FILE, "utf8");
  const re = new RegExp(`^${key}=.*$`, "m");
  env = re.test(env) ? env.replace(re, `${key}=${value}`) : `${env.trimEnd()}\n${key}=${value}\n`;
  fs.writeFileSync(ENV_FILE, env);
  process.env[key] = value;
}
