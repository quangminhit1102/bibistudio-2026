import type { HeadModel } from "./model";

type FoundationLocales = { defaultLocale: string; locales: string[] };

function publicPath(segments: string[]): boolean {
  return (
    segments.length === 0 ||
    (segments.length === 1 &&
      ["products", "collections", "blog", "about", "contact"].includes(segments[0])) ||
    (segments.length === 2 && ["products", "collections", "blog"].includes(segments[0]))
  );
}

export function resolveFoundationPath(
  path: string,
  config: FoundationLocales,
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
  if (config.locales.includes(first)) {
    if (first === config.defaultLocale || !publicPath(segments.slice(1))) return null;
    return { locale: first, path: "/" + raw.slice(1).join("/") + suffix, prefixed: true };
  }
  return publicPath(segments) ? { locale: config.defaultLocale, path, prefixed: false } : null;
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

export function foundationSnapshotMessages(
  messages: Record<string, string>,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(messages).filter(
      ([key]) =>
        !/^(?:homePage|aboutPage|contactPage)\./.test(key) &&
        ![
          "language.vietnamese",
          "language.english",
          "language.viShort",
          "language.enShort",
          "language.headerSoon",
        ].includes(key),
    ),
  );
}
