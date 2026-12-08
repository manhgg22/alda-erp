# Giao việc: HẠNG MỤC 7 — TÀI CHÍNH – KẾ TOÁN

Thu theo đợt, công nợ, giá vốn. Mọi số liệu tính theo mã đơn DA-YYYY-NNNN.

- **Sổ kế toán gốc là ERPNext:** công ty "ALDA Demo", tiền VND, có mẫu thuế dòng "VAT 0/5/8/10%" và tài khoản "VAT - ALDA".
- MISA vẫn giữ sổ thuế. Không làm phần MISA.
- Dải migration: `backend/supabase/migrations/20261209000700_*.sql` (000710, 000720…).

## Nền đã có
- **Mua hàng:**
  - purchase_orders/po_lines: PO repo đã đồng bộ sang ERPNext Purchase Order.
  - Phiếu nhập theo PO trở thành Purchase Receipt (xem `bridge/scripts/demo-po.ts`).
  - Hiện kế toán lập Purchase Invoice bằng script hoặc giao diện ERPNext.
- **Kho:**
  - stock_ledger + stock_ledger_costs: bản sao sổ kho ERPNext, có giá vốn, có project_id.
  - product_ledger: thành phẩm.
- **Khác:**
  - work_orders/job_cards: giờ công thực tế.
  - project_issues: cột cost phát sinh.
  - sales_contracts/sales_orders.

**Phối hợp với agent Bán hàng** (đang làm song song):
- Bảng contract_payment_terms: tên đợt, %, số tiền, điều kiện/mốc.
- Đồng bộ Sales Order / Delivery Note sang ERPNext, có custom_supabase_id và erp_links entity 'sales_order'…
- Nếu lúc cần mà bảng của họ chưa có: viết code phòng thủ (to_regclass / kiểm tồn tại) và có đường nhập tay. KHÔNG tự tạo bảng trùng tên.

## Cần xây
Thiết kế chi tiết do bạn quyết; yêu cầu chặt chẽ, đúng nghiệp vụ kế toán VN, dễ dùng.

1. **Kế hoạch thu theo đợt** cho từng mã đơn:
   - Lấy từ contract_payment_terms, hoặc nhập tay.
   - Mỗi đợt có: tên đợt, số tiền, hạn, điều kiện.
   - Đợt đến hạn khi mốc T tương ứng đạt (dữ liệu project_steps); khi đó nhắc kế toán bằng notify trong app.
2. **Hoá đơn bán:**
   - Lập từ đợt thu / Sales Order / Delivery Note → ERPNext Sales Invoice (submit, VAT theo dòng bằng Item Tax Template, gắn Project).
   - Thu tiền: Payment Entry (Receive) phân bổ vào hoá đơn, cập nhật trạng thái đợt thu.
3. **Hoá đơn mua trên web:**
   - Danh sách phiếu nhận hàng (Purchase Receipt) chưa lập hoá đơn.
   - Kế toán nhập số hoá đơn NCC và ngày → ERPNext Purchase Invoice (make_purchase_invoice như demo-po.ts).
   - Trả tiền NCC: Payment Entry (Pay).
4. **Công nợ:**
   - Phải thu / phải trả theo tuổi nợ: chưa đến hạn, 1–30, 31–60, 61–90, >90 ngày; xem theo mã đơn và theo đối tác.
   - Số liệu từ ERPNext, bridge chép về bằng `mirrorFinance()` export trong `bridge/src/finance.ts`.
   - KHÔNG sửa worker.ts; ghi trong báo cáo để người điều phối gắn vào vòng lặp. Demo gọi hàm trực tiếp.
5. **Giá vốn & lãi lỗ theo mã đơn**, các thành phần:
   - doanh thu: từ hoá đơn bán;
   - vật tư xuất cho dự án / lệnh sản xuất: giá trị từ stock_ledger_costs;
   - giá vốn thành phẩm đã giao;
   - nhân công: giờ thực tế job_cards × đơn giá giờ workstations.hour_rate (kế toán được sửa đơn giá);
   - chi phí phát sinh: project_issues.cost;
   - mua hàng gắn dự án;
   - biên lợi nhuận;
   - so sánh dự toán (BOM × giá) với thực tế.
6. **Phân quyền:**
   - accountant: đầy đủ module `finance` (view/create/update/approve); admin cũng vậy.
   - sales: xem công nợ khách của mình nếu hợp lý.
   - Role không có `prices:view` không thấy số tiền.
7. **Giao diện** `frontend/src/pages/Finance*.tsx` (route + menu theo quy ước):
   - Thu theo đợt (đến hạn / quá hạn)
   - Hoá đơn bán
   - Hoá đơn mua chờ lập
   - Thu/chi
   - Công nợ (tuổi nợ)
   - Lãi lỗ theo mã đơn
8. **Đồng bộ ERPNext** theo mục 3 quy ước:
   - outbox_entities, `bridge_finance_payload`, `bridge_on_failed_<entity>`.
   - Handler ở `bridge/src/finance.ts`, đăng ký bằng 1 dòng cuối `handlers.ts`.
   - Thêm hàm vào FUNCS trong `setup-db.ts` rồi chạy `npm run setup:db`.
   - Kiểm trường bắt buộc bằng `bridge/scripts/inspect-fields.ts`.
   - Tài khoản tiền: dùng tài khoản mặc định của công ty (Mode of Payment "Cash" / "Bank Transfer"). Nếu thiếu, tạo trong khối riêng của `erp_setup.py` rồi chạy `npm run setup:erpnext`.
9. **Demo** `bridge/scripts/demo-finance.ts` (dữ liệu MẪU):
   - Kế hoạch thu 3 đợt cho một mã đơn mẫu → hoá đơn đợt 1 + thu tiền → công nợ còn lại.
   - Hoá đơn mua từ một Purchase Receipt chưa lập hoá đơn + trả tiền NCC.
   - Bảng lãi lỗ của DA-2026-0004 (đã có LSX hoàn thành và vật tư đã xuất).
10. **Test SQL** tự kiểm `backend/test/50_finance_tests.sql`: không thu vượt số tiền của đợt, role không có giá không thấy tiền, …
