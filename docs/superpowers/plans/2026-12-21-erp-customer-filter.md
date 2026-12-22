# ERP Customer Tax Code and Sales Filter Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Lưu mã số thuế trong hồ sơ và lọc phiếu bán theo đúng khách ERP.

**Architecture:** Dùng cột JSON customers.extra, kiểm tra phiên bản và lịch sử hiện có. Đọc danh sách khách từ phiên bản hiện hành của phiếu, lọc trên máy chủ trước phân trang.

**Tech Stack:** Node 24, TypeScript, Express, mysql2, Zod, React Query, Vitest, node:test.

**Spec:** [Thiết kế đã duyệt](../specs/2026-12-21-erp-customer-filter-design.md)

## Global Constraints

- Giữ migration 009, dữ liệu Website, VAT, XLSX và bản in cũ. Chỉ chạy DB thử nghiệm cô lập.
- Dùng nhánh codex/erp-customer-filter, commit theo đường dẫn. Kiểm tra Node 24 trước khi chạy lệnh.

## Review Focus

- Thiếu trường khi sửa giữ mã cũ, trống hoặc null xóa mã.
- JSON có dữ liệu riêng giữ nguyên, sai kiểu thì hủy giao dịch ghi mã.
- Mã có số 0 đầu giữ nguyên qua xác nhận, lưu và lịch sử.
- Khách trùng tên hoặc đã ngừng vẫn chọn được từ phiếu, mỗi ID một lựa chọn.
- Đổi bộ lọc hoặc mất quyền xuất không tải CSV của lựa chọn cũ.

---

### Task 1: Hồ sơ khách ERP

**Files:** backend/src/erp/customers/{contracts,lifecycle,preview,read,tabs,write}.ts, src/features/admin/erp/customers/{api.ts,Editor.tsx,Profile.tsx}, backend/test/erp-customer-{contracts,write,http}.test.mjs, tests/admin/erp-customer-{editor,profile}.test.tsx.

**Interfaces:** parseIntent nhận changes.taxCode?: string | null. Hồ sơ và lịch sử trả taxCode: string | null. Dùng giao dịch và quyền sửa hiện hành.

- [x] Thêm test chuẩn hóa và giới hạn trong erp-customer-contracts.test.mjs.

```js
test("tax code preserves zeros and distinguishes clear from omission", () => {
  assert.equal(parseIntent(create({ taxCode: " 001-02 " })).changes.taxCode, "001-02");
  for (const taxCode of [" ", null]) assert.equal(parseIntent(update({ taxCode })).changes.taxCode, null);
  assert.equal(Object.hasOwn(parseIntent(update({ name: "An" })).changes, "taxCode"), false);
  for (const taxCode of ["a".repeat(51), "0\n1", 123]) invalid(update({ taxCode }));
});
```

- [x] Trong test ghi và HTTP, kiểm tra bảo toàn khóa riêng khi sửa và xóa, từ chối JSON mảng, sửa phiên bản cũ hoặc thiếu quyền. Kiểm tra mã trước và sau trong lịch sử, dữ liệu riêng không ra API. Trong test giao diện, kiểm tra nhãn Mã số thuế, giá trị 001-02 ở xác nhận, dấu - ở hồ sơ cũ.
- [x] Chạy `npm --prefix backend run build` và `node --test backend/test/erp-customer-contracts.test.mjs`. Xác nhận API cũ từ chối taxCode.
- [x] Thêm trường tùy chọn trong contracts, kiểm ký tự điều khiển trước trim và tối đa 50 điểm mã sau trim. Dùng JSON_SET/JSON_REMOVE trong write dưới khóa bản ghi, kiểm JSON_TYPE trước khi sửa. Đọc riêng khóa taxCode trong read, lifecycle và tabs, đưa vào diff preview. Giữ giới hạn sửa của khách nguồn Excel.
- [x] Đồng bộ kiểu, nhãn, danh sách trường, kiểm tra và khởi tạo trong api, Editor và Profile. Gửi thay đổi chỉ khi người dùng sửa.
- [x] Chạy lại build và `node --test backend/test/erp-customer-*.test.mjs` trên từng DB, chạy `npm run test:admin -- tests/admin/erp-customer- --maxWorkers=1`. Yêu cầu các ca trên đạt.
- [x] Commit theo danh sách tệp với thông điệp `feat: preserve ERP customer tax codes through review and history`.

### Task 2: Lọc phiếu theo ID

**Files:** backend/src/erp/sales/{contracts,read,routes}.ts, src/features/admin/erp/sales/index.tsx, src/features/admin/erp/sales/CustomerFilter.tsx (mới), backend/test/erp-sales-http.test.mjs, tests/admin/erp-sales.test.tsx.

**Interfaces:** GET /api/erp/sales-orders/customer-options?q=&offset=0 dùng sales.view, trả Page<{id:string,code:string|null,name:string}>. GET /api/erp/sales-orders nhận customerId tùy chọn theo schema id. Dùng cùng đường dẫn danh sách cho PageCsv.

- [x] Tạo hai khách cùng tên, ngừng một khách sau khi lập phiếu, thêm phiếu thiếu ID. Kiểm tra lựa chọn mới nhất, phân trang, ngày, VAT, tổng dòng, quyền xuất và lịch sử. Trong test giao diện kiểm tra chọn, xóa, trang đầu và URL xuất.

```js
assert.deepEqual(filtered.rows.map(row => row.customerId), [customerId]);
assert.equal(new Set(options.rows.map(row => row.id)).size, options.rows.length);
expect(query.get("customerId")).toBe(slip.customerId);
expect(query.get("offset")).toBe("0");
```

- [x] Chạy `npm run test:admin -- tests/admin/erp-sales.test.tsx`, xác nhận thiếu ô lọc Khách hàng.
- [x] Đăng ký customer-options trước /:id. Trong list dùng ROW_NUMBER theo customer_id, thứ tự created_at và id giảm dần trên các phiên bản hiện hành. Chọn dòng đầu rồi tìm mã hoặc tên, sắp ổn định, đọc 26 dòng cho trang 25. Với danh sách thêm điều kiện tham số v.customer_id = ? trước COUNT và LIMIT. Lịch sử độc lập.
- [x] CustomerFilter dùng useSales và React Query theo từ khóa và offset, phân biệt nhãn trùng bằng ID. Trong index đưa ID vào criteria, đặt lại offset và dùng chung truy vấn với CSV. Kiểm tra lại quyền sales.export trên máy chủ.
- [x] Build backend rồi chạy `node --test backend/test/erp-sales-http.test.mjs` trên từng DB. Chạy `npm run test:admin -- tests/admin/erp- --maxWorkers=1` và `node scripts/check.mjs static` với nguồn LF. Yêu cầu mã thoát 0, báo riêng mọi ca bị chặn.
- [x] Commit theo danh sách tệp với thông điệp `feat: filter ERP sales and CSV by exact customer identity`.

## Kết quả kiểm tra cục bộ ngày 22/12/2026

- Đã hoàn thành hai phần tại 2654968 và 4f0d417. Sau rà soát, 2a573e4 chuyển phân trang lịch sử sang số phiên bản để giữ đúng thứ tự khi đồng hồ thay đổi. 5c70455 bổ sung kiểm thử xác nhận mã số thuế, 26 khách trùng tên và thu hồi quyền khi đang xuất CSV.
- Build backend và kiểm tra tĩnh trên bản dùng LF đều đạt. Giao diện ERP đạt 285/285 với giới hạn 20 giây mỗi ca. Tệp từng quá 5 giây đạt 4/4 khi chạy riêng với giới hạn mặc định.
- API bán hàng đạt 10/10 trên mỗi hệ quản trị. Nhóm khách hàng đạt 63/63 trên MariaDB và 62/63 trên MySQL ở lần chạy chung. Nhóm đối soát MySQL đạt 19/19 khi chạy riêng, gồm ca dừng sau đối soát từng trả 409 CUSTOMER_SOURCE. Chưa xác định nguyên nhân lỗi gián đoạn.
