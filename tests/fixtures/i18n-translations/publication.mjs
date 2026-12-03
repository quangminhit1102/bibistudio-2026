export const eligiblePaths = Object.freeze([
  "/",
  "/products",
  "/products/notebooks",
  "/products/bun-bo-hue-notebook",
  "/collections",
  "/collections/explore-vietnam",
  "/about",
  "/contact",
]);

export const readyStaticPaths = Object.freeze([
  "/",
  "/products",
  "/collections",
  "/about",
  "/contact",
]);

export const ineligiblePaths = Object.freeze([
  "/blog",
  "/blog/5-thoi-quen-viet-tay-de-song-cham-hon",
  "/blog?page=2",
  "/unknown",
  "/foo/bar",
  "/about/x",
  "/vi",
  "/vi/about",
  "/fr/about",
  "/vi/products/sample",
  "/products/missing",
  "/collections/missing",
  "/blog/missing",
]);
