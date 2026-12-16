# ERP P1 — nghiệm thu nâng cấp và khôi phục

Đây là diễn tập cục bộ, không phải bằng chứng deploy. Công cụ chỉ dùng container
DB test đã kiểm tra nhãn và cổng loopback với schema ngẫu nhiên `bibi_test_*`.
Không dùng kết nối, dữ liệu hoặc thông tin đăng nhập production. Chỉ thử ghi giá
trên ERP9 cô lập với dữ liệu mô phỏng, không đọc workbook thật.

## Chạy lại

Chỉ dùng biên nhận kiểm thử tải của đúng commit đang nghiệm thu.
Ghi riêng quyết định chấp nhận rủi ro hiệu năng hoặc hosting;
quyết định đó không thay đổi kết quả đo hay thay thế bằng chứng khôi phục.

Checkout đúng commit cần nghiệm thu; giữ hai commit lịch sử được ghim trong
công cụ. Giữ checkout sạch. Chuẩn bị DB test MariaDB theo [hướng dẫn build](build-and-deploy.md);
script cần Docker, Git, Node, `flock` (util-linux) và npm để build từ archive đã ghim.

```bash
npm --prefix backend run build
BIBI_REQUIRE_ERP_P1_ACCEPTANCE=1 node --test backend/test/erp-p1-acceptance.test.mjs
node scripts/erp-p1-acceptance.mjs --output .superpowers/erp-p1/acceptance.json
```

Có thể dùng container MySQL test được hỗ trợ bằng cách đặt
`BIBI_TEST_DB_FLAVOR=mysql`, `BIBI_TEST_DB_PORT=33385`,
`BIBI_TEST_DB_CONTAINER=bibi-erp-review-mysql8413` và cấp
`BIBI_TEST_DB_PASSWORD` cho DB test đó. Benchmark và diễn tập dùng chung khóa
trên máy Linux, kể cả khi chạy từ hai checkout. Lượt đến sau dừng với
`ERP_P1_RUN_BUSY` trước khi tạo receipt hoặc fixture.
Nếu lần trước bị dừng đột ngột, xem cách xử lý
[`ERP_P1_RUN_RECOVERY_REQUIRED`](erp-p1-operations.md#khóa-kiểm-thử-tải).

- `BIBI_ERP_P1_ORIGINAL_RECEIPT`: đường dẫn tới biên nhận **preview** đã chạy riêng
  cho file gốc (không cần cấp workbook). Kiểm tra hash, 34 lỗi thiếu giá mặc
  định, không ghi dữ liệu và chưa chứng nhận đối soát.
- `BIBI_ERP_P1_LOAD_RECEIPTS`: các đường dẫn biên nhận tải phân cách bằng dấu phẩy.
  Nghiệm thu từ chối nếu commit, hash runtime hoặc seed không khớp, hoặc các khoảng đo chồng nhau.
  Thiếu profile là `blocked`; có SLO không đạt là `failed`.

Biên nhận JSON được tạo mới với quyền `0600`, không ghi đè. Mã thoát `2` và
`ERP_P1_ACCEPTANCE_BLOCKED` nghĩa là diễn tập có kết quả nhưng chưa được phép
phát hành. Mã `1` là lỗi thực thi hoặc bằng chứng đầu vào không hợp lệ.

## Phạm vi bằng chứng

| Chốt                  | Bằng chứng                                                                                                                                   |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Nâng cấp              | Build R0 từ commit được ghim và ERP9 từ HEAD; ghi hash binary, công cụ và migration; xác nhận R0 ở 8 và không tạo bảng ERP.                  |
| Backup trước upgrade  | Backup DB và manifest tài sản đi kèm; restore và đối chiếu dump trước khi chạy migration 009.                                                |
| Ghi ERP               | Đối soát và công bố dữ liệu giả lập; kiểm tra idempotency, các biến động kho và đối chiếu lại số liệu tổng hợp.                              |
| Rollback              | Trở về R0 trên schema9; kho Website vẫn đọc/ghi được và không lộ dòng ERP; release trước R0 bị từ chối.                                      |
| Khôi phục             | So hash dump khi restore; nạp checkpoint vào một schema riêng; phát lại các thao tác sau checkpoint và so dữ liệu, kho và nhật ký với nguồn. |
| API giá P2 | Đọc khách, SKU và giá qua HTTP; ghi giá, gửi lại, chặn phiên bản cũ và kiểm tra giá sau khôi phục. R0 không có API ghi giá. |
| API khác, Excel và hosting | Kiểm tra POST sales/imports/receipts/adjustments trả 404. Excel thật và hosting cần bằng chứng riêng. |

Hai lượt khôi phục dùng schema riêng: replay các lệnh để so kết quả nghiệp vụ,
và áp dụng chênh lệch row trước/sau để kiểm tra nguyên trạng ID, receipt, kho
và audit. Chênh lệch row chỉ dành cho fixture nhỏ, không phải bản sao binlog.

Snapshot câu chữ và phiên bản mẫu trong fixture chỉ chứng minh việc lưu và
khôi phục nguyên văn, không chứng minh kết quả từ Excel/VBA. Phải có bộ
golden khớp từ Excel thực tế mới xác nhận tương thích kết xuất. Không dùng
replay fixture này để khôi phục production; cần nhật ký thao tác thật, kiểm
chứng riêng và người vận hành duyệt cửa sổ mất dữ liệu trước khi restore.
