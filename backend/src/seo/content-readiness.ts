import type { SeoLocalePublication, StaticPath } from "./model";

const hasText = (value: unknown): boolean => typeof value === "string" && Boolean(value.trim());

export function postLocaleReady(
  value: { title_en?: unknown; content_en?: unknown },
  locale: string,
): boolean {
  if (locale === "vi") return true;
  if (locale !== "en" || !hasText(value.title_en) || typeof value.content_en !== "string")
    return false;
  let body: unknown;
  try {
    body = JSON.parse(value.content_en);
  } catch {
    return false;
  }
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.keys(body).length !== 2 ||
    !("format" in body) ||
    body.format !== "html-v1" ||
    !("html" in body) ||
    typeof body.html !== "string"
  )
    return false;
  const visible = body.html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "");
  const tags = /<(?:[^"'<>]|"[^"]*"|'[^']*')*>/g;
  const text = visible
    .replace(tags, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&#(x[\da-f]+|\d+);/gi, (_, value: string) => {
      const hex = /^x/i.test(value);
      const code = Number.parseInt(hex ? value.slice(1) : value, hex ? 16 : 10);
      return code <= 0x10ffff ? String.fromCodePoint(code) : "\ufffd";
    })
    .replace(/[\s\u00ad\u200b-\u200f\u2060\ufeff]/gu, "");
  if (text) return true;
  return [...visible.matchAll(tags)].some(
    ([tag]) =>
      /^<img\b/i.test(tag) &&
      [...tag.slice(4).matchAll(/(?:^|\s)([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)].some(
        (a) =>
          a[1].toLowerCase() === "data-media-id" &&
          /^[a-zA-Z0-9_-]{1,200}$/.test(a[2] ?? a[3] ?? a[4] ?? ""),
      ),
  );
}

export function productLocaleReady(
  value: { name: Record<string, unknown>; description: Record<string, unknown> },
  locale: string,
): boolean {
  return hasText(value.name[locale]) && hasText(value.description[locale]);
}
export function typeLocaleReady(
  value: { translations?: Record<string, Record<string, unknown>> },
  locale: string,
): boolean {
  return (
    hasText(value.translations?.[locale]?.plural) && hasText(value.translations?.[locale]?.tagline)
  );
}
export function collectionLocaleReady(
  value: { translations?: Record<string, Record<string, unknown>> },
  locale: string,
): boolean {
  return (
    hasText(value.translations?.[locale]?.name) && hasText(value.translations?.[locale]?.intro)
  );
}
export function staticLocaleReady(
  publication: SeoLocalePublication | undefined,
  path: string,
  locale: string,
): boolean {
  return publication?.readyStaticPaths[locale]?.includes(path as StaticPath) === true;
}
