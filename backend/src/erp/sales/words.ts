import { parseDecimal, formatDecimal, SUBTOTAL, TOTAL } from "../decimal";

export function totals(subtotal: string, vat: boolean, rate = 8, native = false) {
  const n = parseDecimal(subtotal, SUBTOTAL),
    tax = vat ? n * BigInt(rate) : 0n;
  const grand_total = formatDecimal(n * 100n + tax, 10);
  return { vat_amount: formatDecimal(tax, 10), grand_total, ...words(grand_total, native) };
}

const digit = ["", "một", "hai", "ba", "bốn", "năm", "sáu", "bảy", "tám", "chín"];
function group(n: number, native: boolean) {
  const h = Math.floor(n / 100),
    t = Math.floor(n / 10) % 10,
    u = n % 10;
  // VBA uses the same literal “mười” for both 10 and multiples of 10.
  return [
    h && digit[h],
    h && "trăm",
    t > 1 && digit[t],
    native && t > 1 ? "mươi" : t ? "mười" : h && u && "lẻ",
    t >= 2 && u === 1 ? "mốt" : t && u === 5 ? "lăm" : digit[u],
  ]
    .filter(Boolean)
    .join(" ");
}
export function words(total: string, native = false) {
  const signed = parseDecimal(total, TOTAL) / 10000000000n;
  let n = signed < 0n ? -signed : signed;
  const words_rule_version = native
    ? "vn_v3"
    : n <= 2147483647n
      ? "excel_compat_v1"
      : "extended_v2";
  if (!n) return { words_rule_version, amount_in_words: "không đồng" };
  const groups: number[] = [];
  while (n) {
    groups.push(Number(n % 1000n));
    n /= 1000n;
  }
  const parts: string[] = [];
  for (let i = groups.length - 1; i >= 0; i--) {
    const value = groups[i];
    if (!value && !groups.slice(0, i).some(Boolean)) break;
    if (!value) parts.push("không");
    else {
      if (parts.length && value < 100) parts.push("không trăm");
      parts.push(group(value, native));
    }
    parts.push(["", "nghìn", "triệu"][i % 3], ...Array<string>(Math.floor(i / 3)).fill("tỷ"));
  }
  const text = parts.filter(Boolean).join(" ");
  return {
    words_rule_version,
    amount_in_words: (signed < 0n ? "âm " : "") + text[0].toUpperCase() + text.slice(1) + " đồng",
  };
}
