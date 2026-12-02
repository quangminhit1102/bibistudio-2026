import type { HeadModel } from "./model";

type Tag = {
  start: number;
  end: number;
  name: string;
  closing: boolean;
  attributes: Map<string, string>;
};

function* tags(html: string): Generator<Tag> {
  const pattern = /<!--[\s\S]*?-->|<(?:[^"'<>]|"[^"]*"|'[^']*')*>/g;
  let match;
  while ((match = pattern.exec(html))) {
    const opening = match[0];
    const name = /^<\/?([a-z][\w:-]*)\b/i.exec(opening)?.[1]?.toLowerCase();
    if (!name || opening.startsWith("<!--")) continue;
    const closing = opening.startsWith("</");
    const attributes = new Map<string, string>();
    for (const attribute of opening
      .slice(name.length + 1, -1)
      .matchAll(/([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)) {
      const key = attribute[1].toLowerCase();
      if (!attributes.has(key))
        attributes.set(key, attribute[2] ?? attribute[3] ?? attribute[4] ?? "");
    }
    let end = pattern.lastIndex;
    if (!closing && ["script", "style", "title", "noscript"].includes(name)) {
      const close = new RegExp(`</${name}\\s*>`, "gi");
      close.lastIndex = end;
      if (!close.exec(html)) throw new Error("Invalid HTML shell raw text");
      end = close.lastIndex;
      pattern.lastIndex = end;
    }
    yield { start: match.index, end, name, closing, attributes };
  }
}

function seoTag(tag: Tag): boolean {
  if (tag.closing) return false;
  if (tag.name === "title") return true;
  if (tag.name === "link") {
    const relations = (tag.attributes.get("rel") ?? "").toLowerCase().split(/\s+/);
    return (
      relations.includes("canonical") ||
      (relations.includes("alternate") &&
        tag.attributes.has("hreflang") &&
        tag.attributes.get("data-seo") === "ssr")
    );
  }
  if (tag.name === "script")
    return tag.attributes.get("type")?.trim().toLowerCase() === "application/ld+json";
  if (tag.name !== "meta") return false;
  return [tag.attributes.get("name"), tag.attributes.get("property")].some((value) => {
    const key = value?.toLowerCase() ?? "";
    return (
      ["description", "robots", "author", "google-site-verification"].includes(key) ||
      key.startsWith("og:") ||
      key.startsWith("twitter:")
    );
  });
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function headMarkup(head: HeadModel): string {
  const markup = [
    `<title data-seo="ssr">${escapeHtml(head.title)}</title>`,
    `<link data-seo="ssr" rel="canonical" href="${escapeHtml(head.canonical)}">`,
    ...(head.alternates ?? []).map(
      (link) =>
        `<link data-seo="ssr" rel="alternate" hreflang="${escapeHtml(link.hreflang)}" href="${escapeHtml(link.href)}">`,
    ),
    ...head.meta.map(
      (meta) =>
        `<meta data-seo="ssr"${meta.name ? ` name="${escapeHtml(meta.name)}"` : ""}${meta.property ? ` property="${escapeHtml(meta.property)}"` : ""} content="${escapeHtml(meta.content)}">`,
    ),
    ...head.jsonLd.map((schema) => {
      const json = JSON.stringify(schema)
        .replace(/</g, "\\u003c")
        .replace(/>/g, "\\u003e")
        .replace(/&/g, "\\u0026")
        .replace(/\u2028/g, "\\u2028")
        .replace(/\u2029/g, "\\u2029");
      return `<script data-seo="ssr" type="application/ld+json">${json}</script>`;
    }),
  ];
  return markup.join("\n") + "\n";
}

export function renderSeoShell(shell: string, head: HeadModel): string {
  if (head.language) {
    for (const tag of tags(shell)) {
      if (tag.name !== "html" || tag.closing) continue;
      if (tag.attributes.get("lang") !== head.language) {
        const opening = shell.slice(tag.start, tag.end);
        const value = `"${escapeHtml(head.language)}"`;
        let found = false;
        let changed = opening.replace(
          /\s+([^\s="'<>/]+)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?/g,
          (attribute, name: string) => {
            if (name.toLowerCase() !== "lang") return attribute;
            found = true;
            return ` lang=${value}`;
          },
        );
        if (!found) changed = opening.slice(0, -1) + ` lang=${value}>`;
        shell = shell.slice(0, tag.start) + changed + shell.slice(tag.end);
      }
      break;
    }
  }
  let start = -1;
  let cursor = -1;
  let retained = "";
  for (const tag of tags(shell)) {
    if (start < 0) {
      if (tag.name === "head" && !tag.closing) start = cursor = tag.end;
      continue;
    }
    if (tag.name === "head" && tag.closing) {
      return (
        shell.slice(0, start) +
        retained +
        shell.slice(cursor, tag.start) +
        headMarkup(head) +
        shell.slice(tag.start)
      );
    }
    if (seoTag(tag)) {
      retained += shell.slice(cursor, tag.start);
      cursor = tag.end;
    }
  }
  throw new Error("Invalid HTML shell head");
}
