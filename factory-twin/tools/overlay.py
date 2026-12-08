"""Vẽ layout.json đè lên bản CAD (PDF) để kiểm tra hình học.
Dùng: python -I tools/overlay.py <đường dẫn PDF> <layout.json> <ảnh ra .png>
Đỏ = phần tử lấy từ CAD, cam nét đứt = từ sơ đồ tay. Nếu khung đỏ trùng nét đen của CAD là đúng."""
import sys, json, fitz
S, X0, Y0 = 0.1445, 118.9, 75.3  # m/pt và gốc toạ độ (góc trên-trái nhà xưởng) trên trang PDF
pdf, lay, out = sys.argv[1:4]
L = json.load(open(lay, encoding="utf-8"))
doc = fitz.open(pdf); p = doc[0]
pt = lambda x, y: fitz.Point(X0 + x / S, Y0 + y / S)
for e in L["elements"]:
    r = fitz.Rect(pt(e["x"], e["y"]), pt(e["x"] + e["w"], e["y"] + e["d"]))
    if e["source"] == "cad":
        p.draw_rect(r, color=(0.9, 0, 0), width=0.9)
    else:
        p.draw_rect(r, color=(1, 0.5, 0), width=0.9, dashes="[3 2] 0")
b = L["building"]
p.draw_rect(fitz.Rect(pt(0, 0), pt(b["w"], b["d"])), color=(0, 0.6, 0), width=0.6)
p.get_pixmap(dpi=170, clip=fitz.Rect(95, 60, 490, 800)).save(out)
print("ok", out)
