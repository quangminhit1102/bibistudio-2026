import test from "node:test";
import assert from "node:assert/strict";
import { xlsx } from "../dist/erp/reports/excel.js";
import { parseSheet, customerIntent, templates } from "../dist/erp/sheet-import/sheet.js";
import { readJob } from "../dist/erp/excel-jobs/reader.js";
const old = [
  "Mã khách",
  "Tên khách",
  "Loại khách",
  "VAT",
  "Điện thoại",
  "Email",
  "Địa chỉ",
  "Người đại diện",
  "Ghi chú",
];
const headers = [...old, "Tên công ty", "Địa chỉ công ty", "Mã số thuế", "Email nhận hóa đơn"];
const base = ["K1", "Nhà sách Mây", "Nhà sách", "Có", "", "shop@example.com", "Cửa hàng", "", ""];
const full = [
  ...base,
  "Công ty Mây",
  "Trụ sở",
  "0012345678",
  "a@example.com; b@example.com, A@example.com",
];
for (const read of [parseSheet, readJob]) {
  const parse = (h, row) => read("customers", xlsx({ "Khách hàng": [h, row] }));
  test(read.name + " preserves legacy and separates invoice data", async () => {
    for (const h of [old, headers]) assert.deepEqual((await parse(h, base)).errors, []);
    const grid = await parse(headers, full);
    assert.deepEqual(grid.errors, []);
    const c = customerIntent(grid.rows[0].values).changes;
    assert.deepEqual(
      [c.companyName, c.billingAddress, c.taxCode, c.email, c.address, c.invoiceEmails],
      [
        "Công ty Mây",
        "Trụ sở",
        "0012345678",
        "shop@example.com",
        "Cửa hàng",
        "a@example.com, b@example.com",
      ],
    );
  });
  test(read.name + " rejects missing headers and reports exact invoice cells", async () => {
    await assert.rejects(parse(old, full));
    await assert.rejects(parse(headers.slice(0, 12), base));
    const grid = await parse(headers, [
      ...base,
      "x".repeat(256),
      "y".repeat(1001),
      123,
      "ok@example.com; invalid",
    ]);
    for (const column of headers.slice(9))
      assert.ok(
        grid.errors.some((e) => e.column === column && e.row === 2),
        column,
      );
  });
}
test("customer download template", () => assert.deepEqual(templates.customers.headers, headers));
