"""Tri thức nội bộ mẫu cho agent (tự viết, không chép tiêu chuẩn có bản quyền).

    bench --site frontend execute alda_cim.tests.seed_knowledge.run
"""
import frappe

DOCS = [
	("QT-ALDA-05 Thử áp thuỷ lực", "Quy trình nội bộ", "ASME VIII-1 UG-99",
	 "Thử áp thuỷ lực chỉ thực hiện sau khi hoàn tất hàn, NDE và xử lý nhiệt (nếu có). Áp suất thử tối thiểu bằng 1,3 lần "
	 "áp suất làm việc tối đa cho phép nhân hệ số ứng suất theo nhiệt độ. Giữ áp tối thiểu 30 phút rồi hạ xuống áp suất "
	 "kiểm tra để soi toàn bộ mối hàn. Đồng hồ áp phải còn hạn hiệu chuẩn, dải đo khoảng 2 lần áp suất thử. Kết quả ghi "
	 "vào phiếu Quality Inspection mẫu THU-AP, có QC và đại diện khách hàng/TPI ký nếu ITP đặt điểm Witness."),
	("QT-ALDA-03 Kiểm soát vật tư và MTC", "Quy trình nội bộ", "EN 10204 3.1",
	 "Mọi thép tấm, thép hình và vật tư hàn khi nhận phải có chứng chỉ vật liệu (MTC) loại 3.1. Số Heat trên MTC phải "
	 "trùng số Heat đóng trên vật tư và được nhập làm số lô (Batch) trong phiếu nhập kho. QC đối chiếu thành phần hoá và "
	 "cơ tính với yêu cầu của mác thép; MTC chưa được chấp nhận thì lô vật tư không được xuất cho sản xuất."),
	("HD-ALDA-11 Duy trì chứng chỉ thợ hàn", "Hướng dẫn công việc", "ASME IX QW-322",
	 "Chứng chỉ thợ hàn (WPQ) hết hiệu lực nếu thợ không hàn bằng quá trình đó trong 6 tháng. Mỗi mối hàn được ghi nhận "
	 "trong nhật ký hàn sẽ tự động gia hạn tính liên tục. Bộ phận hàn theo dõi danh sách WPQ sắp hết hạn hằng tuần và bố "
	 "trí thợ hàn duy trì hoặc thi lại."),
]


def run():
	for title, cat, ref, content in DOCS:
		if frappe.db.exists("Knowledge Document", {"title": title}):
			continue
		frappe.get_doc({"doctype": "Knowledge Document", "title": title, "category": cat, "standard_ref": ref,
			"access_level": "Nội bộ", "content": content}).insert(ignore_permissions=True)
	frappe.db.commit()
	print(frappe.get_all("Knowledge Document", pluck="name"))
