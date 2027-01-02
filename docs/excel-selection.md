# Duyệt Excel trước khi ghi

Áp dụng cho năm luồng Excel Jobs khi ERP_EXCEL_LIMITS bật. Giữ hợp đồng cũ cho client chưa nâng cấp.

1. Giữ nguyên upload, giới hạn, chuẩn hóa, kiểm tra công thức và phát hiện trùng toàn tệp. Tải bản duyệt từ phiên của chính người nhập. Mỗi dòng gắn số dòng gốc. Không dùng tên hay mã vạch làm khóa cập nhật.
2. Tra mã ERP và mã Excel đã lưu theo lô. Chỉ cho cập nhật nếu khớp duy nhất một đối tượng hợp lệ. Khóa dòng lỗi, trùng đích, thiếu quyền và không đổi. Không xóa trường tùy chọn khi để trống. Bảng giá giữ quy tắc 0 và X.
3. Mặc định chọn thêm mới. Tìm kiếm và lọc trạng thái, chọn toàn bộ kết quả qua các trang. Hiện từng trường cũ → mới và tổng sẽ ghi. Chọn trọn nhóm phiếu nháp. Chặn ghi đè phiếu tồn tại và giữ quy trình nhận kho với các dòng thủ công đã có.
4. Gửi mặt nạ lựa chọn theo thứ tự phiên, không gửi giá trị để ghi. Tạo lại bản duyệt trong giao dịch, kiểm tra phiên bản, quyền, mã, trạng thái và lựa chọn. Tái sử dụng nghiệp vụ lưu từng đối tượng, audit và biên nhận. Lỗi làm hoàn tác toàn bộ phần đã chọn. Đổi lựa chọn sau khi đã ghi phải mở phiên mới.
5. Kiểm thử DB rỗng và có sẵn, quyền, phiên cũ, gửi lặp, trùng mã, chọn một phần và dữ liệu liên kết. Kiểm thử UI qua nhiều trang. Trước phát hành đo riêng thời gian với tệp lớn và kiểm tra cấu hình từng module trên môi trường đích.

## Quy trình vận hành và tiêu chí nghiệm thu

- Người dùng mở Import Excel như hiện tại, chọn tệp, kiểm tra mã nguồn và mã đích. Nếu cần chỉ sửa, bấm Bỏ chọn tất cả, lọc Cập nhật, chọn từng dòng hoặc chọn toàn bộ kết quả. Đổi bộ lọc không xóa lựa chọn cũ. Kiểm tra tổng thêm và sửa trước khi xác nhận.
- Với khách hàng và sản phẩm, giữ yêu cầu của mẫu cũ, bao gồm mã vạch bắt buộc ở sản phẩm. Không dùng ô trống để xóa dữ liệu. Dùng màn hình sửa hồ sơ nếu cần xóa một giá trị. Phiên đã ghi không cho đổi lựa chọn. Nhập lại các dòng còn lại trong phiên mới.
- Bảng giá xác định theo cặp sản phẩm và khách hàng, khách trống là giá mặc định. Người dùng phải chủ động chọn thay đổi giá. Phiếu bán chọn nguyên nhóm để không phát sinh phiếu thiếu hàng. Nhập kho chỉ chọn dòng Excel để đưa vào luồng nhập kho có sẵn, tránh đồng nhất số lượng nhập với số dư.
- Kiểm tra cấu hình ERP_EXCEL_LIMITS trên môi trường đích cho customers, items, prices, sales và stock. Giao diện mới yêu cầu backend công bố rowSelection. Luồng cũ khi tắt Excel Jobs vẫn theo hành vi trước đây. Không cần thay schema. Triển khai backend trước giao diện. Khi quay lui, ngừng tạo phiên mới và đối soát biên nhận đã ghi trước khi đổi bản chạy.
- Trước phát hành, kiểm tra MySQL và đo thời gian cùng bộ nhớ theo kích thước thực tế của khách hàng. Hiện phân trang trên trình duyệt, tải trọn bản duyệt và kiểm tra lại trong giao dịch. Ưu tiên đo tệp gần trần có nhiều cập nhật, kiểm tra timeout và gửi lại cùng phiên. Không tăng giới hạn khi chưa có số đo.
