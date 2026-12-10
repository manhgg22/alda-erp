# alda_cim: ERPNext là hệ chính của ALDA

App Frappe bổ sung nghiệp vụ chế tạo thiết bị áp lực theo ASME cho ERPNext v16. Mọi chức năng đều nằm trong
ERPNext: đơn hàng, vật tư, BOM, sản xuất, QC, hàn, hồ sơ và agent. React app (localhost:5173) chỉ còn là giao diện phụ
qua bridge.

## Cài đặt (đã cài sẵn trong `erpnext/compose.yml`)

```bash
cd erpnext
docker compose -p alda-erpnext build backend          # image alda/erpnext-cim:16 = erpnext v16.62 + alda_cim
docker compose -p alda-erpnext up -d
docker compose -p alda-erpnext exec backend bench --site frontend install-app alda_cim   # lần đầu
docker compose -p alda-erpnext exec backend bench --site frontend migrate                # sau mỗi lần sửa
```

Mã nguồn được bind-mount vào container, nên sửa Python xong chỉ cần `bench restart` (hoặc migrate nếu có đổi DocType).
`after_migrate` dựng lại idempotent: role, custom field, quyền, workflow, mẫu hồ sơ, agent, workspace "ALDA CIM".

DocType được sinh từ `tools/doctype_spec.py`: sửa spec → `python tools/gen_doctypes.py` → `bench migrate`.

## Mã đơn xuyên suốt

Project trong ERPNext mang đúng mã đơn `DA-YYYY-NNNN`. Patch `v1.rename_projects_to_order_code` đã đổi PROJ-0001..5 →
DA-2026-0001..5, và `backend/supabase/migrations/20261210000100_erp_project_order_code.sql` cập nhật `erp_links`
tương ứng. Mỗi Project tự có 10 Task mốc T0–T9 và một Project Dossier. Các mốc được đóng tự động khi chứng từ tương
ứng được submit:

| Mốc | Sự kiện |
|---|---|
| T0–T2 | Sales Order submit (tự tạo Project nếu chưa có) |
| T3/T4 | Bản vẽ gửi khách / được duyệt |
| T5 | BOM submit |
| T6 | Purchase Order submit |
| T7 | Purchase Receipt submit |
| T8 | Stock Entry Manufacture |
| T9 | Delivery Note (dự án chuyển "Đã bàn giao") |

## Cổng kiểm soát (chặn cứng khi submit)

Từng cổng bật/tắt được trong **ALDA CIM Settings**. User tích hợp (`alda-bridge@alda.local`) được miễn duyệt
SO/PO, nhưng không được miễn các cổng chất lượng.

| Chứng từ | Điều kiện |
|---|---|
| Item | Nhóm "Thép tấm / Thép hình / Vật tư hàn" bắt buộc quản lý theo lô và cần MTC; nhóm "Thành phẩm ALDA" cần bản vẽ |
| Purchase Receipt | Vật tư cần MTC phải có Batch = số Heat |
| Stock Entry (xuất cho SX) | Mỗi lô phải có MTC (EN 10204 3.1) được **chấp nhận** |
| BOM | Thành phẩm phải gắn bản vẽ đã duyệt, đúng revision hiện hành |
| Work Order | Phải có Project, bản vẽ hiện hành và ITP đã duyệt |
| Job Card | Công đoạn hàn cần nhật ký mối hàn; điểm Hold của ITP phải được giải phóng |
| Stock Entry Manufacture | Có QI cuối theo các dòng Final của ITP, mọi Hold đã giải phóng, không còn NCR mở |
| Delivery Note | Không còn NCR mở, hồ sơ chất lượng (MDR) đủ 100% |
| Sales/Purchase Order | Theo role; PO từ 200.000.000đ cần ALDA Giám đốc |

## Hàn (ASME IX)

- **PQR**: tính dải chiều dày theo QW-451.1; bắt buộc có thử kéo và thử uốn; mọi phép thử phải đạt.
- **WPS**: dải chiều dày nằm trong PQR hỗ trợ, cùng P-No và PWHT; revision mới thay thế revision cũ.
- **WPQ**: hiệu lực theo QW-322 (6 tháng tính liên tục); job chạy hằng ngày `expire_all`.
- **Weld Joint**: thợ phải có WPQ hợp lệ cho đúng quá trình, tư thế và chiều dày tại ngày hàn. WPS phải còn hiệu lực
  và bản vẽ phải là revision hiện hành. Khi submit, mối hàn cần VT Đạt và phiếu NDE được chấp nhận. Mỗi mối hàn
  submit sẽ gia hạn tính liên tục của WPQ.

## Chất lượng

- **MTC**: QC submit; áp dụng bốn mắt (người nhập khác người duyệt). Kết quả chấp nhận phải đạt toàn bộ chỉ tiêu và
  mỗi lô chỉ có một MTC được chấp nhận. Kết quả "Rejected" tự sinh NCR.
- **ITP**: các điểm H/W/R; bắt buộc có dòng Final; Trưởng QC (QM) duyệt. ITP Release giải phóng điểm Hold bằng QI
  đạt, có chứng kiến của khách hoặc TPI khi ITP yêu cầu.
- **Quality Inspection**: QI bị loại sinh NCR. NCR muốn đóng phải có hướng xử lý, nguyên nhân, hành động khắc phục và
  QM. Nhận nhượng bộ phải do người khác người lập duyệt.
- **Project Dossier**: tự gom chứng từ theo mẫu "Bình áp lực ASME VIII-1" (13 mục), tính % đầy đủ và danh sách thiếu.

Workflow (tiếng Việt): Bản vẽ, MTC, WPS, PQR, WPQ, ITP.

## Agent Gateway (`alda_cim.agent_gateway`)

Mỗi agent là một user riêng, mang role `ALDA Agent` (không có quyền submit), kèm một **Agent Profile** liệt kê các
tool được phép. Agent chỉ đọc. Thao tác ghi duy nhất là `propose_action`, tạo **Agent Action** ở trạng thái "Chờ
duyệt". Người có thẩm quyền gọi `review_action` để duyệt; khi đó hành động chạy dưới quyền của **người duyệt**, chỉ
tạo chứng từ nháp (NCR, QI, đề nghị mua) hoặc cập nhật hồ sơ. Kho tri thức là **Knowledge Document**; tài liệu ở mức
"Hạn chế" không bao giờ được trả cho agent.

Cấp khoá API cho agent (mỗi lần chạy sẽ sinh secret mới):

```bash
docker compose -p alda-erpnext exec -T backend bench --site frontend execute alda_cim.setup.issue_agent_keys > ../agents/.env.agents
```

### Đồ thị tri thức (digital thread)

Module `alda_cim.knowledge_graph` dựng đồ thị **trực tiếp từ liên kết ERPNext**, không cần kho graph riêng nên luôn
khớp dữ liệu hiện hành:

- **Nút:** Batch/Heat, MTC, Purchase Receipt, Stock Entry, Work Order, Job Card, Project, Weld Joint, WPS/PQR,
  WPQ, Employee, Quality Inspection (NDE, thử áp), NCR, Engineering Drawing (cây `parent_drawing`), Delivery Note,
  Project Dossier, Spec Cross Check.
- **Tool `trace_graph(doctype, name, depth, fmt)`:** mở rộng 1–4 bước quanh một chứng từ; `fmt="mermaid"` để vẽ.
- **Tool `heat_impact(heat_no)`:** truy hồi khi nghi một Heat lỗi. Trả về lô, MTC, lệnh SX, mã đơn, mối hàn và
  phiếu đã giao cho khách. Chỉ đi xuôi dòng vật liệu, không lan sang lô khác.

### A2A: agent giao việc cho agent

**Agent Task** là phiếu giao việc giữa các agent:

- **Agent Profile.`can_delegate_to`:** liệt kê agent nào được giao việc cho agent nào. Mặc định Agent Hồ sơ giao
  được cho Vật tư / Hàn / Kỹ thuật.
- **Tool:** `agent_cards` (danh bạ kiểu A2A Agent Card), `delegate_task`, `my_tasks`, `start_task`,
  `complete_task`, `task_status`.
- **Luật chặn:**
  - Giao việc **không chuyển quyền**: agent nhận chỉ dùng tool của chính nó, mọi thay đổi vẫn qua `propose_action`.
  - Không tự giao việc cho mình, không giao cho agent đang tắt hoặc ngoài danh sách.
  - Chặn vòng lặp (agent đã có trong chuỗi) và chuỗi sâu quá 3 cấp. Tối đa 20 việc mở cho mỗi cặp agent.
  - Chống trùng theo `dedupe_key`. Chỉ agent nhận mới báo kết quả được.

Ánh xạ tầng ISA-95/88 của toàn hệ thống: `docs/ISA95_ISA88_MAPPING.md`.

## Kiểm thử đầu-cuối

```bash
docker compose -p alda-erpnext exec -T backend bench --site frontend execute alda_cim.tests.e2e_scenario.run
```

Kịch bản chạy đi chạy lại đủ 9 khâu với từng persona `e2e-*@alda.local`: thử cả trường hợp bị chặn lẫn được qua.
Mặc định rollback, thêm `--kwargs "{'keep': 1}"` để giữ dữ liệu. Kết quả hiện tại: **124/124 PASS** (có thử áp, đối chiếu thông số, Agent Builder, đồ thị tri thức, A2A).
Dữ liệu tri thức mẫu: `bench --site frontend execute alda_cim.tests.seed_knowledge.run`.

## Lưu ý

- Các demo cũ của bridge (`npm run demo`, `demo:mfg`) sẽ bị các cổng mới chặn: xuất thép không có MTC, BOM thành
  phẩm không có bản vẽ. Đây là hành vi đúng; muốn chạy demo thì phải thêm MTC và bản vẽ, hoặc tạm tắt cổng trong
  Settings.
- Lịch sử migration của Supabase local đang lệch (chỉ ghi đến 20261209000300), nên file migration
  `20261210000100` đã được chạy tay bằng psql.
