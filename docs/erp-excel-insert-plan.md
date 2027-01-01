# Tối ưu ghi Excel ERP

## Đo trên Cloud

Nền 2a6203e, Express và MariaDB cục bộ. Ba lượt độc lập, mỗi lượt nhập năm file vào cùng một database trống, theo thứ tự 01–05. File sản phẩm có 5 mã EAN-13 nội bộ. Không dùng traffic production. Đo từ lúc gửi yêu cầu xác nhận đầu tiên đến lúc nhận phản hồi, gồm kiểm tra lại trong giao dịch. Loại thời gian tải, xem trước và gửi lại. Đếm lời gọi query và execute ở pool của ứng dụng, gồm đọc, ghi, kiểm tra schema và xác thực.

| File                       | Lượt 1 (ms) | Lượt 2 | Lượt 3 | Trung vị | Giữ khóa chung, trung vị (ms) | Lần gọi SQL mỗi lượt |
| -------------------------- | ----------: | -----: | -----: | -------: | ----------------------------: | -------------------: |
| 28 khách                   |         168 |    274 |    261 |      261 |                           155 |                  374 |
| 69 sản phẩm                |         455 |    378 |    613 |      455 |                           397 |                  841 |
| 734 giá                    |        4059 |   3141 |   4338 |     4059 |                          4003 |                 9039 |
| 64 SKU nhập kho            |         298 |    282 |    298 |      298 |                           249 |                  632 |
| 151 phiếu nháp, 1.638 dòng |        3056 |   2742 |   3243 |     3056 |                          2984 |                 5889 |
| Cộng từng lượt             |        8036 |   6817 |   8753 |     8036 |                               |                      |

Ba lần đều khớp dữ liệu đối chiếu, đủ năm biên nhận sau khi gửi lại. Bảng giá và phiếu chiếm khoảng 88% tổng thời gian. Đây là mốc ban đầu, chưa đủ mẫu để kết luận p95. Mốc nhập mới trên DB trống chưa đại diện cho cập nhật dữ liệu đã có.

## Thứ tự thực hiện đề xuất

1. **Bảng giá.** Tại excel-jobs/adapters.ts đã chia lô 500, nhưng workspace.ts và pricing.ts vẫn đọc, ghi từng cặp. Đo riêng từng pha. Khóa các cặp theo thứ tự cố định, lấy giá cũ, phiên bản và quyền bán bằng truy vấn theo tập. Kiểm tra toàn bộ xung đột trước khi ghi. Ghi nhiều dòng mỗi câu lệnh cho giá, phiên bản, thao tác và audit. Thử 100, 250 và 500 dòng, giới hạn theo kích thước gói. Giữ đúng một lịch sử và mã thao tác cho mỗi thay đổi, thứ tự giá riêng trước giá mặc định, quy tắc X, 0 và bỏ qua giá không đổi. Kiểm tra cả cặp chưa có, cập nhật đồng thời và lỗi ở lô cuối.
2. **Phiếu nháp.** Trong sheet-import/write.ts và transitions, phân tích 907 lần đọc erp_operations và các lần đọc lại phiếu, phiên bản, SKU. Tải trước theo tập trong cùng giao dịch. Dùng lại kết quả tra cứu cho cùng SKU, khách hàng và phiên bản giá trong phạm vi giao dịch. Gộp ghi dòng và lịch sử khi chứng minh tương đương. Bảo toàn mã nhóm, ngày, VAT, thứ tự dòng, giá chụp tại thời điểm lập và quyền. Không trừ tồn hay tính doanh thu khi lưu nháp.
3. **Kho và danh mục.** Sau hai bước trên mới tối ưu đọc số dư theo tập, kiểm tra trùng, ghi biến động và lịch sử. Đo riêng 100 lệnh SHOW trong mỗi lần xác nhận trước khi cân nhắc thay đổi kiểm tra schema. Không bỏ kiểm tra phân quyền, phiên bản dữ liệu hoặc cơ chế chống ghi lặp.
4. **Đo lại từng bước.** So sánh cùng dữ liệu, cấu hình và tải nền. Chạy ít nhất 30 lượt sau khởi động, tách nhập mới, cập nhật và tệp lặp. Ghi trung vị, p95, số SQL, RAM, thời gian chờ và giữ khóa. Đối chiếu từng dòng, biên nhận và audit. Mô phỏng hai tab, mất phản hồi, thay đổi quyền, xung đột và lỗi cuối lô. Giữ một giao dịch cho cả tệp. Không chạy các lệnh ghi song song trên cùng kết nối.
5. **Điều kiện bật.** Mục tiêu p95 xác nhận và thao tác ERP dưới 2 giây, giữ khóa dưới 2 giây, p95 website tăng tối đa 10%, không phát sinh lỗi 5xx hoặc timeout khóa. Kiểm tra thời gian ghi dưới nửa timeout thấp nhất của hosting, CI và phục hồi. Giữ tắt từng loại chưa đạt. Đo tải 100× riêng trên môi trường thử nghiệm.
