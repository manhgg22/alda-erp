# GoBot — tra cứu tiến độ đơn hàng ALDA + nhận tin Zalo (CHỈ ĐỌC)

> **QUY TẮC: bot KHÔNG gửi tin nhắn, KHÔNG tạo nhóm, KHÔNG thao tác gì trên tài khoản Zalo — chỉ NHẬN tin.**
> Được đảm bảo bằng code: đối tượng API zca-js bị bọc bởi `src/readonly.ts`, chỉ cho phép vài hàm đọc
> (`listener`, `getOwnId`, `fetchAccountInfo`, `getGroupInfo`, `getContext`); mọi hàm khác ném lỗi.
> Kiểm tra: `npm run test:readonly`.

> ⚠ **zca-js là API KHÔNG chính thức** (mô phỏng Zalo Web của tài khoản cá nhân); tài khoản có thể bị khoá.

## Bot làm gì

- **Zalo (`npm start`)**: đăng nhập tài khoản Zalo bằng QR (phiên lưu lại), lắng nghe mọi tin nhắn riêng và nhóm,
  lưu vào `data/inbox.jsonl` (chỉ trên máy này) và hiện 50 tin gần nhất ở trang **http://127.0.0.1:18787**.
  Tin có mã đơn `DA-YYYY-NNNN` được gắn kèm tình trạng đơn lấy từ ERP — **chỉ hiện trên trang localhost, không gửi đi**.
- **Hỏi đáp (`npm run ask`)**: "đơn X đến đâu", "hôm nay đơn nào trễ", "tóm tắt tuần", "danh sách đơn đang chạy"
  — trả lời từ ERP, không dùng LLM, không gửi dữ liệu ra ngoài.

## Kiến trúc

```
Zalo ──zca-js (bọc CHỈ ĐỌC)──► src/zalo.ts ──► data/inbox.jsonl + trang localhost
                                     └─ mã đơn trong tin ─┐
CLI  npm run ask ──► src/ask.ts ──► router.ts ──► tools.ts ┴─► Postgres role `gobot`
                                                           └─► gobot_order_status / gobot_late_orders /
                                                               gobot_weekly_summary / gobot_active_orders
```

- **Mốc T0–T9** = mẫu tiến độ "Mốc đơn hàng T0–T9" (`progress_templates`), mỗi đơn lưu mốc trong `project_steps`
  (hiện luôn trên Gantt sẵn có). Migration: `backend/supabase/migrations/20261208000100_gobot.sql`.
- **Role `gobot`** chỉ EXECUTE 4 hàm `gobot_*`, không đọc trực tiếp được bảng nào; hàm không trả SĐT/MST/người liên hệ.
- `tools.ts` trả JSON → sau này bọc thành MCP server cho Hermes / OpenClaw.

## Cài đặt (máy đã chạy Supabase local)

```bash
cd backend && npx -y supabase@latest migration up     # KHÔNG dùng db reset
cd ../gobot
npm install
npm run setup:db       # tạo .env, sinh mật khẩu, tạo role gobot + cấp quyền, tự kiểm tra
npm run seed:demo      # 5 đơn mẫu DA-2026-0001..0005 (chỉ chạy với DB local)
npm run test:readonly  # kiểm tra khoá chỉ đọc

npm run ask -- "DA-2026-0001 đến đâu rồi?"
npm run ask -- "Hôm nay đơn nào trễ?"
npm run ask -- "tóm tắt tuần"
```

## Chạy nhận tin Zalo

```bash
cd gobot
npm start
```

- Lần đầu: mở http://127.0.0.1:18787 → quét QR bằng Zalo → bấm Đăng nhập trên điện thoại.
  Phiên lưu ở `.session/credentials.json` → lần sau `npm start` vào thẳng, không quét lại.
- Dừng: Ctrl+C. Đăng nhập tài khoản khác: dừng bot, xoá `.session/credentials.json`, `npm start`.
- **Mỗi tài khoản chỉ 1 phiên Zalo Web**: mở Zalo Web/PC bằng cùng tài khoản sẽ đá bot ra (log `3000/3003`),
  bot tự thử lại sau 2 phút. Không chạy 2 bot cùng lúc.
- Log: `logs/gobot.log` (chỉ ghi người gửi, không ghi nội dung). Nội dung tin: `data/inbox.jsonl`.
- `.env`, `.session/`, `logs/`, `data/` nằm trong `.gitignore` — **không commit** (chứa phiên đăng nhập và tin nhắn thật).

## File

| File | Vai trò |
|---|---|
| `src/zalo.ts` | Đăng nhập QR/phiên, nhận tin (chỉ đọc), lưu hộp thư, trang localhost |
| `src/readonly.ts` | Khoá chỉ đọc cho API zca-js |
| `src/router.ts` | Nhận diện câu hỏi (mã đơn / trễ / tuần / danh sách) |
| `src/tools.ts` | Gọi hàm `gobot_*` + định dạng câu trả lời |
| `src/ask.ts` | Hỏi từ dòng lệnh |
| `scripts/setup-db.ts` | Tạo role `gobot` + cấp quyền tối thiểu |
| `scripts/seed-demo.ts` | Nạp dữ liệu mẫu (`backend/supabase/demo/gobot_seed.sql`) |
| `scripts/test-readonly.ts` | Kiểm thử khoá chỉ đọc |
