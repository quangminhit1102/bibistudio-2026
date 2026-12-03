export function isPublicPagePath(segments: readonly string[]): boolean {
  return (
    segments.every(Boolean) &&
    (segments.length === 0 ||
      (segments.length === 1 &&
        ["products", "collections", "blog", "about", "contact"].includes(segments[0])) ||
      (segments.length === 2 && ["products", "collections", "blog"].includes(segments[0])))
  );
}

export function prefixPublicLocalePath(
  path: string,
  locale: string,
  defaultLocale: string,
): string {
  if (locale === defaultLocale) return path;
  const boundary = path.search(/[?#]/);
  const pathname = boundary < 0 ? path : path.slice(0, boundary);
  const suffix = boundary < 0 ? "" : path.slice(boundary);
  return `/${locale}${pathname === "/" ? "" : pathname}` + suffix;
}
