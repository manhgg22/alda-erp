# Copyright (c) 2026, ALDA
"""Đối chiếu thông số giữa các tài liệu của một đơn (HSMT, bản vẽ, lý lịch, thuyết minh).

Bối cảnh thật (hồ sơ nồi hơi 6500): vỏ bảo ôn HSMT ghi SUS304 còn bản vẽ ghi SUS430;
quạt hút chỗ 7,5 kW chỗ 11 kW; diện tích trao nhiệt 156 m² vs 162 m². Mỗi dòng ở đây là
MỘT thông số như nó được ghi trong MỘT tài liệu. Cùng một thông số mà khác giá trị giữa
các tài liệu = mâu thuẫn. Người dùng đánh dấu "Giá trị chốt" cho bản đúng rồi sửa các tài
liệu còn lại và tích "Đã sửa"; khi mọi lệch đã được chốt + sửa thì thông số hết mâu thuẫn.
"""

import re

from frappe.model.document import Document

CONSISTENT = "Nhất quán"
CONFLICT = "Có mâu thuẫn"
PENDING = "Chưa đối chiếu"


def _norm_param(s):
	"""Gộp tên thông số bất kể hoa thường / khoảng trắng thừa."""
	return re.sub(r"\s+", " ", (s or "").strip()).casefold()


def _norm_value(value, unit):
	"""So sánh giá trị: số thì so theo số (7.5 == 7,50), còn lại so chuỗi đã chuẩn hoá."""
	v = re.sub(r"\s+", " ", (value or "").strip())
	u = re.sub(r"\s+", " ", (unit or "").strip()).casefold()
	num = v.replace(",", ".")
	try:
		return ("#", float(num), u)
	except ValueError:
		return ("$", v.casefold(), u)


class SpecCrossCheck(Document):
	def validate(self):
		groups = {}  # param_norm -> {"label": str, "rows": [row]}
		for row in self.items or []:
			key = _norm_param(row.parameter)
			if not key:
				continue
			groups.setdefault(key, {"label": row.parameter, "rows": []})["rows"].append(row)

		conflicts = []
		for g in groups.values():
			rows = g["rows"]
			distinct = {_norm_value(r.value, r.unit) for r in rows}
			agreed = [r for r in rows if r.is_agreed]

			if len(distinct) <= 1:
				# Mọi tài liệu ghi cùng giá trị
				for r in rows:
					r.verdict = CONSISTENT
				continue

			# Có từ 2 giá trị khác nhau trở lên → mâu thuẫn
			agreed_vals = {_norm_value(r.value, r.unit) for r in agreed}
			resolved = len(agreed_vals) == 1 and all(
				r.corrected for r in rows if _norm_value(r.value, r.unit) not in agreed_vals
			)
			for r in rows:
				rv = _norm_value(r.value, r.unit)
				if r.is_agreed:
					r.verdict = "Giá trị chốt"
				elif rv in agreed_vals:
					r.verdict = "Khớp giá trị chốt"
				elif r.corrected:
					r.verdict = "Đã sửa theo giá trị chốt"
				elif not agreed_vals:
					r.verdict = "Mâu thuẫn — chưa chọn giá trị chốt"
				else:
					r.verdict = "Lệch — cần sửa tài liệu"

			if not resolved:
				variants = sorted({
					f"{(r.value or '').strip()} {(r.unit or '').strip()}".strip() + f" ({(r.source_document or '?').strip()})"
					for r in rows
				})
				detail = "; ".join(variants)
				if len(agreed_vals) > 1:
					detail += " — CẢNH BÁO: chọn nhiều giá trị chốt"
				elif not agreed_vals:
					detail += " — chưa chọn giá trị chốt"
				else:
					detail += " — còn tài liệu chưa sửa"
				conflicts.append(f"• {g['label']}: {detail}")

		self.conflict_count = len(conflicts)
		self.conflicts = "\n".join(conflicts)
		if not groups:
			self.status = PENDING
		elif conflicts:
			self.status = CONFLICT
		else:
			self.status = CONSISTENT
