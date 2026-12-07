import {
  readRichContent,
  safeLink,
  richContentWithinLimits,
} from "@/features/admin/content/rich-content";

// Client-side rendering of a blog post's `html-v1` envelope. `readRichContent` unwraps the
// envelope and sanitizes via DOMPurify (the same sanitize path the admin editor uses). The
// sanitized HTML is then anchored: `<h2>`/`<h3>` get stable ids so the table of contents
// can deep-link. Broken `bibi-media:` images (media ids that aren't publicly resolvable)
// are dropped so the article doesn't show broken image icons.

export interface TocItem {
  id: string;
  text: string;
  level: 2 | 3;
}

export interface RenderedArticle {
  html: string;
  toc: TocItem[];
}

export function slugifyHeading(text: string, index: number): string {
  const base = text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/gi, "d")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-/, "")
    .replace(/-$/, "");
  return `${base || "muc"}-${index}`;
}

export function renderArticle(raw: string, mapHref?: (href: string) => string): RenderedArticle {
  if (typeof document === "undefined") return { html: "", toc: [] };
  if (!richContentWithinLimits(raw)) return { html: readRichContent(raw), toc: [] };
  const host = document.implementation.createHTMLDocument("").createElement("div");
  host.innerHTML = readRichContent(raw);
  if (mapHref) {
    for (const anchor of host.querySelectorAll("a[href]")) {
      const href = anchor.getAttribute("href")!;
      const mapped = mapHref(href);
      if (safeLink(mapped)) anchor.setAttribute("href", mapped);
    }
  }
  for (const img of host.querySelectorAll("img")) {
    const src = img.getAttribute("src") ?? "";
    if (!src.startsWith("bibi-media:")) continue;
    const id = src.slice("bibi-media:".length);
    // Server-uploaded media is a uuid and resolves through the public media
    // endpoint. Legacy synthetic ids (e.g. "journal-inline-…") have no public
    // asset, so drop them rather than rendering a broken image.
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))
      img.setAttribute("src", `/api/media/${encodeURIComponent(id)}`);
    else img.remove();
  }
  const toc: TocItem[] = [];
  host.querySelectorAll("h2, h3").forEach((heading, index) => {
    const level = heading.tagName === "H3" ? 3 : 2;
    const text = (heading.textContent ?? "").trim();
    const id = slugifyHeading(text, index);
    heading.id = id;
    toc.push({ id, text, level });
  });
  return { html: host.innerHTML, toc };
}
