# Tồn kho và danh mục ERP đã xóa

Danh sách, tìm kiếm, phân trang, xuất kho ra CSV và so sánh tồn kho Excel loại sản phẩm đã xóa và khóa lịch sử. Sản phẩm chỉ ngừng dùng vẫn có trong bộ lọc tương ứng. Sản phẩm còn hoạt động hết hàng vẫn hiện với số dư 0. Tra cứu chứng từ và sổ biến động cũ giữ nguyên.

## Dọn bản ghi cũ theo yêu cầu

Phát hành mã không chạy dọn dữ liệu. Không cần dọn để bộ lọc có hiệu lực. Chỉ thực hiện khi đã được duyệt cho đúng bản ghi, qua phiên quản trị ERP có đầy đủ quyền. Không xóa hàng loạt theo tên hoặc số dư.

1. Tra cứu qua GET /api/erp/items?status=deleted hoặc GET /api/erp/customers?status=deleted. Đối chiếu mã, ID và revision. Tách riêng từng loại, tối đa 25 bản ghi mỗi lần.
2. Gửi POST /api/erp/records/direct với rows. Mỗi dòng gồm kind (items hoặc customers), id, revision dạng số và deletedOnly bằng true. Không trộn với xóa thông thường. Không dùng cho phiếu.
3. Kiểm tra details và block. Nếu có nguồn nhập được bảo vệ, liên kết đối soát, chứng từ nháp hoặc số dư chưa khớp, dừng để rà soát. Với SKU, cả số dư và tổng biến động phải bằng 0. Thiếu số dư trong khi có biến động cũng chặn thao tác.
4. Khi xác nhận, gửi lại đúng rows cùng token xem trước trong 120 giây. Bản ghi đã được khôi phục hoặc thay đổi sẽ không bị xóa theo yêu cầu cũ. Không tự xác nhận lại khi gặp lỗi.
5. Đối chiếu ID gốc, số dư, sổ kho, số phiếu và doanh thu. Xóa là vĩnh viễn. Khóa lịch sử thay thế giữ tham chiếu cần thiết. Quay lại phiên bản ứng dụng cũ không phục hồi dữ liệu.
