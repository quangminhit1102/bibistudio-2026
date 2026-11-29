import { ApiError } from "../http/errors";

export const PASSWORD_POLICY_VERSION = 1;

// Selected entries from SecLists' 10k-most-common.txt (MIT, © 2018 Daniel Miessler).
// https://github.com/danielmiessler/SecLists/blob/master/Passwords/Common-Credentials/10k-most-common.txt
// https://github.com/danielmiessler/SecLists/blob/master/LICENSE
const commonPasswords = new Set([
  "123456",
  "12345678",
  "123456789",
  "abc123",
  "asdfgh",
  "football",
  "iloveyou",
  "letmein",
  "monkey",
  "password",
  "passw0rd",
  "qwerty",
  "qwertyui",
  "secret",
  "trustno1",
  "welcome",
  "zxcvbn",
  // Local additions for familiar variants.
  "changeme",
  "matkhau",
  "mật khẩu",
  "p@ssword",
  "p@ssw0rd",
  "qwertyuiop",
]);

const messages = {
  MIN_LENGTH: "Mật khẩu phải có ít nhất 12 ký tự",
  MAX_BYTES: "Mật khẩu không được vượt quá 72 byte UTF-8",
  UPPERCASE: "Mật khẩu phải có chữ hoa",
  LOWERCASE: "Mật khẩu phải có chữ thường",
  NUMBER: "Mật khẩu phải có chữ số",
  SPECIAL: "Mật khẩu phải có ký tự đặc biệt",
  CONTAINS_USERNAME: "Mật khẩu không được chứa tên tài khoản",
  COMMON_PASSWORD: "Mật khẩu quá phổ biến",
};
type Violation = keyof typeof messages;

export function validatePasswordPolicy(
  password: string,
  username: string,
): { valid: boolean; violations: Violation[] } {
  const violations: Violation[] = [];
  if ([...password].length < 12) violations.push("MIN_LENGTH");
  if (Buffer.byteLength(password, "utf8") > 72) violations.push("MAX_BYTES");
  if (!/\p{Lu}/u.test(password)) violations.push("UPPERCASE");
  if (!/\p{Ll}/u.test(password)) violations.push("LOWERCASE");
  if (!/\p{Nd}/u.test(password)) violations.push("NUMBER");
  if (!/[\p{P}\p{S}]/u.test(password)) violations.push("SPECIAL");

  const candidate = password.toLowerCase();
  const accountName = username.trim().toLowerCase();
  if (accountName && candidate.includes(accountName)) violations.push("CONTAINS_USERNAME");

  const trimmed = candidate.trim();
  const withoutSuffix = trimmed.replace(/[\p{Nd}\p{P}\p{S}]+$/u, "");
  if (commonPasswords.has(trimmed) || commonPasswords.has(withoutSuffix))
    violations.push("COMMON_PASSWORD");

  return { valid: violations.length === 0, violations };
}

export function assertPasswordPolicy(password: string, username: string, field = "password"): void {
  const { valid, violations } = validatePasswordPolicy(password, username);
  if (!valid)
    throw new ApiError(
      400,
      "INVALID_INPUT",
      "Mật khẩu không hợp lệ",
      violations.map((rule) => ({ field, message: messages[rule] })),
    );
}
