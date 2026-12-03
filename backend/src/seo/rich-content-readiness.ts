export function visibleText(value: unknown): boolean {
  return (
    typeof value === "string" &&
    Boolean(value.replace(/[\s\p{Cc}\p{Cf}\u115f\u1160\u3164\u2800\uffa0]/gu, ""))
  );
}

export function meaningfulHtml(html: string): boolean {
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
