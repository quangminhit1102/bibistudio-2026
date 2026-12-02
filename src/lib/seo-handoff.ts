export function removeServerSeoTags(doc: Document): void {
  doc.head?.querySelectorAll('[data-seo="ssr"]').forEach((tag) => tag.remove());
}

export function removeServerImagePreloads(doc: Document): void {
  doc.head?.querySelectorAll('[data-seo="preload"]').forEach((tag) => tag.remove());
}
