export function removeServerSeoTags(doc: Document): void {
  doc.head?.querySelectorAll('[data-seo="ssr"]').forEach((tag) => {
    if (
      tag.matches(
        'title, meta, link[rel="canonical"], link[rel="alternate"][hreflang], script[type="application/ld+json"]',
      )
    )
      tag.remove();
  });
}
