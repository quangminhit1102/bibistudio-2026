import type { HeadModel } from "./model";
import { isPublicPagePath } from "./public-path";

type FoundationLocales = { defaultLocale: string; locales: string[] };

export function resolveFoundationPath(
  path: string,
  config: FoundationLocales,
  allowMissing = false,
): { locale: string; path: string; prefixed: boolean } | null {
  const boundary = path.search(/[?#]/);
  const pathname = boundary < 0 ? path : path.slice(0, boundary);
  const suffix = boundary < 0 ? "" : path.slice(boundary);
  if (
    !pathname.startsWith("/") ||
    pathname.startsWith("//") ||
    pathname.includes("\\") ||
    pathname.includes(" ")
  )
    return null;
  const raw = pathname === "/" ? [] : pathname.slice(1).replace(/\/$/, "").split("/");
  let segments: string[];
  try {
    segments = raw.map(decodeURIComponent);
  } catch {
    return null;
  }
  if (
    segments.some(
      (part) =>
        !part ||
        part === "." ||
        part === ".." ||
        part.includes("/") ||
        part.includes("\\") ||
        Array.from(part).some(
          (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
        ) ||
        /%(?:2e|2f|5c|25)/i.test(part),
    )
  )
    return null;
  const first = segments[0];
  if (config.locales.includes(first) && first !== raw[0])
    return allowMissing ? { locale: config.defaultLocale, path, prefixed: false } : null;
  if (config.locales.includes(first)) {
    if (first === config.defaultLocale)
      return allowMissing ? { locale: first, path, prefixed: false } : null;
    if (!allowMissing && !isPublicPagePath(segments.slice(1))) return null;
    return { locale: first, path: "/" + raw.slice(1).join("/") + suffix, prefixed: true };
  }
  return allowMissing || isPublicPagePath(segments)
    ? { locale: config.defaultLocale, path, prefixed: false }
    : null;
}

export function withFoundationNoindex(head: HeadModel, prefixed: boolean): HeadModel {
  if (!prefixed) return head;
  return {
    ...head,
    meta: [
      ...head.meta.filter((meta) => meta.name !== "robots"),
      { name: "robots", content: "noindex, follow" },
    ],
  };
}
