import type { Pool, RowDataPacket } from "mysql2/promise";
import type { Clock } from "../config";
import { seoOrigin, type SeoPage, type SeoSite } from "./model";
import { decideSeoLocale } from "./locale-policy";
import { productReady, typeReady, collectionReady } from "./resolve";
import { createContentPublicService } from "../content/public-service";
import { blogLocaleReady } from "./locale-readiness";
import { cachedPostLocaleReady } from "./post-readiness-cache";

export type SitemapEntry = {
  loc: string;
  lastmod?: string;
  alternates?: { hreflang: string; href: string }[];
};
export type SitemapFiles = { root: string; parts: string[] };
const maxUrls = 50_000;
const maxBytes = 50 * 1024 * 1024;
const declaration = '<?xml version="1.0" encoding="UTF-8"?>\n';
const start = (alternates = false) =>
  declaration +
  `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"${alternates ? ' xmlns:xhtml="http://www.w3.org/1999/xhtml"' : ""}>\n`;
const end = "</urlset>\n";

function lastmod(value: unknown): string | undefined {
  if (!(value instanceof Date) && typeof value !== "string") return;
  const date =
    value instanceof Date
      ? value
      : new Date(value.includes("T") ? value : value.replace(" ", "T") + "Z");
  return Number.isFinite(+date) ? date.toISOString() : undefined;
}

function contentUrl(base: string, root: string, slug: string): string | undefined {
  if (
    !slug ||
    slug === "." ||
    slug === ".." ||
    slug.includes("/") ||
    slug.includes("\\") ||
    Array.from(slug).some(
      (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
    ) ||
    /%(?:2e|2f|5c|25)/i.test(slug)
  )
    return;
  try {
    return new URL(`/${root}/${encodeURIComponent(slug)}`, base).href;
  } catch {
    return;
  }
}

const staticKinds = {
  "/": "home",
  "/products": "products",
  "/collections": "collections",
  "/blog": "blog",
  "/about": "about",
  "/contact": "contact",
} as const satisfies Record<string, SeoPage["kind"]>;

function englishTranslation(value: unknown): Record<string, unknown> {
  try {
    const parsed = typeof value === "string" ? JSON.parse(value) : value;
    const english = parsed?.en;
    return english && typeof english === "object" && !Array.isArray(english) ? english : {};
  } catch {
    return {};
  }
}

export async function* iterateSitemapEntries(
  pool: Pool,
  site: SeoSite,
  clock: Clock,
): AsyncIterable<SitemapEntry> {
  const base = seoOrigin(site.origin);
  const seen = new Set<string>();
  const now = clock.now();
  const config = site.foundationLocales ?? { defaultLocale: site.locale, locales: [site.locale] };
  const hasEnglishPosts =
    config.locales.includes("en") &&
    site.localePublication?.indexableLocales.includes("en") === true &&
    Object.hasOwn(site.staticPages, "/blog") &&
    blogLocaleReady(site.localePublication, "en", true, config.defaultLocale)
      ? await createContentPublicService(pool, clock).hasEnglishPosts()
      : false;
  function* localizedEntries(
    path: string,
    kind: SeoPage["kind"],
    enContentAvailable = false,
    date?: string,
  ): Iterable<SitemapEntry> {
    for (const locale of new Set(config.locales)) {
      const localized =
        locale === config.defaultLocale ? path : `/${locale}${path === "/" ? "" : path}`;
      const decision = decideSeoLocale(
        site,
        { kind, path: localized, title: "", description: "", breadcrumbs: [], enContentAvailable },
        locale,
      );
      if (!decision.indexable) continue;
      yield {
        loc: new URL(decision.canonicalPath, base).href,
        ...(date ? { lastmod: date } : {}),
        ...(decision.alternates.length ? { alternates: decision.alternates } : {}),
      };
    }
  }
  for (const path of Object.keys(site.staticPages)) {
    if (!Object.hasOwn(staticKinds, path)) continue;
    const kind = staticKinds[path as keyof typeof staticKinds];
    const loc = new URL(path, base).href;
    seen.add(loc);
    yield* localizedEntries(path, kind, kind === "blog" && hasEnglishPosts);
  }
  for (const [table, root, kind, predicate, parameters, columns] of [
    ["product_types", "products", "productType", "active=1", [], ",translations"],
    ["product_categories", "collections", "collection", "active=1", [], ",translations"],
    ["products", "products", "product", "status='published'", [], ",name_en,description_en"],
    [
      "posts",
      "blog",
      "article",
      "status='published' AND (publish_at IS NULL OR publish_at <= ?)",
      [now],
      ",title_en,content_en,revision",
    ],
  ] as const) {
    let cursor = "";
    for (;;) {
      const [rows] = await pool.query<RowDataPacket[]>(
        `SELECT id,slug,updated_at${columns} FROM ${table} WHERE ${predicate} AND id > ? ORDER BY id LIMIT ?`,
        [...parameters, cursor, 500],
      );
      for (const row of rows) {
        const loc = contentUrl(base, root, String(row.slug));
        if (!loc || seen.has(loc)) continue;
        seen.add(loc);
        const date = lastmod(row.updated_at);
        const english = englishTranslation(row.translations);
        const ready =
          kind === "product"
            ? productReady({ name: { en: row.name_en }, description: { en: row.description_en } })
            : kind === "productType"
              ? typeReady({ translations: { en: english } })
              : kind === "article"
                ? cachedPostLocaleReady(pool, {
                    id: row.id,
                    revision: row.revision,
                    title_en: row.title_en,
                    content_en: row.content_en,
                  })
                : kind === "collection" && collectionReady({ translations: { en: english } });
        yield* localizedEntries(new URL(loc).pathname, kind, ready, date);
      }
      if (rows.length < 500) break;
      const next = String(rows.at(-1)!.id);
      if (cursor === next) throw new Error("Sitemap cursor did not advance");
      cursor = next;
    }
  }
}

function escapeXml(value: string): string {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 32 && code !== 9 && code !== 10 && code !== 13)
      throw new Error("Invalid sitemap XML text");
  }
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function entryXml(entry: SitemapEntry): string {
  const date = lastmod(entry.lastmod);
  const links = (entry.alternates ?? [])
    .map(
      ({ hreflang, href }) =>
        `<xhtml:link rel="alternate" hreflang="${escapeXml(hreflang)}" href="${escapeXml(href)}"/>`,
    )
    .join("");
  return `<url><loc>${escapeXml(entry.loc)}</loc>${date ? `<lastmod>${date}</lastmod>` : ""}${links}</url>\n`;
}

export function buildSitemapDocument(entries: SitemapEntry[]): string {
  if (entries.length > maxUrls) throw new Error("Sitemap URL limit exceeded");
  const document =
    start(entries.some((entry) => Boolean(entry.alternates?.length))) +
    entries.map(entryXml).join("") +
    end;
  if (Buffer.byteLength(document) > maxBytes) throw new Error("Sitemap byte limit exceeded");
  return document;
}

export async function buildSitemapFiles(
  entries: AsyncIterable<SitemapEntry>,
  site: Pick<SeoSite, "origin">,
): Promise<SitemapFiles> {
  const base = seoOrigin(site.origin);
  const overhead = Buffer.byteLength(start() + end);
  const namespaceBytes = Buffer.byteLength(start(true)) - Buffer.byteLength(start());
  const parts: string[] = [];
  let chunks: string[] = [];
  let bytes = overhead;
  let alternates = false;
  const flush = () => {
    parts.push(start(alternates) + chunks.join("") + end);
    chunks = [];
    bytes = overhead;
    alternates = false;
  };
  for await (const entry of entries) {
    const chunk = entryXml(entry);
    const size = Buffer.byteLength(chunk);
    const hasAlternates = Boolean(entry.alternates?.length);
    if (overhead + size + (hasAlternates ? namespaceBytes : 0) > maxBytes)
      throw new Error("Sitemap entry byte limit exceeded");
    if (
      chunks.length === maxUrls ||
      bytes + size + (hasAlternates && !alternates ? namespaceBytes : 0) > maxBytes
    )
      flush();
    if (hasAlternates && !alternates) {
      alternates = true;
      bytes += namespaceBytes;
    }
    chunks.push(chunk);
    bytes += size;
  }
  if (chunks.length || !parts.length) flush();
  if (parts.length === 1) return { root: parts[0], parts };
  const root =
    declaration +
    '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    parts
      .map(
        (_, index) =>
          `<sitemap><loc>${escapeXml(new URL(`/sitemap-${index + 1}.xml`, base).href)}</loc></sitemap>\n`,
      )
      .join("") +
    "</sitemapindex>\n";
  if (parts.length > maxUrls || Buffer.byteLength(root) > maxBytes)
    throw new Error("Sitemap index limit exceeded");
  return { root, parts };
}

export function createSitemapCache(load: () => Promise<SitemapFiles>, clock: Clock) {
  type Generation = SitemapFiles & { expiresAt: number };
  let cached: Generation | undefined;
  let refresh: Promise<Generation> | undefined;
  let failure: { error: unknown; expiresAt: number } | undefined;
  return (): Promise<Generation> => {
    if (cached && +clock.now() < cached.expiresAt) return Promise.resolve(cached);
    if (failure && +clock.now() < failure.expiresAt) return Promise.reject(failure.error);
    refresh ??= Promise.resolve()
      .then(load)
      .then((files) => {
        failure = undefined;
        return (cached = { ...files, expiresAt: +clock.now() + 60_000 });
      })
      .catch((error: unknown) => {
        failure = { error, expiresAt: +clock.now() + 5000 };
        throw error;
      })
      .finally(() => {
        refresh = undefined;
      });
    return refresh;
  };
}
