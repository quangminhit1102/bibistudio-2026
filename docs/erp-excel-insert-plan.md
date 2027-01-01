# Tối ưu ghi Excel ERP

## Trước tối ưu trên Cloud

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

## Kết quả sau tối ưu tại 5f08743

Đo 30 lượt độc lập theo cách trên. Mỗi lượt dùng database mới. Thời gian theo mili giây. P95 là mẫu thứ 29 sau khi sắp tăng dần. Dòng tổng tính trên tổng của từng lượt. Tổng thời gian giữ khóa từng lượt gồm năm lần giữ khóa riêng biệt.

| File                       | Trung vị |  P95 | Lâu nhất | P95 giữ khóa | SQL trung vị |
| -------------------------- | -------: | ---: | -------: | -----------: | -----------: |
| 28 khách                   |    120.5 |  196 |      394 |           99 |          158 |
| 69 sản phẩm                |    102.5 |  180 |      254 |           87 |          159 |
| 734 giá                    |    289.5 |  447 |      581 |          383 |          211 |
| 64 SKU nhập kho            |      134 |  240 |      350 |          133 |          190 |
| 151 phiếu nháp, 1.638 dòng |    520.5 |  695 |      772 |          642 |          377 |
| Cả năm tệp                 |   1182.5 | 1846 |     1867 |         1335 |         1095 |

Đối chiếu từng lượt bằng mã, tên và VAT của khách, mã, tên, đơn vị, giá mặc định và mã vạch sản phẩm, cặp khách hàng – SKU và giá, tồn từng SKU, nhóm phiếu, ngày, khách, VAT, SKU, số lượng và đơn giá. Kết quả khớp ở 30 lượt. Gửi lại từng lệnh xác nhận trả cùng biên nhận. Mỗi lượt chỉ có 5 biên nhận.

- Danh mục chia nhóm 200 dòng. Giá riêng được khóa, đối chiếu và ghi nhiều dòng cùng lúc. Lô chứa giá mặc định vẫn đi qua nghiệp vụ cũ.
- Phiếu mới gom tối đa 100 phiếu hoặc 1.000 dòng mỗi nhóm, giữ trọn nhóm phiếu. Chỉ dùng lại dữ liệu trong cùng giao dịch. Mỗi phiếu giữ mã thao tác, bản chụp, lịch sử và phiên bản dữ liệu riêng.
- Nhập kho mới dùng cơ chế ghi chung số dư và biến động, giữ nguồn receipt. Luồng sửa nháp cũ không đổi.
- Giới hạn nhóm không chia nhỏ phạm vi commit. Lỗi ghi ở cuối vẫn hủy cả giao dịch.

## Đo riêng ảnh hưởng API

Chạy `node scripts/erp-excel-benchmark.mjs --fixture isolated` trên MariaDB cục bộ. Dữ liệu sinh độc lập với bộ năm tệp ở trên. Mỗi loại chạy một lần, 40 mẫu nền và 8 mẫu khi nhập. P95 API bài viết công khai theo thứ tự khách hàng, sản phẩm, giá, phiếu, kho lần lượt 7 → 25, 5 → 26, 6 → 9, 5 → 5, 7 → 10 ms. Cạnh tranh ghi trả 200 và 409 đúng dự kiến. Số mẫu nhỏ, chưa đủ kết luận tải thật. Bốn kịch bản vượt ngưỡng tăng 10%. Giữ tắt cấu hình mới. Chưa đo tải 100×, timeout hosting hoặc CI MySQL cho bản này.
