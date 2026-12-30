import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { mapWorkbook } from "../../dist/erp/import/mapping.js";
import { preflightWorkbook } from "../../dist/erp/import/preflight.js";
import { identityCandidates } from "../../dist/erp/import/identity.js";

export function source({
  negative = false,
  reservedCode = null,
  extraOrders = 0,
  extraLines = 0,
  extraCustomers = 0,
  extraReportKeys = 0,
  dual = false,
  zeroReceipts = 0,
} = {}) {
  const S = {
      customers: "Khách Hàng",
      skus: "SP",
      orders: "Lịch Sử Đơn Hàng",
      receipts: "Nhập Kho",
      stock: "Tồn Kho",
    },
    cells = [],
    approval = {
      mappingVersion: "v1",
      approvedBy: "operator fixture",
      customerRows: {},
      businessRows: {},
      exceptions: {},
      skuAliases: {},
      reportOnlyCodes: [],
    };
  const put = (sheet, address, value, type = "inlineStr") =>
    cells.push({ sheet, address, value, type, formula: null, rawPartHash: "a".repeat(64) });
  for (const [col, v] of Object.entries({
    A: "1",
    B: "C1",
    C: "Customer",
    D: "Address",
    E: negative ? "Có" : "Không",
  }))
    put(S.customers, col + "2", v);
  for (const [col, v] of Object.entries({ A: "1", B: "Product", C: "00123", D: "cái", E: "2" }))
    put(S.skus, col + "2", v, col === "E" ? "n" : "inlineStr");
  for (const [col, v] of Object.entries({
    A: "2",
    B: "Reset product",
    C: reservedCode ?? "R",
    D: "cái",
    E: "4",
  }))
    put(S.skus, col + "3", v, col === "E" ? "n" : "inlineStr");
  put(S.skus, "G1", "Customer");
  put(S.skus, "G2", "3", "n");
  put(S.skus, "G3", "0", "n");
  for (const [col, v] of Object.entries({
    A: negative ? "2026-07-01T00:00:00" : "2026-07-02T00:00:00",
    B: "Customer",
    C: "6",
    D: "00123,3,2|",
    E: "1",
  }))
    put(
      S.orders,
      col + "2",
      v,
      col === "A" ? "d" : col === "C" ? "n" : col === "E" ? "b" : "inlineStr",
    );
  for (const [col, v] of Object.entries({
    A: dual ? "2026-07-03T12:30:00" : "2026-07-03T00:00:00",
    B: "Customer",
    C: dual ? "3060001" : "3060000",
    D: "a11,300,2200|8938565196437,200,12000|",
    E: "1",
  }))
    put(
      S.orders,
      col + "25",
      v,
      col === "A" ? "d" : col === "C" ? "n" : col === "E" ? "b" : "inlineStr",
    );
  approval.reportOnlyCodes = ["a11", "8938565196437"];
  approval.exceptions[S.orders + "!25"] = {
    reference: "Minh/Q7/report-only",
    fingerprint: createHash("sha256")
      .update(
        JSON.stringify([
          "source_decision_v2",
          S.orders,
          25,
          null,
          null,
          Array.from({ length: 5 }, (_, j) => {
            const c = cells.find(
              (c) => c.sheet === S.orders && c.address === String.fromCharCode(65 + j) + "25",
            );
            return { value: c.value, type: c.type };
          }),
          false,
          dual ? "2026-07-03T05:30:00.000Z" : "2026-07-02T17:00:00.000Z",
        ]),
      )
      .digest("hex"),
  };
  for (const [col, v] of Object.entries({
    A: "1",
    B: negative ? "2026-07-02T00:00:00" : "2026-07-01T00:00:00",
    C: "00123",
    D: "Product",
    E: "cái",
    F: "5",
  }))
    put(S.receipts, col + "4", v, col === "B" ? "d" : col === "F" ? "n" : "inlineStr");
  put(S.orders, "G2", "DOANH THU THEO KHÁCH HÀNG - 2026");
  put(S.orders, "G3", "Khách hàng");
  put(S.orders, "G4", "Customer");
  put(S.orders, "G5", "Tổng cộng");
  for (let m = 1; m <= 12; m++) {
    put(S.orders, String.fromCharCode(71 + m) + "3", "T" + m);
    put(S.orders, String.fromCharCode(71 + m) + "4", m === 7 ? "3060006" : "0", "n");
  }
  put(S.orders, "G35", "Mã sản phẩm");
  for (const [col, v] of Object.entries({ G: "00123", H: "Product", I: "3", J: "6" }))
    put(S.orders, col + "36", v, ["I", "J"].includes(col) ? "n" : "inlineStr");
  for (const [row, key, qty, amount] of [
    [37, "a11", "300", "660000"],
    [38, "8938565196437", "200", "2400000"],
  ])
    for (const [col, v] of Object.entries({ G: key, H: key, I: qty, J: amount }))
      put(S.orders, col + row, v, ["I", "J"].includes(col) ? "n" : "inlineStr");
  for (const [col, v] of Object.entries({ B: "00123", C: "Product", E: "5", F: "3", G: "2" }))
    put(S.stock, col + "4", v, ["E", "F", "G"].includes(col) ? "n" : "inlineStr");
  for (const [col, v] of Object.entries({
    B: reservedCode ?? "R",
    C: "Reset product",
    E: "0",
    F: "0",
    G: "0",
  }))
    put(S.stock, col + "5", v, ["E", "F", "G"].includes(col) ? "n" : "inlineStr");
  approval.customerRows[S.customers + "!2"] = randomUUID();
  approval.customerRows[S.skus + "!1:7"] = approval.customerRows[S.customers + "!2"];
  for (const k of [
    S.skus + "!2",
    S.skus + "!3",
    S.skus + "!2:7",
    S.skus + "!3:7",
    S.orders + "!2",
    S.orders + "!2:4:1",
    S.orders + "!25",
    S.orders + "!25:4:1",
    S.orders + "!25:4:2",
    S.receipts + "!4",
    S.receipts + "!4:6",
  ])
    approval.businessRows[k] = randomUUID();
  for (let n = 0; n < extraOrders; n++) {
    const row = 100 + n;
    for (const col of ["A", "B", "C", "D", "E"]) {
      const cell = cells.find((c) => c.sheet === S.orders && c.address === col + "2");
      put(S.orders, col + row, cell.value, cell.type);
    }
    approval.businessRows[S.orders + "!" + row] = randomUUID();
    approval.businessRows[S.orders + "!" + row + ":4:1"] = randomUUID();
  }
  for (let n = 0; n < extraLines; n++)
    approval.businessRows[S.orders + "!2:4:" + (n + 2)] = randomUUID();
  const replace = (sheet, address, value) => {
    cells.find((c) => c.sheet === sheet && c.address === address).value = String(value);
  };
  replace(S.orders, "D2", "00123,3,2|".repeat(1 + extraLines));
  replace(S.orders, "C2", 6 * (1 + extraLines));
  replace(S.orders, "N4", 3060006 + Number(dual) + 6 * (extraOrders + extraLines));
  replace(S.orders, "I36", 3 * (1 + extraOrders + extraLines));
  replace(S.orders, "J36", 6 * (1 + extraOrders + extraLines));
  replace(S.receipts, "F4", 5 + 3 * (extraOrders + extraLines));
  replace(S.stock, "E4", 5 + 3 * (extraOrders + extraLines));
  replace(S.stock, "F4", 3 * (1 + extraOrders + extraLines));
  if (extraCustomers) {
    replace(S.orders, "G5", "Extra customer 0");
    put(S.orders, "G" + (5 + extraCustomers), "Tổng cộng");
  }
  for (let n = 0; n < extraCustomers; n++) {
    const row = 3 + n,
      name = `Extra customer ${n}`;
    for (const [col, value] of Object.entries({
      A: String(2 + n),
      B: `C${2 + n}`,
      C: name,
      D: "Address",
      E: "Không",
    }))
      put(S.customers, col + row, value);
    approval.customerRows[S.customers + "!" + row] = randomUUID();
    if (n) put(S.orders, "G" + (5 + n), name);
    for (let month = 1; month <= 12; month++)
      put(S.orders, String.fromCharCode(71 + month) + (5 + n), "0", "n");
  }
  for (let n = 0; n < extraReportKeys; n++) {
    const row = 4 + n,
      code = `EXTRA${n}`,
      name = `Extra SKU ${n}`;
    for (const [col, value] of Object.entries({
      A: String(3 + n),
      B: name,
      C: code,
      D: "cái",
      E: "2",
    }))
      put(S.skus, col + row, value, col === "E" ? "n" : "inlineStr");
    approval.businessRows[S.skus + "!" + row] = randomUUID();
    const receipt = 5 + zeroReceipts + n;
    for (const [col, v] of Object.entries({
      A: String(2 + n),
      B: "2026-07-01T00:00:00",
      C: code,
      D: name,
      E: "cái",
      F: "1",
    }))
      put(S.receipts, col + receipt, v, col === "B" ? "d" : col === "F" ? "n" : "inlineStr");
    approval.businessRows[S.receipts + "!" + receipt] = randomUUID();
    approval.businessRows[S.receipts + "!" + receipt + ":6"] = randomUUID();
    approval.businessRows[S.orders + "!2:4:" + (extraLines + n + 2)] = randomUUID();
    for (const [col, value] of Object.entries({ G: code, H: name, I: "1", J: "2" }))
      put(S.orders, col + (39 + n), value, ["I", "J"].includes(col) ? "n" : "inlineStr");
    for (const [col, value] of Object.entries({ B: code, C: name, E: "1", F: "1", G: "0" }))
      put(S.stock, col + (6 + n), value, ["E", "F", "G"].includes(col) ? "n" : "inlineStr");
  }
  replace(
    S.orders,
    "D2",
    "00123,3,2|".repeat(1 + extraLines) +
      Array.from({ length: extraReportKeys }, (_, n) => `EXTRA${n},1,2|`).join(""),
  );
  replace(S.orders, "C2", 6 * (1 + extraLines) + extraReportKeys * 2);
  replace(
    S.orders,
    "N4",
    3060006 + Number(dual) + 6 * (extraOrders + extraLines) + extraReportKeys * 2,
  );
  for (let n = 0; n < zeroReceipts; n++) {
    const row = n + 5;
    for (const column of ["A", "B", "C", "D", "E", "F"]) {
      const cell = cells.find((c) => c.sheet === S.receipts && c.address === column + "4");
      put(
        S.receipts,
        column + row,
        column === "F" ? "0" : column === "C" ? "R" : column === "D" ? "Reset product" : cell.value,
        cell.type,
      );
    }
    approval.businessRows[S.receipts + "!" + row] = randomUUID();
    approval.businessRows[S.receipts + "!" + row + ":6"] = randomUUID();
    const fields = ["A", "B", "C", "D", "E", "F"].map((column) => {
      const cell = cells.find((c) => c.sheet === S.receipts && c.address === column + row);
      return { value: cell.value, type: cell.type };
    });
    approval.exceptions[S.receipts + "!" + row] = {
      reference: "Minh/Q7/zero-receipt",
      fingerprint: createHash("sha256")
        .update(
          JSON.stringify([
            "receipt_decision_v3",
            S.receipts,
            row,
            null,
            null,
            fields,
            false,
            new Date(fields[1].value + "+07:00").toISOString(),
            "R",
          ]),
        )
        .digest("hex"),
    };
  }
  const workbook = {
      sha256: "b".repeat(64),
      cells,
      rawParts: new Map(),
      date1904: false,
      externalRelationships: [],
    },
    mapped = mapWorkbook(workbook, approval);
  assert.deepEqual(mapped.issues, []);
  return {
    workbook,
    approval,
    mapped,
    preflight: preflightWorkbook(workbook),
    manifest: {
      datasetId: randomUUID(),
      sourceSha256: workbook.sha256,
      sourceVersion: "v1",
      mappingVersion: "v1",
      importerVersion: "test",
      approvalRef: "approved fixture",
      rows: identityCandidates(mapped).map((r) => ({
        ...r,
        businessId: r.businessId ?? randomUUID(),
      })),
    },
  };
}
