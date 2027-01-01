# Vận hành nhập Excel ERP9

**Giữ tắt cả năm loại.** Bỏ biến `ERP_EXCEL_LIMITS` hoặc đặt `{}`. Cả năm phép đo đều vượt ngưỡng tăng p95 API công khai. Bảng giá và nhập kho còn vượt ngưỡng khóa và p95 ERP. Chưa xác minh timeout thấp nhất trên hosting, khôi phục bản sao lưu hay chạy bản phát hành cũ trên bản sao. Chưa có bằng chứng cho tải 100×.

## Đo lại trên Cloud

Từ gốc repo, dùng Node 24 và DB thử nghiệm riêng ở 127.0.0.1 cổng 33384. Fixture cần mật khẩu qua `BIBI_TEST_DB_PASSWORD` hoặc tệp riêng `.superpowers/auth-test-db.env`. Script chỉ nhận đúng hai đối số bên dưới, khởi tạo app HTTP cục bộ, tạo rồi xóa DB ngẫu nhiên và thư mục tệp tạm. Không dùng URL hoặc dữ liệu production.

```sh
npm run build --prefix backend
node --test backend/test/erp-excel-boundaries.test.mjs
node scripts/erp-excel-benchmark.mjs --fixture isolated
```

Ngày 31/12/2026, Cloud, nền 5dd9aa2 cùng các thay đổi backend đang làm cho commit, policy, routes, staging và validate. Build đạt, 3/3 kiểm thử biên đạt. Kiểm thử bao gồm 499/500/501, 999/1.000/1.001, 1.999/2.000/2.001, 15.000 và 50.000 dòng, kiểm tra đặt chỗ ở 20.000.000 byte và hai phía lệch một byte.

Một lần nhập cho mỗi loại, tất cả trả 200. Thời gian tính bằng ms. Cột p95 ghi nền → khi nhập. RSS là đỉnh tích lũy của tiến trình Node gồm cả bộ sinh tệp và máy khách, đơn vị KiB.

| Loại      | Dòng | Tải | Kiểm tra | Ghi HTTP | Giao dịch | Giữ khóa |    p95 ERP | p95 công khai | Mẫu khi nhập |    RSS |
| --------- | ---: | --: | -------: | -------: | --------: | -------: | ---------: | ------------: | -----------: | -----: |
| customers |  500 | 136 |      272 |     1471 |      1405 |     1407 |  51 → 1408 |        6 → 28 |            9 | 303144 |
| items     |  500 | 112 |      235 |     1962 |      1867 |     1872 | 107 → 1893 |       11 → 26 |            8 | 315576 |
| prices    |  500 | 122 |     1305 |     7889 |      7794 |     7796 |  46 → 7865 |        5 → 21 |           10 | 321208 |
| sales     |   50 | 122 |      185 |     1005 |       951 |      955 |  96 → 1088 |        9 → 11 |            8 | 326304 |
| stock     |  500 | 401 |      553 |     2493 |      2372 |     2374 |  79 → 2406 |        9 → 30 |            9 | 332612 |

Mỗi mốc nền lấy 40 cặp GET song song tới `/api/erp/customers` và `/api/public/posts`, nghỉ 10 ms sau mỗi cặp, tiếp tục lấy mẫu trong lúc nhập. p95 tính theo thứ hạng làm tròn lên. Với ít hơn 20 mẫu, p95 là giá trị lớn nhất. Phép đo thăm dò này có thể bỏ sót độ trễ khi ERP bị chặn và chưa đo thời gian tải trang trên trình duyệt. Khóa đo từ lúc nhận khóa chung bibi-rbac đến khi trả khóa. Không thấy lỗi 5xx hay hết thời gian chờ khóa.

Hai phiên khách hàng 100 dòng cùng revision tranh ghi. Một phiên commit sau 567 ms, giữ khóa 462 ms. Phiên còn lại chờ khóa 404 ms, rollback và trả 409 sau 573 ms. Cần kiểm tra lại trước khi xác nhận.

Đo riêng bộ đọc khách hàng với 500/1.000/2.000/15.000/50.000 dòng mất 102/96/144/1.717/13.314 ms. Tệp cuối có 2.067.914 byte, RSS đỉnh 629.932 KiB. Chưa thử giao dịch 50.000 dòng hoặc tải đủ 20 MB.

## Điều kiện bật từng loại

1. Sao lưu nhất quán DB và thư mục riêng. Khôi phục vào môi trường cô lập, đối chiếu số lượng, tồn, lịch sử và biên nhận. Chạy thử cả ứng dụng cũ với manifest ERP9 trên bản sao sau migration. Dừng khi có bất kỳ sai khác nào.
2. CLI `node backend/dist/erp/excel-jobs/migrate.js` chỉ dành cho DB test cục bộ, cấu hình qua `BIBI_PRIVATE_ENV_FILE`. Kiểm tra lại lần hai, đủ tám bảng InnoDB và checksum khớp `backend/excel-migrations/001_jobs.sql`. Nếu cài dở, kiểm tra bản sao trước khi xử lý. Không cấp DDL cho runtime. Cần quy trình migration riêng được duyệt trước khi triển khai thật.
3. Đặt `ERP_EXCEL_DIRECTORY` là đường dẫn tuyệt đối ngoài webroot, thư mục 0700 thuộc tài khoản chạy app, dùng chung giữa các worker. Dự trù thêm chỗ cho dữ liệu giải nén, DB và log giao dịch. Mỗi phần tối đa 524.288 byte. Hạn mức đặt chỗ là 100 MB và 50 phiên mỗi người, 1 GB toàn hệ thống.
4. Tối ưu hoặc giảm số dòng thử trong script, đo lặp lại trên cùng tải, tăng số mẫu và đo cả trang công khai. Chỉ chấp nhận p95 ERP dưới 2 giây, p95 trang công khai tăng tối đa 10%, không thêm 5xx hoặc hết hạn chờ khóa, giữ khóa dưới 2 giây và ghi HTTP dưới nửa timeout thấp nhất đã xác minh trên toàn đường truyền. Kiểm tra RAM, dung lượng và max_allowed_packet khi chạy đồng thời.
5. Sau CI, restore và smoke đạt, dùng JSON ánh xạ từng tên loại trong bảng sang số dòng nguyên đã kiểm chứng từ 1 đến 50.000. Bỏ các loại chưa đạt. Khởi động lại các worker, kiểm tra `GET /api/erp/excel-jobs/limits` bằng phiên có quyền. Thử tệp sạch, lỗi cuối, ngắt tải và tiếp tục đúng tệp trước khi mở rộng.

## Dọn phiên và quay lui

Khi bật ít nhất một loại lúc khởi động, mỗi worker chạy dọn mỗi phút. Sau 24 giờ không hoạt động, mỗi lượt xét tối đa 10 phiên, bỏ qua phiên đang ghi, đang thuê hoặc bị khóa. Dọn thư mục và xóa tối đa 1.000 dòng mỗi câu lệnh trước khi tiếp tục lượt sau. Giữ biên nhận. Theo dõi cảnh báo `Excel cleanup could not complete`, dung lượng trống và số phiên quá hạn chưa dọn. Khi tắt hết cờ, bộ hẹn giờ không khởi động. Lên lịch bảo trì gọi `cleanupJobs` trên connection riêng với đúng thư mục cho đến khi hết tồn đọng đủ điều kiện.

Trước khi quay lui, chặn POST tạo phiên và xác nhận mới tại proxy. Chờ giao dịch đang chạy kết thúc. Giữ quyền đọc để chủ phiên đối soát bằng GET theo ID. Khi mất phản hồi, không gửi lại lệnh ghi cho đến khi xác định được kết quả. Kiểm tra sai lệch bằng truy vấn chỉ đọc sau.

```sql
SELECT j.id, j.state, r.job_id
FROM excel_jobs j LEFT JOIN excel_receipts r ON r.job_id = j.id
WHERE (j.state = 'committed') <> (r.job_id IS NOT NULL);
```

Nếu có sai lệch, giữ chặn ghi, đối chiếu audit và chứng từ trước khi xử lý. Khi đã đối soát xong, tắt cờ trên mọi worker, kiểm tra giới hạn rỗng, chuyển về bản đã thử tương thích, smoke luồng cũ rồi mở lại lưu lượng. Giữ bảng bổ sung và dữ liệu ERP đã ghi. Quay lui ứng dụng không đảo giao dịch đã commit.
