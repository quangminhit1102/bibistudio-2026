export function isPublicPagePath(segments: readonly string[]): boolean {
  return (
    segments.every(Boolean) &&
    (segments.length === 0 ||
      (segments.length === 1 &&
        ["products", "collections", "blog", "about", "contact"].includes(segments[0])) ||
      (segments.length === 2 && ["products", "collections", "blog"].includes(segments[0])))
  );
}
