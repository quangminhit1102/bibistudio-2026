# Mã số thuế và lọc phiếu bán theo khách ERP

Minh đã chọn bổ sung cả hai yêu cầu của thiết kế Admin ngày 21/12 trước nghiệm thu. Bản gốc là PR 60 tại e10d1fa. Các chi tiết bên dưới là đề xuất triển khai.

## Phương án

Lưu mã số thuế trong cột JSON customers.extra đã có từ migration 004 và lọc phiếu theo ID khách. Cách này giữ được số 0 đầu và phân biệt khách trùng tên. Cột SQL riêng thuận tiện khi cần lập chỉ mục nhưng cần migration mới. Chỉ làm bộ lọc sẽ để thiếu thông tin trên hồ sơ khách.

## Hồ sơ khách hàng

Thêm ô Mã số thuế tùy chọn trong biểu mẫu tạo, sửa và phần chi tiết. Cho xem thay đổi khi xác nhận và trong lịch sử theo quyền khách hàng hiện có. API nhận taxCode dạng chuỗi tối đa 50 ký tự sau khi bỏ khoảng trắng hai đầu, giữ nguyên số 0 đầu và dấu gạch nối. Từ chối ký tự điều khiển. Giá trị trống hoặc null xóa riêng khóa taxCode. Yêu cầu cũ thiếu trường này giữ nguyên giá trị đã lưu.

Chỉ đọc và cập nhật khóa taxCode trong extra của khách ERP dưới khóa giao dịch và kiểm tra phiên bản hiện có. Giữ các khóa khác ở dạng riêng tư. Nếu extra có kiểu dữ liệu không thể cập nhật an toàn, báo lỗi và hủy thay đổi. Hồ sơ cũ thiếu mã hiển thị dấu gạch ngắn. Giữ quy tắc VAT, mẫu XLSX, phiếu đã lập và migration 009.

## Phiếu bán

Giữ ô tìm phiếu. Bổ sung ô Khách hàng tìm theo mã hoặc tên, hiển thị mã cùng tên và cho phép xóa lựa chọn. Dùng quyền sales.view và lấy danh sách phân trang từ phiên bản hiện hành của các phiếu ERP được xem, kể cả phiếu của khách ngừng hoạt động. Mỗi ID có một lựa chọn từ bản ghi gần nhất. Nếu thiếu mã hoặc trùng nhãn, thêm định danh để phân biệt. Chỉ trả ID, mã và tên.

Khi đổi khách, trở về trang đầu. Máy chủ kiểm tra customerId theo hợp đồng ID ERP và so khớp chính xác với v.customer_id trước khi đếm, sắp xếp và phân trang. Kết hợp với từ khóa, ngày, VAT và trạng thái. CSV dùng cùng bộ lọc và quyền sales.export. Phiếu thiếu ID vẫn tìm được khi bỏ lọc khách. Lịch sử từng phiếu độc lập với bộ lọc danh sách.

## Nghiệm thu

Kiểm thử tạo, sửa, xóa mã, hồ sơ cũ, khóa JSON khác, xung đột phiên bản và quyền. Dùng hai khách trùng tên có phiếu ở các trang khác nhau, khách ngừng hoạt động và phiếu thiếu ID. Kiểm tra số dòng, xóa bộ lọc, kết hợp ngày và VAT, CSV, quyền xuất bị thu hồi. Chạy bộ Admin ERP, kiểm tra tĩnh và kiểm thử tích hợp trên MariaDB và MySQL cô lập trước khi kết luận nghiệm thu.
