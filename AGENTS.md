# ALDA ERP: hướng dẫn cho agent (Claude Code, Codex/ChatGPT)

Mọi agent làm việc trong repo này phải đọc file này và làm theo hai bộ skill đã cài trên máy:
**Superpowers** (obra/superpowers) và **OpenSpec** (Fission-AI/OpenSpec). Trả lời người dùng bằng tiếng Việt.

## 1. Superpowers: kỷ luật làm việc (bắt buộc)

- Đầu mỗi phiên, nạp skill `using-superpowers`. Trước mỗi việc, kiểm tra có skill nào khớp không. Nếu có thì dùng
  skill đó, không làm theo thói quen.
- Việc mới hoặc ý tưởng còn mơ hồ: dùng `brainstorming` để làm rõ yêu cầu trước khi viết code.
- Việc nhiều bước: dùng `writing-plans` để lập kế hoạch, rồi `executing-plans` hoặc `subagent-driven-development`.
- Viết code: dùng `test-driven-development`. Viết test hỏng trước, rồi code cho test qua, rồi dọn code.
- Gặp lỗi: dùng `systematic-debugging`. Tìm nguyên nhân gốc, không vá theo triệu chứng.
- Trước khi báo "xong": dùng `verification-before-completion`. Chạy lệnh kiểm chứng thật và dẫn kết quả.
- Review: `requesting-code-review` / `receiving-code-review`. Kết thúc nhánh: `finishing-a-development-branch`.

## 2. OpenSpec: mọi thay đổi tính năng đi qua spec

Thư mục `openspec/` gồm `specs/` (spec hiện hành) và `changes/` (các đề xuất đang làm).

| Bước | Claude Code | Codex |
|---|---|---|
| Khám phá, chưa rõ cần làm gì | `/openspec-explore` | `$openspec-explore` |
| Đề xuất thay đổi (proposal + design + specs + tasks) | `/openspec-propose <mô tả>` | `$openspec-propose <mô tả>` |
| Từng bước: tạo / tiếp / tua nhanh | `/openspec-new-change`, `/openspec-continue-change`, `/openspec-ff-change` | `$openspec-…` tương ứng |
| Làm theo tasks | `/openspec-apply-change` | `$openspec-apply-change` |
| Kiểm tra code khớp spec | `/openspec-verify-change` | `$openspec-verify-change` |
| Gộp spec và lưu trữ | `/openspec-sync-specs`, `/openspec-archive-change` | `$openspec-…` tương ứng |

Quy tắc:
- Tính năng mới, đổi luồng nghiệp vụ, đổi phân quyền hoặc schema: **phải có change OpenSpec trước khi code**.
- Sửa lỗi nhỏ, sửa chữ, chỉnh cấu hình: không cần change, nhưng vẫn theo TDD và kiểm chứng.
- Spec viết bằng tiếng Việt. Giữ tiêu đề cấu trúc và từ khoá SHALL/MUST bằng tiếng Anh (xem `openspec/config.yaml`).

## 3. Bối cảnh dự án

- **ERPNext 16 là hệ chính**, với app `erpnext/apps/alda_cim` (bind-mount vào container). Web ALDA (`frontend/`,
  React + Vite, Supabase) là lớp nghiệp vụ và phân quyền. `bridge/` đồng bộ web ↔ ERPNext. `agents/` là lớp
  agent (FastAPI, Temporal, MCP).
- Luồng tổng thể: `docs/LUONG_HOAT_DONG.md`. Ánh xạ ISA-95/88: `docs/ISA95_ISA88_MAPPING.md`.
- Mã đơn `DA-YYYY-NNNN` xuyên suốt 9 khâu của luồng đơn hàng.

Lệnh kiểm chứng:
- ERPNext e2e: `docker exec -i alda-erpnext-backend-1 bench --site frontend execute alda_cim.tests.e2e_scenario.run`
- Agents: `cd agents && .venv/Scripts/python -X utf8 -m pytest -q`
- Frontend: `cd frontend && npx tsc --noEmit -p .`
- Đổi doctype: sửa `tools/doctype_spec.py` → `python -X utf8 tools/gen_doctypes.py` → `bench --site frontend migrate`.
  Đổi Python của alda_cim thì `docker restart alda-erpnext-backend-1`.

Ranh giới an toàn:
- Agent chỉ đọc và `propose_action`. Con người duyệt (bốn mắt). A2A không chuyển quyền.
- Không commit, push hay xoá dữ liệu khi chưa được người dùng đồng ý. Không đưa bí mật (`.env`, mật khẩu) vào code hoặc log.
