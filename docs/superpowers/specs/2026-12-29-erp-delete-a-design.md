# BiBi ERP • Xóa trực tiếp theo phương án A

Minh chọn xóa danh mục độc lập với xóa phiếu. Một lần xác nhận, không thùng rác, không nhập lý do. Chọn riêng phiếu để xóa, kể cả phiếu xác nhận. Loại phương án xóa dây chuyền và tùy chọn xóa phiếu kèm danh mục vì cả hai đều có thể đảo nhầm doanh thu của hàng khác. Giữ dữ liệu Website, nguồn import đối soát và chứng từ đang được xuất. Giữ phân quyền và nhật ký. Không triển khai trên production trong bước này.

Quyết định kỹ thuật để kiểm thử trên Cloud
- Giữ schema ERP9 bất biến. Xóa dòng danh mục gốc và chuyển liên kết lịch sử cần thiết sang khóa lưu lịch sử không chọn được, giữ snapshot phiếu và lịch sử giá. Không vô hiệu hóa FK. Chặn nháp còn tham chiếu, không tự xóa phiếu khác.
- Khi xóa SKU, điều chỉnh tồn của SKU về 0 có nhật ký. Khi xóa phiếu, giảm doanh thu, số phiếu và số lượng bán được ghi nhận. Giữ nguyên tồn, số lượng thực xuất và dấu vết xuất kho. Phiếu đã hủy hoặc nháp không bị trừ lần nữa. Giao dịch nguyên tử, khóa revision, chống lặp, chặn khi bảo trì.
- Quản trị toàn quyền mới được thực hiện. Duyệt theo lô cùng loại tối đa 25 dòng. Xem trước tác động rồi xác nhận một lần, không xóa âm thầm một phần. Giữ API cũ cho tương thích, bỏ menu thùng rác.

## Quy tắc tồn kho

Bán 5 khi còn 3 cần xác nhận thiếu 2. Ghi doanh thu 5, chỉ xuất 3 và giữ tồn 0. Không tự bù phần thiếu khi nhập kho sau đó. Khi giảm số lượng bán, giảm phần thiếu trước. Khi tăng chỉ xét lượng tăng thêm. Hủy thông thường hoàn đúng số đã xuất. Chặn thao tác trả vào SKU lịch sử đã loại khỏi danh mục. Xóa phiếu không hoàn hàng.

Số lượng thực xuất lấy từ tổng biến động của từng SKU trên phiếu. Giữ chứng cứ xuất kho bằng chứng từ kỹ thuật đã đóng khi xóa phiếu có biến động. Khóa lịch sử giữ quan hệ bắt buộc và dữ liệu báo cáo, không dùng cho bán mới. Đây không phải cơ chế xóa sạch thông tin cá nhân trong lịch sử hoặc backup.

Với Excel Q7, giữ ngày nghiệp vụ. Nếu thứ tự lịch sử tạm âm nhưng số cuối đủ, yêu cầu quyền stock.override và ghi nhận nhập trước xuất trong cùng giao dịch. Chặn công bố khi tồn cuối âm. Không cho kích hoạt bản dựng lại có số dư âm.

## Điều kiện phát hành

- Kiểm tra dữ liệu cũ trước phát hành bằng truy vấn chỉ đọc bên dưới. Nếu có kết quả, dừng để kiểm kê và điều chỉnh có phê duyệt. Không tự sửa sổ cũ.
- Kiểm tra bản sao DB và tài sản trên môi trường độc lập. Đây là bước phát hành. API xóa trực tiếp không tạo hoặc kiểm tra bản sao lưu. Xác nhận có hiệu lực 120 giây và chỉ hợp lệ khi dữ liệu ERP chưa đổi. Nếu dữ liệu thay đổi, xem lại tác động và xác nhận lại.
- Không thay đổi schema. Quay lại mã cũ không phục hồi các dòng đã xóa và có thể làm hiện chứng từ kỹ thuật, tính sai hoàn kho cho phiếu đã bán thiếu. Khi có sự cố, khóa ghi, đối soát trên bản khôi phục độc lập, ưu tiên sửa tiến. Chỉ phục hồi dữ liệu thực khi đã kiểm kê các giao dịch phát sinh và có phê duyệt.

```sql
SELECT b.sales_item_id, b.on_hand
FROM erp_stock_balances b
JOIN erp_aggregate_control g ON g.id = 1 AND g.active_generation_id = b.generation_id
WHERE b.on_hand < 0
```
