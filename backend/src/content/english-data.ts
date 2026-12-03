import { createHash } from "node:crypto";

export interface EnglishProduct {
  slug: string;
  sourceSha256: string;
  fields: {
    nameEn: string;
    shortDescriptionEn: string;
    descriptionEn: string;
    materialEn: string;
    formatEn: string;
    imageAltEn: string;
    seoTitleEn: string;
    seoDescriptionEn: string;
  };
}
export interface EnglishPost {
  slug: string;
  sourceSha256: string;
  fields: {
    titleEn: string;
    excerptEn: string;
    contentEn: string;
    seoTitleEn: string;
    seoDescriptionEn: string;
  };
}
export interface EnglishCategory {
  slug: string;
  sourceSha256: string;
  fields: { nameEn: string };
}
export interface EnglishContentData {
  schema: 1;
  products: EnglishProduct[];
  posts: EnglishPost[];
  categories: EnglishCategory[];
}

const fields = {
  products: [
    "nameEn",
    "shortDescriptionEn",
    "descriptionEn",
    "materialEn",
    "formatEn",
    "imageAltEn",
    "seoTitleEn",
    "seoDescriptionEn",
  ],
  posts: ["titleEn", "excerptEn", "contentEn", "seoTitleEn", "seoDescriptionEn"],
  categories: ["nameEn"],
} as const;
function invalid(): never {
  throw new Error("Invalid English content data");
}
const object = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);
const exact = (value: unknown, keys: readonly string[]): value is Record<string, unknown> =>
  object(value) &&
  Object.keys(value).length === keys.length &&
  keys.every((key) => Object.hasOwn(value, key));

function meaningfulHtml(html: string): boolean {
  const visible = html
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

export function validateEnglishContent(value: unknown): EnglishContentData {
  if (!exact(value, ["schema", "products", "posts", "categories"]) || value.schema !== 1) invalid();
  for (const group of ["products", "posts", "categories"] as const) {
    const records = value[group];
    if (!Array.isArray(records)) invalid();
    const seen = new Set<string>();
    for (const record of records) {
      if (
        !exact(record, ["slug", "sourceSha256", "fields"]) ||
        typeof record.slug !== "string" ||
        !record.slug ||
        record.slug.length > 191 ||
        /[/?#\\\s]/u.test(record.slug) ||
        [...record.slug].some((character) => character.charCodeAt(0) < 32) ||
        [".", ".."].includes(record.slug) ||
        seen.has(record.slug)
      )
        invalid();
      seen.add(record.slug);
      if (
        typeof record.sourceSha256 !== "string" ||
        !/^[a-f0-9]{64}$/.test(record.sourceSha256) ||
        !exact(record.fields, fields[group])
      )
        invalid();
      for (const [key, text] of Object.entries(record.fields)) {
        if (typeof text !== "string") invalid();
        if (Buffer.byteLength(text, "utf8") > (key === "contentEn" ? 0xffffffff : 65535)) invalid();
        const limit =
          key === "seoTitleEn"
            ? 100
            : key === "seoDescriptionEn"
              ? 320
              : key === "nameEn"
                ? group === "categories"
                  ? 191
                  : 255
                : key === "titleEn" || key === "materialEn" || key === "imageAltEn"
                  ? 255
                  : key === "formatEn"
                    ? 100
                    : undefined;
        if (limit !== undefined && [...text].length > limit) invalid();
      }
      if (group === "posts" && record.fields.contentEn !== "") {
        let content: unknown;
        try {
          content = JSON.parse(record.fields.contentEn as string);
        } catch {
          invalid();
        }
        if (
          !exact(content, ["format", "html"]) ||
          content.format !== "html-v1" ||
          typeof content.html !== "string"
        )
          invalid();
        if (!(record.fields.titleEn as string).trim() || !meaningfulHtml(content.html)) invalid();
      }
    }
  }
  return value as unknown as EnglishContentData;
}

export function englishSourceSha(
  kind: "product" | "post" | "category",
  source: readonly string[],
): string {
  if (
    !["product", "post", "category"].includes(kind) ||
    !Array.isArray(source) ||
    !source.every((s) => typeof s === "string")
  )
    invalid();
  return createHash("sha256")
    .update(JSON.stringify([kind, ...source]))
    .digest("hex");
}
