// Bản vẽ: sinh DXF chi tiết (mặt bích có cổ, trục bậc) từ thông số bằng OmniCAD (Python, MIT).
// OmniCAD cài ở E:\tools\omnicad-venv (pip install -e E:\tools\omnicad). Đổi đường dẫn bằng biến OMNICAD_BIN.
import { execFile } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { call } from "./db.js";
import { ErpError, type Doc } from "./erp.js";
import type { Ctx } from "./handlers.js";

const run = promisify(execFile);
const BIN = process.env.OMNICAD_BIN || "E:\\tools\\omnicad-venv\\Scripts\\omnicad.exe";
const WORK = process.env.OMNICAD_WORK || "E:\\tmp\\omnicad";

async function omnicad(args: string[]) {
  try {
    return await run(BIN, args, { timeout: 120_000, windowsHide: true, maxBuffer: 20 * 1024 * 1024, env: { ...process.env, PYTHONIOENCODING: "utf-8" } });
  } catch (e) {
    const err = e as { code?: string; stderr?: string; message: string };
    if (err.code === "ENOENT") throw new ErpError(`Chưa cài OmniCAD (${BIN})`, 503, false);
    const msg = (err.stderr || err.message).trim().split("\n").slice(-3).join(" ").slice(0, 500);
    throw new ErpError(`OmniCAD báo lỗi: ${msg}`, 417, true);
  }
}

/** Sinh DXF + kiểm tra hình học; trả về nội dung DXF và tóm tắt kiểm tra */
export async function generateDxf(params: Doc, tag: string): Promise<{ dxf: string; audit: Doc }> {
  const dir = join(WORK, tag);
  await mkdir(dir, { recursive: true });
  try {
    const recipe = join(dir, "recipe.json"), job = join(dir, "job.json"), out = join(dir, "drawing.dxf"), rep = join(dir, "audit.json");
    // OmniCAD không tự chọn tỷ lệ bản vẽ: thử các tỷ lệ kỹ thuật chuẩn và lấy tỷ lệ đầu tiên
    // dựng được bản vẽ vừa khổ giấy (build chỉ lưu DXF khi hình nằm gọn trong viewport).
    // Nếu web đã chỉ định "scale" thì chỉ dùng đúng tỷ lệ đó.
    const givenScale = Number(params.scale);
    const scales = Number.isFinite(givenScale) && givenScale > 0 ? [givenScale] : [1, 2, 5, 10, 20, 50, 100];
    let usedScale = 0;
    for (const scale of scales) {
      // OmniCAD từ chối ghi đè job/out đã tồn tại → xoá trước mỗi lần thử tỷ lệ
      await rm(out, { force: true }).catch(() => undefined);
      await rm(job, { force: true }).catch(() => undefined);
      await writeFile(recipe, JSON.stringify({ ...params, scale, required_formats: ["dxf"] }, null, 2), "utf8");
      await omnicad(["mechanical", recipe, job]);
      // build trả mã 0 kèm "saved": false khi hình tràn khổ; coi như thất bại nếu không có file DXF.
      await run(BIN, ["build", job, out], { timeout: 120_000, windowsHide: true, maxBuffer: 20 * 1024 * 1024, env: { ...process.env, PYTHONIOENCODING: "utf-8" } }).catch(() => undefined);
      if (await readFile(out, "utf8").then(() => true).catch(() => false)) { usedScale = scale; break; }
    }
    if (!usedScale) throw new ErpError("OmniCAD không dựng được bản vẽ vừa khổ giấy (đã thử tỷ lệ 1:1 đến 1:100)", 417, true);
    let audit: Doc = { scale_denominator: usedScale };
    try {
      await rm(rep, { force: true }).catch(() => undefined);
      // audit thoát mã ≠0 khi bản vẽ "chưa sẵn sàng phát hành" (cần người duyệt) — vẫn ghi báo cáo QA.
      // Đọc báo cáo bất kể mã thoát; chỉ coi là lỗi nếu không có file báo cáo.
      await run(BIN, ["audit", job, out, "--report", rep], { timeout: 120_000, windowsHide: true, maxBuffer: 20 * 1024 * 1024, env: { ...process.env, PYTHONIOENCODING: "utf-8" } }).catch(() => undefined);
      const a = JSON.parse(await readFile(rep, "utf8"));
      const qa = a.qa ?? {};
      audit = {
        ok: !Object.keys(qa.entity_errors ?? {}).length && !(qa.layers_bad ?? []).length && !(qa.sheet_errors ?? []).length && !qa.audit_errors,
        scale_denominator: usedScale,
        units_mm: qa.units_mm, entity_types: qa.entity_types, overlaps: (qa.possible_text_overlaps ?? []).length,
        duplicates: (qa.duplicates ?? []).length, sha256: a.trace?.artifacts_sha256?.dxf,
      };
    } catch (e) {
      audit = { ok: false, scale_denominator: usedScale, error: e instanceof Error ? e.message : String(e) };
    }
    return { dxf: await readFile(out, "utf8"), audit };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export function drawingHandlers() {
  return {
    async drawing_gen(_ctx: Ctx, id: string, outbox?: number) {
      const r = await call<Doc | null>("bridge_drawing_payload", id);
      if (!r || r.status !== "generating") { if (outbox) await call("bridge_done", outbox); return; }
      const { dxf, audit } = await generateDxf(r.params as Doc, id);
      await call("bridge_drawing_generated", outbox ?? null, id, dxf, audit);
    },
  };
}
