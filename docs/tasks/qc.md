# Giao việc: HẠNG MỤC 6 — XƯỞNG & QC (phần QC, lỗi, thử áp)

Dải migration: `backend/supabase/migrations/20261209000500_*.sql` (000510, 000520…).

## Nền đã có (đọc để hiểu, KHÔNG sửa các file này)
- Migration `20261209000400_engineering_production.sql`:
  - Bảng: workstations, routings, bom (có duyệt), work_orders (mã LSX-…), job_cards (bản sao Job Card ERPNext), job_card_logs, wo_completions, product_ledger.
  - RPC `wo_complete(p_wo, p_qty)` tạo dòng wo_completions, rồi bridge làm Stock Entry Manufacture.
  - Trạm `THU-AP` = Vệ sinh & thử áp.
- Bảng welds/welders/wps (hàn & kiểm tra) trong `20261206000500_production.sql`; project_issues (lỗi & phát sinh của dự án).
- `bridge/src/mfg.ts` là mẫu handler.
- `bridge/scripts/demo-mfg.ts` là demo luồng BOM → LSX → cấp vật tư → báo công đoạn → nhập kho thành phẩm. Chạy được bằng `cd bridge && npx tsx scripts/demo-mfg.ts`.

## Cần xây
Thiết kế chi tiết do bạn quyết; yêu cầu chặt chẽ và dễ dùng.

1. **Mẫu kiểm tra.** Bảng qc_templates + dòng thông số (tên, đơn vị, min/max hoặc đạt/không đạt, bắt buộc). Seed các mẫu chuẩn:
   - thử áp thuỷ lực: áp suất thử, thời gian giữ, rò rỉ;
   - thử kín khí;
   - kiểm mối hàn VT/PT/UT/RT;
   - kiểm kích thước;
   - kiểm vật tư đầu vào: CO/CQ, Heat No. khớp chứng chỉ.
2. **Phiếu kiểm tra.** Bảng qc_inspections + kết quả từng thông số + ảnh/file (Supabase Storage nếu cần).
   - Loại phiếu: đầu vào / trong quá trình / cuối cùng.
   - Gắn mã đơn (project_id) và một trong bốn: dòng phiếu nhập kho, job card, lệnh sản xuất, mối hàn.
   - Kết quả đạt/không đạt tự tính từ thông số; ghi người kiểm.
   - Trạng thái nháp → đã chốt. Đã chốt thì không sửa; sai thì lập phiếu mới.
3. **Đồng bộ ERPNext.** Phiếu đã chốt → Quality Inspection Template + Quality Inspection (submit), reference phù hợp: Purchase Receipt / Job Card / Stock Entry.
   - Làm theo mục 3 của quy ước: outbox_entities, `bridge_qc_payload`, `bridge_on_failed_<entity>`.
   - Handler đặt ở `bridge/src/qc.ts`, đăng ký bằng 1 dòng ở cuối `handlers.ts`.
   - Thêm hàm vào FUNCS trong `setup-db.ts` rồi chạy `npm run setup:db`.
   - Kiểm trường bắt buộc của ERPNext bằng `npx tsx scripts/inspect-fields.ts <Doctype> <từ khoá>`.
4. **Không phù hợp (NCR).**
   - Nội dung: mô tả lỗi, nguyên nhân, hướng xử lý (sửa lại / loại bỏ / chấp nhận nhân nhượng có người duyệt), chi phí phát sinh, trạng thái.
   - Phiếu kiểm không đạt tự mở NCR.
   - NCR gắn mã đơn và, nếu hợp lý, tạo hoặc liên kết project_issues.
5. **Cổng chặn.** Không cho nhập kho thành phẩm khi lệnh sản xuất chưa có phiếu kiểm CUỐI CÙNG (thử áp) đạt đủ số lượng.
   - Làm bằng trigger BEFORE INSERT trên wo_completions trong migration của bạn. Không sửa hàm wo_complete.
   - Cập nhật `bridge/scripts/demo-mfg.ts`: CHỈ chèn bước QC (thử áp không đạt → NCR → sửa → thử lại đạt) trước bước "6. Hoàn thành"; phần còn lại giữ nguyên.
6. **Hồ sơ chất lượng theo mã đơn (view/RPC).**
   - Gồm: các phiếu kiểm, mối hàn, Heat No. vật tư đã dùng (stock_ledger theo project/work order), NCR. Cổng B2B sẽ dùng sau.
   - Có bản in Biên bản thử áp: HTML in được, hoặc PDF bằng thư viện có sẵn trong frontend.
7. **Phân quyền.** Module `qc` (view/create/update/approve):
   - role qc: đầy đủ;
   - production: xem + lập phiếu trong quá trình;
   - admin: đầy đủ.
   - QC không được thấy giá.
8. **Giao diện.** File `frontend/src/pages/Qc*.tsx`; thêm route + menu theo quy ước.
   - "Việc chờ kiểm": công đoạn thử áp đã xong, lệnh chờ kiểm cuối, phiếu nhập cần kiểm đầu vào.
   - Form nhập kết quả dùng tốt trên điện thoại.
   - Danh sách phiếu, NCR, hồ sơ chất lượng theo mã đơn.
9. **Demo và test.**
   - Demo: `bridge/scripts/demo-qc.ts`, hoặc chèn vào demo-mfg như mục 5.
   - Test SQL tự kiểm `backend/test/30_qc_tests.sql`, gồm ít nhất:
     - chặn nhập kho khi chưa đạt;
     - QC không thấy giá;
     - phiếu đã chốt không sửa được.
