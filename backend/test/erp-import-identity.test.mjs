import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { domainFixture } from "./fixtures/erp-workbooks.mjs";
import { mapWorkbook } from "../dist/erp/import/mapping.js";
import { identityCandidates, validateManifest } from "../dist/erp/import/identity.js";
import { diffManifests } from "../dist/erp/import/identity.js";
const source = (row) => ({ sheet: "Lịch Sử Đơn Hàng", row, column: null, tokenOrdinal: null });
const entry = (row, businessId = randomUUID()) => ({
  kind: "order",
  source: source(row),
  businessId,
  fingerprint: "a".repeat(64),
  hidden: false,
});

test("prior physical source collisions cannot become unchanged UUIDs", () => {
  const before = manifest([entry(2), entry(2)]),
    after = structuredClone(before);
  after.rows[1].source.row = 3;
  const d = diffManifests(before, after);
  assert.equal(d.ambiguous.length, 2);
  assert.equal(d.unchanged.length, 0);
});
test("missing prior duplicate UUIDs remain ambiguous rather than missing", () => {
  const id = randomUUID(),
    before = manifest([entry(2, id), entry(3, id)]),
    d = diffManifests(before, manifest([]));
  assert.equal(d.ambiguous.length, 2);
  assert.equal(d.missing.length, 0);
});
test("real mapper visibility-only changes do not become financial edits", () => {
  const f = domainFixture(),
    mapped = mapWorkbook(f.workbook, f.approval),
    before = manifest(
      identityCandidates(mapped).map((r) => ({ ...r, businessId: r.businessId ?? randomUUID() })),
    );
  f.workbook.cells.find((c) => c.sheet === "Lịch Sử Đơn Hàng" && c.address === "E88").value = "0";
  const after = manifest(
    identityCandidates(mapWorkbook(f.workbook, f.approval)).map((r) => ({
      ...r,
      businessId: before.rows.find(
        (b) => b.kind === r.kind && JSON.stringify(b.source) === JSON.stringify(r.source),
      ).businessId,
    })),
  );
  const d = diffManifests(before, after);
  assert.equal(d.hidden.length, 1);
  assert.equal(d.edited.length, 0);
});
const manifest = (rows) => ({
  datasetId: "00000000-0000-4000-8000-000000000001",
  sourceSha256: "b".repeat(64),
  sourceVersion: "v1",
  mappingVersion: "m1",
  importerVersion: "i1",
  approvalRef: "approved manifest",
  rows,
});
test("manifest approval references fit frozen document columns before staging", () => {
  const input = manifest([]);
  input.approvalRef = "x".repeat(191);
  assert.doesNotThrow(() => validateManifest(input));
  for (const length of [192, 1000]) {
    input.approvalRef = "x".repeat(length);
    assert.throws(() => validateManifest(input));
  }
});
test("approved151 business identities survive resave, reorder and identical orders without silent dedup", () => {
  const before = manifest(Array.from({ length: 151 }, (_, i) => entry(i + 2))),
    after = structuredClone(before);
  after.sourceSha256 = "c".repeat(64);
  after.rows.reverse();
  after.rows.forEach((r, i) => (r.source.row = i + 10));
  const diff = diffManifests(before, after);
  assert.equal(diff.unchanged.length, 151);
  assert.equal(diff.ambiguous.length, 0);
  assert.equal(diff.added.length, 0);
  assert.equal(new Set(after.rows.slice(0, 2).map((r) => r.businessId)).size, 2);
});
test("indistinguishable records without stable approved IDs remain ambiguous, never content-deduplicated", () => {
  const before = manifest([entry(2), entry(3)]),
    after = manifest([entry(4, null), entry(5, null)]);
  const d = diffManifests(before, after);
  assert.equal(d.ambiguous.length, 2);
  assert.equal(d.unchanged.length, 0);
  assert.equal(d.added.length, 0);
  assert.equal(d.missing.length, 2);
});
test("diff explicitly separates edit/hide/unhide/add/missing and never invents replacement identities or auto-voids", () => {
  const before = manifest([entry(2), entry(3), { ...entry(4), hidden: true }, entry(5)]),
    after = structuredClone(before);
  after.rows[0].fingerprint = "d".repeat(64);
  after.rows[1].hidden = true;
  after.rows[2].hidden = false;
  after.rows.pop();
  after.rows.push(entry(7));
  const d = diffManifests(before, after);
  for (const key of ["edited", "hidden", "unhidden", "added", "missing"])
    assert.equal(d[key].length, 1, key);
  assert.equal(d.ambiguous.length, 0);
  assert.equal(after.rows[0].businessId, before.rows[0].businessId);
  assert.equal(Object.hasOwn(d, "autoVoids"), false);
});
test("duplicate approved UUIDs are ambiguous; separate datasets cannot be compared; empty manifests are valid", () => {
  const row = entry(2),
    before = manifest([row]),
    after = manifest([row, { ...row, source: source(3) }]);
  assert.equal(diffManifests(before, after).ambiguous.length, 2);
  assert.throws(() => diffManifests(before, { ...after, datasetId: randomUUID() }), {
    code: "IDENTITY_MANIFEST_INVALID",
  });
  assert.equal(
    Object.values(diffManifests(manifest([]), manifest([]))).every((rows) => rows.length === 0),
    true,
  );
});

test("malformed manifest records fail explicitly and duplicate physical source bindings remain ambiguous", () => {
  assert.throws(() => diffManifests(manifest([]), manifest([null])), {
    code: "IDENTITY_MANIFEST_INVALID",
  });
});
test("duplicate physical source bindings remain ambiguous even with distinct approved UUIDs", () => {
  const d = diffManifests(manifest([]), manifest([entry(2), entry(2)]));
  assert.equal(d.ambiguous.length, 2);
  assert.equal(d.added.length, 0);
});
test("financial edits and visibility decisions are both reported when they occur together", () => {
  const before = manifest([entry(2)]),
    after = structuredClone(before);
  after.rows[0].fingerprint = "d".repeat(64);
  after.rows[0].hidden = true;
  const d = diffManifests(before, after);
  assert.equal(d.hidden.length, 1);
  assert.equal(d.edited.length, 1);
  assert.equal(d.unchanged.length, 0);
});
