# ALDA ERP: ánh xạ theo ISA-95 và ISA-88

Tài liệu này chốt ranh giới giữa các tầng của hệ thống ALDA. Mỗi khi thêm tính năng, đối chiếu tài liệu này để biết
tính năng đó nằm ở tầng nào, dữ liệu nào được đi qua ranh giới, và ai là sổ gốc. Tài liệu chỉ dùng khái niệm của
chuẩn (tên tầng, mô hình), không trích nguyên văn chuẩn ISA.

> **Bối cảnh:** ALDA sản xuất **rời rạc theo đơn, thiết kế theo đơn** (engineer-to-order). Sản phẩm là bình áp lực,
> bồn chứa và nồi hơi theo ASME / QCVN. ISA-95 áp dụng gần như trọn vẹn. ISA-88 vốn dành cho sản xuất mẻ (batch),
> nên ALDA chỉ mượn **mô hình vật lý** và **ý tưởng công thức (recipe)**.

---

## 1. ISA-95: năm tầng của ALDA

| Tầng | Ý nghĩa theo chuẩn | Ở ALDA hôm nay | Thành phần trong repo | Sổ gốc |
|---|---|---|---|---|
| **L4** Kế hoạch kinh doanh & hậu cần | Đơn hàng, mua hàng, tồn kho, giá vốn, kế toán, kế hoạch tổng | ERPNext 16: Sales/Purchase Order, Item, Batch, Stock, BOM, Project T0–T9, kế toán | `erpnext/` + `bridge/` + web ALDA `frontend/` (giao diện) | **ERPNext** |
| **L3** Quản lý vận hành sản xuất (MOM/MES) | Điều độ, thực hiện lệnh, chất lượng, truy xuất, hồ sơ | App `alda_cim`: Work Order/Job Card, ITP + ITP Release, Quality Inspection, NCR, Weld Joint, WPS/PQR/WPQ, MTC, Project Dossier, Spec Cross Check, cổng chặn | `erpnext/apps/alda_cim` | **ERPNext (alda_cim)** |
| **L2** Giám sát & điều khiển | SCADA / HMI giám sát dây chuyền | **Chưa có ở xưởng.** Máy cắt plasma/laser, máy lốc và máy hàn SAW chạy độc lập. Dữ liệu vào L3 bằng tay qua Job Card và phiếu kiểm | `factory-twin/` (mô phỏng 3D, chưa nối máy thật) | — |
| **L1** Cảm biến & cơ cấu chấp hành | PLC, cảm biến, đồng hồ | Đồng hồ áp suất khi thử áp (phải có giấy hiệu chuẩn, nằm trong hồ sơ). PLC S7-1200 có trong **sản phẩm** nồi hơi, không thuộc xưởng | — | — |
| **L0** Quá trình vật lý | Cắt, lốc, hàn, thử áp | Xưởng: tổ cắt, tạo hình, hàn, điện, hoàn thiện, QC | — | — |

**Lớp agent** (`agents/` và `agent_gateway`) **không phải một tầng ISA-95.** Đây là lớp hỗ trợ quyết định đặt cạnh
L3/L4:

- Agent chỉ đọc qua Agent Gateway và chỉ ghi bằng `propose_action`.
- Mọi quyết định ở L3/L4 vẫn do người có thẩm quyền chốt trong ERPNext.

---

## 2. ISA-95 Phần 3: bốn nhóm hoạt động L3 ánh xạ sang DocType

| Nhóm hoạt động | Hoạt động chuẩn | DocType / chức năng ALDA | Trạng thái |
|---|---|---|---|
| **Vận hành sản xuất** | Định nghĩa sản phẩm | Engineering Drawing (Rev, cây bản vẽ qua `parent_drawing`), BOM, Routing / Operation | ✅ |
| | Quản lý nguồn lực | Workstation, Employee, WPQ thợ hàn (QW-322) | ✅ (máy móc: chưa) |
| | Điều độ chi tiết | Work Order, Job Card, mốc T0–T9 | ⚠ Chưa có điều độ hữu hạn năng lực |
| | Điều phối & thực hiện | Job Card, cổng Hold của ITP, cổng nhật ký hàn | ✅ |
| | Thu thập dữ liệu | Job Card (thời gian), Weld Joint, Stock Entry | ⚠ Nhập tay, chưa có máy gửi tự động |
| | Theo dõi & truy xuất | Đồ thị tri thức `trace_graph`, truy hồi `heat_impact` | ✅ |
| | Phân tích hiệu suất | Dashboard CEO (web ALDA) | ⚠ Chưa có OEE |
| **Chất lượng** | Định nghĩa kiểm tra | ITP (H/W/R/M), Quality Inspection Template | ✅ |
| | Thực hiện kiểm tra | Quality Inspection (NDE, thử áp ≥ hệ số × P thiết kế, kích thước), ITP Release | ✅ |
| | Không phù hợp | Non Conformance (nguyên nhân, khắc phục, nhân nhượng 4 mắt) | ✅ |
| | Hồ sơ chất lượng | Project Dossier (mẫu Bình áp lực ASME VIII-1, mẫu Nồi hơi), Spec Cross Check | ✅ |
| **Tồn kho / vật tư** | Nhận hàng & truy xuất lô | Purchase Receipt + Batch = Heat No. + MTC (EN 10204 3.1, C/O, thử lại) | ✅ |
| | Cấp phát cho sản xuất | Stock Entry, có cổng MTC được chấp nhận | ✅ |
| | Tồn dư / tôn thừa | — | ❌ Tôn dư đã đánh mã nhưng chưa gắn Heat |
| **Bảo trì** | Kế hoạch & thực hiện bảo trì máy | — | ❌ Hiện tại máy hỏng mới sửa |

---

## 3. Ranh giới L4 ↔ L3: dữ liệu đi qua

Theo tinh thần ISA-95 Phần 2/5 (mô hình đối tượng và giao dịch, như B2MML). Ở ALDA, cả L4 và L3 cùng nằm trong
ERPNext, nên "giao dịch" là liên kết giữa các DocType chứ không phải tích hợp giữa hai hệ thống. Ranh giới vẫn được
giữ ở mức **quyền và cổng chặn**.

| Hướng | Đối tượng ISA-95 | Chứng từ ALDA | Cổng chặn khi qua ranh giới |
|---|---|---|---|
| L4 → L3 | Định nghĩa sản phẩm | BOM + Engineering Drawing | BOM phải theo bản vẽ đã duyệt, đúng Rev hiện hành |
| L4 → L3 | Lịch sản xuất | Work Order (gắn mã đơn DA-YYYY-NNNN) | Phải có mã đơn, bản vẽ hiện hành, ITP đã duyệt |
| L4 → L3 | Năng lực vật tư | Batch / Heat + MTC | Xuất cho sản xuất phải có MTC được chấp nhận |
| L3 → L4 | Hiệu suất sản xuất | Stock Entry Manufacture | Phải có QI cuối đạt (có thử áp), Hold đã giải phóng, không còn NCR |
| L3 → L4 | Hồ sơ giao hàng | Project Dossier → Delivery Note | Hồ sơ đủ 100%, không còn NCR mở |
| L3 → L4 | Tiêu hao thực tế | Stock Entry (lô đã dùng) | Đi qua truy hồi Heat (`heat_impact`) |

**Quy tắc khi thêm tính năng:**

1. Tính năng thuộc L3 (chất lượng, hàn, điều độ, truy xuất) phải đặt trong `alda_cim`. Không đặt vào Supabase.
2. L2/L1 sau này, khi nối máy cắt CNC, máy hàn hoặc đồng hồ thử áp số:
   - Dữ liệu đi **lên** L3 qua API của `alda_cim` (gắn Job Card / Quality Inspection).
   - Máy **không ghi thẳng** vào chứng từ L4.
3. Agent không được là đường tắt vượt ranh giới. Mọi thay đổi đều qua `propose_action`, và người duyệt bằng quyền
   của chính họ.

---

## 4. ISA-88: mô hình vật lý của ALDA

| Cấp ISA-88 | ALDA | Ghi chú dữ liệu |
|---|---|---|
| Doanh nghiệp | Công ty CP ALDA | Company "ALDA Demo" |
| Địa điểm (Site) | Nhà máy Đông Anh, Tiên Sơn, Ninh Bình, Đồng Nai, Nghệ An | Hiện chỉ mô hình hoá Đông Anh |
| Khu vực (Area) | Khu 1, 1.1 (vật tư / kho / van), 2, 2.2, 3 (theo sơ đồ xưởng vẽ tay) | Gợi ý: Warehouse + nhóm Workstation |
| Tổ / ô sản xuất (Process cell) | Tổ cắt, tạo hình (lốc, ép, vê chỏm), hàn, điện, hoàn thiện, QC | Workstation Type |
| Đơn vị (Unit) | Máy cắt plasma / laser, máy lốc CNC, máy ép 1.500 T, SAW cần cột, bể thử áp | Workstation |
| Mô-đun thiết bị / điều khiển | Đầu hàn, đồng hồ áp suất, cầu trục | Đồng hồ: cần quản lý hạn hiệu chuẩn (hồ sơ thủ công) |

## 5. ISA-88: mô hình thủ tục và công thức

ALDA làm theo đơn nên mỗi sản phẩm là một "công thức" riêng. Cách ánh xạ:

| Khái niệm ISA-88 | ALDA |
|---|---|
| Công thức chung / địa điểm (General / Site recipe) | Mẫu chuẩn: mẫu hồ sơ (Dossier Template), mẫu ITP, WPS / PQR đã duyệt, quy chuẩn thiết kế nội bộ |
| Công thức chính (Master recipe) | Một sản phẩm cụ thể = Engineering Drawing (Rev) + BOM + Routing + ITP của đơn |
| Công thức điều khiển (Control recipe) | Work Order của mã đơn (có ITP được gắn tự động) |
| Thủ tục → thủ tục đơn vị → công đoạn → pha | Routing → Operation → Job Card → bước trong Job Card. Điểm Hold của ITP chặn ở mức Operation |
| Hồ sơ mẻ (Batch record) | Project Dossier (MDR): bản vẽ, MTC, WPS / WPQ, nhật ký mối hàn, NDE, thử áp, NCR, đối chiếu thông số |

---

## 6. Khoảng trống so với ISA-95/88 (theo thứ tự nên làm)

1. **Bảo trì máy (L3):**
   - Lịch bảo trì phòng ngừa cho máy ép, máy lốc, máy cắt và cầu trục.
   - Có thể dùng Asset + Asset Maintenance có sẵn của ERPNext.
2. **Hiệu chuẩn thiết bị đo:**
   - Hiện là hạng mục hồ sơ thủ công.
   - Nên có danh mục đồng hồ, hạn hiệu chuẩn, và cổng chặn "đồng hồ quá hạn không được dùng cho phiếu thử áp".
3. **Tôn dư / phôi thừa:** tạo lô con kế thừa Heat No. từ tấm mẹ để truy xuất không bị đứt.
4. **Điều độ hữu hạn năng lực:** cân tải tổ hàn (14 thợ) và máy lốc theo nhiều đơn chạy song song.
5. **Nối L2:**
   - Đưa file nesting / chương trình CNC vào Job Card.
   - Máy hàn gửi dòng điện / điện áp vào Weld Joint (để đối chiếu với dải trong WPS).
   - Đồng hồ thử áp số gửi đường cong áp suất vào Quality Inspection.
