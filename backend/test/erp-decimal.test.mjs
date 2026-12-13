import test from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import ts from "typescript";
import {
  parseDecimal,
  formatDecimal,
  addDecimal,
  subtractDecimal,
  multiplyDecimal,
  calculateMoney,
} from "../dist/erp/decimal.js";

const native = { precision: 18, scale: 4 };
const line = { precision: 38, scale: 8 };

test("money preserves exact VAT without rounding", () => {
  assert.deepEqual(calculateMoney([{ qty: "1", unitPrice: "19" }], true), {
    subtotal: "19",
    vatAmount: "1.52",
    total: "20.52",
  });
  assert.equal(calculateMoney([{ qty: "1", unitPrice: "1.2345" }], true).vatAmount, "0.09876");
  assert.deepEqual(calculateMoney([{ qty: "0.0001", unitPrice: "0.0001" }], true), {
    subtotal: "0.00000001",
    vatAmount: "0.0000000008",
    total: "0.0000000108",
  });
  assert.deepEqual(
    calculateMoney(
      [
        { qty: "0.1", unitPrice: "0.2" },
        { qty: "0.2", unitPrice: "0.3" },
      ],
      false,
    ),
    {
      subtotal: "0.08",
      vatAmount: "0",
      total: "0.08",
    },
  );
  assert.equal(
    calculateMoney([{ qty: "1.2345", unitPrice: "6.7891" }], true).subtotal,
    "8.38114395",
  );
});

test("native money enforces positive inputs, shape, precision and limits", () => {
  for (const value of ["0", "-0.0000", "-1"])
    assert.throws(() => calculateMoney([{ qty: "1", unitPrice: value }], true), {
      code: "POSITIVE_PRICE_REQUIRED",
    });
  for (const value of ["0", "-1", "-0.0001"])
    assert.throws(() => calculateMoney([{ qty: value, unitPrice: "1" }], false), {
      code: "POSITIVE_QUANTITY_REQUIRED",
    });
  for (const value of [
    "",
    " ",
    " 1",
    "1 ",
    "1e3",
    "NaN",
    "Infinity",
    ".5",
    "1.",
    "+1",
    "1,25",
    "1.00000",
    "1000000000.0001",
    "100000000000000",
    1,
    null,
  ]) {
    for (const field of ["qty", "unitPrice"])
      assert.throws(() => calculateMoney([{ qty: "1", unitPrice: "1", [field]: value }], true), {
        code: "NUMERIC_RANGE",
      });
  }
  for (const value of [[], null, {}])
    assert.throws(() => calculateMoney(value, false), { code: "INVALID_LINES" });
  assert.throws(() => calculateMoney([null], true), { code: "NUMERIC_RANGE" });
  assert.throws(() => calculateMoney([{ qty: "1", unitPrice: "1" }], "false"), {
    code: "INVALID_VAT",
  });
  assert.throws(() => calculateMoney(Array(1001).fill({ qty: "1", unitPrice: "1" }), false), {
    code: "NUMERIC_RANGE",
  });
});

test("maximum native money remains exact beyond Number precision", () => {
  assert.deepEqual(
    calculateMoney(Array(1000).fill({ qty: "1000000000", unitPrice: "1000000000" }), true),
    {
      subtotal: "1000000000000000000000",
      vatAmount: "80000000000000000000",
      total: "1080000000000000000000",
    },
  );
});

test("signed decimal operations preserve exact deltas and canonical zero", () => {
  assert.equal(parseDecimal("-001.2300", native), -12300n);
  assert.equal(formatDecimal(-12300n, 4), "-1.23");
  assert.equal(formatDecimal(0n, 10), "0");
  assert.equal(formatDecimal(123n, 0), "123");
  assert.equal(formatDecimal(parseDecimal("-0.0000", native), 4), "0");
  assert.equal(addDecimal("90071992547409.9999", "-0.0001", native), "90071992547409.9998");
  assert.equal(subtractDecimal("0", "0.0001", native), "-0.0001");
  assert.equal(addDecimal("-0.0001", "0.0001", native), "0");
  assert.equal(multiplyDecimal("-1.2345", "6.7891", native, line), "-8.38114395");
  assert.equal(multiplyDecimal("0.1", "0.1", native, { precision: 4, scale: 2 }), "0.01");
  assert.equal(multiplyDecimal("0", "-19", native, line), "0");
  assert.equal(multiplyDecimal("0.1", "0.1", native, { precision: 46, scale: 10 }), "0.01");
  assert.equal(parseDecimal("0.1234", { precision: 4, scale: 4 }), 1234n);
});

test("decimal bounds reject overflow and any implicit rounding or truncation", () => {
  for (const spec of [
    { precision: 0, scale: 0 },
    { precision: 66, scale: 0 },
    { precision: 2, scale: 3 },
    { precision: 18, scale: -1 },
    { precision: 18, scale: 0.5 },
  ])
    assert.throws(() => parseDecimal("1", spec), { code: "NUMERIC_RANGE" });
  assert.throws(() => formatDecimal(1n, -1), { code: "NUMERIC_RANGE" });
  assert.throws(() => formatDecimal(1, 4), { code: "NUMERIC_RANGE" });
  assert.equal(parseDecimal("99999999999999.9999", native), 999999999999999999n);
  assert.equal(parseDecimal("-99999999999999.9999", native), -999999999999999999n);
  for (const value of ["100000000000000", "-100000000000000", "0.00001", "1e0", ""])
    assert.throws(() => parseDecimal(value, native), { code: "NUMERIC_RANGE" });
  assert.throws(() => addDecimal("99999999999999.9999", "0.0001", native), {
    code: "NUMERIC_RANGE",
  });
  assert.throws(() => subtractDecimal("-99999999999999.9999", "0.0001", native), {
    code: "NUMERIC_RANGE",
  });
  assert.throws(() => multiplyDecimal("1.1", "1.1", native, { precision: 4, scale: 1 }), {
    code: "NUMERIC_RANGE",
  });
  assert.throws(() => multiplyDecimal("100", "100", native, { precision: 4, scale: 0 }), {
    code: "NUMERIC_RANGE",
  });
});

test("business UUIDs and internal BIGINTs are distinct while money and effects support signed values", () => {
  const filename = resolve("backend/src/erp/__contract_probe__.ts");
  const source = `import type { BusinessId, InternalId, Id, Effect, Money } from './contracts';
declare const business: BusinessId;
declare const internal: InternalId;
const id: Id = business;
const effect: Effect = { salesItemId: internal, qty: '-0.0001' };
const money: Money = { subtotal: '-1', vatAmount: '-0.08', total: '-1.08' };
// @ts-expect-error UUID is not an internal key
const wrongInternal: InternalId = business;
// @ts-expect-error internal key is not a UUID
const wrongBusiness: BusinessId = internal;
// @ts-expect-error effects reference internal sales-item keys
const wrongEffect: Effect = { salesItemId: business, qty: '1' };
`;
  const options = {
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    esModuleInterop: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.CommonJS,
  };
  const host = ts.createCompilerHost(options);
  const original = host.getSourceFile.bind(host);
  host.getSourceFile = (path, version, onError, fresh) =>
    path === filename
      ? ts.createSourceFile(path, source, version)
      : original(path, version, onError, fresh);
  const program = ts.createProgram([filename], options, host);
  const diagnostics = ts.getPreEmitDiagnostics(program);
  assert.deepEqual(
    diagnostics.map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n")),
    [],
  );
});
