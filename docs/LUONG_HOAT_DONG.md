# Luồng hoạt động toàn hệ thống ALDA

Cập nhật 09/12/2026. Đọc kèm `docs/ISA95_ISA88_MAPPING.md` (ranh giới các tầng) và `docs/ERP_CONVENTIONS.md`.

## 1. Bản đồ dịch vụ

```
                         NGƯỜI DÙNG (trình duyệt)
                 ┌───────────────┴────────────────┐
                 ▼                                ▼
     Web ALDA :5173 (React)                ERPNext :8080 (desk)
     ├─ Trợ lý ALDA (chat) ──► Agents API :8098 /assist  (phiên Supabase của người dùng)
     ├─ đọc/ghi ──► Supabase :54321 (Postgres + Auth + RLS)
     └─ mục "ERPNext" ──► Bridge :8099 /erp/ticket ──► đăng nhập desk ERPNext
                                   │
     Supabase.integration_outbox ──► Bridge worker ──► ERPNext REST ──► app alda_cim (cổng chặn)
                 ▲                      │
                 └──── chép kết quả về (erp_links, stock_ledger, trạng thái) ◄┘

     ERPNext.agent_gateway ◄── 4 agent (Vật tư, Hồ sơ, Hàn, Kỹ thuật) ◄── Temporal :7233 (lịch 07:00)
                                         └─ kho tri thức pgvector (agent-db :54340)
     GoBot Zalo :18787 ──► chỉ NHẬN tin, tra cứu tiến độ đơn (không gửi gì)
```

| Dịch vụ | Cổng | Làm gì | Sổ gốc của |
|---|---|---|---|
| Web ALDA (React + Vite) | 5173 | Giao diện tiếng Việt cho từng bộ phận, menu lọc theo quyền | — |
| Supabase | 54321 (API), 54323 (Studio) | Đăng nhập, quyền (`has_perm`), dữ liệu nghiệp vụ của web, hàng đợi `integration_outbox` | Tài khoản web, quy trình duyệt PR/báo giá, chat, việc |
| Bridge | 8099 | Đẩy chứng từ từ web sang ERPNext, chép kết quả về, cấp vé mở ERPNext | — |
| ERPNext 16 + `alda_cim` | 8080 | Kho theo lô/Heat, giá vốn, BOM, lệnh SX, kế toán. Bản vẽ, MTC, hàn, ITP, thử áp, NCR, hồ sơ. Cổng chặn | **Kho, giá vốn, sản xuất, chất lượng, kế toán** |
| Agents API | 8098 | `/assist` (Trợ lý web), `/ask`, `/sweep`, tri thức | — |
| Temporal + worker | 7233 / 8233 (giao diện) | 07:00 hằng ngày: quét → giao việc A2A → xử lý hộp việc → nhắc đề xuất quá hạn | — |
| GoBot Zalo | 18787 | Nghe tin Zalo, gắn tình trạng đơn khi tin có mã DA-…; hỏi đáp tiến độ | — |

## 2. Đăng nhập và quyền

1. **Đăng nhập web:**
   - Người dùng đăng nhập bằng Supabase Auth.
   - Web gọi `my_permissions()` để lấy danh sách `module:action`.
   - Menu và các trang dùng `can()`; thiếu quyền thì hiện trang 403.
2. **Dữ liệu thật vẫn do database chặn:** mỗi bảng có RLS cùng hàm `has_perm`. Kể cả khi giao diện để lộ một nút,
   database vẫn từ chối nếu không có quyền.
3. **Mở ERPNext từ web (mục "BOM ERPNext"), mỗi người dùng tài khoản ERPNext riêng, chỉ phần BOM:**
   - Bridge kiểm tra phiên Supabase và quyền `erp`, rồi lấy email + vai trò web của chính người đó.
   - Bridge gọi `alda_cim.embed.issue_login`. ERPNext tạo hoặc cập nhật tài khoản theo email, đồng bộ role theo
     `ROLE_MAP` (ví dụ Kỹ thuật → ALDA Kỹ thuật + Manufacturing User + Stock User), rồi cấp **khoá đăng nhập dùng
     một lần, hết hạn 60 giây**.
   - Trình duyệt mở `/api/method/alda_cim.embed.login?key=…`, vào desk đúng bằng người đó, đến thẳng `/app/bom`.
   - **Chỉ nhúng BOM** (từ 09/12): login đặt cookie `alda_embed=bom`; `public/js/alda_embed.js` + `alda_embed.css`
     ẩn dock và thanh bên, mọi điều hướng ra ngoài BOM (và các báo cáo BOM) bị đưa về danh sách BOM. Đăng nhập
     ERPNext thường (cổng 8080) thì cookie bị xoá (hook `on_session_creation`), desk đầy đủ như cũ.
     Đây là lớp giao diện; quyền thật vẫn theo role ERPNext.
   - Không có mật khẩu nào đi qua trình duyệt. Vai trò Lái xe / Cơ bản / Khách hàng không mở được.
   - Đổi vai trò trên web thì lần mở ERPNext tiếp theo role tự đổi theo.
4. **Trong ERPNext:**
   - Quyền theo role ERPNext: ALDA Kỹ thuật, ALDA Trưởng KT, ALDA QC, Quality Manager, ALDA Hàn, ALDA Giám đốc…
   - Workflow có nguyên tắc 4 mắt: người lập không tự duyệt.

## 3. Luồng một đơn hàng (mã DA-YYYY-NNNN xuyên suốt 9 hạng mục)

| Bước | Ở web ALDA | Sang ERPNext (qua Bridge) | Cổng chặn / mốc |
|---|---|---|---|
| 1. Bán hàng & CRM | Yêu cầu khách → báo giá → hợp đồng → đơn bán | Customer, Sales Order | Đơn bán phải do Sales Manager/Giám đốc xác nhận. **T0–T2** đóng khi ký |
| 2. Dự án T0–T9 | Quản lý dự án, Gantt, mốc | Project mang đúng mã DA-…, 10 Task T0–T9, Project Dossier | Mốc tự đóng khi chứng từ tương ứng được chốt |
| 3. Kỹ thuật | Bản vẽ, BOM, quy trình & trạm | Engineering Drawing (Rev, cây bản vẽ), BOM, Routing | Bản vẽ: lập → kiểm (người khác) → duyệt (người khác) + khách duyệt. BOM phải theo bản vẽ đã duyệt, đúng Rev. **T3/T4/T5** |
| 4. Mua hàng | PR → báo giá → so sánh → PO | Purchase Order | PO ≥ 200 triệu cần Giám đốc. **T6** |
| 5. Kho | Nhập kho theo PO, xuất, điều chuyển, kiểm kê | Purchase Receipt, Stock Entry; Batch = Heat No. + MTC | Vật tư áp lực phải có lô/Heat. Xuất cho SX phải có MTC được QC chấp nhận. **T7** |
| 6. Xưởng & QC | Sổ cắt, hàn & kiểm tra, lệnh SX, báo công đoạn, QC | Work Order, Job Card, Weld Joint, Quality Inspection, ITP Release, NCR | Lệnh SX cần bản vẽ hiện hành + ITP. Công đoạn hàn cần nhật ký mối hàn (WPS + thợ có WPQ hợp lệ). Điểm Hold phải được giải phóng. **Thử áp ≥ 1,3 × P thiết kế, giữ ≥ 10 phút.** Nhập kho thành phẩm cần QC cuối đạt + không còn NCR. **T8** |
| 7. Tài chính | Hoá đơn, thanh toán, lịch thu, công nợ | Sales/Purchase Invoice, Payment | — |
| 8. Cổng B2B | Khách xem tiến độ, gửi yêu cầu | — | Khách chỉ thấy đơn của mình |
| 9. Dashboard & AI | Tổng quan, CEO, BI, Trợ lý ALDA | Agent quét + đề xuất | Giao hàng: hồ sơ 100% (mẫu ASME VIII-1 hoặc Nồi hơi), không còn NCR. **T9** |

## 4. Đồng bộ web ↔ ERPNext (Bridge)

1. **Web ghi chứng từ vào Supabase.** Ví dụ thủ kho bấm "Ghi sổ" phiếu nhập: trigger thêm một dòng vào
   `integration_outbox` (entity + id) với trạng thái `pending`.
2. **Bridge worker xử lý hàng đợi:**
   - Lấy dòng → gọi `bridge_payload(entity, id)` → tạo/cập nhật chứng từ ERPNext → submit.
   - Cổng chặn `alda_cim` chạy ngay lúc submit này.
3. **Kết quả:**
   - Thành công: Bridge ghi `erp_links` (id web ↔ tên ERPNext) và chép sổ kho (`stock_ledger`) cùng trạng thái về web.
   - Bị cổng chặn: dòng chuyển `failed` kèm lý do tiếng Việt. Web hiện lỗi đó để người dùng bổ sung, ví dụ "thiếu MTC".
4. **Các loại entity đang đồng bộ:**
   - Danh mục: unit, category, warehouse, material, product, partner.
   - Kỹ thuật & sản xuất: bom, routing, workstation, project, work_order, job_log, wo_completion, drawing_gen.
   - Kho & chất lượng: stock_doc, stocktake, qc_template.
   - Mua hàng & tài chính: purchase_order, fin_invoice, fin_payment.
   - Ngày 09/12 còn khoảng 27 dòng `failed`. Xem `npm run retry` / `reconcile` trong `bridge/`.

## 5. Lớp AI agent

**Các agent nền** (tài khoản ERPNext riêng, role `ALDA Agent`, không có quyền submit):

1. **07:00 hằng ngày, Temporal chạy `DailySweepWorkflow`.**
2. **Mỗi agent quét bằng quy tắc** (không dùng AI):
   - Vật tư: Heat thiếu MTC, MTC chờ QC lâu.
   - Hồ sơ: hồ sơ chưa đủ, mức độ theo hạn giao.
   - Hàn: WPQ sắp hết hạn, mối hàn chờ NDE.
   - Kỹ thuật: BOM theo bản vẽ cũ, lệnh SX thiếu ITP.
3. **Phát hiện chỉ thành đề xuất:** `propose_action` tạo **Agent Action "Chờ duyệt"**. Người có thẩm quyền duyệt; khi
   đó hành động chạy bằng quyền của người duyệt và chỉ tạo bản nháp (NCR, phiếu kiểm, đề nghị mua). Đề xuất "Nghiêm
   trọng" quá 24 giờ chưa duyệt sẽ được nhắc lại, tối đa 3 lần.
4. **A2A:**
   - Agent Hồ sơ thấy thiếu MTC thì giao **Agent Task** cho Agent Vật tư; thiếu WPS/WPQ/NDE thì giao Agent Hàn;
     thiếu bản vẽ/ITP thì giao Agent Kỹ thuật.
   - Sau lượt quét, mỗi agent xử lý hộp việc rồi báo kết quả.
   - Giao việc không chuyển quyền. Có chặn vòng lặp, chuỗi tối đa 3 cấp.
5. **Đồ thị truy xuất:**
   - `trace_graph` nối Heat ↔ MTC ↔ lệnh SX ↔ mã đơn ↔ mối hàn ↔ WPS/WPQ ↔ NDE/thử áp ↔ NCR ↔ hồ sơ.
   - `heat_impact`: một Heat bị nghi lỗi thì biết ngay nó đã vào đơn nào và đã giao cho khách chưa.
6. **Agent Builder:** quản trị mô tả bằng lời → Claude soạn Agent Profile → agent mới luôn ở trạng thái **TẮT** chờ
   người duyệt bật.
7. **AI bên ngoài (Claude) mặc định TẮT** (`ALDA_ALLOW_EXTERNAL_LLM=0`) cho tới khi ALDA đồng ý gửi dữ liệu. Khi tắt,
   mọi chức năng vẫn chạy bằng quy tắc.

**Trợ lý ALDA trên web** (nút chat góc phải):

1. Người dùng gõ yêu cầu. Web gửi kèm **danh sách trang người đó được dùng** và **token phiên Supabase** tới `/assist`.
2. Agents API xác thực phiên → lấy quyền → trả lời.
   - **Mở trang:** "mở định mức BOM", "tồn kho". Chỉ mở được trang có trong menu của người đó.
   - **Tra cứu:** vật tư, dự án, PR, đơn bán, phiếu kho, phiếu QC, NCR, lệnh SX, đối tác. Truy vấn bằng phiên người
     dùng nên RLS chặn đúng; không lấy giá, SĐT, MST.
   - **Việc của tôi; "PR mới nhất", "phiếu QC gần đây".**
   - **Thao tác ghi:** "nhắc tôi … ngày mai" → trợ lý **soạn** việc → người dùng bấm **Xác nhận** → web tự ghi bằng
     phiên của họ.
3. Khi chưa bật AI bên ngoài, trợ lý hiểu các câu lệnh mẫu. Khi đã bật, Claude hiểu câu tự do nhưng vẫn chỉ dùng đúng
   5 tool trên.

## 6. Khởi động lại toàn bộ

```bash
docker restart alda-erpnext-db-1 alda-erpnext-redis-cache-1 alda-erpnext-redis-queue-1
docker restart alda-erpnext-backend-1 alda-erpnext-frontend-1 alda-erpnext-websocket-1 \
  alda-erpnext-queue-short-1 alda-erpnext-queue-long-1 alda-erpnext-scheduler-1
docker restart alda-agents-agent-db-1 alda-agents-temporal-1 alda-agents-temporal-ui-1
# Supabase: docker restart các container supabase_*_backend (hoặc `supabase stop && supabase start` trong backend/)
cd frontend && npx vite --port 5173 --strictPort
cd bridge && npm start
cd agents && .venv/Scripts/python -m uvicorn alda_agents.api:app --host 127.0.0.1 --port 8098
cd agents && .venv/Scripts/python -m alda_agents.worker
```

Sau khi sửa Python trong `alda_cim`: `docker restart alda-erpnext-backend-1`. Lệnh `bench execute` tự nạp code mới,
còn REST thì không.

## 7. Việc còn mở về luồng

1. ~~Mở ERPNext bằng tài khoản riêng từng người~~: đã làm ngày 09/12.
   - Trang nhúng giờ chỉ còn BOM (lối tắt: danh sách, tạo mới, tra cứu, tồn kho theo BOM).
2. **Hai mục "Định mức BOM"** (Danh mục / Kỹ thuật) dùng hai quyền khác nhau. Nên gộp hoặc đổi tên.
3. **Hai giao diện song song** (web ALDA và ERPNext desk). Theo quyết định ngày 08/12, ERPNext là hệ chính, nên cần
   chốt lộ trình thu gọn.
4. **Xử lý các dòng outbox `failed`.**
