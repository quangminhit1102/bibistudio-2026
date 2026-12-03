export type LocalizedText = { vi: string; en: string };

export interface PublicPostShape {
  slug: string;
  title: string;
  excerpt: string | null;
  category_name: string | null;
  author_name: string | null;
  publish_at: string | null;
  read_time: string | null;
  cover_url: string | null;
  content: string;
  seo_title: string;
  seo_description: string;
  title_en?: string;
  excerpt_en?: string;
  content_en?: string;
  seo_title_en?: string;
  seo_description_en?: string;
  category_name_en?: string;
  en_content_available?: boolean;
}

export interface PublicProductShape {
  slug: string;
  name: LocalizedText;
  description: LocalizedText;
  short_description: string | null;
  short_description_en: string | null;
  product_type: string;
  collection: string;
  price: number;
  compare_at: number;
  images: string[];
  image_alt: LocalizedText;
  dimensions: string | null;
  pages: string | null;
  material: LocalizedText;
  format: LocalizedText;
  occasion: string | null;
  featured: boolean;
  sort_order: number;
  seo_title: string;
  seo_description: string;
  seo_title_en: string;
  seo_description_en: string;
  /** Every attribute by the site's key: text, or a text per language. */
  attributes?: Record<string, string | LocalizedText>;
}

export interface PublicCategoryShape {
  name: string;
  name_en?: string;
  slug: string;
  parent_id: string | null;
  position: number;
}

/** `{ "<locale>": { name, plural?, tagline?, intro? } }` */
export type PublicTranslations = Record<string, Record<string, string>>;

export interface PublicCollectionShape {
  slug: string;
  name: string;
  tagline: string;
  translations?: PublicTranslations;
  image?: string | null;
}

export interface PublicProductTypeShape extends PublicCollectionShape {
  /** What a product's `product_type` holds; `slug` is the URL segment. */
  code: string;
}

export type PublicPostSummary = Omit<PublicPostShape, "content" | "content_en">;

export type PublicLookup<T> =
  { status: "found"; value: T } | { status: "missing" } | { status: "unavailable" };

const UNAVAILABLE = { status: "unavailable" } as const;

// Public content reads are client-side only and never throw. `missing` means the API itself
// answered 404 (the content was removed or unpublished); every other failure, including
// `fetch` being absent during an SSR build, is `unavailable`, so callers may fall back to the
// bundled copy. A 404 without a JSON body is the host's error page for a stopped backend.
async function lookup<T>(path: string): Promise<PublicLookup<T>> {
  const fetchImpl = typeof globalThis.fetch === "function" ? globalThis.fetch : undefined;
  if (!fetchImpl) return UNAVAILABLE;
  try {
    const response = await fetchImpl(path);
    if (response.ok) return { status: "found", value: (await response.json()) as T };
    const fromApi =
      response.status === 404 &&
      (response.headers.get("content-type") ?? "").includes("application/json");
    return fromApi ? { status: "missing" } : UNAVAILABLE;
  } catch {
    return UNAVAILABLE;
  }
}

// Where a detail page takes its content from; `null` means "not found". Content the API
// reports as missing stays missing: the bundled copy only covers an unavailable API.
export function pickSource<T, B>(
  api: PublicLookup<T>,
  bundled: () => B | undefined,
): { from: "api"; value: T } | { from: "bundle"; value: B } | null {
  if (api.status === "found") return { from: "api", value: api.value };
  if (api.status === "missing") return null;
  const value = bundled();
  return value === undefined ? null : { from: "bundle", value };
}

async function getJson<T>(path: string): Promise<T | null> {
  const result = await lookup<T>(path);
  return result.status === "found" ? result.value : null;
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");
async function normalizePost(value: unknown, detail: boolean): Promise<PublicPostShape | null> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as PublicPostShape;
  if (typeof row.slug !== "string" || typeof row.title !== "string") return null;
  const { postLocaleReady } = await import("../../backend/src/seo/content-readiness");
  const fieldsValid = [
    row.title_en,
    row.excerpt_en,
    row.seo_title_en,
    row.seo_description_en,
    row.category_name_en,
  ].every((value) => value === undefined || typeof value === "string");
  const result = {
    ...row,
    title_en: text(row.title_en),
    excerpt_en: text(row.excerpt_en),
    seo_title_en: text(row.seo_title_en),
    seo_description_en: text(row.seo_description_en),
    category_name_en: text(row.category_name_en),
    en_content_available:
      row.en_content_available === true &&
      fieldsValid &&
      Boolean(text(row.title_en).trim()) &&
      ((!detail && row.content_en === undefined) || postLocaleReady(row, "en")),
  };
  if (detail) result.content_en = text(row.content_en);
  else delete result.content_en;
  return result;
}

export const findPublicPost = async (slug: string): Promise<PublicLookup<PublicPostShape>> => {
  const result = await lookup<unknown>(`/api/public/posts/${encodeURIComponent(slug)}`);
  if (result.status !== "found") return result;
  const value = await normalizePost(result.value, true);
  return value ? { status: "found", value } : UNAVAILABLE;
};

function normalizeProduct(value: unknown): PublicProductShape | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as PublicProductShape;
  return {
    ...row,
    seo_title_en: typeof row.seo_title_en === "string" ? row.seo_title_en : "",
    seo_description_en: typeof row.seo_description_en === "string" ? row.seo_description_en : "",
    short_description_en:
      typeof row.short_description_en === "string" ? row.short_description_en : null,
  };
}

export const findPublicProduct = async (
  slug: string,
): Promise<PublicLookup<PublicProductShape>> => {
  const result = await lookup<unknown>(`/api/public/products/${encodeURIComponent(slug)}`);
  if (result.status !== "found") return result;
  const value = normalizeProduct(result.value);
  return value ? { status: "found", value } : UNAVAILABLE;
};

export const getPublicPosts = async (): Promise<PublicPostSummary[] | null> => {
  const rows = await getJson<unknown>("/api/public/posts");
  if (!Array.isArray(rows)) return null;
  const posts = await Promise.all(rows.map((row) => normalizePost(row, false)));
  return posts.every((post): post is PublicPostShape => post !== null) ? posts : null;
};

export const getPublicBlogReadiness = async (): Promise<{ enContentAvailable: boolean } | null> => {
  const result = await getJson<unknown>("/api/public/blog-readiness");
  return result &&
    typeof result === "object" &&
    "enContentAvailable" in result &&
    typeof result.enContentAvailable === "boolean"
    ? { enContentAvailable: result.enContentAvailable }
    : null;
};

export const getPublicProducts = async (): Promise<PublicProductShape[] | null> => {
  const rows = await getJson<unknown>("/api/public/products");
  if (!Array.isArray(rows)) return null;
  const products = rows.map(normalizeProduct);
  return products.every((product): product is PublicProductShape => product !== null)
    ? products
    : null;
};

export const getPublicCategories = async (
  scope: "product" | "content" = "product",
): Promise<PublicCategoryShape[] | null> => {
  const rows = await getJson<PublicCategoryShape[]>(
    `/api/public/categories?scope=${encodeURIComponent(scope)}`,
  );
  if (scope !== "content") return rows;
  if (
    !Array.isArray(rows) ||
    rows.some((row) => !row || typeof row !== "object" || Array.isArray(row))
  )
    return null;
  return rows.map((row) => ({ ...row, name_en: text(row.name_en) }));
};

export const getPublicCollections = (): Promise<PublicCollectionShape[] | null> =>
  getJson<PublicCollectionShape[]>("/api/public/collections");

export const getPublicProductTypes = (): Promise<PublicProductTypeShape[] | null> =>
  getJson<PublicProductTypeShape[]>("/api/public/product-types");
