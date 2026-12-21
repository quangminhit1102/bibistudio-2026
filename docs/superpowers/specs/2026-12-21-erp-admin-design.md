# BiBi · Thiết kế lại Kinh doanh
Bản xin duyệt · 21/12/2026 · Không phải lệnh chuyển dữ liệu hay phát hành.

## Mục tiêu và lựa chọn
Minh xác nhận dữ liệu Website là mẫu. Kế thừa cách làm việc của Website, không nhập dữ liệu mẫu vào ERP, không xóa bảng hay ghép khách theo tên. Website vẫn quản lý nội dung và catalogue, không quản lý khách mua hàng, phiếu, kho kinh doanh hay báo cáo kinh doanh. SKU bán hàng không đồng nhất với sản phẩm trưng bày. Chuyển menu và quyền theo từng phần đã nghiệm thu, xử lý cả liên kết cũ, quyền truy cập trực tiếp và lối tắt dashboard; không đổi API Website thành đường ghi ERP. Không đụng kho sách độc lập nếu ngoài nghiệp vụ này.

| Cách | Đánh đổi |
|---|---|
| Dùng lại bố cục và thành phần Website, kết nối nghiệp vụ ERP (đề xuất) | Quen thuộc; cần ánh xạ trường, quyền và phân trang máy chủ. |
| Chuyển nguyên màn hình cùng dịch vụ Website | Nhanh nhưng sai nguồn giá, tồn và phiên bản in. Không chọn. |
| Giữ hai bộ quản lý | Dễ nhầm nguồn, trái mục tiêu một nơi thao tác. Không chọn. |

Minh chọn ngăn lịch sử giá bên phải thay cho hộp thoại. Các quy tắc mới dưới đây là đề xuất để duyệt, không thay thế Excel/VBA khi chưa thống nhất.

## Quy ước chung
Tái sử dụng EntityManager, DataTable, InventoryPage, nút và hộp thoại Admin qua lớp ánh xạ dữ liệu ERP. Tiêu đề, mô tả, Import Excel và + Thêm mới ở đầu; hàng lọc rồi tìm kiếm, Cột, Xuất CSV theo quyền, tổng bản ghi. Tiêu đề cột đổi chiều sắp xếp, khóa phụ ID ổn định. Chọn 10/20/50 dòng và đầu/trước/sau/cuối. Đổi lọc về trang 1; mở chi tiết rồi quay lại giữ tìm kiếm, cột, trang, cuộn. Mọi nút Thêm có biểu tượng +. Thiếu thông tin hiển thị "-", không thay số 0; lỗi thiếu dữ liệu nghiệp vụ phải ghi rõ. Không đưa mã nội bộ lên UI.
Màn hình nhỏ: co thanh công cụ, cuộn trong bảng, cố định cột nhận diện, biểu mẫu và ngăn lịch sử toàn màn hình. Sáng/tối, focus rõ, bàn phím, đóng trả focus, Esc không bỏ nháp. Có trạng thái tải, trống, lọc không khớp, mất quyền, xung đột, mất mạng, xác nhận, báo kết quả. Máy chủ kiểm tra quyền từng hành động kể cả import/export; không cấp quyền ERP từ vai trò Website. Ghi có phiên bản và khóa chống lặp; kết quả chưa rõ phải tra cứu, không tạo yêu cầu mới.

## 1 · Khách hàng
Một danh sách và một biểu mẫu như Khách mua hàng. Bỏ bộ lọc, nhãn và cột nguồn; giữ dấu vết nhập nội bộ. Mã, tên, loại, điện thoại, địa chỉ, mã số thuế, VAT, trạng thái. Dùng lại kiểm tra và vòng đời ERP: thêm, sửa, ngừng, mở lại, xóa mềm, khôi phục, lịch sử, giá riêng và phiếu. Khóa liên kết bằng ID, không gộp hai khách cùng tên. Cảnh báo chứng từ đang chặn thao tác.

## 2 · Sản phẩm
Mã SKU duy nhất, tên, đơn vị, mã vạch dạng chữ giữ số 0 đầu, giá mặc định dương, trạng thái. Tìm mã/tên/mã vạch, lọc hoạt động/ngừng/đã xóa. Thêm, sửa, ngừng, kích hoạt, xóa mềm có xác nhận; nếu còn tồn, giá riêng hay chứng từ thì chặn xóa và chỉ rõ liên kết. Không xóa sổ hoặc sửa lịch sử. Không cho chọn SKU ngừng trên phiếu mới; chặn ngừng khi còn tồn hoặc nháp cần xử lý. Giá khi tạo mới đi cùng lần lưu; thay giá sau đó qua Bảng giá.

## 3 · Bảng giá
Giữ ba chế độ từ HTML Minh gửi: lưới SKU × khách, theo khách (chỉ giá riêng), theo sản phẩm (lọc loại khách). Tìm và chọn cột, ghim SKU/giá mặc định, xuất CSV có cảnh báo nếu chứa nháp. Chọn ô, Enter/nhấp đúp/gõ số, Tab/mũi tên, dán khối Excel, hoàn tác/làm lại, hủy, đếm ô sửa. Nháp chung xuyên chế độ, trang và bộ lọc. Giá chính xác đến 4 chữ số thập phân, không sao chép cách làm tròn của mẫu. Trống/Delete/0 ở giá riêng = theo mặc định; mặc định không cho xóa hoặc nhập 0. X = Không bán là trạng thái riêng của cặp khách–SKU, không phải miễn phí. Đề xuất chặn cả giá nhập tay trên phiếu mới/nháp khi xác nhận, kể cả đổi khách, nhân bản, import; không thay phiếu đã ghi. Cần duyệt quy tắc mới và lưu trữ có phiên bản trước triển khai.
Chỉ Lưu mới ghi cả lô trong một giao dịch; lỗi một ô không ghi ô khác, chỉ đúng ô, giữ nháp, cho so sánh bản mới, không tự ghi đè. Không âm thầm chia lô. Ngăn lịch sử nhóm theo lần lưu mới nhất, giờ Việt Nam, người sửa, lý do, khách/SKU, giá và trạng thái trước → sau; tìm kiếm, lọc ngày/người, phân trang, không hiển thị nháp như đã lưu.

## 4 · Phiếu mua hàng
Tên giao diện theo Website, chính là phiếu bán cho khách, không phải mua từ nhà cung cấp. Danh sách, lập/sửa, chi tiết, lịch sử, nhân bản, ẩn/hiện, hủy, in theo Website và quyền ERP. Lọc khách, ngày, VAT và trạng thái. Một khách, nhiều dòng SKU; ngày, địa chỉ, ghi chú, VAT, số lượng, đơn giá, tổng dòng, tổng trước/sau thuế. Đổi khách giữ đơn giá đã chọn trừ khi định giá lại rõ ràng. VAT theo quy tắc ERP, ghi đè cần quyền. Xem trước, lưu nháp và in thử không trừ tồn. Xác nhận dùng khóa tồn từng SKU; chỉ phiếu xác nhận đang hiện tính doanh thu và xuất kho. Hủy/ẩn đảo đúng hiệu lực. In A4 bằng chức năng ERP hiện có theo phiên bản bất biến, không đọc giá mới.

## 5 · Tồn kho
Bố cục Website, ba tab Tồn hiện tại / Phiếu nhập / Sổ kho. Một SKU có nhiều biến động; tồn = nhập hiệu lực − bán hiệu lực + điều chỉnh. Lọc trạng thái, tìm SKU, xem tồn đầu, nhập/xuất, điều chỉnh, tồn cuối theo kỳ. Giữ tạo/sửa nháp, xác nhận, hủy phiếu nhập, điều chỉnh có lý do, tra chứng từ đúng phiên bản. Số lượng lẻ chính xác; duyệt âm cần quyền, lý do và đúng danh sách số dư đã xem. Không sửa trực tiếp số tồn.

## 6 · Báo cáo kinh doanh
Theo Website: lọc năm/khách, tổng doanh thu, số phiếu, phiếu hủy, biểu đồ theo tháng, top khách, bảng sản phẩm theo số lượng/giá trị, xuất XLSX có quyền riêng. Tách tổng theo khách C và tổng dòng D trước VAT, nêu chênh lệch nếu có; không cộng hai số. Bỏ trang, menu và liên kết Đối soát Excel. Giữ kiểm tra toàn vẹn nội bộ và điều kiện phát hành, không tự công bố dữ liệu.

## Nhập Excel riêng từng trang
Hộp thoại: tải mẫu .xlsx → chọn tệp → kiểm tra và xem trước → xác nhận → kết quả. Chỉ tạo mới mặc định, không ghi đè. Khách: mã/tên/loại/VAT và trường liên hệ. SKU: mã/tên/đơn vị/giá/mã vạch. Phiếu: mã nhóm phiếu, ngày, mã khách, VAT, SKU, số lượng, đơn giá, ghi chú; nhiều dòng chung mã tạo một phiếu, thông tin đầu phiếu phải khớp. Đề xuất nhập thành nháp, chỉ xác nhận riêng mới ghi kho. Không phải thay thế luồng di trú lịch sử Excel gốc.
Kiểm tra giới hạn tệp, định dạng, trường bắt buộc, mã trùng, quan hệ, số, ngày, quyền, SKU hoạt động và điều kiện giá ở máy chủ. Trả trang tính, dòng gốc, cột, giá trị sai và cách sửa; tải danh sách lỗi an toàn. Có lỗi thì không nhập cả lô. Khi xác nhận kiểm tra lại dữ liệu và quyền, ghi nguyên khối, chống lặp theo tệp và mã nghiệp vụ; không chạy macro/công thức.

## Quyết định sau rà soát
- Sửa phiếu đã xác nhận theo quyền và quy tắc hiện tại: tạo phiên bản mới, ghi phần chênh lệch tồn/doanh thu trong một giao dịch; giữ nguyên phiên bản in cũ và dấu vết Excel. Không sửa đè hoặc bắt buộc hủy rồi lập lại.
- Tổng doanh thu chính, biểu đồ tháng và top khách lấy C; tổng kết sản phẩm lấy D. Phiếu mới ghi C = D = tổng dòng trước VAT. Phiếu Excel giữ riêng hai cơ sở, không ép cân bằng; khi sửa giữ quy tắc tính lại ERP hiện có.
- Đề xuất khi chạy song song: một giao dịch chỉ có một nguồn ghi. Mã nhóm phiếu nhập phải duy nhất giữa các tệp trong cùng sổ, không dùng số dòng làm mã chung. Không nhận lại mã đã nhập. Nếu chưa xác định được mã chung giữa Excel gốc và ERP, tách kỳ nhập hoặc ngừng ghi lô giao nhau đến khi kiểm tra xong; không suy đoán theo tên, ngày và số tiền.
- Đề xuất nhập mẫu mới thành nháp, xác nhận riêng từng phiếu. Không xác nhận cả lô.
- Đề xuất X chặn bán mới kể cả nhập giá tay. Hiện lại phiếu đã xác nhận giữ điều kiện cũ, kiểm tra quyền và số dư mới; không dùng hiện lại để thêm dòng bị chặn.

## Lộ trình đề xuất và nghiệm thu
1. Khóa hợp đồng bảng, điều hướng, phân quyền, mẫu nhập và hồi quy Website. Làm Khách hàng trước để duyệt bố cục dùng chung.
2. Sản phẩm và nhập SKU; kiểm tra mã trùng, trạng thái và dữ liệu tham chiếu.
3. Bảng giá, lịch sử và Không bán sau duyệt; kiểm tra dán nhiều ô, đổi tab, xung đột hai người và mất phản hồi.
4. Phiếu, nhập nháp, VAT, in A4, giá và tồn. So sánh với luồng Website và quy tắc VBA.
5. Tồn kho rồi báo cáo. Kiểm thử xuyên suốt từ một phiếu đến sổ và hai tổng doanh thu trước/sau ẩn, hủy.
6. Sau duyệt từng phần mới gỡ lối vào cũ. Đánh giá độc lập từng bước và toàn nhánh. Kiểm tra MariaDB/MySQL, Admin hai cấu hình site, Chrome desktop/390 px, sáng/tối, bàn phím, quyền thiếu, mất mạng và nhập lỗi. Dữ liệu giả; không triển khai production. Excel desktop, máy in thật, hiệu năng, sao lưu và quay lui là kiểm chứng riêng.
