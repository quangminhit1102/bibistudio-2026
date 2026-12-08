import assert from "node:assert/strict";
import { createHash } from "node:crypto";

const hash = (value) => createHash("sha256").update(value).digest("hex");

export function validateHomeContract(contract, before, after) {
  assert.equal(contract.schema, 1, "Unknown homepage contract");
  assert.equal(contract.approval, "2026-12-08T08:39:00+07:00", "Undeclared homepage approval");
  assert.equal(contract.baselineSha, before.sourceSha, "Homepage baseline source differs");
  assert.equal(contract.producer.sourceSha, after.sourceSha, "Homepage producer source differs");
  const homes = before.cases.filter(({ path }) => path === "/");
  assert(homes.length, "Missing VI homepage cases");
  const identity = ({ key, path, viewport, state }) => ({ key, path, viewport, state });
  assert.deepEqual(contract.cases.map(identity), homes.map(identity), "Homepage states differ");
  assert.deepEqual(
    after.cases.filter(({ path }) => path === "/").map(identity),
    homes.map(identity),
    "Homepage candidate states differ",
  );
  for (const entry of contract.cases) {
    for (const variant of ["original", "approved"])
      for (const field of ["dom", "geometry", "pixels"])
        assert.match(entry[variant]?.[field] ?? "", /^[a-f0-9]{64}$/, "Missing homepage digest");
  }
  return new Map(contract.cases.map((entry) => [entry.key, entry]));
}

export function homeVariant(pin, before, after) {
  for (const field of ["dom", "geometry", "pixels"]) {
    assert.equal(hash(before[field]), pin.original[field], "Frozen homepage changed: " + field);
    assert.equal(hash(after[field]), pin.approved[field], "Unapproved homepage delta: " + field);
  }
  return "controls-a";
}
