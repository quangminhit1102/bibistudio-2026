# BiBi ERP • Xóa trực tiếp theo phương án A

Minh chọn xóa danh mục độc lập với xóa phiếu. Một lần xác nhận, không thùng rác, không nhập lý do. Chọn riêng phiếu để xóa, kể cả phiếu xác nhận. Loại phương án xóa dây chuyền và tùy chọn xóa phiếu kèm danh mục vì cả hai đều có thể đảo nhầm doanh thu của hàng khác. Giữ dữ liệu Website, nguồn import đối soát và chứng từ đang được xuất. Giữ kiểm soát backup, phân quyền và nhật ký. Không triển khai trên production trong bước này.

Quyết định kỹ thuật để kiểm thử trên Cloud
- Giữ schema ERP9 bất biến. Xóa dòng danh mục gốc và chuyển liên kết lịch sử cần thiết sang khóa lưu lịch sử không chọn được, giữ snapshot phiếu và lịch sử giá. Không vô hiệu hóa FK. Chặn nháp còn tham chiếu, không tự xóa phiếu khác.
- Đưa tồn dương hoặc âm về 0 qua điều chỉnh có nhật ký. Xóa phiếu đang ghi sổ dùng luồng đảo hiện có, bảo toàn sổ kho và tổng hợp. Giao dịch nguyên tử, khóa revision, chống lặp, chặn khi bảo trì.
- Quản trị toàn quyền mới được thực hiện. Duyệt theo lô cùng loại tối đa 25 dòng. Xem trước tác động rồi xác nhận một lần, không xóa âm thầm một phần. Giữ API cũ cho tương thích, bỏ menu thùng rác.
