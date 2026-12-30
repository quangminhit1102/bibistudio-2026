# Kế hoạch triển khai ERP A

**Mục tiêu** Xóa trực tiếp trên React và Express, kiểm tra giao dịch MySQL bằng fixture độc lập. Không thay đổi schema 009 đã phát hành.

1. Viết test đỏ cho POST /api/erp/records/direct với {rows:[{kind:"items"|"customers"|"orders",id,revision}],token?}. Xem trước trả {details:[{kind,id,revision,name,code,block,stock?,orders?,subtotal?,total?,vat?,status?,visible?}],token,hold?}. stock, subtotal, total, vat là chuỗi decimal. orders là số đếm. Xác nhận trả {saved:true,replayed?:true}.
2. backend/src/erp/direct-delete.ts điều phối withErpWrite, kiểm tra quyền và phiên bản dữ liệu, khóa, ký preview, kiểm tra lại, audit. transitions.ts dùng chung transaction khi đảo doanh thu và chỉnh kho.
3. direct-master.ts kiểm tra nguồn, nháp, số dư và liên kết lịch sử. Chuyển liên kết và xóa danh mục gốc trong transaction. direct-order.ts kiểm tra các trạng thái, chỉ đảo báo cáo một lần và giữ nguyên tồn, xử lý khóa ngoại và xóa phiếu.
4. src/features/admin/erp/Deletion.tsx dùng chung modal xác nhận, gắn danh sách và chi tiết, cập nhật cache. Loại menu thùng rác, giữ chuyển hướng URL cũ.
5. Kiểm tra npm run build --prefix backend, node --test backend/test/erp-direct*.test.mjs trên DB độc lập, TypeScript, kiểm thử UI, Chromium desktop/tablet/mobile. Lưu ảnh, bản review chạy được và báo cáo. Kiểm tra trước phát hành riêng với backup đã restore. Không down-migrate dữ liệu đã xóa.

6. Kiểm thử bán thiếu, bán từ tồn 0, giảm lượng bán, hủy, nhập Excel Q7, chặn trả hàng về mã lịch sử và dựng lại số dư sau xóa.
