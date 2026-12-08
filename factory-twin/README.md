# Factory Digital Twin — Xưởng ALDA (bản sơ bộ)

Mô hình 3D mặt bằng xưởng và mô phỏng dòng bình chạy qua các công đoạn. Lõi mô hình dựng từ CAD + sơ đồ tay + bảng bấm giờ; có thể phủ thêm **bản quét 3D Polycam** đã khớp toạ độ (tuỳ chọn, xem mục dưới). Chưa dùng video. Nguồn dữ liệu:

| Nguồn | Dùng cho | Độ tin cậy |
|---|---|---|
| `MAT BANG dong anh cũ.pdf` (CAD mặt bằng **cũ**) | Kích thước nhà xưởng 51.6 × 102.2 m, vị trí và kích thước máy | Đo từ nét CAD, khớp nhãn kích thước (sai số < 2 cm) |
| Sơ đồ vẽ tay hiện trạng | Khu thử áp, khu hàn Inox, Gông, Kho CCDC, vùng phía nam Cổng 2 | Ước lượng (không có kích thước) — viền cam nét đứt |
| Bản quét Polycam (3 capture) | Hình khối thật của nhịp A/B và nhịp C | Khớp vào CAD theo mốc tường/cột: sai số trung vị 0.12 m (quét 1), 0.18 m (quét 2); mốc kiểm tra độc lập lệch 0.49 m. Quét 3 (khu ~28×33 m ngoài nhà xưởng chính) **chưa định vị**, đặt tạm bên cạnh |
| Bảng bấm giờ tiến độ | Giờ công từng công đoạn của 10 loại bình foam / khí nén | Số liệu thật; dòng nào lệch tổng đều được ghi chú |

Repo chỉ chứa loại bình và số giờ. Không có tên người, mã đơn hay tên khách.

## Chạy

```bash
cd factory-twin
npm install
npm run verify      # kiểm thử mô phỏng (hiệu chỉnh theo bảng + bất biến)
npm run build       # ra dist/index.html: 1 file tự chứa, mở thẳng bằng trình duyệt, không cần mạng
npm run dev         # chế độ phát triển (Vite)
```

## Bản quét 3D (tuỳ chọn, không nằm trong repo)

Mesh Polycam (~18 MB) và ID capture **không** đưa vào repo (ID capture mở được bản quét nhà máy). Quy trình, chạy ngoài repo:

1. Tải capture Polycam (raw.gltf + texture) về một thư mục riêng.
2. `pack_glb.py` gói mỗi capture thành 1 file `.glb` (texture thu về ≤ 2048 px).
3. `fit_scans.py` ghép: toạ độ cục bộ → GPS của Polycam → khung nhà xưởng → tinh chỉnh bình phương tối thiểu theo mốc tường/cột trên CAD. Kết quả là `scans.json` (ma trận 4×4, sai số mốc; không có GPS hay ID) cùng ảnh kiểm tra chồng lên CAD.
4. Build kèm bản quét (PowerShell):
   ```powershell
   $env:SCANS_DIR = "E:actory-twin-src\scans"; npx vite build --outDir E:actory-twin-src\out\dist-scans
   ```
   Ra 1 file HTML ~25 MB, chạy offline. Không đặt `SCANS_DIR` thì bản build không có bản quét (`dist/` ~0.7 MB).

Trong giao diện có các nút ẩn/hiện bản quét, ẩn/hiện khối CAD và chỉnh độ rõ của bản quét. Bản quét nạp nền sau khi mặt bằng đã hiện.

## Trong giao diện

- **3D / nhìn từ trên**: kéo để xoay, cuộn để phóng to. Bấm vào máy hoặc khu để xem kích thước, nguồn và độ tin cậy. Bấm vào bình để xem lộ trình.
- **Thanh thời gian**: chạy hoặc tua. Màu bình: cam = đang gia công, xám = đang chờ, vàng = đang cẩu hoặc chở. Cầu trục vàng chạy dọc từng nhịp.
- **Kịch bản**: hiện trạng, thêm cẩu nhịp B, chen đơn gấp BKN 20000L, thêm vị trí thử áp, tăng tải. Có thể tự sửa số đơn/ngày, số cẩu và số vị trí rồi bấm "Chạy lại".
- **Cần Quản đốc xác nhận**: danh sách câu hỏi để đo lại hoặc chốt giả định.

## Cấu trúc

```
data/layout.json    mặt bằng (m): nhịp, cột, cửa, máy/khu + source + confidence + câu hỏi
data/process.json   trạm, ánh xạ công đoạn → trạm, 10 loại bình với giờ công, giả định vận chuyển
src/sim.ts          mô phỏng sự kiện rời rạc (thuần TS, seed cố định → kết quả lặp lại được)
src/main.ts         giao diện Three.js
scripts/verify.ts   kiểm thử
tools/overlay.py    vẽ layout.json đè lên PDF để kiểm tra hình học
```

Kiểm tra hình học bằng lệnh sau (cần PyMuPDF):
`python -I tools/overlay.py "<pdf mặt bằng>" data/layout.json overlay.png`

## Mô hình hoá

- Mỗi bình đi lần lượt qua các trạm theo đúng thứ tự trong bảng bấm giờ: Cắt & lốc → Đạp/vê chỏm → Làm chân → Gá/hàn tay → Hàn tự động → (Phụ kiện) → Vệ sinh & thử áp → Sơn → Thành phẩm. Các công đoạn liền nhau ở cùng một trạm được gộp làm một lượt.
- Mỗi lần chuyển trạm phải dùng cẩu trục của nhịp đó. Chuyển sang nhịp khác thì đi bằng xe goòng. Với công đoạn thử áp, thời gian cẩu đã nằm trong giờ thử áp (theo ghi chú trong bảng) nên không cộng thêm.
- Thời gian tính theo giờ làm việc, 8 h = 1 ngày. Giờ công mỗi lần làm dao động ±15% (phân phối tam giác). Đơn đến ngẫu nhiên (Poisson) theo cơ cấu loại bình.

**Các giả định cần xác nhận**: số vị trí mỗi trạm, mỗi nhịp có 1 cẩu, thời gian móc/hạ 18 phút, xe goòng 0.5 h, chiều cao nhà 9 m, bước cột 6.25 m. Tất cả đều sửa được trong `data/*.json`.

## Hướng nâng cấp

1. Sau khi Quản đốc trả lời các câu hỏi, cập nhật `layout.json` và `process.json`.
2. Định vị quét 3: cần biết đó là khu nào (kho, xưởng phụ?) hoặc quét thêm một đoạn nối với nhà xưởng chính. Quét bổ sung nhịp A phía tây (x < 7.5 m) và khu nam Cổng 2, những chỗ hai bản quét hiện tại chưa phủ.
3. Nếu dùng Gemini để đọc video thì cho ra cùng định dạng `layout.json` (có `source` và `confidence`), để còn so sánh được với CAD.
4. Lấy dòng đơn thật từ ERP (bảng tiến độ T0–T9) thay cho đơn ngẫu nhiên. Chỉ làm khi ALDA đồng ý cho dùng dữ liệu thật.
