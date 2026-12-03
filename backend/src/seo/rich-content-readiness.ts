export const MAX_RICH_CONTENT_TAGS = 2000;
export const MAX_RICH_CONTENT_DEPTH = 40;
const voidTags = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

export function richHtmlWithinLimits(html: string): boolean {
  let tags = 0;
  for (let index = html.indexOf("<"); index !== -1; index = html.indexOf("<", index + 1)) {
    if (++tags > MAX_RICH_CONTENT_TAGS) return false;
  }
  const stack: string[] = [];
  for (const match of html.matchAll(/<!--[\s\S]*?(?:-->|$)|<\/?([a-z][\w:-]*)\b[^>]*(?:>|$)/gi)) {
    if (!match[1]) continue;
    const name = match[1].toLowerCase();
    if (match[0].startsWith("</")) {
      const index = stack.lastIndexOf(name);
      if (index !== -1) stack.length = index;
    } else if (!voidTags.has(name)) {
      stack.push(name);
      if (stack.length > MAX_RICH_CONTENT_DEPTH) return false;
    }
  }
  return true;
}

export function richContentWithinLimits(value: string): boolean {
  try {
    const parsed: unknown = JSON.parse(value);
    if (
      parsed &&
      typeof parsed === "object" &&
      "format" in parsed &&
      parsed.format === "html-v1" &&
      "html" in parsed &&
      typeof parsed.html === "string"
    )
      return richHtmlWithinLimits(parsed.html);
  } catch {
    return richHtmlWithinLimits(value);
  }
  return richHtmlWithinLimits(value);
}

export function visibleText(value: unknown): boolean {
  return (
    typeof value === "string" &&
    Boolean(value.replace(/[\s\p{Cc}\p{Cf}\p{M}\u115f\u1160\u3164\u2800\uffa0]/gu, ""))
  );
}

export function meaningfulHtml(html: string): boolean {
  if (!richHtmlWithinLimits(html)) return false;
  const sanitized = html
    .replace(/<!--[\s\S]*?(?:-->|$)/g, "")
    .replace(
      /<(script|style|template|iframe|title|svg|math|noembed|noframes|noscript|audio|video|head|foreignobject|annotation-xml|desc|mi|mn|mo|ms|mtext|selectedcontent|xmp|plaintext|select|object)\b[^>]*(?:>|$)[\s\S]*?(?:<\/\1\s*>|$)/gi,
      "",
    );
  const tags = /<(?:[^>"']|"[^"]*(?:"|$)|'[^']*(?:'|$))*(?:>|$)/g;
  const text = sanitized
    .replace(tags, "")
    .replace(/&#(x[\da-f]+|\d+);?/gi, (_, value: string) => {
      const hex = /^x/i.test(value);
      const code = Number.parseInt(hex ? value.slice(1) : value, hex ? 16 : 10);
      return code <= 0x10ffff ? String.fromCodePoint(code) : "\ufffd";
    })
    .replace(/&[A-Za-z][A-Za-z0-9]*;?/g, "");
  if (visibleText(text)) return true;
  return [...sanitized.matchAll(tags)].some(([tag]) => {
    if (!tag.endsWith(">") || !/^<img(?:\s|\/?>)/i.test(tag)) return false;
    const media = [
      ...tag.slice(4).matchAll(/(?:^|\s)([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g),
    ].find((a) => a[1].toLowerCase() === "data-media-id");
    return Boolean(
      media &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        media[2] ?? media[3] ?? media[4] ?? "",
      ),
    );
  });
}
