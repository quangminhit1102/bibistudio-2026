import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

function documentParts(html) {
  const dom = new JSDOM(html, { includeNodeLocations: true });
  const head = dom.window.document.head;
  const location = dom.nodeLocation(head);
  if (!location?.startTag || !location?.endTag) {
    dom.window.close();
    throw new Error("Missing explicit head or parsed content outside head");
  }
  return { dom, head, start: location.startTag.endOffset, end: location.endTag.startOffset };
}

function raw(parts, node) {
  const location = parts.dom.nodeLocation(node);
  return parts.html.slice(location.startOffset, location.endOffset);
}

function withLanguage(json) {
  const value = JSON.parse(json);
  assert(value && !Array.isArray(value) && typeof value === "object", "Expected schema object");
  if (!["WebSite", "WebPage", "Article", "CollectionPage"].includes(value["@type"])) return json;
  if (Object.hasOwn(value, "inLanguage")) return json;
  assert(json.endsWith("}"), "Schema serialization must remain unchanged");
  return json.slice(0, -1) + (Object.keys(value).length ? "," : "") + '"inLanguage":"vi"}';
}

function edit(html, edits) {
  let boundary = html.length;
  for (const { start, end, text } of edits.sort((a, b) => b.start - a.start)) {
    assert(end <= boundary, "Overlapping head edits");
    html = html.slice(0, start) + text + html.slice(end);
    boundary = start;
  }
  return html;
}

function pairedEdits(before, after, selector, variants, modes) {
  const left = [...before.head.querySelectorAll(selector)];
  const right = [...after.head.querySelectorAll(selector)];
  assert.equal(left.length, right.length, "Changed SEO node count");
  return left.map((node, index) => {
    const original = raw(before, node);
    const actual = raw(after, right[index]);
    const allowed = variants(original, node);
    assert(allowed.includes(actual), "Unauthorized meta/schema delta");
    if (allowed[0] !== allowed[1]) modes.push(actual !== original);
    const location = after.dom.nodeLocation(right[index]);
    return { start: location.startOffset, end: location.endOffset, text: original };
  });
}

function assetEdits(before, after, names) {
  if (!names.length) return [];
  const selector =
    'script[type="module"][src],link[rel="modulepreload"][href],link[rel="stylesheet"][href]';
  const left = [...before.head.querySelectorAll(selector)];
  const right = [...after.head.querySelectorAll(selector)];
  assert.equal(left.length, right.length, "Changed build asset node count");
  const edits = [];
  for (const [index, node] of left.entries()) {
    const attr = node.tagName === "SCRIPT" ? "src" : "href";
    const original = node.getAttribute(attr);
    const actual = right[index].getAttribute(attr);
    if (original === actual) continue;
    const name = names
      .filter((name) => original.startsWith(`/assets/${name}-`))
      .sort((a, b) => b.length - a.length)[0];
    assert(name, "Unknown baseline build asset");
    const prefix = `/assets/${name}-`;
    const suffix = original.endsWith(".css") ? ".css" : ".js";
    const hash = (path) =>
      path?.startsWith(prefix) &&
      path.endsWith(suffix) &&
      /^[A-Za-z0-9_-]{8}$/.test(path.slice(prefix.length, -suffix.length));
    assert(hash(original) && hash(actual), "Only the known asset's Vite hash may change");
    const location = after.dom.nodeLocation(right[index]).attrs[attr];
    edits.push({
      start: location.startOffset,
      end: location.endOffset,
      text: after.html.slice(location.startOffset, location.endOffset).replace(actual, original),
    });
  }
  return edits;
}

function normalizeProviderPreloads(before, html) {
  const after = { ...documentParts(html), html };
  try {
    const selector = 'link[rel="modulepreload"]';
    const old = [...before.head.querySelectorAll(selector)].filter((node) =>
      node.getAttribute("href")?.startsWith("/assets/i18nInstance-"),
    );
    assert.equal(old.length, 1, "Expected one frozen provider preload");
    if (
      [...after.head.querySelectorAll(selector)].some((node) =>
        node.getAttribute("href")?.startsWith("/assets/i18nInstance-"),
      )
    )
      return html;
    const original = raw(before, old[0]);
    const originalHref = old[0].getAttribute("href");
    // Vite names the same shared i18next provider after its locale entry point.
    const nodes = [["i18next", "public-path", "locale-path"], ["preload-helper"], ["site"]].map(
      (names) => {
        const matches = [...after.head.querySelectorAll(selector)].filter((node) =>
          names.some((name) => node.getAttribute("href")?.startsWith(`/assets/${name}-`)),
        );
        assert.equal(matches.length, 1, `Expected exactly one ${names.join("/")} preload`);
        const href = matches[0].getAttribute("href");
        assert(
          new RegExp(`^/assets/(?:${names.join("|")})-[A-Za-z0-9_-]{8}\\.js$`).test(href),
          "Invalid provider preload asset",
        );
        assert.equal(
          raw(after, matches[0]),
          original.replace(originalHref, href),
          "Changed provider preload attributes",
        );
        return matches[0];
      },
    );
    const start = after.dom.nodeLocation(nodes[0]).startOffset;
    const end = after.dom.nodeLocation(nodes[2]).endOffset;
    assert.equal(
      html.slice(start, end),
      nodes.map((node) => raw(after, node)).join("\n    "),
      "Changed provider preload order or spacing",
    );
    return html.slice(0, start) + original + html.slice(end);
  } finally {
    after.dom.window.close();
  }
}

export function assertViIdentity(
  beforeHtml,
  afterHtml,
  { alternates = [], assetNames = [], providerPreloads = false } = {},
) {
  if (!beforeHtml.includes("<head")) {
    assert.equal(afterHtml, beforeHtml);
    return;
  }
  const before = { ...documentParts(beforeHtml), html: beforeHtml };
  let after;
  try {
    if (providerPreloads) afterHtml = normalizeProviderPreloads(before, afterHtml);
    after = { ...documentParts(afterHtml), html: afterHtml };
    assert.equal(
      afterHtml.slice(0, after.start),
      beforeHtml.slice(0, before.start),
      "Changed HTML opening",
    );
    assert.equal(
      afterHtml.slice(after.end),
      beforeHtml.slice(before.end),
      "Changed body or closing head",
    );
    const modes = [];
    const edits = assetEdits(before, after, assetNames);
    edits.push(
      ...pairedEdits(
        before,
        after,
        'meta[property="og:locale"]',
        (original, node) => {
          assert.equal(node.getAttribute("content"), "vi", "Baseline locale must remain VI");
          return [original, original.replace(/content=(["'])vi\1/, "content=$1vi_VN$1")];
        },
        modes,
      ),
    );
    edits.push(
      ...pairedEdits(
        before,
        after,
        'script[type="application/ld+json"]',
        (original, node) => {
          const json = node.textContent;
          const location = before.dom.nodeLocation(node);
          const start = location.startTag.endOffset - location.startOffset;
          const end = location.endTag.startOffset - location.startOffset;
          return [original, original.slice(0, start) + withLanguage(json) + original.slice(end)];
        },
        modes,
      ),
    );
    assert(new Set(modes).size <= 1, "Partial VI locale/schema upgrade");
    assert.equal(
      before.head.querySelectorAll('link[rel="alternate"]').length,
      0,
      "Unexpected baseline alternates",
    );
    const links = [...after.head.querySelectorAll('link[rel="alternate"]')];
    if (links.length) {
      const canonical = new URL(
        before.head.querySelector('link[rel="canonical"]').getAttribute("href"),
      );
      assert.equal(links.length, alternates.length, "Unauthorized alternate count/publication");
      const languages = new Set();
      for (const [index, link] of links.entries()) {
        const expected = alternates[index];
        const language = link.getAttribute("hreflang");
        const href = link.getAttribute("href");
        assert(
          ["vi", "en", "x-default"].includes(language) && !languages.has(language),
          "Invalid/duplicate language",
        );
        languages.add(language);
        assert.deepEqual({ hreflang: language, href }, expected, "Wrong alternate target/order");
        const url = new URL(href);
        assert.equal(url.origin, canonical.origin, "Foreign alternate origin");
        assert(!url.username && !url.password && !url.hash, "Invalid alternate URL");
        if (language !== "en")
          assert.equal(href, canonical.href, "VI/x-default must be canonical VI");
        else
          assert.equal(
            href,
            canonical.origin +
              "/en" +
              (canonical.pathname === "/" ? "" : canonical.pathname) +
              canonical.search,
          );
        assert(
          [...link.attributes].every(({ name }) =>
            ["rel", "hreflang", "href", "data-seo"].includes(name),
          ),
          "Extra alternate attribute",
        );
        assert(
          !link.hasAttribute("data-seo") || link.getAttribute("data-seo") === "ssr",
          "Invalid managed marker",
        );
        const tag = raw(after, link);
        assert(
          /^<link\s+(?:(?:rel|hreflang|href|data-seo)\s*=\s*(?:"[^"]*"|'[^']*')\s*)+\/?>$/i.test(
            tag,
          ),
          "Invalid alternate markup",
        );
        const attributes = [...tag.matchAll(/([a-z-]+)\s*=\s*(?:"[^"]*"|'[^']*')/gi)].map((match) =>
          match[1].toLowerCase(),
        );
        assert.equal(new Set(attributes).size, attributes.length, "Duplicate alternate attribute");
        const location = after.dom.nodeLocation(link);
        const charset = after.head.querySelector("meta[charset]");
        assert(
          charset && after.dom.nodeLocation(charset).endOffset <= location.startOffset,
          "Alternates must follow charset",
        );
        const end = location.endOffset + (afterHtml[location.endOffset] === "\n" ? 1 : 0);
        edits.push({ start: location.startOffset, end, text: "" });
      }
    }
    assert.equal(edit(afterHtml, edits), beforeHtml, "Unapproved VI head/HTML change");
  } finally {
    before.dom.window.close();
    after?.dom.window.close();
  }
}

export function routeHeadHtml(head) {
  const escape = (value) =>
    String(value)
      .replaceAll("&", "&amp;")
      .replaceAll('"', "&quot;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;");
  const attributes = (record) =>
    Object.entries(record)
      .map(([key, value]) => ` ${key === "hrefLang" ? "hreflang" : key}="${escape(value)}"`)
      .join("");
  const meta = head.meta.map((record) => {
    if (Object.hasOwn(record, "title")) {
      const { title, ...rest } = record;
      return `<title${attributes(rest)}>${escape(title)}</title>`;
    }
    return `<meta${attributes(record)}>`;
  });
  const links = head.links.map((record) => `<link${attributes(record)}>`);
  const scripts = head.scripts.map(
    ({ children, ...record }) => `<script${attributes(record)}>${children}</script>`,
  );
  return (
    '<!doctype html><html><head><meta charset="UTF-8">\n' +
    [...meta, ...links, ...scripts].join("\n") +
    "\n</head><body></body></html>"
  );
}

export function approvedViHead(html) {
  const parts = { ...documentParts(html), html };
  try {
    const edits = [];
    for (const node of parts.head.querySelectorAll('meta[property="og:locale"]')) {
      const location = parts.dom.nodeLocation(node);
      edits.push({
        start: location.startOffset,
        end: location.endOffset,
        text: raw(parts, node).replace('content="vi"', 'content="vi_VN"'),
      });
    }
    for (const node of parts.head.querySelectorAll('script[type="application/ld+json"]')) {
      const location = parts.dom.nodeLocation(node);
      edits.push({
        start: location.startTag.endOffset,
        end: location.endTag.startOffset,
        text: withLanguage(node.textContent),
      });
    }
    return edit(html, edits);
  } finally {
    parts.dom.window.close();
  }
}
