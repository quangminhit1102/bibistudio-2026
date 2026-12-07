import type { PublicProductShape } from "./content-api";
import { getProduct, tx } from "@/data/catalogue";
import type { Product } from "@/data/catalogue";
import { selectOptions } from "./catalogue-attributes";
export type { PostView } from "./blog-content-adapter";
import { site } from "@/platform/site";

// Map the public API content shapes to the shapes the existing public components
// already render. Product type and collection pass through as stored: a value outside
// the known lists is labelled with its own slug, never relabelled as another type.

function asOccasion(value: string | null): string | undefined {
  return value && selectOptions("occasion").some((o) => o.value === value) ? value : undefined;
}

function localized(value: { vi: string; en: string }, fallbackVi = ""): { vi: string; en: string } {
  const vi = value.vi || fallbackVi || value.en;
  const en = value.en || value.vi || vi;
  return { vi, en };
}

export type SeoProduct = Product & {
  seoContent?: Pick<
    PublicProductShape,
    "name" | "description" | "short_description" | "short_description_en"
  >;
};

export function toPublicProduct(api: PublicProductShape): SeoProduct {
  const legacy = getProduct(api.slug);
  const imageAlt = localized(api.image_alt, api.name.vi);
  for (const locale of new Set([...Object.keys(api.name), ...Object.keys(api.image_alt)])) {
    const alt = (api.image_alt as Record<string, string>)[locale];
    if (locale !== site.defaultLocale && !(typeof alt === "string" && alt.trim())) {
      (imageAlt as Record<string, string>)[locale] =
        tx(api.name, locale) || (imageAlt as Record<string, string>)[site.defaultLocale];
    }
  }
  return {
    id: api.slug,
    slug: api.slug,
    name: localized(api.name),
    productType: api.product_type,
    collection: api.collection,
    occasion: asOccasion(api.occasion),
    description: localized(api.description, api.short_description ?? undefined),
    dimensions: api.dimensions ?? undefined,
    material: api.material.vi || api.material.en ? localized(api.material) : undefined,
    pages: api.pages ?? undefined,
    format: api.format.vi || api.format.en ? localized(api.format) : undefined,
    attributes: api.attributes,
    images: legacy ? legacy.images : api.images,
    imageAlt,
    featured: api.featured,
    sortOrder: api.sort_order,
    status: "published",
    seoContent: {
      name: api.name,
      description: api.description,
      short_description: api.short_description,
      short_description_en: api.short_description_en,
    },
  };
}
