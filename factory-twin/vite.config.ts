import { defineConfig, type Plugin } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

// Bản quét 3D (Polycam) KHÔNG nằm trong repo. Muốn nhúng thì build với SCANS_DIR trỏ tới thư mục
// chứa scans.json + scanN.glb (tạo bằng tools/ ngoài repo). Không đặt SCANS_DIR → bản build không có quét.
function scansPlugin(): Plugin {
  const id = "virtual:scans";
  return {
    name: "alda-scans",
    resolveId: (s) => (s === id ? "\0" + id : null),
    load(s) {
      if (s !== "\0" + id) return null;
      const dir = process.env.SCANS_DIR;
      if (!dir || !existsSync(join(dir, "scans.json"))) return "export default [];";
      const meta = JSON.parse(readFileSync(join(dir, "scans.json"), "utf8")) as { scans: { name: string; file: string; placed: boolean; matrix_rowmajor: number[]; residual_m: unknown }[] };
      const list = meta.scans.map((s) => ({ ...s, b64: readFileSync(join(dir, s.file)).toString("base64") }));
      return `export default ${JSON.stringify(list)};`;
    },
  };
}

// Đóng gói thành 1 file dist/index.html tự chứa (mở thẳng bằng trình duyệt, không cần server, không gọi CDN).
export default defineConfig({
  plugins: [scansPlugin(), viteSingleFile()],
  build: { outDir: "dist", emptyOutDir: true, chunkSizeWarningLimit: 40000 },
});
