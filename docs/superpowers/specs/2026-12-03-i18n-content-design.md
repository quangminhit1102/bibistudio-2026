# Thiết kế: nội dung sản phẩm và blog tiếng Anh trên production

## Mục tiêu
- Khách nước ngoài đọc được sản phẩm và blog bằng tiếng Anh, để hiểu thêm về Việt Nam.
- Tiếng Việt bắt buộc, tiếng Anh tùy chọn.

## Dữ liệu (migration nội dung 006)
- `posts` thêm: `title_en`, `excerpt_en`, `content_en`, `seo_title_en`, `seo_description_en`, mặc định để trống.
- `content_categories` thêm `name_en` (Cảm hứng, Cẩm nang, Hướng dẫn).
- Điền bản dịch đã duyệt cho 74 sản phẩm, 11 bài viết và 3 danh mục. Chỉ ghi vào ô EN đang trống (khớp theo slug), không bao giờ ghi đè. Chạy lại nhiều lần vẫn an toàn.
- Rollback: bản cũ vẫn chạy được với các cột mới.

## Admin
- Form bài viết có thêm tab EN (giống sản phẩm). Để trống vẫn lưu được.
- Danh mục blog có thêm ô tên tiếng Anh.
- Admin vẫn bằng tiếng Việt.

## Trang công khai
- Bài có bản tiếng Anh: `/en/blog/<slug>` hiện tiếng Anh, có hreflang vi/en, có trong sitemap EN, Google được index.
- Bài chưa có bản tiếng Anh (cách A): vẫn hiện trong danh sách EN, kèm nhãn "In Vietnamese". Bấm vào thì đọc bản tiếng Việt, bản EN để noindex.
- `/en/blog` được index khi có ít nhất 1 bài có bản tiếng Anh.
- Tự chuyển ngôn ngữ lần đầu: blog không còn bị loại trừ. Trình duyệt không phải tiếng Việt sẽ sang `/en` nếu bài đó có bản tiếng Anh.
- Sản phẩm: sau khi điền dữ liệu, trang EN tự đủ điều kiện index theo quy tắc hiện có (cần tên và mô tả tiếng Anh).

## Bản dịch
- 11 bài, giọng văn kể chuyện về văn hóa Việt Nam, tiếng Anh kiểu Mỹ. Giữ nguyên tên riêng như phố cổ, bánh mì, áo dài, có giải thích ngắn khi cần.
- Riêng sản phẩm bạn đã sửa tiếng Việt trên admin thì dịch lại theo bản mới.
- Bảng VN | EN chỉ để tham khảo, không chặn merge: Minh đã giao toàn quyền merge lúc 2026-12-03 21:32 (“tôi cho bạn toàn quyền, tới khi deploy thì hay hỏi tôi”). Trước khi deploy vẫn phải hỏi Minh.

## Ngoài phạm vi
- Không đổi URL (slug dùng chung cho hai thứ tiếng).
- Không dịch admin.
- Không bắt buộc bản tiếng Anh cho bài mới.

## Phát hành
- Gồm 1 PR và 1 lần deploy. Trước khi deploy, bạn cài lại hosting tools (gói giống hôm nay).
- Kiểm tra trước khi merge: `npm run check`, test i18n, blank-site; bản tiếng Việt phải giữ nguyên.
