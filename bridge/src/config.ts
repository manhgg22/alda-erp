import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const ENV_FILE = path.join(ROOT, ".env");

dotenv.config({ path: ENV_FILE, quiet: true } as dotenv.DotenvConfigOptions);

export const config = {
  db: {
    host: process.env.BRIDGE_DB_HOST || "127.0.0.1",
    port: Number(process.env.BRIDGE_DB_PORT || 54322),
    database: process.env.BRIDGE_DB_NAME || "postgres",
    user: process.env.BRIDGE_DB_USER || "alda_bridge",
    password: process.env.BRIDGE_DB_PASSWORD || "",
  },
  adminDbUrl: process.env.ADMIN_DB_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
  erp: {
    url: (process.env.ERP_URL || "http://127.0.0.1:8080").replace(/\/$/, ""),
    site: process.env.ERP_SITE || "frontend",
    key: process.env.ERP_API_KEY || "",
    secret: process.env.ERP_API_SECRET || "",
    company: process.env.ERP_COMPANY || "",
    container: process.env.ERP_BACKEND_CONTAINER || "alda-erpnext-backend-1",
  },
  pollMs: Number(process.env.BRIDGE_POLL_MS || 3000),
  // Nhúng ERPNext vào web ALDA: HTTP cấp vé đăng nhập desk, chỉ cho người dùng được phép.
  embed: {
    httpPort: Number(process.env.BRIDGE_HTTP_PORT || 8099),
    supabaseUrl: (process.env.SUPABASE_URL || "http://127.0.0.1:54321").replace(/\/$/, ""),
    supabaseAnonKey: process.env.SUPABASE_ANON_KEY || "",
    erpUser: process.env.ERP_EMBED_USER || "Administrator",
    erpPassword: process.env.ERP_EMBED_PASSWORD || process.env.ERP_ADMIN_PASSWORD || "",
    origins: (process.env.BRIDGE_HTTP_ORIGINS ||
      "http://localhost:5173,http://127.0.0.1:5173,http://localhost:4173,http://127.0.0.1:4173").split(","),
  },
};
