# ERP Excel Import Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Nhập trọn một tệp cho khách hàng, sản phẩm, bảng giá, phiếu mua hàng hoặc nhập kho, có thể tiếp tục sau gián đoạn.

**Architecture:** React gửi từng phần, Express kiểm tra theo lô và lưu tiến độ trong MySQL. Chỉ sau một lần xác nhận mới ghi dữ liệu nghiệp vụ trong một giao dịch InnoDB cùng biên nhận.

**Tech Stack:** TypeScript, React, Express, mysql2, Node test, Vitest, Playwright.

**Spec:** docs/superpowers/specs/2026-12-31-erp-excel-batches-design.md · d609572. Giữ bản sửa 26738bd cho API cũ.

## Global Constraints

- Chỉ .xlsx, giữ quyền, lịch sử, mẫu, mã gốc, chính sách X và VAT. Không thay đối chiếu báo cáo, dán ô hoặc website.
- Thử nghiệm 20 MB (20.000.000 byte), 50.000 dòng, 512 KiB/phần, 500 dòng/lô, 50 dòng/trang. Công bố giới hạn theo loại sau khi đo. Giữ JSON chung 16 KiB.
- Không tách phiếu mua hàng. Kho tối đa 1.000 dòng/chứng từ. Không ghi nghiệp vụ khi kiểm tra. Chỉ một COMMIT cho toàn bộ lần nhập.
- Thử lại tối đa 3 lần cho tải và kiểm tra, dọn sau 24 giờ không hoạt động. Không ghi lại khi chưa xác định kết quả.
- Không sửa migration 009 hoặc phát hành production trong quá trình làm. Chỉ dùng DB cô lập và dữ liệu giả cho CI.
- Trong các nhiệm vụ backend, J là backend/src/erp/excel-jobs, T là backend/test. U là src/features/admin/erp/excel-jobs. Mỗi lệnh chạy từ gốc repo. Chạy npm run build --prefix backend trước mỗi lượt test backend. Mỗi commit chỉ chứa tệp của nhiệm vụ tương ứng, thêm [skip deploy].

## Review Focus

1. Mất phản hồi sau COMMIT, hai tab cùng xác nhận chỉ sinh một biên nhận.
2. Mã Excel và mã ERP khác nhau trỏ đến cùng bản ghi ở hai lô.
3. Cùng tệp kho nhưng khác phiếu đích hoặc khác trường nhập tay.
4. Phiên hết hạn đúng lúc đang ghi, tiến trình cũ quay lại sau khi mất khóa.
5. Phiếu có các dòng cách xa nhau, một lỗi ở cuối không được tạo phiếu thiếu dòng.

---

### 1. Lưu phiên và tương thích ERP9

Tạo backend/excel-migrations/001_jobs.sql, J/schema.ts, J/store.ts, T/erp-excel-store.test.mjs. Đóng gói qua scripts/build.mjs. Đọc backend/src/content/schema.ts và ops/content-metadata.cjs.

- [ ] Viết test «giữ nguyên schema ERP9» kiểm tra `assert.deepEqual(after.content,before.content)`, ERP9 cũ vẫn đọc ghi được sau khi thêm bảng. Kiểm tra cài hai lần, sai checksum và DB thiếu bảng khi cờ bật.
- [ ] Chạy `node --test backend/test/erp-excel-store.test.mjs`, xác nhận thiếu schema.
- [ ] Tạo migration bổ sung có phiên bản và checksum riêng, chạy qua CLI bảo trì J/migrate.ts trên DB cô lập. Không cấp DDL cho runtime. Nếu kiểm tra fingerprint bản cũ không đạt, dừng bật tính năng cho đến khi có bản tương thích.
- [ ] Tạo bảng phiên, phần, dòng, khóa tra cứu, lỗi và biên nhận. Đặt unique theo chủ + khóa tạo, phiên + phần, phiên + sheet + dòng, phiên + biên nhận. Lưu mã phiên, loại, chủ, hash, trạng thái, mốc, hạn, phiên bản lease, revision và snapshot biểu mẫu. Duy trì biên nhận độc lập khi dọn phiên.
- [ ] Xuất `openJob(c:PoolConnection,input:OpenJob):Promise<Job>` và `claim(c:PoolConnection,id:string,version:number):Promise<Lease>`. Khóa riêng theo loại, chủ và đích. Kiểm tra `assert.notEqual(jobForDraftA.id, jobForDraftB.id)` và từ chối lease cũ.
- [ ] Chạy lại suite trên, yêu cầu tất cả đạt. Commit «Store resumable workbook jobs alongside ERP9».

### 2. Upload và tiếp tục

Tạo J/routes.ts, J/parts.ts, J/cleanup.ts, T/erp-excel-upload.test.mjs. Gắn vào backend/src/erp/routes.ts trước route chung, kiểm tra backend/src/http/security.ts. Prefix /api/erp/excel-jobs.

- [ ] Viết test «gửi lại một phần» với `assert.equal(saved.bytes,524288)`, cùng chỉ số khác hash trả 409. Kiểm tra 524289 byte, thiếu phần, sai nguồn, tài khoản khác, quyền bị rút, hết quota, crash sau đổi tên, cleanup 24 giờ bỏ qua phiên đang ghi.
- [ ] Chạy `node --test backend/test/erp-excel-upload.test.mjs`, kỳ vọng route chưa có.
- [ ] POST tạo, GET theo id và liệt kê phiên của chính mình, PUT /:id/parts/:index, POST /:id/cancel. Kiểm tra auth, quyền loại, Origin và header tùy chỉnh trước đọc binary. GET trả mốc, phần thiếu và giới hạn. Dùng SHA-256 từng phần và toàn tệp, tên ngẫu nhiên ngoài webroot, quota người và máy chủ đặt trước, đối chiếu byte khi khôi phục. Hủy và ghi tranh chấp qua phiên bản trạng thái.
- [ ] Cài `openWorkbook(job:Job):Promise<Readable>` chỉ khi đủ phần và khớp hash. Tác vụ dọn định kỳ dùng khóa và xóa từng nhóm nhỏ. Khi phiên hết hạn trả 410, vẫn tra được biên nhận đã ghi.
- [ ] Chạy lại suite, kiểm tra 401/403/409/413/410 và không lộ nội dung. Commit «Resume authenticated Excel uploads».

### 3. Đọc và kiểm tra toàn tệp

Tạo J/reader.ts, J/validate.ts, J/issues.ts, T/erp-excel-validation.test.mjs. Dùng lại quy tắc trong backend/src/erp/import/{archive,workbook,xml-cells}.ts và backend/src/erp/sheet-import/{sheet,write,prices}.ts.

- [ ] Viết test «lỗi xuyên lô» với `assert.deepEqual(duplicateRows,[2,502])` cho SKU, barcode, cặp mã bí danh, và nhóm phiếu cách dòng. Thử 734 dòng, lỗi cuối, số 0 đầu, dòng trống, macro, công thức, file nén bất thường và nhóm 1.001 dòng.
- [ ] Chạy `node --test backend/test/erp-excel-validation.test.mjs`, kỳ vọng thiếu hàm kiểm tra.
- [ ] Cài `validateNext(job:Job,lease:Lease):Promise<Progress>` qua POST /:id/validate. Đọc XML theo luồng, chặn số ô, độ dài chuỗi, thời gian và dung lượng giải nén theo chính sách đã đo. Không đổi trần cho API cũ. Ghi tọa độ gốc và mốc trong cùng giao dịch tạm. Khi khởi động lại đọc lại phần cần thiết, không đếm hai lần.
- [ ] Sau khi đủ dòng, tra cứu theo tập khóa chuẩn hóa, đánh dấu cả hai dòng trùng. Gom nhóm phiếu trước kiểm tra nghiệp vụ. Kiểm tra giá mặc định, X, 0, VAT, SKU, mã KH, trạng thái hoạt động, mã nhóm đã dùng và phiên bản dữ liệu. Revision thay đổi giữa lô buộc kiểm tra lại.
- [ ] GET /:id/rows, /:id/errors và /:id/errors.xlsx. Trả dòng lỗi và số lỗi riêng, phân trang 50, xuất văn bản an toàn theo luồng. Chỉ tạo previewVersion cho tệp sạch, gắn chủ, nội dung, phiên bản quy tắc và biểu mẫu. Kiểm tra `assert.equal(invalid.previewVersion,null)`.
- [ ] Chạy lại suite, xác minh bảng nghiệp vụ bất biến. Commit «Validate across Excel batches before preview».

### 4. Giao dịch và đối soát

Tạo J/commit.ts, J/adapters.ts, T/erp-excel-commit.test.mjs. Dùng backend/src/erp/{transaction,workspace,sheet-import/write}.ts.

- [ ] Viết test «một lần xác nhận» với `assert.deepEqual(snapshotAfterFailure,snapshotBefore)`, `assert.equal(receipts.length,1)` sau hai tab, mất phản hồi, rút quyền, thay đổi revision và lỗi giữa các lô cho bốn loại ngoài kho.
- [ ] Chạy `node --test backend/test/erp-excel-commit.test.mjs`, kỳ vọng thiếu commit.
- [ ] POST /:id/commit chỉ nhận previewVersion và key. Dùng `commitJob(ctx:EngineContext,actor:AuthPrincipal,command:CommitJob):Promise<Receipt>` với withErpWrite. Kiểm tra biên nhận, quyền, trạng thái, phiên bản và dữ liệu dưới khóa đúng thứ tự. Nếu stale trả 409. Chặn hủy sau khi nhận quyền ghi.
- [ ] Chạy từng nhóm SQL cùng AuthorizedErpTransaction. Dùng writeSheet cho danh mục và phiếu nháp nguyên nhóm, applyPrices cho ô thay đổi với khóa thao tác riêng ổn định. Giữ lịch sử và audit, bỏ qua ô giữ nguyên. Ghi biên nhận và trạng thái trong cùng giao dịch. Không gọi API con. Nếu tiến trình chết, đợi khóa được giải phóng, đối chiếu biên nhận trước khi cho xác nhận lại.
- [ ] Chạy lại suite và `node --test backend/test/erp-{price-http,sales-http,sheet-import}.test.mjs`. Xác minh phiếu nháp không tác động kho hay doanh thu. Commit «Commit one ERP workbook exactly once».

### 5. Nhập kho và chỉnh nháp cũ

Tạo J/stock.ts, T/erp-excel-stock.test.mjs. Tách phần ghi của backend/src/erp/inventory/write.ts để dùng lại cùng transaction.

- [ ] Viết test «2.350 dòng» kiểm tra `assert.deepEqual(sizes,[1000,1000,350])`. Lỗi chứng từ cuối giữ nguyên tồn và lịch sử. Thử SKU trùng dòng tay, nháp thay revision, thiếu quyền tạo, khác phiếu cùng file.
- [ ] Chạy `node --test backend/test/erp-excel-stock.test.mjs`, xác nhận chưa có adapter.
- [ ] Cài `applyStockJob(c:AuthorizedErpTransaction,job:Job):Promise<string[]>`. Ghép dòng tay trước, kiểm tra lại ngày, lý do và mã hàng. Tạo mới cập nhật kho ngay. Sửa nháp giữ ID đầu, tạo thêm nháp nếu cần với cả hai quyền, không cộng tồn. Ràng buộc cùng mã lần nhập, trả danh sách mã chứng từ trong Receipt.
- [ ] Chạy lại suite, xác minh một giao dịch cho mọi chứng từ. Commit «Preserve stock document boundaries during imports».

### 6. Giao diện chung

Tạo U/{client.ts,useExcelJob.ts,Dialog.tsx,dialog.css}, tests/admin/erp-excel-jobs.test.tsx. Kết nối src/features/admin/erp/{sheet-import/index.tsx,inventory/Editor.tsx,Workbook.tsx} và src/lib/admin-http.ts.

- [ ] Viết test «tiếp tục sau tải lại» kiểm tra `expect(uploadedParts).toEqual([2,3])` khi đã có phần 0,1. Kiểm tra dừng sau 3 retry, mất phản hồi không gửi lại commit, khóa xác nhận khi có lỗi, tất cả giá giữ nguyên, khôi phục đúng nháp và phân trang.
- [ ] Chạy `node_modules/.bin/vitest run --config vitest.admin.config.ts tests/admin/erp-excel-jobs.test.tsx`, xác nhận thiếu dialog.
- [ ] Tạo `useExcelJob(kind:Kind,target?:StockTarget):ExcelJobController`. Tính hash tăng dần, gửi File.slice, thử lại lỗi tạm thời sau 1/2/4 giây cho upload và validate. Tiếp tục qua GET, chỉ giữ mã phiên phía client. Không tự động tạo phiên mới nếu đã có biên nhận.
- [ ] Dựng trạng thái tải, kiểm tra, lỗi, xem trước, gián đoạn, đối soát và hoàn tất. Hiện tác động kho, số phiếu, dòng lỗi, tệp lỗi, liên kết chứng từ. Không hứa xử lý nền. Giữ đường cũ khi tắt cờ. Kiểm tra focus, bàn phím, aria-live và ảnh sáng/tối tại 390/768/1366 px.
- [ ] Chạy lại suite và `node_modules/.bin/vitest run --config vitest.admin.config.ts tests/admin/erp- --maxWorkers=1 --testTimeout=25000`. Commit «Unify five ERP Excel import screens».

### 7. Đo tải và điều kiện mở tính năng

Tạo scripts/erp-excel-benchmark.mjs, backend/test/erp-excel-boundaries.test.mjs, docs/erp-excel-operations.md. Dùng fixture cô lập, khóa đích thử nghiệm và từ chối URL production.

- [ ] Viết test «trần theo loại» với `assert.equal(allowed(limit+1),false)`. Thử các mốc 499/500/501, 999/1000/1001, 1999/2000/2001, 15000, 50000, trên 1 MiB và dung lượng tối đa ±1 byte. Đo cả hai phiên tranh chấp.
- [ ] Chạy `node --test backend/test/erp-excel-boundaries.test.mjs`, mong thiếu chính sách trần.
- [ ] Chạy `node scripts/erp-excel-benchmark.mjs --fixture isolated` đo bộ nhớ, thời gian upload, validate, giao dịch, khóa và p95 có/không có nhập. Chỉ chấp nhận p95 ERP dưới 2 giây, website tăng tối đa 10%, không phát sinh 5xx hoặc lock timeout, khóa chung dưới 2 giây và ghi dưới nửa timeout thấp nhất đã xác minh. Mức 100× báo riêng.
- [ ] Cấu hình trần riêng theo kết quả, giữ tắt loại chưa đủ bằng chứng. Chạy lại test biên, build, regression, CI hiện có. Lưu lệnh, SHA, kết quả và ảnh thật tách khỏi mockup. Nếu không đạt, báo giới hạn đo được.
- [ ] Kiểm tra restore, phiên bị bỏ dở, tắt cờ, dừng tạo phiên, đối soát và chạy bản cũ trên bản sao. Ghi runbook dọn tệp và rollback không xóa dữ liệu đã nhập. Commit «Gate ERP Excel imports on measured limits».
