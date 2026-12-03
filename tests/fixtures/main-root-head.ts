import appCss from "../../src/styles.css?url";
import { site } from "@/platform/site";
import { notFoundHead, type SeoContext } from "@/lib/seo";

// Root head from main f629bf6, adapted only for types and explicit translation context.
export function mainRootHead(ctx: SeoContext, { matches }: { matches: { _notFound?: boolean }[] }) {
  const missing =
    matches.length === 1 && matches[0]._notFound
      ? notFoundHead(ctx, typeof window === "undefined" ? "/" : window.location.pathname)
      : undefined;
  return {
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: site.name },
      { name: "author", content: site.name },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
      ...(missing?.meta ?? []),
    ],
    links: [
      { rel: "stylesheet", href: appCss },
      ...(site.preconnect ?? []).map(({ href, crossOrigin }) => ({
        rel: "preconnect",
        href,
        ...(crossOrigin ? { crossOrigin: "anonymous" as const } : {}),
      })),
      ...site.fonts.map(({ href }) => ({ rel: "stylesheet", href })),
      { rel: "icon", href: "/favicon.svg", type: "image/svg+xml" },
      ...(missing?.links ?? []),
    ],
    ...(missing ? { scripts: missing.scripts } : {}),
  };
}
