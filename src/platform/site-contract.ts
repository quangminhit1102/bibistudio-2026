// The contract between the reusable core and one brand's `site/` directory.
import type { Product } from "@/data/catalogue";
import type { PublicHomepage } from "@/lib/homepage-api";
import type { ShareImage, StaticPath } from "../../backend/src/seo/model";
import type { DefaultLocaleResources } from "./site";
import { customerImportHeaders, normalizeCustomerImportHeader } from "./customer-import-headers.ts";

export type NavItem = { to: string; label: string };
export type SocialLink = {
  id: string;
  label: string;
  href: string;
  /** Text shown beside the label in contact lists; defaults to the label. */
  display?: string;
  /** Locale-specific display text; missing or blank values fall back to display, then label. */
  displayTranslations?: Record<string, string>;
};
export type SiteLocation = {
  name: string;
  nameTranslations?: Record<string, string>;
  address: string;
  addressTranslations?: Record<string, string>;
  lat: number;
  lng: number;
  /** Free-text place query used to build map links. */
  query: string;
};

/**
 * Admin features a site switches on. The dashboard and a user's own profile and appearance
 * pages belong to no module and are always on.
 */
export type AdminModuleId =
  | "erp"
  | "content"
  | "products"
  | "inventory"
  | "customers"
  | "sales"
  | "analytics"
  | "accounts"
  | "audit"
  | "notifications"
  | "settings"
  | "components";
export type SiteConfig = {
  discovery?: { href: string; icon: string };
  name: string;
  shortName: string;
  tagline?: string;
  /** Public origin, `https://` only, no path. */
  url: string;
  locales: string[];
  defaultLocale: string;
  i18n?: { autoDetect?: { enabled: boolean; fallbackLocale: string } };
  contact: {
    phone: string;
    phoneDisplay: string;
    /** E.164 form for structured data, e.g. `+84392969000`. */
    phoneInternational?: string;
    email: string;
    social: SocialLink[];
    location?: SiteLocation;
  };
  /** Legal entity printed on business documents. */
  company?: { legalName: string; address: string };
  seo: {
    indexableLocales?: readonly string[];
    titleSuffix: string;
    description: string;
    descriptionTranslations?: Record<string, string>;
    /** Public paths, resolved against `url`. */
    logo?: string;
    ogImage?: string | LocalizedShareImage;
    pageImages?: Partial<Record<StaticPath, string | LocalizedShareImage>>;
    googleSiteVerification?: string;
  };
  fonts: { href: string }[];
  preconnect?: { href: string; crossOrigin?: boolean }[];
  admin: { title: string; modules: AdminModuleId[]; stockThresholds?: [number, number] };
};

type LocalizedShareImage = ShareImage & { altTranslations?: Record<string, string> };

export function localizedSiteSeo(
  config: Pick<SiteConfig, "seo" | "defaultLocale">,
  locale: string,
) {
  const text = (fallback: string, translations?: Record<string, string>) => {
    const value = locale === config.defaultLocale ? undefined : translations?.[locale];
    return typeof value === "string" && value.trim() ? value : fallback;
  };
  const image = (
    value: string | LocalizedShareImage | undefined,
  ): string | ShareImage | undefined => {
    if (!value || typeof value === "string") return value;
    const { altTranslations, ...original } = value;
    const alt = text(original.alt ?? "", altTranslations);
    return { ...original, ...(original.alt !== undefined || alt ? { alt } : {}) };
  };
  return {
    description: text(config.seo.description, config.seo.descriptionTranslations),
    ogImage: image(config.seo.ogImage),
    pageImages: Object.fromEntries(
      Object.entries(config.seo.pageImages ?? {}).map(([path, value]) => [path, image(value)]),
    ) as Partial<Record<StaticPath, string | ShareImage>>,
  };
}

function fail(field: string, reason: string): never {
  throw new Error(`Invalid site config: ${field} ${reason}`);
}

function origin(value: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return fail("url", "must be an absolute https:// URL");
  }
  if (parsed.protocol !== "https:") fail("url", "must use https://");
  if (parsed.pathname !== "/" || parsed.search || parsed.hash)
    fail("url", "must be an origin without path, query or hash");
  return parsed.origin;
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

export function defineSite(config: SiteConfig): SiteConfig {
  if (!config.name.trim()) fail("name", "must not be empty");
  if (!config.shortName.trim()) fail("shortName", "must not be empty");
  if (config.locales.length === 0) fail("locales", "must list at least one locale");
  if (!config.locales.includes(config.defaultLocale))
    fail("defaultLocale", "must be one of locales");
  const thresholds = config.admin.stockThresholds;
  if (
    thresholds &&
    (!Array.isArray(thresholds) ||
      thresholds.length !== 2 ||
      thresholds.some((v) => !Number.isSafeInteger(v) || v <= 0) ||
      thresholds[0] >= thresholds[1])
  )
    fail("admin.stockThresholds", "must be two increasing positive integers");
  indexableLocalesFor(config);
  const detection = config.i18n?.autoDetect;
  if (detection && !config.locales.includes(detection.fallbackLocale))
    fail("i18n.autoDetect.fallbackLocale", "must be one of locales");
  return deepFreeze(structuredClone({ ...config, url: origin(config.url) }));
}

export function indexableLocalesFor(config: {
  defaultLocale: string;
  locales: readonly string[];
  seo?: { indexableLocales?: readonly string[] };
}): readonly string[] {
  const configured = config.seo?.indexableLocales;
  const locales = configured === undefined ? [config.defaultLocale] : configured;
  if (
    !Array.isArray(locales) ||
    new Set(locales).size !== locales.length ||
    locales.some((locale) => !config.locales.includes(locale))
  )
    fail("seo.indexableLocales", "must contain unique configured locales");
  return [...locales];
}

export function siteUrl(site: Pick<SiteConfig, "url">, path = ""): string {
  return path ? `${site.url}/${path.replace(/^\/+/, "")}` : site.url;
}

/** Text per locale code, e.g. `{ vi: "Sổ tay", en: "Notebook" }`. */
export type Localized = Record<string, string>;
export type AttributeOption = { value: string; label: Localized; note?: Localized };
export type ProductAttribute =
  | { key: string; label: Localized; type: "text" | "localized-text" }
  | { key: string; label: Localized; type: "select"; options: AttributeOption[] };
export type SelectAttribute = Extract<ProductAttribute, { type: "select" }>;

/** `layout: "feature"` opens the page with a full-width image beside the title. */
export type CollectionPageConfig = {
  layout?: "feature";
  quote?: string | Localized;
  themes?: (string | Localized)[];
};

export type CatalogueConfig = {
  /** Product attributes in display order. */
  attributes: ProductAttribute[];
  /** Collection slug -> key of the `select` attribute its products are grouped by. */
  groupBy: Record<string, string>;
  /** Collection slug -> what its page adds to the standard layout. */
  collectionPages?: Record<string, CollectionPageConfig>;
};

export type CustomerFieldConfig = {
  extraFields: {
    key: string;
    label: string;
    type: "text" | "number" | "boolean";
    importHeaders?: string[];
  }[];
};

export function defineCustomers(config: CustomerFieldConfig): CustomerFieldConfig {
  const keys = new Set<string>();
  const headers = new Set(
    [...Object.values(customerImportHeaders).flat(), "STT"].map(normalizeCustomerImportHeader),
  );
  if (config.extraFields.length > 30)
    throw new Error("Invalid customers config: at most 30 fields");
  for (const field of config.extraFields) {
    if (
      !/^[a-z][a-zA-Z0-9]{0,63}$/.test(field.key) ||
      keys.has(field.key) ||
      !field.label.trim() ||
      !["text", "number", "boolean"].includes(field.type)
    )
      throw new Error(`Invalid customers config: ${field.key}`);
    keys.add(field.key);
    for (const header of [field.label, ...(field.importHeaders ?? [])]) {
      const normalized = normalizeCustomerImportHeader(header);
      if (!normalized || headers.has(normalized))
        throw new Error(
          `Invalid customers config: import header collision or empty header "${header}" (${field.key})`,
        );
      headers.add(normalized);
    }
  }
  return deepFreeze(structuredClone(config));
}

function failCatalogue(field: string, reason: string): never {
  throw new Error(`Invalid catalogue config: ${field} ${reason}`);
}

export function defineCatalogue(config: CatalogueConfig): CatalogueConfig {
  const keys = new Set<string>();
  for (const attribute of config.attributes) {
    const field = `attributes.${attribute.key}`;
    if (!/^[a-z][a-zA-Z0-9]*$/.test(attribute.key))
      failCatalogue(field, "key must start with a lowercase letter and use letters and digits");
    if (keys.has(attribute.key)) failCatalogue(field, "is declared twice");
    keys.add(attribute.key);
    if (attribute.type !== "select") continue;
    if (attribute.options.length === 0) failCatalogue(field, "must list at least one option");
    const values = attribute.options.map((option) => option.value);
    if (new Set(values).size !== values.length)
      failCatalogue(field, "has a duplicate option value");
  }
  for (const [collection, key] of Object.entries(config.groupBy)) {
    const attribute = config.attributes.find((a) => a.key === key);
    if (attribute?.type !== "select")
      failCatalogue(`groupBy.${collection}`, `must name a declared select attribute, got "${key}"`);
  }
  return deepFreeze(structuredClone(config));
}

/** Keys retained by the v1 SEO snapshot protocol. */
export const foundationMessageKeys = [
  "nav.home",
  "nav.products",
  "nav.collections",
  "nav.journal",
  "nav.about",
  "nav.contact",
  "header.productTypes",
  "header.viewAll",
  "header.comingSoon",
  "header.openMenu",
  "header.closeMenu",
  "header.home",
  "header.mainNav",
  "header.mobileNav",
  "header.call",
  "footer.sloganStart",
  "footer.sloganAccent",
  "footer.sloganEnd",
  "footer.about",
  "footer.story",
  "footer.map",
  "footer.apiTest",
  "search.open",
  "search.placeholder",
  "search.keyword",
  "search.close",
  "search.results",
  "search.empty",
  "card.featured",
  "card.empty",
  "contact.phone",
  "contact.email",
  "contactBand.title",
  "contactBand.accent",
  "contactBand.text",
  "contactBand.action",
  "productBar.message",
  "productBar.copied",
  "productBar.about",
  "productBar.call",
  "productBar.chat",
  "floating.label",
  "floating.call",
  "floating.phone",
  "floating.zalo",
  "floating.facebook",
  "floating.messenger",
  "backToTop",
  "language.heading",
  "language.soon",
  "home.title",
  "home.description",
  "about.title",
  "about.description",
  "contact.title",
  "contact.description",
  "products.metaTitle",
  "products.metaDescription",
  "products.eyebrow",
  "products.heading",
  "products.lead",
  "products.sort",
  "products.sortNewest",
  "products.sortCollection",
  "products.sortName",
  "products.filterType",
  "products.filterCollection",
  "products.filterAll",
  "products.searchPlaceholder",
  "products.searchLabel",
  "products.filterOpen",
  "products.filterOpenCount",
  "products.showing",
  "products.filterClear",
  "products.filterTitle",
  "products.filterClose",
  "products.filterApply",
  "product.notFoundTitle",
  "product.notFoundLead",
  "product.viewAll",
  "product.collection",
  "product.askTitle",
  "product.askText",
  "product.askAction",
  "product.related",
  "collection.metaTitle",
  "collection.notFoundTitle",
  "collection.viewAll",
  "collection.eyebrow",
  "collection.count",
  "collection.groupCount",
  "collection.comingSoon",
  "collection.groupNav",
  "collection.products",
  "collection.next",
  "collections.metaTitle",
  "collections.metaDescription",
  "collections.eyebrow",
  "collections.heading",
  "collections.lead",
  "collections.count",
  "blog.metaTitle",
  "blog.metaDescription",
  "blog.heading",
  "blog.lead",
  "blog.notFoundMetaTitle",
  "blog.notFoundTitle",
  "blog.viewAll",
  "blog.toc",
  "blog.topic",
  "blog.inVietnamese",
  "blog.back",
  "apiTest.metaTitle",
  "apiTest.unreachable",
  "apiTest.eyebrow",
  "apiTest.heading",
  "apiTest.lead",
  "apiTest.loading",
  "apiTest.error",
  "apiTest.matched",
  "apiTest.mismatched",
  "apiTest.retry",
  "notFound.metaTitle",
  "notFound.title",
  "notFound.text",
  "error.title",
  "error.text",
  "error.retry",
  "goHome",
  "discovery.label",
  "discovery.open",
  "close",
  "privacy.title",
  "privacy.text",
  "privacy.allow",
  "privacy.signal",
  "privacy.note",
  "gallery.fullscreen",
  "gallery.fullscreenImage",
  "gallery.image",
  "gallery.dialog",
  "gallery.previousImage",
  "gallery.nextImage",
  "gallery.previous",
  "gallery.next",
  "placeholder.label",
  "placeholder.text",
  "magnifier.hover",
  "magnifier.zoomOut",
  "magnifier.zoomIn",
  "heroSlides.choose",
  "pagination.page",
  "pagination.label",
] as const satisfies readonly MessageKey[];

/** Every text the public interface asks its site for. `{name}` marks a value filled in by the caller. */
export const messageKeys = [
  "hero.previous",
  "hero.next",
  "hero.chooseSlide",
  "hero.pause",
  "hero.play",
  "hero.carousel",
  "hero.slideOf",
  ...foundationMessageKeys,
  "language.vietnamese",
  "language.english",
  "language.viShort",
  "language.enShort",
  "language.headerSoon",
  "homePage.collection.explore",
  "homePage.hero.alt",
  "homePage.hero.label",
  "homePage.hero.eyebrow",
  "homePage.hero.firstLine",
  "homePage.hero.accentLine",
  "homePage.hero.lastLine",
  "homePage.hero.lead",
  "homePage.hero.collections",
  "homePage.hero.products",
  "homePage.statement.firstLine",
  "homePage.statement.lastLine",
  "homePage.statement.accent",
  "homePage.statement.body",
  "homePage.collections.heading",
  "homePage.collections.all",
  "homePage.featured.eyebrow",
  "homePage.featured.heading",
  "homePage.featured.all",
  "homePage.types.heading",
  "homePage.types.lead",
  "homePage.story.eyebrow",
  "homePage.story.firstLine",
  "homePage.story.accentLine",
  "homePage.story.explore",
  "homePage.occasion.eyebrow",
  "homePage.occasion.heading",
  "homePage.occasion.lead",
  "homePage.photos.eyebrow",
  "homePage.photos.heading",
  "homePage.about.eyebrow",
  "homePage.about.body",
  "homePage.about.action",
  "homePage.occasion.count",
  "homePage.occasion.comingSoon",
  "homePage.photos.alt",
  "aboutPage.values.story.title",
  "aboutPage.values.story.body",
  "aboutPage.values.craft.title",
  "aboutPage.values.craft.body",
  "aboutPage.values.care.title",
  "aboutPage.values.care.body",
  "aboutPage.steps.gather.label",
  "aboutPage.steps.gather.title",
  "aboutPage.steps.gather.body",
  "aboutPage.steps.sketch.label",
  "aboutPage.steps.sketch.title",
  "aboutPage.steps.sketch.body",
  "aboutPage.steps.tell.label",
  "aboutPage.steps.tell.title",
  "aboutPage.steps.tell.body",
  "aboutPage.steps.touch.label",
  "aboutPage.steps.touch.title",
  "aboutPage.steps.touch.body",
  "aboutPage.gallery.explore.alt",
  "aboutPage.gallery.explore.caption",
  "aboutPage.gallery.coffee.alt",
  "aboutPage.gallery.coffee.caption",
  "aboutPage.gallery.hoiAn.alt",
  "aboutPage.gallery.hoiAn.caption",
  "aboutPage.gallery.hoGuom.alt",
  "aboutPage.gallery.hoGuom.caption",
  "aboutPage.intro.eyebrow",
  "aboutPage.intro.title",
  "aboutPage.intro.lead",
  "aboutPage.hero.alt",
  "aboutPage.story.eyebrow",
  "aboutPage.story.heading",
  "aboutPage.story.accent",
  "aboutPage.story.memory",
  "aboutPage.story.inspiration",
  "aboutPage.story.slow",
  "aboutPage.values.eyebrow",
  "aboutPage.values.heading",
  "aboutPage.products.alt",
  "aboutPage.products.eyebrow",
  "aboutPage.products.heading",
  "aboutPage.products.kinds",
  "aboutPage.products.memory",
  "aboutPage.process.eyebrow",
  "aboutPage.process.heading",
  "aboutPage.gallery.eyebrow",
  "aboutPage.gallery.heading",
  "aboutPage.quote.eyebrow",
  "aboutPage.quote.body",
  "aboutPage.explore.eyebrow",
  "aboutPage.explore.products",
  "aboutPage.explore.collectionsEyebrow",
  "aboutPage.explore.collections",
  "contactPage.intro.eyebrow",
  "contactPage.intro.title",
  "contactPage.intro.lead",
  "contactPage.map.eyebrow",
  "contactPage.map.heading",
  "contactPage.map.body",
  "contactPage.location.eyebrow",
  "contactPage.location.directions",
  "contactPage.location.maps",
  "contactPage.map.title",
] as const satisfies readonly MessageKey[];
export type MessageKey = keyof DefaultLocaleResources;
export type Messages = Record<MessageKey, string>;

/** Checks that a site words every text; the build stops on the first site that does not. */
export function defineMessages(messages: Messages): Messages {
  if (!messages || typeof messages !== "object" || Array.isArray(messages))
    throw new Error("Site messages must be a flat string dictionary");
  const given: Record<string, unknown> = messages;
  const missing = messageKeys.filter((key) => typeof given[key] !== "string");
  if (missing.length) throw new Error(`Site messages lack: ${missing.join(", ")}`);
  const unexpected = Object.keys(given).filter(
    (key) => !(messageKeys as readonly string[]).includes(key),
  );
  if (unexpected.length)
    throw new Error(`Site messages have unexpected keys: ${unexpected.join(", ")}`);
  return messages;
}

export function materializeSiteMessages<T extends Record<string, string>>(
  messages: T,
  config: SiteConfig,
): T {
  const values: Record<string, string | undefined> = {
    siteName: config.name,
    siteShortName: config.shortName,
    sitePhoneDisplay: config.contact?.phoneDisplay,
    siteTitleSuffix: config.seo?.titleSuffix,
  };
  return Object.fromEntries(
    Object.entries(messages).map(([key, text]) => [
      key,
      text.replace(
        /\{(siteName|siteShortName|sitePhoneDisplay|siteTitleSuffix)\}/g,
        (_token, name: string) => {
          const value = values[name];
          if (typeof value !== "string") throw new Error(`Missing site constant ${name} at ${key}`);
          return value;
        },
      ),
    ]),
  ) as T;
}

/** What the home route hands to the site's home page. */
export type HomePageProps = { products: Product[]; homepage?: PublicHomepage };
