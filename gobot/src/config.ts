import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const ENV_FILE = path.join(ROOT, ".env");
export const SESSION_DIR = path.join(ROOT, ".session");
export const LOG_DIR = path.join(ROOT, "logs");

dotenv.config({ path: ENV_FILE, quiet: true } as dotenv.DotenvConfigOptions);

const list = (v: string | undefined) =>
  (v ?? "").split(",").map((s) => s.trim()).filter(Boolean);

export const config = {
  db: {
    host: process.env.GOBOT_DB_HOST || "127.0.0.1",
    port: Number(process.env.GOBOT_DB_PORT || 54322),
    database: process.env.GOBOT_DB_NAME || "postgres",
    user: process.env.GOBOT_DB_USER || "gobot",
    password: process.env.GOBOT_DB_PASSWORD || "",
  },
  adminDbUrl: process.env.ADMIN_DB_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
  allowedUids: list(process.env.GOBOT_ALLOWED_UIDS),
  allowedGroups: list(process.env.GOBOT_ALLOWED_GROUPS),
  groupPrefix: (process.env.GOBOT_GROUP_PREFIX || "gobot").trim().toLowerCase(),
  webPort: Number(process.env.GOBOT_WEB_PORT || 18787),
};

export function ensureDir(dir: string) {
  fs.mkdirSync(dir, { recursive: true });
}
