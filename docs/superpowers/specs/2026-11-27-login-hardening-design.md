# Mật khẩu và khóa đăng nhập

Thiết kế hành vi được người dùng duyệt ngày 27/11/2026. Phạm vi hiện tại: triển khai và kiểm chứng local; chưa phát hành production.

## Hành vi đã duyệt
- Mật khẩu mới tối thiểu 12 ký tự, có chữ hoa/thường, số, ký tự đặc biệt; từ chối mật khẩu phổ biến hoặc chứa username.
- Mọi tài khoản hiện có, gồm Master Admin, phải đổi mật khẩu sau lần xác thực tiếp theo. Trước đó chỉ được đổi mật khẩu hoặc đăng xuất; backend chặn API quản trị.
- Tài khoản không phải Master Admin: 5 lần sai liên tiếp thì khóa vô thời hạn tới khi Admin mở khóa.
- Master Admin: lần sai thứ 5 khóa 1 phút. Sau khi hết khóa, mỗi lần sai tiếp theo khóa lần lượt 5 phút, 15 phút, 1 giờ; tiếp tục sai vẫn khóa 1 giờ.
- Request trong thời gian khóa không tăng bộ đếm, không gia hạn khóa. Xác thực đúng sau khi hết khóa đặt lại bộ đếm/mức khóa.
- Master Admin được tự đổi mật khẩu sau xác thực. Người khác vẫn không được sửa Master Admin hoặc thay đổi quyền của tài khoản đó.
- Đổi mật khẩu thu hồi phiên cũ, yêu cầu đăng nhập lại. Backend lưu trạng thái MySQL, kiểm tra quyền và ghi audit.

## Cách tiếp cận
Đã chọn khóa thủ công cho tài khoản thường, khóa tăng dần cho Master Admin. Hai phương án không chọn: tự mở mọi tài khoản (không đúng yêu cầu); khóa Master Admin vô thời hạn (không có người mở khóa).
Giữ Express/MySQL/bcrypt hiện tại; không thêm Redis hay dịch vụ xác thực. Bộ đếm DB thay vì memory để tồn tại qua restart và dùng chung giữa các worker.

## Quyết định kỹ thuật để triển khai
- Phân biệt Master Admin bằng is_master, không dựa trên username hoặc role Admin. Mở khóa dùng permission account.unlock; mặc định chỉ full-access Admin có quyền, có thể cấp qua RBAC.
- Khóa đăng nhập khác active/inactive. Mở khóa không kích hoạt tài khoản đã ngừng hoạt động.
- Giữ giới hạn 72 byte UTF-8 của bcrypt; không trim, cắt ngắn hoặc normalize mật khẩu trước khi hash. Tối thiểu tính theo Unicode code point; không tính whitespace là ký tự đặc biệt. Danh sách chặn cục bộ, có version và nguồn/giấy phép được xác minh, không gửi mật khẩu tới dịch vụ ngoài.
- Chính sách mới kiểm tra khi tạo/đổi mật khẩu, không áp vào đầu vào login khiến mật khẩu cũ không thể xác thực.
- Tách challenge đổi mật khẩu khỏi access/refresh token quản trị. Challenge ngẫu nhiên, hash trong DB, cookie HttpOnly, hết hạn 10 phút, dùng một lần, ràng buộc user và auth_version. Không được cấp API quản trị hay refresh thành phiên thường.
- Phiên đã tồn tại cũng bị chặn khi tài khoản chưa hoàn thành chính sách mới. Không chỉ dựa vào claim trong JWT cũ.
- Khóa thường chỉ chặn đăng nhập mới; không tự đăng xuất một phiên hợp lệ do người ngoài cố tình nhập sai. Việc bắt buộc đổi mật khẩu và đổi mật khẩu có cơ chế chặn/thu hồi riêng.
- Lưu trạng thái và audit trong transaction, serialize bằng khóa user; không rollback bộ đếm chỉ vì HTTP trả lỗi.
- Không báo tài khoản tồn tại qua lỗi sai mật khẩu. Thông báo thời gian khóa cần hành vi tương đương cho username không tồn tại; không tiết lộ lý do inactive/deleted.

## Ràng buộc vận hành
Migration hiện chỉ chấp nhận CREATE TABLE: thêm bảng trạng thái riêng, không sửa checksum migration cũ. Thiếu dòng trạng thái đồng nghĩa chưa đạt policy mới; khởi tạo an toàn dưới khóa user.
Không tự miễn yêu cầu đổi mật khẩu cho bibi_release_probe. Trước production phải chuẩn bị cơ chế đổi credential probe và đồng bộ cấu hình bí mật, hoặc trình duyệt ngoại lệ rõ ràng; probe vẫn không có role/quyền quản trị.
Rollback về code cũ có thể bỏ qua khóa/mật khẩu mới dù bảng DB tương thích. Chặn rollback không tương thích; trước production phải có bản rollback giữ đầy đủ enforcement đã kiểm thử. Không coi restore DB làm rollback mặc định vì sẽ mất dữ liệu mới.

## Bằng chứng nghiệm thu
Unit, MySQL integration, HTTP và UI chứng minh ngưỡng 5 lần, lịch khóa, request đồng thời, đổi mật khẩu bắt buộc, thu hồi token, RBAC unlock, Master Admin protection và deploy probe. Không báo hoàn tất nếu chỉ test mock hoặc build thành công. Không sửa dữ liệu/credential production trong đợt local.
