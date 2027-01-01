# ERP · Nhập trọn tệp Excel

Bản thiết kế chờ Minh duyệt · 31/12/2026 · Nền b47a4b6, có bản sửa riêng 26738bd trên Cloud.

## Mục tiêu và lựa chọn

Minh chọn A về nghiệp vụ và C về kỹ thuật. Người dùng chọn một tệp .xlsx, xem kết quả kiểm tra của cả tệp, xác nhận một lần. Một lỗi ở bất kỳ dòng nào sẽ chặn toàn bộ lần nhập. Dữ liệu tạm được phép tồn tại trong lúc xử lý. Không cho các màn hình ERP, báo cáo hoặc website đọc dữ liệu tạm như dữ liệu thật.

- Chia trên trình duyệt giảm việc truyền tệp lớn nhưng tốn bộ nhớ điện thoại và khó khôi phục khi đóng tab.
- Gửi nguyên tệp cho server giúp quản lý tập trung nhưng dễ chạm giới hạn HTTP trước khi đọc được Excel.
- **Chọn kết hợp**. Trình duyệt gửi từng phần theo byte. Server kiểm tra theo lô dòng và ghi trọn tệp trong một giao dịch. Đổi lại cần quản lý phiên, dung lượng và thời gian giữ khóa.

Không thay mẫu Excel, quy tắc phân quyền, cách nhập thủ công, dán ô, website hoặc công cụ đối chiếu báo cáo chỉ đọc. Chỉ bao gồm năm luồng nhập ERP có ghi dữ liệu. Không tự chia một tệp lỗi thành nhiều lần nhập độc lập.

## Trải nghiệm

1. Giữ nút Import Excel tại từng màn hình. Hiện mẫu, loại dữ liệu và giới hạn thực tế do server công bố. Một tệp mỗi lần. Kiểm tra cấu trúc trước khi tính tổng dòng.
2. Hiện số byte đã nhận, sau đó số dòng đã kiểm tra. Cho dừng trước khi ghi. Khi mở lại, hiển thị phiên thuộc tài khoản này. Nếu chưa tải xong thì chọn lại đúng tệp. Đã tải xong thì tiếp tục từ mốc server xác nhận. Không hứa chạy nền khi đóng trình duyệt.
3. Hiện tổng dòng, số dòng lỗi riêng với số lỗi, bảng phân trang 50 dòng, lọc lỗi, tải Excel lỗi với trang tính, dòng gốc, cột, giá trị, lý do và dòng liên quan. Ghi giá trị như văn bản an toàn. Tệp lỗi cấu trúc có thông báo riêng. Chọn tệp đã sửa sẽ kiểm tra lại toàn bộ.
4. Khi hợp lệ, hiện số bản ghi sẽ tạo, thay đổi, giữ nguyên và ảnh hưởng tồn kho. Khi tất cả giá giữ nguyên, chỉ cho đóng. Khi ghi, khóa xác nhận và bỏ nút hủy, hiện “Đang lưu toàn bộ” hoặc “Đang kiểm tra kết quả” nếu mất phản hồi. Chỉ báo thành công khi có biên nhận đã commit. Hỗ trợ bàn phím, đọc màn hình, giao diện sáng/tối, 390/768/1366 px.

## Chính sách từng loại

| Luồng          | Cách xử lý cả tệp                                                                                                                                                                                                                                                                                                                                      |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Khách hàng     | Giữ quy tắc mã, thông tin liên hệ, VAT, hồ sơ ngừng hoạt động, mã Excel gốc và thông báo trùng hiện có.                                                                                                                                                                                                                                                |
| Sản phẩm       | Kiểm tra SKU và mã vạch dạng văn bản trên toàn tệp và danh mục hiện hành. Giữ số 0 đầu. Không tự xóa hồ sơ cũ.                                                                                                                                                                                                                                         |
| Bảng giá       | Phân giải mã ERP và bí danh trước khi so cặp sản phẩm–khách. Khách trống là giá mặc định. X chặn bán, 0 trả về giá mặc định theo quy tắc hiện có. Chỉ ghi ô thay đổi, giữ lịch sử và kiểm tra phiên bản.                                                                                                                                               |
| Phiếu mua hàng | Gom theo mã nhóm kể cả dòng không liền nhau. Một nhóm tạo đúng một phiếu nháp, giữ thứ tự gốc, kiểm tra thông tin chung, giá X và VAT. Không trừ kho hoặc ghi doanh thu. Nhóm vượt 1.000 dòng báo lỗi cả nhóm, không tách phiếu.                                                                                                                       |
| Nhập kho       | Giữ bước xem trước của trình nhập kho. Gộp dòng đã nhập tay trước các dòng Excel, kiểm tra SKU trùng cả hai nguồn. Giữ ngày, lý do, ghi chú và quyền kho. Đề xuất khi vượt 1.000 dòng, tạo nhiều chứng từ kho tối đa 1.000 dòng mỗi chứng từ, chung mã lần nhập, hiển thị số chứng từ trước xác nhận. Tất cả cùng commit. Không áp dụng cho phiếu bán. |

Khi có nhiều chứng từ kho, sau xác nhận hiển thị liên kết từng chứng từ. Hủy trước ghi trả về biểu mẫu ban đầu. Với tệp lớn, trình nhập kho chỉ giữ tham chiếu phiên và phần nhập tay, phân trang dòng tạm. Thay đổi biểu mẫu làm mất hiệu lực bản xem trước. Không thêm thao tác ghi tự động sau upload.

## Server và dữ liệu tạm

Đề xuất API mới dưới /api/erp/excel-jobs, giữ endpoint cũ cho client đang mở. React dùng một hộp thoại chung và bộ chuyển đổi theo loại. Express gọi lại logic trong sheet-import, pricing và inventory, tách kiểm tra khỏi ghi. Không gọi vòng qua HTTP, không dùng quy trình phát hành dữ liệu ERP cũ cho nhập thường ngày.

- POST tạo phiên với loại, kích thước, dấu vân tay SHA-256 tính dần và khóa yêu cầu ổn định. GET phiên trả trạng thái, giới hạn, phần còn thiếu, mốc kiểm tra và kết quả. PUT parts/{index} nhận nhị phân giới hạn riêng sau xác thực, kiểm tra nguồn và quyền. Cùng chỉ số và nội dung trả lại kết quả, khác nội dung trả 409. Kiểm tra tổng độ dài, thứ tự, hash từng phần và toàn tệp.
- POST validate thực hiện từng bước có thể gọi lại, ghi mốc cùng kết quả từng lô. GET rows và errors phân trang, GET errors.xlsx xuất theo luồng. POST cancel dừng trước ghi. POST commit chỉ gửi mã phiên, phiên bản xem trước và khóa xác nhận. GET theo mã phiên để đối soát. Mọi route kiểm tra chủ phiên, phạm vi ERP, quyền từng loại, nguồn cho thao tác ghi và không cache. Không tăng giới hạn JSON chung 16 KiB.
- Migration cộng thêm bảng phiên, phần tải, dòng tạm, lỗi và biên nhận bằng InnoDB. Khóa duy nhất theo chủ phiên và khóa yêu cầu, theo phiên và chỉ số phần, theo phiên và trang tính và dòng gốc. Chỉ mục tra mã chuẩn hóa, nhóm phiếu và dòng lỗi. Dùng bảng khóa phụ cho nhiều loại mã trùng nếu cần. Biên nhận duy nhất theo phiên, liên kết thao tác ERP và tài liệu đã tạo. Không lưu nội dung tệp trong log, sessionStorage hoặc biên nhận.
- Phần nhị phân nằm ngoài webroot theo mã ngẫu nhiên, ghi tệp tạm rồi đổi tên an toàn. Đối chiếu phần đã có sau sự cố. Giới hạn dung lượng mỗi người và toàn hosting. Chỉ giữ một tác vụ xử lý trên mỗi phiên bằng khóa thuê có phiên bản, hết hạn có thể nhận lại, từ chối kết quả từ tiến trình cũ. Dọn tệp, dòng và lỗi sau 24 giờ không hoạt động bằng tác vụ định kỳ, bỏ qua phiên có khóa đang ghi. Giữ biên nhận tối thiểu theo chính sách lịch sử ERP. Phiên hết hạn không được tạo lại bằng lệnh commit cũ.

## Kiểm tra và ghi nguyên tử

Luồng chính đi qua tải lên → đọc → kiểm tra → có lỗi hoặc sẵn sàng → đang ghi → thành công. Nhánh phụ gồm hủy, hết hạn, cần kiểm tra lại và thất bại có thể thử lại.

- Đọc ZIP/XML có giới hạn số ô, chuỗi dùng chung, kích thước giải nén và thời gian. Từ chối macro, công thức, tệp sai mẫu và dữ liệu quá giới hạn an toàn. Không nạp toàn bộ trang tính vào bộ nhớ. Nếu parser phải khởi động lại thì đọc lại từ đầu, đối chiếu dòng đã lưu và bỏ qua phần hoàn tất. Kiểm tra ZIP độc lập với giới hạn dòng cũ.
- Lưu tọa độ Excel gốc, bỏ dòng trống. Sau khi đọc đủ, kiểm tra xuyên lô bằng các khóa đã chuẩn hóa theo quy tắc DB, ghi lỗi cả hai dòng trùng. Gom phiếu trước khi áp dụng nghiệp vụ. Tra cứu theo tập khóa với SQL có giới hạn. Chỉ cấp phiên bản xem trước khi đã kiểm tra hết, không lỗi và dữ liệu ERP vẫn cùng revision. Ràng buộc phiên bản với tài khoản, loại, nội dung, trường nhập tay và phiên bản quy tắc.
- Khi xác nhận, nhận quyền xử lý phiên bằng cập nhật có điều kiện. Trong cùng giao dịch ghi ERP, khóa theo thứ tự chuẩn của hệ thống, kiểm tra biên nhận, khóa phiên, kiểm tra lại quyền, phiên bản và dữ liệu liên quan trước khi ghi. Nếu khác, trả 409 và yêu cầu xem lại. Dùng cùng connection cho tất cả lệnh ghi, kể cả lịch sử, tồn, mã nhóm, biên nhận và trạng thái hoàn tất. Chia câu SQL theo kích thước, duy nhất một COMMIT. Không commit từng lô hoặc dùng thao tác xóa bù.
- Nếu chết tiến trình, tra biên nhận và khóa phiên sau khi giao dịch cũ kết thúc. Chỉ thử lại khi xác định chưa commit. Mất phản hồi sau commit trả đúng biên nhận cũ. Hai tab cùng xác nhận không được tạo thêm tác động. Cùng tệp trên cùng tài khoản và loại đang xử lý sẽ mở lại phiên hiện có. Nếu đã nhập, hiện biên nhận và yêu cầu xác nhận rõ khi chủ ý tạo lần nhập mới, đặc biệt với kho. Không coi hash tệp là quyền ghi.
- Thử lại tối đa ba lần với khoảng chờ tăng dần cho lỗi mạng tạm thời khi upload và validate. Dừng khi mất quyền, sai tệp hoặc có lỗi nghiệp vụ. Không tự gửi lại thao tác ghi chưa rõ kết quả.

## Đo lường và phát hành

Mục tiêu thử nghiệm 20 MB, 50.000 dòng, phần tải 512 KiB và lô kiểm tra 500 dòng. Giới hạn có cấu hình riêng từng loại theo bộ nhớ, thời gian request, khóa ERP, dung lượng và gói MySQL. Chia upload không rút ngắn giao dịch cuối. Chỉ bật mức được đo an toàn. Nếu chưa đạt thì giảm mức công bố, chặn trước ghi và nêu rõ nguyên nhân. Không tự chuyển sang ghi một phần.

Kiểm thử trên DB cô lập với tệp 734 dòng, mốc 499/500/501, 999/1.000/1.001, 1.999/2.000/2.001, 15.000 và 50.000, file trên 1 MiB, giới hạn byte ±1, dòng sai cuối, trùng xuyên lô, nhóm đan xen, mất mạng và hết quyền. Tiêm lỗi giữa từng loại ghi, trước và sau commit, khởi động lại, hai tab, dọn phiên và thay đổi dữ liệu đồng thời. So sánh bảng nghiệp vụ, tồn, lịch sử và báo cáo trước/sau. Đo p95, bộ nhớ đỉnh, thời gian khóa, ảnh hưởng thao tác thường và website trên Cloud. Không thử tải production.

Bật theo loại bằng cờ sau CI, kiểm tra migration, backup phục hồi và smoke. Trước rollback, chặn phiên mới, chờ giao dịch kết thúc, đối soát biên nhận, tắt cờ. Giữ bảng bổ sung, kiểm tra tương thích manifest của bản cũ trước phát hành. Rollback ứng dụng không đảo dữ liệu đã nhập. Chọn thư viện đọc theo luồng, tên bảng, lịch chạy dọn và kích thước SQL dựa trên kiểm thử khi lập kế hoạch.

## Bổ sung sau rà soát

- Đề xuất khi sửa phiếu kho nháp cũ vượt 1.000 dòng, giữ mã và kiểm tra revision của phiếu gốc, cập nhật tối đa 1.000 dòng đầu, tạo các nháp tiếp theo trong cùng giao dịch. Phải có cả quyền sửa và tạo, hiển thị rõ số nháp và chưa cộng tồn. Nếu thiếu quyền thì từ chối toàn bộ. Tạo phiếu kho mới vẫn dùng luồng cập nhật ngay. Không thay đổi nghiệp vụ xử lý nháp sau khi nhập.
- Phiên kho gắn với chế độ tạo hoặc sửa, ID và revision phiếu đích hoặc mã biểu mẫu mới, dấu vân tay phần nhập tay và tệp. Lưu bản chụp biểu mẫu ở dữ liệu tạm phía server. Khi mở lại, cho xem đúng biểu mẫu của phiên. Nếu khác đích, không dùng chung phiên, cảnh báo trùng trước khi tạo riêng. Tab thứ hai không thể thay biểu mẫu của phiên đã khóa.
- Tiêu chí đề xuất trên Cloud ở cùng tải, cùng dữ liệu, đo cả khi có một lần nhập lớn. p95 thao tác ERP thường dưới 2 giây, p95 trang công khai tăng tối đa 10% so với mốc nền, không có lỗi chờ khóa hoặc 5xx phát sinh. Thời gian giữ khóa ghi chung dưới 2 giây và tổng thời gian ghi dưới một nửa timeout thấp nhất đã xác minh. Thử cả trường hợp hai phiên tranh chấp, xếp hàng ghi theo phạm vi ERP. Nếu chưa đạt, tối ưu ghi theo tập hoặc giảm trần từng loại và báo lại số đo. Mốc tải 100× cần bằng chứng riêng, không suy từ Cloud sang hosting.
