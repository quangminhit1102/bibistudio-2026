import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { JSDOM } from "jsdom";

export const baselineSha = "35158f94d09f97bdb15a02829b3c1f1c10dc50a0";
export const digest = (value) => createHash("sha256").update(value).digest("hex");

export function withoutPublication(html, { origin, path, published, eligible }) {
  const dom = new JSDOM(html, { includeNodeLocations: true });
  try {
    const doc = dom.window.document;
    const links = [...doc.querySelectorAll('link[rel~="alternate" i]')];
    const expected =
      published && eligible && !/^\/blog(?:\/|$)/.test(new URL(path, origin).pathname);
    assert.equal(links.length, expected ? 3 : 0, "Wrong publication cluster count");
    if (!expected) return html;
    const canonical = doc.head.querySelector('link[rel="canonical"]');
    assert(canonical && doc.head.querySelectorAll('link[rel="canonical"]').length === 1);
    const url = origin + path;
    assert.equal(canonical.getAttribute("href"), url, "VI canonical changed");
    const server = canonical.getAttribute("data-seo") === "ssr";
    const separator = server ? "\n" : "";
    const markup = ["vi", "en", "x-default"]
      .map((locale, index) => {
        assert.equal(links[index].parentNode, doc.head, "Alternate outside head");
        const href =
          origin + (locale === "en" ? "/en" : "") + (path === "/" && locale === "en" ? "" : path);
        return `<link${server ? ' data-seo="ssr"' : ""} rel="alternate" hreflang="${locale}" href="${href.replaceAll("&", "&amp;")}">`;
      })
      .join(separator);
    const end = dom.nodeLocation(canonical).endOffset;
    const block = separator + markup;
    assert.equal(html.slice(end, end + block.length), block, "Alternate placement/bytes changed");
    return html.slice(0, end) + html.slice(end + block.length);
  } finally {
    dom.window.close();
  }
}

export function caseVariant(pin, before, after) {
  for (const key of ["dom", "geometry", "pixels"])
    assert.equal(digest(before[key]), pin.original[key], "Frozen baseline changed: " + key);
  for (const variant of ["original", "enabled"]) {
    if (
      pin[variant] &&
      ["dom", "geometry", "pixels"].every((key) => digest(after[key]) === pin[variant][key])
    )
      return variant;
  }
  assert.fail("Unapproved selector/geometry/pixel delta");
}

export function enabledSelector(html) {
  const dom = new JSDOM(html);
  try {
    const labels = [...dom.window.document.querySelectorAll("span")].filter(
      (node) => node.textContent === "English",
    );
    assert(labels.length <= 1, "Ambiguous English item");
    if (!labels.length) return null;
    const row = labels[0].parentElement.parentElement;
    assert.equal(row.tagName, "DIV");
    assert(row.className.endsWith("text-muted-foreground opacity-60"));
    assert.equal(row.children.length, 2);
    assert(["Soon", "Sắp ra mắt"].includes(row.lastElementChild.textContent));
    const button = dom.window.document.createElement("button");
    button.setAttribute("type", "button");
    for (const { name, value } of row.attributes) button.setAttribute(name, value);
    button.className = button.className.replace(" opacity-60", "") + " w-full text-left";
    button.append(row.firstElementChild.cloneNode(true));
    return { before: row.outerHTML, after: button.outerHTML };
  } finally {
    dom.window.close();
  }
}
