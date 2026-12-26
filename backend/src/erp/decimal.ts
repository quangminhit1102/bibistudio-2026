import { ApiError } from "../http/errors";
import type { Decimal, Money } from "./contracts";

export type DecimalSpec = { readonly precision: number; readonly scale: number };
export const QUANTITY_PRICE: DecimalSpec = Object.freeze({ precision: 18, scale: 4 });
export const LINE_AMOUNT: DecimalSpec = Object.freeze({ precision: 38, scale: 8 });
export const SUBTOTAL: DecimalSpec = Object.freeze({ precision: 42, scale: 8 });
export const TOTAL: DecimalSpec = Object.freeze({ precision: 46, scale: 10 });
const nativeLimit = 1_000_000_000n * 10_000n;

function rangeError(): never {
  throw new ApiError(400, "NUMERIC_RANGE", "Số thập phân không hợp lệ hoặc vượt giới hạn");
}
function checkScale(scale: number) {
  if (!Number.isInteger(scale) || scale < 0 || scale > 65) rangeError();
}
function checkSpec(spec: DecimalSpec) {
  checkScale(spec.scale);
  if (
    !Number.isInteger(spec.precision) ||
    spec.precision < 1 ||
    spec.precision > 65 ||
    spec.scale > spec.precision
  )
    rangeError();
}
function bounded(value: bigint, spec: DecimalSpec): bigint {
  checkSpec(spec);
  const limit = 10n ** BigInt(spec.precision);
  if (value <= -limit || value >= limit) rangeError();
  return value;
}

export function parseDecimal(value: Decimal, spec: DecimalSpec): bigint {
  checkSpec(spec);
  if (typeof value !== "string") rangeError();
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value);
  if (!match) rangeError();
  const integer = match[2].replace(/^0+(?=\d)/, "");
  const fraction = match[3] ?? "";
  if (
    fraction.length > spec.scale ||
    (integer !== "0" && integer.length > spec.precision - spec.scale)
  )
    rangeError();
  const units = BigInt(integer + fraction.padEnd(spec.scale, "0"));
  return bounded(match[1] ? -units : units, spec);
}

export function formatDecimal(value: bigint, scale: number): Decimal {
  checkScale(scale);
  if (typeof value !== "bigint") rangeError();
  const magnitude = (value < 0n ? -value : value).toString().padStart(scale + 1, "0");
  const integer = scale === 0 ? magnitude : magnitude.slice(0, -scale);
  const fraction = scale === 0 ? "" : magnitude.slice(-scale).replace(/0+$/, "");
  return (value < 0n ? "-" : "") + integer + (fraction ? "." + fraction : "");
}

export function addDecimal(a: Decimal, b: Decimal, spec: DecimalSpec): Decimal {
  return formatDecimal(bounded(parseDecimal(a, spec) + parseDecimal(b, spec), spec), spec.scale);
}

export function subtractDecimal(a: Decimal, b: Decimal, spec: DecimalSpec): Decimal {
  return formatDecimal(bounded(parseDecimal(a, spec) - parseDecimal(b, spec), spec), spec.scale);
}

export function multiplyDecimal(
  a: Decimal,
  b: Decimal,
  input: DecimalSpec,
  output: DecimalSpec,
): Decimal {
  const product = parseDecimal(a, input) * parseDecimal(b, input);
  checkSpec(output);
  const shift = output.scale - 2 * input.scale;
  let result: bigint;
  if (shift >= 0) result = product * 10n ** BigInt(shift);
  else {
    const divisor = 10n ** BigInt(-shift);
    if (product % divisor !== 0n) rangeError();
    result = product / divisor;
  }
  return formatDecimal(bounded(result, output), output.scale);
}

export function parseNativePrice(value: Decimal): bigint {
  const units = parseDecimal(value, QUANTITY_PRICE);
  if (units <= 0n) throw new ApiError(400, "POSITIVE_PRICE_REQUIRED", "Giá bán phải lớn hơn 0");
  if (units > nativeLimit) rangeError();
  return units;
}

export function calculateMoney(
  lines: { qty: Decimal; unitPrice: Decimal }[],
  vatEnabled: boolean,
  vatRate = 8,
): Money {
  if (!Array.isArray(lines) || lines.length === 0)
    throw new ApiError(400, "INVALID_LINES", "Phiếu phải có ít nhất một dòng sản phẩm");
  if (lines.length > 1000) rangeError();
  if (typeof vatEnabled !== "boolean")
    throw new ApiError(400, "INVALID_VAT", "Cờ VAT không hợp lệ");
  let subtotal = 0n;
  for (const line of lines) {
    if (!line || typeof line !== "object") rangeError();
    const qty = parseDecimal(line.qty, QUANTITY_PRICE);
    if (qty <= 0n) throw new ApiError(400, "POSITIVE_QUANTITY_REQUIRED", "Số lượng phải lớn hơn 0");
    if (qty > nativeLimit) rangeError();
    const price = parseNativePrice(line.unitPrice);
    subtotal = bounded(subtotal + bounded(qty * price, LINE_AMOUNT), SUBTOTAL);
  }
  const vat = bounded(vatEnabled ? subtotal * BigInt(vatRate) : 0n, TOTAL);
  const total = bounded(subtotal * 100n + vat, TOTAL);
  return {
    subtotal: formatDecimal(subtotal, 8),
    vatAmount: formatDecimal(vat, 10),
    total: formatDecimal(total, 10),
  };
}
