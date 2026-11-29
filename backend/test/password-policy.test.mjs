import assert from "node:assert/strict";
import test from "node:test";

const validate = async (password, username = "sample-user") => {
  const { validatePasswordPolicy } = await import("../dist/auth/password-policy.js");
  return validatePasswordPolicy(password, username);
};

test("requires 12 Unicode code points even when a code point uses a surrogate pair", async () => {
  assert.deepEqual(await validate("Aa0!🍀xxxxxx"), {
    valid: false,
    violations: ["MIN_LENGTH"],
  });
  assert.deepEqual(await validate("Aa0!🍀xxxxxxx"), { valid: true, violations: [] });
});

for (const [rule, candidate] of [
  ["UPPERCASE", "trăngsángnay7!"],
  ["LOWERCASE", "TRĂNGSÁNGNAY7!"],
  ["NUMBER", "Trăng sáng nay!"],
  ["SPECIAL", "Trăng sáng nay 7"],
  ["SPECIAL", "Trăngsángnay7\u200b"],
]) {
  test(`reports a missing ${rule} in ${JSON.stringify(candidate)}`, async () => {
    assert.deepEqual(await validate(candidate), { valid: false, violations: [rule] });
  });
}

test("reports a username anywhere in the candidate, regardless of case", async () => {
  for (const username of ["sample-user", "SAMPLE-USER", " Sample-User "]) {
    assert.deepEqual(await validate("Orb!SaMpLe-UsEr7", username), {
      valid: false,
      violations: ["CONTAINS_USERNAME"],
    });
  }
});

test("rejects blocklisted passwords with common additions and case variants", async () => {
  for (const candidate of ["Password123!", "  WeLcOmE2026!  "]) {
    assert.deepEqual(await validate(candidate), { valid: false, violations: ["COMMON_PASSWORD"] });
  }
});

test("applies bcrypt's UTF-8 boundary without truncating the input", async () => {
  const exact = "Aá!7" + "ấ".repeat(22) + "x";
  assert.deepEqual(await validate(exact), { valid: true, violations: [] });
  assert.deepEqual(await validate(exact + "x"), { valid: false, violations: ["MAX_BYTES"] });
});

test("accepts Vietnamese text with an uppercase Vietnamese letter and a special character", async () => {
  assert.deepEqual(await validate("Đường ven biển 7!"), { valid: true, violations: [] });
});
