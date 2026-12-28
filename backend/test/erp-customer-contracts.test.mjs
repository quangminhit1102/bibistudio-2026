import assert from "node:assert/strict";
import test from "node:test";
import { parseIntent } from "../dist/erp/customers/contracts.js";
import { ApiError } from "../dist/http/errors.js";

test("tax code preserves zeros and distinguishes clear from omission", () => {
  assert.equal(parseIntent(create({ taxCode: " 001-02 " })).changes.taxCode, "001-02");
  for (const taxCode of [" ", null])
    assert.equal(parseIntent(update({ taxCode })).changes.taxCode, null);
  assert.equal(Object.hasOwn(parseIntent(update({ name: "An" })).changes, "taxCode"), false);
  for (const taxCode of ["a".repeat(51), "0\n1", "\t123", 123]) invalid(update({ taxCode }));
});

const required = { name: "An", kind: "individual", vat: false };
const create = (changes) => ({ action: "create", changes: { ...required, ...changes } });
const existing = {
  id: "acc12f16-77e0-4156-8c5b-96ed9bc2fda2",
  expectedRevision: 1,
  reason: "  Điều chỉnh  ",
};
const update = (changes) => ({ ...existing, action: "update", changes });

function invalid(raw) {
  let fields;
  assert.throws(
    () => parseIntent(raw),
    (error) => {
      assert.ok(error instanceof ApiError);
      assert.equal(error.status, 400);
      assert.ok(error.code);
      fields = error.details.fields;
      assert.ok(fields.length);
      for (const { field, code, message } of fields) assert.ok(field && code && message);
      return true;
    },
  );
  return fields;
}

test("normalization preserves identity and validates the whole form", () => {
  const name = "Nguyễn  An".normalize("NFD");
  const parsed = parseIntent(create({ name: ` ${name} `, phone: " 0901234567 ", email: "  " }));
  assert.equal(parsed.changes.name, name);
  assert.equal(parsed.changes.phone, "0901234567");
  assert.equal(parsed.changes.email, null);
  assert.equal(parsed.changes.vat, false);
  assert.equal(parsed.reason, "Tạo khách hàng ERP");
  for (const changes of [{}, { name: " ", kind: "store", vat: 0 }]) {
    const errors = invalid({ action: "create", changes });
    assert.deepEqual(errors.map((x) => x.field).sort(), ["kind", "name", "vat"]);
    assert.deepEqual(Object.fromEntries(errors.map((x) => [x.field, x.message])), {
      name: "Nhập tên khách hàng.",
      kind: "Chọn loại khách hàng.",
      vat: "Chọn có áp dụng VAT hay không.",
    });
  }
  for (const kind of ["individual", "company", "bookstore"]) {
    assert.equal(parseIntent(create({ kind })).changes.kind, kind);
  }
  const valid255 = parseIntent(create({ name: "ế".repeat(255) })).changes.name;
  assert.equal(valid255.length, 255);
});

test("limits count Unicode code points after trim and report the offending field", () => {
  for (const [field, value, message] of [
    ["name", "🌿".repeat(255), "Tên không quá 255 ký tự."],
    ["representative", "🌿".repeat(255), "Tên người đại diện không quá 255 ký tự."],
    ["address", "🌿".repeat(1000), "Địa chỉ không quá 1.000 ký tự."],
    ["notes", "🌿".repeat(2000), "Ghi chú không quá 2.000 ký tự."],
    ["phone", "0".repeat(50), "Số điện thoại không hợp lệ."],
    [
      "email",
      "a".repeat(62) + "@" + "b".repeat(62) + "." + "c".repeat(62) + "." + "d".repeat(62) + ".com",
      "Nhập email đúng dạng tên@tên-miền.",
    ],
  ]) {
    assert.deepEqual(parseIntent(update({ [field]: ` ${value} ` })).changes, { [field]: value });
    const errors = invalid(update({ [field]: (field === "phone" ? "1" : "a") + value }));
    assert.deepEqual(
      errors.map((x) => [x.field, x.message]),
      [[field, message]],
    );
  }
});

test("optional fields clear explicitly, never implicitly; phone and email keep display format", () => {
  for (const field of ["phone", "email", "address", "representative", "notes"]) {
    for (const blank of [null, "", "  "]) {
      assert.deepEqual(parseIntent(update({ [field]: blank })).changes, { [field]: null });
    }
  }
  const contact = { phone: "+84 (0)90-123.4567", email: "An@Example.com" };
  assert.deepEqual(parseIntent(update(contact)).changes, contact);
  for (const phone of [901, "( )-", "0+1", "++84", "0x12", "1/2", "1\n2"]) {
    assert.equal(invalid(update({ phone }))[0].message, "Số điện thoại không hợp lệ.");
  }
  assert.equal(invalid(update({ email: "bad@" }))[0].message, "Nhập email đúng dạng tên@tên-miền.");
});

test("only nonempty managed patches and action-specific keys are accepted", () => {
  for (const field of [
    "code",
    "source",
    "active",
    "actor",
    "revision",
    "targetRevision",
    "unknown",
  ]) {
    invalid({ ...create(), [field]: true });
    invalid(create({ [field]: true }));
    invalid(update({ [field]: true }));
  }
  invalid({ ...create(), id: existing.id });
  invalid({ ...create(), expectedRevision: 1 });
  invalid({ action: "merge" });
  invalid(null);
  invalid(update({}));
  invalid(update({ notes: undefined }));
  assert.deepEqual(parseIntent(update({ name: undefined, vat: false })).changes, { vat: false });
  invalid(update({ extra: {} }));
  invalid(update({ extra: null }));
  invalid(update({ extra: { legacy: "override" } }));
  assert.deepEqual(parseIntent(update({ vat: false, extra: {} })).changes, { vat: false });
});

test("all existing customers require UUID, positive revision and bounded reason", () => {
  for (const action of ["update", "deactivate", "activate", "delete", "restore"]) {
    const raw = action === "update" ? update({ vat: true }) : { action, ...existing };
    assert.equal(parseIntent(raw).reason, "Điều chỉnh");
    if (action !== "update") invalid({ ...raw, changes: required });
    for (const expectedRevision of [0, -1, 1.5, "1"]) invalid({ ...raw, expectedRevision });
    const errors = invalid({ ...raw, id: "bad", expectedRevision: null, reason: " " });
    assert.deepEqual(errors.map((x) => x.field).sort(), ["expectedRevision", "id", "reason"]);
    assert.equal(errors.find((x) => x.field === "reason").message, "Nhập lý do thay đổi.");
    const reason = "🌿".repeat(500);
    assert.equal(parseIntent({ ...raw, reason }).reason, reason);
    invalid({ ...raw, reason: reason + "x" });
  }
});

test("keeping duplicates separate requires an explicit reason even when creating", () => {
  const raw = { ...create(), keepSeparate: true };
  assert.equal(invalid(raw)[0].message, "Nhập lý do thay đổi.");
  invalid({ ...raw, reason: " " });
  invalid({ ...raw, reason: "a".repeat(501) });
  invalid({ ...create(), keepSeparate: "true" });
  assert.equal(parseIntent({ ...raw, reason: " Khác chi nhánh " }).reason, "Khác chi nhánh");
  assert.equal(parseIntent({ ...create(), reason: "custom" }).reason, "Tạo khách hàng ERP");
  const errors = invalid({ ...raw, changes: { name: null, vat: "false" } });
  assert.deepEqual(errors.map((x) => x.field).sort(), ["kind", "name", "reason", "vat"]);
});
test("customer rate requires VAT and integer percent, normal edits need no manual reason",()=>{
 const raw=update({vat:true,vatRate:10});delete raw.reason;
 assert.equal(parseIntent(raw).changes.vatRate,10);
 for(const vatRate of [-1,101,8.5,"8"])invalid(update({vat:true,vatRate}));
 invalid(update({vat:false,vatRate:5}));
});
