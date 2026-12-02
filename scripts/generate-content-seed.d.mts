export function buildContentSeed(
  catalogue: string,
  blog: string,
  assets?: Record<string, string>,
): {
  products: { collection: string; featured: boolean; imageIds: string[] }[];
  productCategories: { slug: string; image: string }[];
};

export function readCatalogueAssets(
  catalogue: string,
  directory?: string,
): Promise<Record<string, string>>;

export function buildContentImageOverrides(
  catalogue: string,
  blog: string,
  assets?: Record<string, string>,
): Record<string, string>;
