import { afterEach, describe, expect, it, vi } from "vitest";
import { renderArticle } from "../../src/lib/content-html";
import cases from "../fixtures/article-sanitizer.json";
import { articleHref } from "@/lib/locale-path";

const config = vi.hoisted(() => ({ defaultLocale: "vi", locales: ["vi", "en"] }));
vi.mock("@/platform/site", () => ({ site: config }));
afterEach(() => {
  config.locales = ["vi", "en"];
});
const inLocale = (raw: string, locale: string) =>
  renderArticle(raw, (href) => articleHref(href, locale));

it.each(cases)("retains exact baseline article HTML and TOC: $name", (fixture) => {
  const raw = typeof fixture.input === "string" ? fixture.input : JSON.stringify(fixture.input);
  expect(renderArticle(raw)).toEqual(fixture.article);
});

describe("public article rendering", () => {
  it.each(["javascript:alert(1)", "//evil.test", "/\\evil.test", "tel:123", "#fragment"])(
    "keeps the sanitized original when a mapper returns unsafe %s",
    (mapped) => {
      const raw = JSON.stringify({
        format: "html-v1",
        html: '<a href="/about" target="_blank">About</a>',
      });
      expect(renderArticle(raw, () => mapped)).toEqual(renderArticle(raw));
    },
  );
  it.each([
    ["/", "/en"],
    ["/products", "/en/products"],
    ["/products/paper?x=%2F&a=1&a=2#ảnh", "/en/products/paper?x=%2F&a=1&a=2#ảnh"],
    ["/collections/story/", "/en/collections/story/"],
    ["/collections", "/en/collections"],
    ["/about?", "/en/about?"],
    ["/about\n", "/en/about"],
    ["/contact#", "/en/contact#"],
    ["/en/products/paper", "/en/products/paper"],
    ["/blog", "/en/blog"],
    ["/blog?page=2#next", "/en/blog?page=2#next"],
    ["/blog/story?ref=a#heading", "/en/blog/story?ref=a#heading"],
    ["/en/blog/story?ref=a#heading", "/en/blog/story?ref=a#heading"],
    ["/en/blog/?page=2", "/en/blog/?page=2"],
    ["/admin/products", "/admin/products"],
    ["/api/public/products", "/api/public/products"],
    ["/assets/app.js", "/assets/app.js"],
    ["/products/download.pdf", "/products/download.pdf"],
    ["/about/nested", "/about/nested"],
    ["/mount/about", "/mount/about"],
    ["/vi/about", "/vi/about"],
    ["/products/../admin", "/products/../admin"],
    ["/products/%2e%2E", "/products/%2e%2E"],
    ["https://example.test/about?q=1#x", "https://example.test/about?q=1#x"],
    ["mailto:hello@example.test", "mailto:hello@example.test"],
  ])("selects only public EN counterparts for %s", (href, expected) => {
    const raw = JSON.stringify({
      format: "html-v1",
      html: `<h2>Nội dung</h2><a href="${href.replaceAll("&", "&amp;")}" title="Giữ nguyên" target="_blank">Liên kết</a>`,
    });
    const before = renderArticle(raw);
    const article = inLocale(raw, "en");
    const host = document.createElement("div");
    host.innerHTML = article.html;
    const anchor = host.querySelector("a")!;
    expect(anchor.getAttribute("href")).toBe(expected);
    expect(anchor.getAttribute("title")).toBe("Giữ nguyên");
    expect(anchor.getAttribute("target")).toBe("_blank");
    expect(anchor.getAttribute("rel")).toBe("noopener noreferrer");
    expect(anchor.textContent).toBe("Liên kết");
    expect(article.toc).toEqual(before.toc);
    expect(inLocale(raw, "vi")).toEqual(before);
  });

  it("maps legacy editor link marks after their existing sanitization", () => {
    const raw = JSON.stringify({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "Giấy",
              marks: [{ type: "link", attrs: { href: "/products/paper?ref=legacy#details" } }],
            },
          ],
        },
      ],
    });
    expect(inLocale(raw, "en").html).toContain('href="/en/products/paper?ref=legacy#details"');
    expect(inLocale(raw, "vi").html).toContain('href="/products/paper?ref=legacy#details"');
  });

  it.each([
    "javascript:alert(1)",
    "//example.test/about",
    "#heading",
    "tel:+84900000000",
    "/\\example.test/about",
  ])("does not resurrect an href rejected by the sanitizer: %s", (href) => {
    const raw = JSON.stringify({ format: "html-v1", html: `<a href="${href}">Liên kết</a>` });
    expect(inLocale(raw, "en")).toEqual(renderArticle(raw));
    expect(inLocale(raw, "en").html).not.toContain("href=");
  });

  it("keeps empty, corrupt and literal legacy text inert without changing VI-only sites", () => {
    for (const raw of ["", "{bad json", '<a href="/about">not HTML</a>']) {
      expect(inLocale(raw, "en")).toEqual(renderArticle(raw));
    }
    config.locales = ["vi"];
    const raw = JSON.stringify({ format: "html-v1", html: '<a href="/about">Giới thiệu</a>' });
    expect(inLocale(raw, "vi")).toEqual(renderArticle(raw));
    expect(() => inLocale(raw, "en")).toThrow(/locale/i);
  });
  it("resolves server-uploaded media ids to the public media endpoint", () => {
    const id = "e7c0da17-9dc1-486f-b706-f1e84fb2a67a";
    const raw = JSON.stringify({
      format: "html-v1",
      html: `<p>Văn bản</p><img data-media-id="${id}" src="bibi-media:${id}" alt="Ảnh">`,
    });
    const article = renderArticle(raw);
    expect(article.html).toContain(`src="/api/media/${id}"`);
    expect(article.html).not.toContain("bibi-media:");
  });

  it("drops legacy synthetic media ids instead of rendering broken images", () => {
    const raw = JSON.stringify({
      format: "html-v1",
      html: '<img data-media-id="journal-inline-demo-0" src="bibi-media:journal-inline-demo-0" alt="Sổ">',
    });
    const article = renderArticle(raw);
    expect(article.html).not.toContain("<img");
    expect(article.html).not.toContain("bibi-media:");
  });
});
